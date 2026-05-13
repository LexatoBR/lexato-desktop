/**
 * Registra todos os handlers IPC no main process.
 * Cada handler corresponde a um canal definido em ipc-channels.ts.
 * Implementações reais serão adicionadas nas tarefas subsequentes.
 */
import { ipcMain, BrowserWindow, WebContentsView, app, globalShortcut, clipboard } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { IPC_RENDERER_TO_MAIN, IPC_MAIN_TO_RENDERER } from '../shared/ipc-channels';
import { AuthManager } from './auth-manager';
import { generateUrlPreview } from './url-preview';
import { VideoCapture } from './video-capture';
import { HashWorker } from './hash-worker';
import { MerkleTreeBuilder } from './merkle-tree-builder';
import { ForensicLogger } from './forensic-logger';
import { NTPClient } from './ntp-client';
import { PISAEngine } from './pisa-engine';
import { ProcessScanner } from './process-scanner';
import { PermissionsChecker } from './permissions-checker';
import { LockdownManager } from './lockdown-manager';
import type { AuthResult, CaptureConfig, UserProfile, CreditsInfo } from '@lexato/types';
import type {
  CaptureResult,
  CaptureMetadata,
  CapturePackage,
  CaptureType,
  FrameSelectionPayload,
  FullpageScreenshotResult,
  IpcResult,
  MerkleLeaf,
  MerkleTree,
  NavigationEntry,
  PermissionId,
  PermissionsCheckResult,
  PISAResult,
  UrlPreviewResult,
} from '../shared/types';
import { JsonStoreAdapter } from './json-store-adapter';
import type { VideoCaptureResult } from './video-capture';
import { UploadManager } from './upload-manager';
import { generateErrorPageHTML } from './error-pages';
import { TLSCertificateCollector } from './tls-certificate-collector';
import {
  createForensicLoggerAdapter,
  collectEnvironmentMetadata,
  collectEnvironmentMetadataWithIP,
  registerImmediateTimestamp,
} from './ipc-utils';
import {
  collectEnrichmentData,
  collectDomainInfo,
  collectDnsResolution,
} from './forensic-enrichment-collector';
import { createLogger } from './logger';
import { createObservabilityLogger } from './observability-logger';
import { DesktopNotificationManager } from './desktop-notification-manager';
import { isBlockedUrl } from './capture-view-manager';
import { ExternalWindowManager } from './external-window-manager';
import { NetworkForensicCollector } from './network-forensic-collector';
import { ProcessForensicCollector } from './process-forensic-collector';
import { CaptureControlWindowManager } from './capture-control-window';

// Logger estruturado substitui console.log direto — níveis controlados por LEXATO_LOG_LEVEL
const logger = createLogger('IPC');

/** Logger de observabilidade para erros IPC (Requisito 9.3) */
const ipcObsLogger = createObservabilityLogger('IPC');

// ─── Estado de sessões de captura ativas ────────────────────────

/**
 * Estado completo de uma sessão de captura ativa.
 *
 * Armazena referências aos artefatos produzidos durante CAPTURE_SCREENSHOT
 * ou CAPTURE_STOP_RECORDING para uso posterior em CAPTURE_APPROVE e
 * CAPTURE_REJECT. Permite empacotar o CapturePackage sem reconstruir
 * a Merkle Tree ou re-serializar o log forense.
 *
 * @see Requisitos 1.1, 1.2
 */
export interface CaptureSessionState {
  /** Identificador único da captura (UUID v4) */
  captureId: string;
  /** Tipo de captura realizada */
  captureType: 'screenshot' | 'video';
  /** Caminho do artefato principal (.png ou .webm) */
  capturePath: string;
  /** Caminhos dos arquivos MHTML preservados */
  mhtmlPaths: string[];
  /** Árvore Merkle completa (Nível 1 do PCC) — disponível apenas para vídeo; screenshot armazena somente a raiz */
  merkleTree: MerkleTree | null;
  /** Raiz da Merkle Tree (sempre disponível) */
  merkleRoot: string;
  /** ForensicLogger da sessão (com entradas e cadeia de hashes) */
  forensicLogger: ForensicLogger;
  /** Metadados parciais da captura (completados no CAPTURE_APPROVE) */
  metadata: Partial<CaptureMetadata>;
  /** Resultado completo da captura fullpage (apenas screenshot) */
  fullpageResult?: FullpageScreenshotResult;
  /** Resultado completo da captura de vídeo (apenas vídeo) */
  videoResult?: VideoCaptureResult;
  /** Timestamp ISO 8601 de criação da sessão (NTP-adjusted) */
  createdAt: string;
  /** Coletor de certificados TLS da sessão (instanciado após PISA) */
  tlsCertificateCollector?: TLSCertificateCollector;
  /** Contexto forense enriquecido coletado no início da sessão (ISO 27037 §7.1) */
  enrichedContext?: import('../shared/types').EnrichedSessionContext;
}

/**
 * Map de sessões de captura ativas indexadas por captureId.
 * Populado após CAPTURE_SCREENSHOT e CAPTURE_STOP_RECORDING.
 * Consumido por CAPTURE_APPROVE e CAPTURE_REJECT.
 */
const activeSessions = new Map<string, CaptureSessionState>();

/**
 * Retorna o Map de sessões ativas (para uso por outros módulos e testes).
 * @returns Map imutável de sessões indexadas por captureId
 */
export function getActiveSessions(): ReadonlyMap<string, CaptureSessionState> {
  return activeSessions;
}

/**
 * Retorna o ForensicLogger da sessão de captura ativa (gravação de vídeo).
 * Utilizado pelo handler certificate-error no main.ts para registro forense
 * de erros de certificado durante sessões de captura.
 *
 * @returns ForensicLogger ativo ou null se nenhuma sessão de gravação em andamento
 * @see Requisito 9.1
 */
export function getActiveForensicLogger(): ForensicLogger | null {
  return activeForensicLogger;
}

/** Altura total das barras do renderer: segurança (40) + ação (56) */
const TOOLBAR_HEIGHT = 96;

/**
 * Valida que a mensagem IPC vem de uma origem legítima.
 * Aceita apenas renderer local (file://), protocolo customizado
 * (lexato-capture://) e localhost (desenvolvimento).
 *
 * @throws Error se a origem não for autorizada
 */
function validateSender(event: Electron.IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url ?? '';
  const allowed =
    senderUrl.startsWith('file://') ||
    senderUrl.startsWith('lexato-capture://') ||
    senderUrl.startsWith('http://localhost');
  if (!allowed) {
    throw new Error(`Origem IPC não autorizada: ${senderUrl}`);
  }
}

/** WebContentsView ativo para o navegador embutido */
let captureView: WebContentsView | null = null;

/** Janela pai do captureView (para CAPTURE_VIEW_SHOW) */
let captureViewParentWindow: BrowserWindow | null = null;

/** User-Agent original do Electron antes da limpeza de tokens (transparência forense ISO 27037) */
let captureViewUserAgentOriginal: string = '';

/** User-Agent efetivamente utilizado na navegação (após limpeza de tokens) */
let captureViewUserAgent: string = '';

/** Retorna o WebContentsView ativo (usado pelo setDisplayMediaRequestHandler) */
export function getActiveCaptureView(): WebContentsView | null {
  return captureView;
}

/** Instância ativa de VideoCapture para a sessão de gravação */
let activeVideoCapture: VideoCapture | null = null;

/** HashWorker reutilizável (worker thread dedicado) */
let hashWorker: HashWorker | null = null;

/** ForensicLogger da sessão de captura ativa */
let activeForensicLogger: ForensicLogger | null = null;

/** TLSCertificateCollector da sessão de gravação ativa */
let activeTlsCertificateCollector: TLSCertificateCollector | null = null;

/** Referência à janela pai para envio de eventos ao renderer */
let parentWindowRef: BrowserWindow | null = null;

/** LockdownManager ativo durante sessão de captura */
let activeLockdownManager: LockdownManager | null = null;

/** Hash de inicialização PISA da sessão ativa (propagado para metadados da Merkle Tree) */
let activePisaInitHash = '';

/** Resultado PISA completo da sessão ativa (usado pelo enriquecimento forense) */
let activePisaResult: PISAResult | null = null;

/** Contexto forense enriquecido da sessão ativa (propagado para CaptureSessionState e CapturePackage) */
let activeEnrichedContext: import('../shared/types').EnrichedSessionContext | null = null;

/** Referência ao UploadManager ativo para suporte a pause/resume */
let activeUploadManager: UploadManager | null = null;

// ─── Estado de captura de aplicativo externo (WhatsApp Desktop) ──

/** ExternalWindowManager ativo para captura de janela externa */
let externalWindowManager: ExternalWindowManager | null = null;

/** NetworkForensicCollector ativo durante captura externa */
let activeNetworkCollector: NetworkForensicCollector | null = null;

/** ProcessForensicCollector ativo durante captura externa */
let activeProcessCollector: ProcessForensicCollector | null = null;

/** CaptureControlWindowManager ativo durante captura externa */
let activeCaptureControlWindow: CaptureControlWindowManager | null = null;

/** Timer de atualização de estado da CaptureControlWindow (1s) */
let controlWindowStateTimer: ReturnType<typeof setInterval> | null = null;

/** ForensicLogger da sessão de captura externa */
let externalForensicLogger: ForensicLogger | null = null;

/** Diretório de saída para screenshots da captura externa */
let externalOutputDir: string = '';

/**
 * Retorna o ExternalWindowManager ativo.
 * Usado pelo setDisplayMediaRequestHandler no main.ts para consultar
 * se uma captura de aplicativo externo está ativa.
 *
 * @returns ExternalWindowManager ou null se não instanciado
 * @see Requisito 8.7 — ExternalWindowManager encapsula estado
 */
export function getExternalWindowManager(): ExternalWindowManager | null {
  return externalWindowManager;
}

/**
 * Wrapper de erro para handlers IPC (Requisito 9.3).
 * Captura erros não tratados e emite log ERROR com canal, direção e payload sanitizado.
 *
 * @param channel - Nome do canal IPC
 * @param handler - Handler original do IPC
 * @returns Handler com captura de erros e logging
 */
function wrapIpcHandler<T extends unknown[], R>(
  channel: string,
  handler: (event: Electron.IpcMainInvokeEvent, ...args: T) => Promise<R>,
): (event: Electron.IpcMainInvokeEvent, ...args: T) => Promise<R> {
  return async (event: Electron.IpcMainInvokeEvent, ...args: T): Promise<R> => {
    try {
      return await handler(event, ...args);
    } catch (err) {
      ipcObsLogger.error(
        `Erro no handler IPC`,
        JSON.stringify({
          canal: channel,
          direcao: 'renderer->main',
          payloadKeys: args.length > 0 ? args.map((a, i) => `arg${i}:${typeof a}`).join(', ') : 'nenhum',
          recoverable: true,
        }),
        err instanceof Error ? err : new Error(String(err)),
      );
      throw err;
    }
  };
}

/**
 * Registra handlers IPC para comunicação segura com o renderer.
 * Todos os handlers usam ipcMain.handle (padrão invoke/handle).
 */
export function registerIpcHandlers(): void {
  logger.debug('Registrando handlers IPC...');
  const authManager = AuthManager.getInstance();

  // ─── Autenticação ─────────────────────────────────────────
  ipcMain.handle(IPC_RENDERER_TO_MAIN.AUTH_LOGIN, async (event): Promise<AuthResult> => {
    try {
      validateSender(event);
      const result = await authManager.startOAuthFlow();

      // Inicia listener de notificações nativas após login bem-sucedido
      if (result.success && result.token) {
        DesktopNotificationManager.getInstance()
          .start(result.token.userId)
          .catch((err) => logger.error('Falha ao iniciar listener de notificações:', err));
      }

      return result;
    } catch (err) {
      return {
        success: false,
        error: `Erro na autenticação: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  });

  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.AUTH_LOGIN_EMAIL,
    async (event, email: string, password: string): Promise<AuthResult> => {
      try {
        validateSender(event);
        const result = await authManager.signInWithEmail(email, password);

        // Inicia listener de notificações nativas após login bem-sucedido
        if (result.success && result.token) {
          DesktopNotificationManager.getInstance()
            .start(result.token.userId)
            .catch((err) => logger.error('Falha ao iniciar listener de notificações:', err));
        }

        return result;
      } catch (err) {
        return {
          success: false,
          error: `Erro na autenticação: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
  );

  ipcMain.handle(IPC_RENDERER_TO_MAIN.AUTH_LOGOUT, async (event): Promise<void> => {
    validateSender(event);

    // Para listener de notificações antes do logout para liberar conexão Realtime
    await DesktopNotificationManager.getInstance().stop();

    await authManager.logout();
  });

  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.AUTH_GET_PROFILE,
    async (event, userId: string): Promise<UserProfile | null> => {
      validateSender(event);
      return authManager.getUserProfile(userId);
    },
  );

  // ─── Créditos ─────────────────────────────────────────────
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.CREDITS_CHECK,
    async (event, userId: string): Promise<CreditsInfo> => {
      validateSender(event);
      return authManager.getCreditsBalance(userId);
    },
  );

  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.CREDITS_CONSUME,
    async (event, captureId: string): Promise<IpcResult<boolean>> => {
      validateSender(event);

      try {
        // Obtém token de autenticação para autorizar a requisição
        const token = await authManager.getToken();
        if (!token) {
          return { success: false, error: { code: 'AUTH_REQUIRED', message: 'Token de autenticação não disponível' } };
        }

        const apiBaseUrl = process.env.LEXATO_API_URL ?? 'https://your-api-gateway.example.com';

        // POST para o endpoint de consumo de créditos com captureId
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);

        const response = await fetch(`${apiBaseUrl}/v1/payments/consume-credit`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ evidenceId: captureId }),
          signal: controller.signal,
        });

        clearTimeout(timer);

        // Saldo insuficiente — retorna erro tipado para o renderer
        if (response.status === 402) {
          logger.warn(`Créditos insuficientes para captura ${captureId}`);
          return { success: false, error: { code: 'INSUFFICIENT_CREDITS', message: 'Saldo de créditos insuficiente' } };
        }

        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          logger.error(`Falha ao consumir crédito — HTTP ${response.status}: ${errorText}`);
          return { success: false, error: { code: 'CREDITS_CONSUME_FAILED', message: `Erro HTTP ${response.status}` } };
        }

        // Consumo bem-sucedido
        logger.debug(`Crédito consumido com sucesso para captura ${captureId}`);
        return { success: true, data: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`Erro ao consumir crédito para captura ${captureId}: ${message}`);
        return { success: false, error: { code: 'CREDITS_CONSUME_FAILED', message } };
      }
    },
  );

  // ─── Certificação de Evidência ────────────────────────────

  /**
   * Handler IPC para certificação de evidência digital.
   *
   * Envia POST para `/api/evidence/certify` com o `evidenceId` e a ação
   * (`approve` ou `discard`). O backend assina com ML-DSA, obtém timestamp
   * ICP-Brasil, consome crédito, transiciona para `processing` e enfileira
   * na fila SQS de certificação blockchain.
   *
   * @param captureId - UUID da captura a certificar
   * @param action - Ação de certificação: `approve` (aprovar) ou `discard` (descartar)
   * @returns IpcResult com status da certificação e chainOfCustodyId quando aprovado
   *
   * @see Requisito 10 — Novo handler IPC para certificação
   * @see Design — Handler IPC EVIDENCE_CERTIFY
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EVIDENCE_CERTIFY,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EVIDENCE_CERTIFY,
      async (
        event,
        captureId: string,
        action: 'approve' | 'discard',
      ): Promise<IpcResult<{ status: string; chainOfCustodyId?: string }>> => {
        validateSender(event);

        try {
          // Obtém token de autenticação para autorizar a requisição
          const token = await authManager.getToken();
          if (!token) {
            return {
              success: false,
              error: { code: 'AUTH_REQUIRED', message: 'Token de autenticação não disponível' },
            };
          }

          const apiBaseUrl = process.env.LEXATO_API_URL ?? 'https://your-api-gateway.example.com';

          // POST para o endpoint de certificação com timeout de 15s
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 15_000);

          const response = await fetch(`${apiBaseUrl}/v1/evidence/certify`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${token.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ evidenceId: captureId, action }),
            signal: controller.signal,
          });

          clearTimeout(timer);

          // Mapeia respostas HTTP para IpcResult tipado (Requisito 10.4)
          if (response.status === 402) {
            logger.warn(`Créditos insuficientes para certificação da captura ${captureId}`);
            return {
              success: false,
              error: { code: 'INSUFFICIENT_CREDITS', message: 'Saldo de créditos insuficiente para certificação' },
            };
          }

          if (response.status === 409) {
            logger.warn(`Evidência ${captureId} já foi processada anteriormente`);
            return {
              success: false,
              error: { code: 'ALREADY_PROCESSED', message: 'Esta evidência já foi processada' },
            };
          }

          if (response.status === 503) {
            logger.warn(`Serviço de certificação temporariamente indisponível para ${captureId}`);
            return {
              success: false,
              error: { code: 'SERVICE_UNAVAILABLE', message: 'Serviço de certificação temporariamente indisponível' },
            };
          }

          if (!response.ok) {
            const errorText = await response.text().catch(() => '');
            logger.error(`Falha na certificação — HTTP ${response.status}: ${errorText}`);
            return {
              success: false,
              error: { code: 'CERTIFICATION_FAILED', message: `Erro HTTP ${response.status}` },
            };
          }

          // Certificação aceita — extrai dados da resposta
          const responseData = await response.json() as { status: string; chainOfCustodyId?: string };
          logger.debug(`Certificação aceita para captura ${captureId} — status=${responseData.status}`);

          return {
            success: true,
            data: {
              status: responseData.status,
              chainOfCustodyId: responseData.chainOfCustodyId,
            },
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logger.error(`Erro na certificação da captura ${captureId}: ${message}`);
          return {
            success: false,
            error: { code: 'CERTIFICATION_FAILED', message },
          };
        }
      },
    ),
  );

  // ─── Captura ──────────────────────────────────────────────
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.CAPTURE_START_PISA,
    async (event, _config: CaptureConfig): Promise<PISAResult> => {
      validateSender(event);
      const t0 = Date.now();
      logger.debug('===== CAPTURE_START_PISA chamado =====');
      logger.debug('Config:', JSON.stringify(_config));

      const parentWindow = BrowserWindow.fromWebContents(event.sender);

      try {
        // Pré-resolve IP público em paralelo com as verificações PISA.
        // O resultado fica cacheado para inclusão nos metadados forenses.
        import('./ip-resolver').then(({ resolveIP }) => resolveIP()).catch(() => {});

        // DC-16: Pré-verificação de permissões críticas (timeout 3s por verificação)
        // Falha rápido se permissões bloqueantes estiverem ausentes
        const criticalCheck = await new PermissionsChecker().checkCritical();
        if (!criticalCheck.allGranted) {
          logger.warn(`[PISA] Permissões críticas ausentes: ${criticalCheck.missing.join(', ')}`);
          return {
            status: 'PISA_FALHA',
            errorCode: 'PISA_ERR_PERMISSIONS',
            errorMessage: `Permissões críticas ausentes: ${criticalCheck.missing.join(', ')}`,
            initHash: '',
            metadata: { os: '', osVersion: '', arch: '', screenResolution: '', timezone: '', locale: '', lexatoVersion: '', electronVersion: '', chromiumVersion: '', nodeVersion: '', v8Version: '', timestampUTC: '' },
            ntpOffset: 0,
            stepHashes: {},
          };
        }
        logger.debug(`[PISA] Permissões críticas verificadas OK (+${Date.now() - t0}ms)`);

        // Inicializa HashWorker reutilizável
        if (!hashWorker) hashWorker = new HashWorker();

        // Cria adaptadores para as interfaces do PISAEngine
        const processScanner = new ProcessScanner();
        const ntpClient = NTPClient.getInstance();
        const permissionsChecker = new PermissionsChecker();

        // ForensicLogger adapter para interface IForensicLogger do PISAEngine
        const pisaForensicLogger = new ForensicLogger();
        pisaForensicLogger.startSession(`pisa-${Date.now()}`);
        pisaForensicLogger.logSessionStart();
        const forensicLoggerAdapter = {
          logEvent: (type: 'pisa_step', data: import('../shared/types').PISAStepLog) =>
            pisaForensicLogger.logEvent(type, data),
        };

        // NetworkClient inline — verifica conectividade e obtém hashes de referência
        const apiBaseUrl = process.env.LEXATO_API_URL ?? 'https://your-api-gateway.example.com';
        const networkClient = {
          checkEndpoint: async (url: string): Promise<boolean> => {
            try {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 10_000);
              // Qualquer resposta HTTP indica conectividade — se o fetch não lançou
              // exceção, o servidor respondeu (mesmo 403/405/307 são respostas válidas).
              // Falhas de rede (DNS, timeout, connection refused) lançam exceção.
              await fetch(url, { method: 'HEAD', signal: controller.signal });
              clearTimeout(timer);
              return true;
            } catch {
              return false;
            }
          },
          fetchReferenceHash: async (): Promise<{ executableHash: string; chromiumHash: string }> => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15_000);
            try {
              const token = await AuthManager.getInstance().getToken();
              // Envia plataforma e versão para que a Lambda retorne o hash correto
              // e evite cache stale no Redis após atualizações
              const platform = process.platform === 'darwin'
                ? (process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64')
                : process.platform === 'win32' ? 'win' : 'linux';
              const appVersion = app.getVersion();
              const res = await fetch(`${apiBaseUrl}/v1/desktop/reference-hashes?platform=${platform}&version=${appVersion}`, {
                headers: {
                  'Authorization': `Bearer ${token?.accessToken ?? ''}`,
                  'Content-Type': 'application/json',
                },
                signal: controller.signal,
              });
              clearTimeout(timer);
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const json = (await res.json()) as Record<string, unknown>;
              // O middleware wrapa a resposta em { success, data }
              const payload = (json.data ?? json) as { executableHash: string; chromiumHash: string };
              return payload;
            } catch (err) {
              clearTimeout(timer);
              throw err;
            }
          },
        };

        // SystemInfo inline — informações do ambiente de execução
        const systemInfo = {
          getExecutablePath: () => process.execPath,
          getChromiumPath: () => {
            // Chromium está embutido no Electron — usa o mesmo executável
            const electronDir = require('path').dirname(process.execPath);
            if (process.platform === 'darwin') {
              return require('path').join(electronDir, '..', 'Frameworks', 'Electron Framework.framework', 'Electron Framework');
            }
            return process.execPath;
          },
          getScreenResolution: () => {
            if (parentWindow) {
              const bounds = parentWindow.getBounds();
              return `${bounds.width}x${bounds.height}`;
            }
            return 'unknown';
          },
          getAppVersion: () => {
            try {
              if (app.isPackaged) return app.getVersion();
              const pkgPath = path.join(app.getAppPath(), 'package.json');
              const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
              return pkg.version ?? app.getVersion();
            } catch { return app.getVersion(); }
          },
          getElectronVersion: () => process.versions.electron ?? '',
          getChromiumVersion: () => process.versions.chrome ?? '',
        };

        // Instancia e executa PISAEngine formal com 8 etapas
        const pisaEngine = new PISAEngine({
          processScanner,
          ntpClient,
          forensicLogger: forensicLoggerAdapter,
          hashWorker,
          networkClient,
          permissionsChecker: {
            checkPermissions: async () => {
              const result = await permissionsChecker.checkPermissions();
              return {
                granted: result.allRequiredGranted,
                missing: result.requiredPending.map(p => p.id),
              };
            },
          },
          systemInfo,
          isPackaged: app.isPackaged,
        });

        logger.debug(`[PISA] Executando PISAEngine formal com 8 etapas... (+${Date.now() - t0}ms)`);
        const result = await pisaEngine.execute();

        if (result.status !== 'PISA_OK') {
          logger.error(`[PISA] FALHA: ${result.errorCode} — ${result.errorMessage}`);
          return result;
        }

        logger.debug(`[PISA] PISAEngine concluído com sucesso em ${Date.now() - t0}ms`);

        // Armazena initHash do PISA para propagação aos metadados da Merkle Tree (A-02)
        activePisaInitHash = result.initHash ?? '';
        activePisaResult = result;
        // Instancia e ativa LockdownManager com 13 proteções
        const lockdownManager = new LockdownManager({
          processScanner,
          forensicLogger: {
            logEvent: (type: 'lockdown_event', data: import('../shared/types').LockdownEventLog) =>
              pisaForensicLogger.logEvent(type, data),
          },
          hashWorker,
          ntpClient,
          networkClient,
          systemInfo: {
            getExecutablePath: systemInfo.getExecutablePath,
            getChromiumPath: systemInfo.getChromiumPath,
          },
          globalShortcut,
          clipboard,
        });

        await lockdownManager.activate();
        activeLockdownManager = lockdownManager;
        logger.debug('[PISA] LockdownManager ativado com 13 proteções');

        // Notifica renderer sobre lockdown ativo
        if (parentWindow && !parentWindow.isDestroyed()) {
          parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.LOCKDOWN_STATUS, true);
        }

        logger.debug(`[PISA] ===== PISA CONCLUÍDO COM SUCESSO em ${Date.now() - t0}ms =====`);

        return result;
      } catch (err) {
        logger.error(`[PISA] ERRO FATAL em ${Date.now() - t0}ms:`, err);
        return {
          status: 'PISA_FALHA',
          errorCode: 'PISA_ERR_UNEXPECTED',
          errorMessage: `Erro inesperado no PISA: ${err instanceof Error ? err.message : String(err)}`,
          initHash: '',
          metadata: { os: '', osVersion: '', arch: '', screenResolution: '', timezone: '', locale: '', lexatoVersion: '', electronVersion: '', chromiumVersion: '', nodeVersion: '', v8Version: '', timestampUTC: '' },
          ntpOffset: 0,
          stepHashes: {},
        };
      }
    },
  );

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_SCREENSHOT, async (event): Promise<CaptureResult> => {
    validateSender(event);
    const t0 = Date.now();
    logger.debug('===== CAPTURE_SCREENSHOT (fullpage forense) chamado =====');

    // Verificação pré-captura: garante token válido antes de iniciar
    const validToken = await authManager.ensureValidToken();
    if (!validToken) {
      logger.error('CAPTURE_SCREENSHOT: sessão expirada — redirecionando para login');
      const parentWin = BrowserWindow.fromWebContents(event.sender);
      if (parentWin && !parentWin.isDestroyed()) {
        parentWin.webContents.send(IPC_MAIN_TO_RENDERER.AUTH_SESSION_EXPIRED);
      }
      return { captureId: '', merkleRoot: '', success: false, error: { code: 'SESSION_EXPIRED', message: 'Sua sessão expirou. Faça login novamente para continuar.' } } as CaptureResult & IpcResult;
    }

    if (!captureView) {
      logger.error('CAPTURE_SCREENSHOT: nenhum captureView ativo');
      // Retorna erro tipado para o renderer distinguir falha de resultado vazio
      return { captureId: '', merkleRoot: '', success: false, error: { code: 'CAPTURE_FAILED', message: 'Nenhum captureView ativo para captura de screenshot' } } as CaptureResult & IpcResult;
    }

    // Verifica se a página carregou (não está em about:blank ou carregando)
    const currentUrl = captureView.webContents.getURL();
    if (!currentUrl || currentUrl === 'about:blank' || currentUrl === '') {
      logger.error('CAPTURE_SCREENSHOT: página não carregou — URL:', currentUrl);
      return { captureId: '', merkleRoot: '', success: false, error: { code: 'CAPTURE_FAILED', message: 'Página não carregou. Aguarde o carregamento completo antes de capturar.' } } as CaptureResult & IpcResult;
    }

    const parentWindow = BrowserWindow.fromWebContents(event.sender);

    // Chave CSS do bloqueio de mouse — declarada fora do try para cleanup no catch
    let mouseBlockCssKey = '';

    try {
      // Normaliza zoom para 100% antes da captura (integridade forense)
      const previousZoom = captureView.webContents.getZoomFactor();
      if (previousZoom !== 1) {
        captureView.webContents.setZoomFactor(1);
        logger.debug(`CAPTURE_SCREENSHOT: zoom normalizado de ${(previousZoom * 100).toFixed(0)}% para 100%`);
        // Notifica renderer para atualizar indicador de zoom na UI
        if (parentWindow && !parentWindow.isDestroyed()) {
          parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_ZOOM_CHANGED, 1);
        }
      }

      // Bloqueia interacoes de mouse no captureView durante a captura fullpage.
      // Usa insertCSS (API oficial Electron) para injetar regra que desabilita pointer-events
      // no documento inteiro, evitando hovers, tooltips, cliques ou navegacao acidental.
      mouseBlockCssKey = await captureView.webContents.insertCSS(
        'html, html * { pointer-events: none !important; cursor: none !important; }',
      );
      logger.debug('CAPTURE_SCREENSHOT: bloqueio de mouse ativado via insertCSS');

      const { captureFullpageScreenshot } = await import('./screenshot-capture');

      // Inicializa dependências
      if (!hashWorker) hashWorker = new HashWorker();
      const merkleBuilder = new MerkleTreeBuilder();
      const ntpClient = NTPClient.getInstance();
      const forensicLog = new ForensicLogger();
      forensicLog.startSession(`screenshot-${Date.now()}`);

      // Coleta dados de enriquecimento forense antes do session_start (ISO 27037 §7.1)
      const currentUrl = captureView!.webContents.getURL();
      let enrichedContext: import('../shared/types').EnrichedSessionContext | undefined;
      try {
        enrichedContext = await collectEnrichmentData({
          captureId: forensicLog.getSessionId(),
          targetUrl: currentUrl,
          captureType: 'screenshot',
          pisaResult: activePisaResult ?? {
            status: 'PISA_FALHA', initHash: activePisaInitHash, metadata: {} as import('../shared/types').EnvironmentMetadata,
            ntpOffset: 0, stepHashes: {},
          },
        });
      } catch (enrichErr) {
        logger.warn(`CAPTURE_SCREENSHOT: falha na coleta de enriquecimento (não-bloqueante) — ${enrichErr instanceof Error ? enrichErr.message : String(enrichErr)}`);
      }

      // Inclui User-Agent no contexto forense (transparência ISO 27037)
      if (enrichedContext) {
        enrichedContext.userAgent = captureViewUserAgent;
        enrichedContext.userAgentOriginal = captureViewUserAgentOriginal;
      }
      forensicLog.logSessionStart(enrichedContext);

      // Coleta domain_info e dns_resolution em paralelo (não-bloqueante)
      try {
        const hostname = new URL(currentUrl).hostname;
        Promise.allSettled([
          collectDomainInfo(hostname).then((info) => forensicLog.logDomainInfo(info)),
          collectDnsResolution(hostname).then((dns) => forensicLog.logDnsResolution(dns)),
        ]).catch(() => { /* falha silenciosa — enriquecimento não bloqueia captura */ });
      } catch {
        // URL inválida ou erro ao extrair hostname — não bloqueia captura
      }

      // Adapter reutilizável para compatibilizar ForensicLogger (extraído para ipc-utils)
      const forensicLoggerAdapter = createForensicLoggerAdapter(forensicLog);

      // Callback de progresso — envia ao renderer via IPC
      const onProgress = (progress: import('../shared/types').ScreenshotProgress) => {
        if (parentWindow && !parentWindow.isDestroyed()) {
          parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.SCREENSHOT_PROGRESS, progress);
        }
      };

      // Cria interceptor de requisições HTTP para registro forense
      const { CaptureRequestInterceptor } = await import('./capture-request-interceptor');
      const requestInterceptor = new CaptureRequestInterceptor(forensicLog);

      // Obtém userId do AuthManager para cadeia de custódia (A-02)
      const token = await authManager.getToken();
      const currentUserId = token?.userId ?? '';
      if (!currentUserId || !activePisaInitHash) {
        logger.warn(`CAPTURE_SCREENSHOT: metadados incompletos — userId=${currentUserId ? 'ok' : 'vazio'}, pisaInitHash=${activePisaInitHash ? 'ok' : 'vazio'}`);
      }

      const result = await captureFullpageScreenshot(
        captureView.webContents as unknown as import('./screenshot-capture').IScreenshotWebContents,
        {
          hashWorker,
          merkleTreeBuilder: merkleBuilder,
          forensicLogger: forensicLoggerAdapter,
          ntpClient,
          requestInterceptor,
          onProgress,
        },
        {
          sessionId: forensicLog.getSessionId(),
          userId: currentUserId,
          pisaInitHash: activePisaInitHash,
          environment: await collectEnvironmentMetadataWithIP(),
        },
      );

      logger.debug(`CAPTURE_SCREENSHOT: fullpage concluído em ${Date.now() - t0}ms — ${result.segments.length} segmentos, ${result.domModifications.length} elementos ocultados, merkleRoot=${result.merkleRoot}`);

      // Timestamping imediato pós-captura (lógica extraída para ipc-utils)
      const immediateTimestamp = await registerImmediateTimestamp(
        result.merkleRoot,
        result.captureId,
        forensicLog,
      );

      // Registra resultado do timestamping imediato de forma estruturada no forensic log
      if (immediateTimestamp) {
        forensicLog.logEvent('capture_event', {
          event: 'immediate_timestamp_result',
          timestampUTC: ntpClient.getAdjustedTimestamp(),
          provider: immediateTimestamp.provider,
          status: immediateTimestamp.status,
          txHash: immediateTimestamp.txHash,
          serproTimestampToken: immediateTimestamp.serproTimestampToken,
          blockchainNetwork: immediateTimestamp.network,
          strategy: {
            provider: immediateTimestamp.strategy.provider,
            network: immediateTimestamp.strategy.network,
            reason: immediateTimestamp.strategy.reason,
          },
          merkleRoot: result.merkleRoot,
        });
      }

      // Armazena sessão no Map para uso em CAPTURE_APPROVE/CAPTURE_REJECT (Req 1.1)
      const screenshotTlsCollector = new TLSCertificateCollector({
        forensicLogger: forensicLog,
        ntpClient,
      });
      if (captureView && !captureView.webContents.isDestroyed()) {
        screenshotTlsCollector.start(captureView.webContents);
        // Coleta retroativa: o did-navigate já disparou antes do collector existir
        screenshotTlsCollector.collectCurrentUrl();
      }

      activeSessions.set(result.captureId, {
        captureId: result.captureId,
        captureType: 'screenshot',
        capturePath: result.fullpagePath,
        mhtmlPaths: [result.mhtmlPath],
        merkleTree: null, // Merkle Tree completa não disponível — screenshot-capture retorna apenas a raiz
        merkleRoot: result.merkleRoot,
        forensicLogger: forensicLog,
        metadata: {
          captureId: result.captureId,
          sessionId: forensicLog.getSessionId(),
          userId: currentUserId,
          captureType: 'screenshot',
          url: captureView!.webContents.getURL(),
          pageTitle: captureView!.webContents.getTitle(),
          timestamps: {
            startUTC: ntpClient.getAdjustedTimestamp(),
            endUTC: ntpClient.getAdjustedTimestamp(),
          },
          resolution: result.resolution,
          fileFormat: 'png',
          fileSizeBytes: result.fileSizeBytes,
          sha256: result.fullpageHash,
          htmlFiles: [{
            url: captureView!.webContents.getURL(),
            sha256: result.mhtmlHash,
            fileSizeBytes: 0, // Tamanho exato preenchido no CAPTURE_APPROVE
            capturedAt: ntpClient.getAdjustedTimestamp(),
          }],
          pisaInitHash: activePisaInitHash,
          merkleRoot: result.merkleRoot,
        },
        fullpageResult: result,
        createdAt: ntpClient.getAdjustedTimestamp(),
        tlsCertificateCollector: screenshotTlsCollector,
        enrichedContext,
      });
      logger.debug(`CAPTURE_SCREENSHOT: sessão armazenada — captureId=${result.captureId}`);


      // Desativa LockdownManager e Modo Lockdown após captura de screenshot
      if (activeLockdownManager) {
        await activeLockdownManager.deactivate();
        activeLockdownManager = null;
        logger.debug('CAPTURE_SCREENSHOT: LockdownManager desativado');
      }
      // Limpa pisaInitHash da sessão encerrada
      activePisaInitHash = '';
      activePisaResult = null;
      if (parentWindow && !parentWindow.isDestroyed()) {
        parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.LOCKDOWN_STATUS, false);
        logger.debug('CAPTURE_SCREENSHOT: lockdown desativado');
      }

      // Garante que background throttling está reabilitado após captura de screenshot (DC-19)
      const { WindowModeManager: WMMScreenshot } = await import('./window-mode-manager');
      WMMScreenshot.getInstance().setBackgroundThrottling(true);

      // Remove bloqueio de mouse via removeInsertedCSS (API oficial Electron)
      if (captureView && !captureView.webContents.isDestroyed()) {
        captureView.webContents.removeInsertedCSS(mouseBlockCssKey).catch(() => {});
        logger.debug('CAPTURE_SCREENSHOT: bloqueio de mouse removido via removeInsertedCSS');
      }

      return {
        captureId: result.captureId,
        merkleRoot: result.merkleRoot,
      };
    } catch (err) {
      // Remove bloqueio de mouse mesmo em caso de erro (mouseBlockCssKey pode não existir se falhou antes)
      if (typeof mouseBlockCssKey === 'string' && captureView && !captureView.webContents.isDestroyed()) {
        captureView.webContents.removeInsertedCSS(mouseBlockCssKey).catch(() => {});
      }
      logger.error(`CAPTURE_SCREENSHOT erro em ${Date.now() - t0}ms:`, err);
      const message = err instanceof Error ? err.message : String(err);
      // Retorna erro tipado para o renderer distinguir tipo de falha
      return { captureId: '', merkleRoot: '', success: false, error: { code: 'CAPTURE_FAILED', message } } as CaptureResult & IpcResult;
    }
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_START_RECORDING, async (event): Promise<void> => {
    validateSender(event);
    const t0 = Date.now();
    logger.debug('===== CAPTURE_START_RECORDING chamado =====');

    // Verificação pré-captura: garante token válido antes de iniciar gravação
    const validToken = await authManager.ensureValidToken();
    if (!validToken) {
      logger.error('CAPTURE_START_RECORDING: sessão expirada — redirecionando para login');
      const parentWin = BrowserWindow.fromWebContents(event.sender);
      if (parentWin && !parentWin.isDestroyed()) {
        parentWin.webContents.send(IPC_MAIN_TO_RENDERER.AUTH_SESSION_EXPIRED);
      }
      throw new Error('Sua sessão expirou. Faça login novamente para continuar.');
    }

    if (!captureView) {
      logger.error('CAPTURE_START_RECORDING: nenhum captureView ativo');
      throw new Error('Nenhum captureView ativo para iniciar gravação');
    }

    // Verifica se a página carregou (não está em about:blank)
    const currentUrl = captureView.webContents.getURL();
    if (!currentUrl || currentUrl === 'about:blank' || currentUrl === '') {
      logger.error('CAPTURE_START_RECORDING: página não carregou — URL:', currentUrl);
      throw new Error('Página não carregou. Aguarde o carregamento completo antes de gravar.');
    }

    const parentWindow = BrowserWindow.fromWebContents(event.sender);
    if (parentWindow) parentWindowRef = parentWindow;

    try {
      // Normaliza zoom para 100% antes da gravação (integridade forense)
      const previousZoom = captureView.webContents.getZoomFactor();
      if (previousZoom !== 1) {
        captureView.webContents.setZoomFactor(1);
        logger.debug(`CAPTURE_START_RECORDING: zoom normalizado de ${(previousZoom * 100).toFixed(0)}% para 100%`);
        // Notifica renderer para atualizar indicador de zoom na UI
        if (parentWindow && !parentWindow.isDestroyed()) {
          parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_ZOOM_CHANGED, 1);
        }
      }

      // Inicializa dependências da gravação
      if (!hashWorker) hashWorker = new HashWorker();
      const merkleBuilder = new MerkleTreeBuilder();
      const ntpClient = NTPClient.getInstance();
      activeForensicLogger = new ForensicLogger();
      activeForensicLogger.startSession(`session-${Date.now()}`);

      // Coleta dados de enriquecimento forense antes do session_start (ISO 27037 §7.1)
      const recordingUrl = captureView!.webContents.getURL();
      let enrichedContext: import('../shared/types').EnrichedSessionContext | undefined;
      try {
        enrichedContext = await collectEnrichmentData({
          captureId: activeForensicLogger.getSessionId(),
          targetUrl: recordingUrl,
          captureType: 'video',
          pisaResult: activePisaResult ?? {
            status: 'PISA_FALHA', initHash: activePisaInitHash, metadata: {} as import('../shared/types').EnvironmentMetadata,
            ntpOffset: 0, stepHashes: {},
          },
        });
      } catch (enrichErr) {
        logger.warn(`CAPTURE_START_RECORDING: falha na coleta de enriquecimento (não-bloqueante) — ${enrichErr instanceof Error ? enrichErr.message : String(enrichErr)}`);
      }

      // Inclui User-Agent no contexto forense (transparência ISO 27037)
      if (enrichedContext) {
        enrichedContext.userAgent = captureViewUserAgent;
        enrichedContext.userAgentOriginal = captureViewUserAgentOriginal;
      }
      // Armazena na variável de módulo para propagação ao CaptureSessionState no STOP_RECORDING
      activeEnrichedContext = enrichedContext ?? null;
      activeForensicLogger.logSessionStart(enrichedContext);

      // Coleta domain_info e dns_resolution em paralelo (não-bloqueante)
      try {
        const hostname = new URL(recordingUrl).hostname;
        const currentLogger = activeForensicLogger;
        Promise.allSettled([
          collectDomainInfo(hostname).then((info) => currentLogger.logDomainInfo(info)),
          collectDnsResolution(hostname).then((dns) => currentLogger.logDnsResolution(dns)),
        ]).catch(() => { /* falha silenciosa — enriquecimento não bloqueia captura */ });
      } catch {
        // URL inválida ou erro ao extrair hostname — não bloqueia captura
      }

      // Adapter reutilizável para compatibilizar ForensicLogger (extraído para ipc-utils)
      const forensicLoggerAdapter = createForensicLoggerAdapter(activeForensicLogger!);


      // Cria instância do VideoCapture com callbacks para o renderer
      activeVideoCapture = new VideoCapture(
        {
          hashWorker,
          merkleTreeBuilder: merkleBuilder,
          forensicLogger: forensicLoggerAdapter,
          ntpClient,
        },
        {
          onDuration: (seconds: number) => {
            // Envia duração ao renderer a cada segundo
            if (parentWindowRef && !parentWindowRef.isDestroyed()) {
              parentWindowRef.webContents.send(IPC_MAIN_TO_RENDERER.RECORDING_DURATION, seconds);
            }
          },
          onMemoryWarning: () => {
            logger.warn('RECORDING: alerta de memória — uso elevado');
            if (parentWindowRef && !parentWindowRef.isDestroyed()) {
              parentWindowRef.webContents.send(IPC_MAIN_TO_RENDERER.RECORDING_MEMORY_WARNING);
            }
          },
          onAutoStop: () => {
            logger.info('RECORDING: auto-stop atingido (30 min)');
            // Envia sinal dedicado de auto-stop ao renderer (Correção #3)
            if (parentWindowRef && !parentWindowRef.isDestroyed()) {
              parentWindowRef.webContents.send(IPC_MAIN_TO_RENDERER.RECORDING_AUTO_STOP);
            }
          },
        },
      );

      // Obtém resolução da tela para metadados forenses
      const bounds = parentWindowRef?.getContentBounds();
      const screenRes = bounds
        ? { width: bounds.width, height: bounds.height - TOOLBAR_HEIGHT }
        : undefined;

      // Inicia gravação — cria arquivo .webm e começa a aceitar chunks
      await activeVideoCapture.startRecording(captureView.webContents, screenRes);

      // Inicia coleta de certificados TLS durante a gravação (Req 6.1)
      if (activeForensicLogger && captureView && !captureView.webContents.isDestroyed()) {
        activeTlsCertificateCollector = new TLSCertificateCollector({
          forensicLogger: activeForensicLogger,
          ntpClient,
        });
        activeTlsCertificateCollector.start(captureView.webContents);
      }

      // Desabilita background throttling para evitar perda de frames quando a janela perde foco (DC-19)
      const { WindowModeManager } = await import('./window-mode-manager');
      WindowModeManager.getInstance().setBackgroundThrottling(false);

      logger.debug(`CAPTURE_START_RECORDING: gravação iniciada em ${Date.now() - t0}ms`);
    } catch (err) {
      logger.error('CAPTURE_START_RECORDING erro:', err);
      activeVideoCapture = null;
      activeForensicLogger = null;
      activeTlsCertificateCollector = null;
    }
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_STOP_RECORDING, async (event): Promise<CaptureResult> => {
    validateSender(event);
    logger.debug('===== CAPTURE_STOP_RECORDING chamado =====');

    if (!activeVideoCapture) {
      logger.error('CAPTURE_STOP_RECORDING: nenhuma gravação ativa');
      // Retorna erro tipado para o renderer distinguir falha de resultado vazio
      return { captureId: '', merkleRoot: '', success: false, error: { code: 'CAPTURE_FAILED', message: 'Nenhuma gravação ativa para finalizar' } } as CaptureResult & IpcResult;
    }

    try {
      const ntpClient = NTPClient.getInstance();

      // Obtém userId do AuthManager para cadeia de custódia (A-02)
      const token = await authManager.getToken();
      const currentUserId = token?.userId ?? '';
      if (!currentUserId || !activePisaInitHash) {
        logger.warn(`CAPTURE_STOP_RECORDING: metadados incompletos — userId=${currentUserId ? 'ok' : 'vazio'}, pisaInitHash=${activePisaInitHash ? 'ok' : 'vazio'}`);
      }

      // Metadados da sessão para inclusão na Merkle Tree (extraído para ipc-utils)
      const sessionMetadata = {
        sessionId: activeForensicLogger?.getSessionId() ?? '',
        userId: currentUserId,
        pisaInitHash: activePisaInitHash,
        environment: await collectEnvironmentMetadataWithIP(),
      };

      const result = await activeVideoCapture.stopRecording(sessionMetadata);

      logger.debug(`CAPTURE_STOP_RECORDING: captureId=${result.captureId}, merkleRoot=${result.merkleRoot}, duração=${result.durationSeconds}s, tamanho=${result.fileSizeBytes} bytes`);

      // Timestamping imediato pós-captura (lógica extraída para ipc-utils)
      const immediateTimestamp = await registerImmediateTimestamp(
        result.merkleRoot,
        result.captureId,
        activeForensicLogger,
      );

      // Registra resultado do timestamping imediato de forma estruturada no forensic log
      if (immediateTimestamp && activeForensicLogger) {
        activeForensicLogger.logEvent('capture_event', {
          event: 'immediate_timestamp_result',
          timestampUTC: ntpClient.getAdjustedTimestamp(),
          provider: immediateTimestamp.provider,
          status: immediateTimestamp.status,
          txHash: immediateTimestamp.txHash,
          serproTimestampToken: immediateTimestamp.serproTimestampToken,
          blockchainNetwork: immediateTimestamp.network,
          strategy: {
            provider: immediateTimestamp.strategy.provider,
            network: immediateTimestamp.strategy.network,
            reason: immediateTimestamp.strategy.reason,
          },
          merkleRoot: result.merkleRoot,
        });
      }

      // Armazena sessão no Map para uso em CAPTURE_APPROVE/CAPTURE_REJECT (Req 1.1)
      if (activeForensicLogger) {
        activeSessions.set(result.captureId, {
          captureId: result.captureId,
          captureType: 'video',
          capturePath: result.videoPath,
          mhtmlPaths: result.htmlFiles.map((_h, i) => {
            const capturesDir = path.join(os.tmpdir(), 'lexato-captures');
            return path.join(capturesDir, `${result.captureId}-page-${i}.mhtml`);
          }),
          merkleTree: result.merkleTree,
          merkleRoot: result.merkleRoot,
          forensicLogger: activeForensicLogger,
          metadata: {
            captureId: result.captureId,
            sessionId: activeForensicLogger.getSessionId(),
            userId: currentUserId,
            captureType: 'video',
            // A captureView pode já ter sido destruída neste ponto,
            // então usamos a primeira URL do htmlFiles como fallback
            url: captureView?.webContents.getURL()
              || result.htmlFiles?.[0]?.url
              || '',
            pageTitle: captureView?.webContents.getTitle()
              || '',
            timestamps: {
              startUTC: ntpClient.getAdjustedTimestamp(),
              endUTC: ntpClient.getAdjustedTimestamp(),
            },
            resolution: result.resolution,
            fileFormat: 'webm',
            fileSizeBytes: result.fileSizeBytes,
            sha256: result.videoHash,
            htmlFiles: result.htmlFiles,
            pisaInitHash: activePisaInitHash,
            merkleRoot: result.merkleRoot,
            videoDurationSeconds: result.durationSeconds,
            videoBitrate: result.videoBitrate,
            videoCodec: result.videoCodec,
            audioCodec: result.audioCodec,
          },
          videoResult: result,
          createdAt: ntpClient.getAdjustedTimestamp(),
          tlsCertificateCollector: activeTlsCertificateCollector ?? undefined,
          enrichedContext: activeEnrichedContext ?? undefined,
        });
        logger.debug(`CAPTURE_STOP_RECORDING: sessão armazenada — captureId=${result.captureId}`);
        activeTlsCertificateCollector = null;
        activeEnrichedContext = null;
      }


      // Desativa LockdownManager e Modo Lockdown após finalizar a captura
      if (activeLockdownManager) {
        await activeLockdownManager.deactivate();
        activeLockdownManager = null;
        logger.debug('CAPTURE_STOP_RECORDING: LockdownManager desativado');
      }
      if (parentWindowRef && !parentWindowRef.isDestroyed()) {
        parentWindowRef.webContents.send(IPC_MAIN_TO_RENDERER.LOCKDOWN_STATUS, false);
        logger.debug('CAPTURE_STOP_RECORDING: lockdown desativado');
      }

      // Reabilita background throttling após finalizar gravação (DC-19)
      const { WindowModeManager: WMM } = await import('./window-mode-manager');
      WMM.getInstance().setBackgroundThrottling(true);

      // Monta histórico de navegação a partir dos htmlFiles capturados
      // pageTitle é extraído do forensicLog (tipo 'navigation') quando disponível
      const navLogs = activeForensicLogger?.getEntries()
        .filter((e): e is Extract<typeof e, { type: 'navigation' }> => e.type === 'navigation')
        .map((e) => e.data) ?? [];

      const navigationHistory = result.htmlFiles.map((h, i) => {
        const navLog = navLogs.find((n) => n.destinationUrl === h.url);

        // Lê thumbnail como base64 se disponível
        let thumbnail: string | undefined;
        if (h.thumbnailPath && fs.existsSync(h.thumbnailPath)) {
          try {
            const buf = fs.readFileSync(h.thumbnailPath);
            thumbnail = `data:image/png;base64,${buf.toString('base64')}`;
          } catch {
            // Falha na leitura do thumbnail não é crítica
          }
        }

        return {
          url: h.url,
          pageTitle: navLog?.pageTitle,
          capturedAt: h.capturedAt,
          index: i,
          thumbnail,
        };
      });

      // Limpa referências da sessão
      activeVideoCapture = null;
      activeForensicLogger = null;
      activePisaInitHash = '';
      activePisaResult = null;

      return {
        captureId: result.captureId,
        merkleRoot: result.merkleRoot,
        videoDurationSeconds: result.durationSeconds,
        navigationHistory,
      };
    } catch (err) {
      logger.error('CAPTURE_STOP_RECORDING erro:', err);
      activeVideoCapture = null;
      activeForensicLogger = null;
      activePisaInitHash = '';
      activePisaResult = null;
      const message = err instanceof Error ? err.message : String(err);
      // Retorna erro tipado para o renderer distinguir tipo de falha
      return { captureId: '', merkleRoot: '', success: false, error: { code: 'CAPTURE_FAILED', message } } as CaptureResult & IpcResult;
    }
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_PAUSE_RECORDING, async (): Promise<void> => {
    logger.debug('CAPTURE_PAUSE_RECORDING chamado');
    if (!activeVideoCapture) {
      logger.warn('CAPTURE_PAUSE_RECORDING: nenhuma gravação ativa');
      return;
    }
    activeVideoCapture.pauseRecording();
    logger.debug('CAPTURE_PAUSE_RECORDING: gravação pausada');
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_RESUME_RECORDING, async (): Promise<void> => {
    logger.debug('CAPTURE_RESUME_RECORDING chamado');
    if (!activeVideoCapture) {
      logger.warn('CAPTURE_RESUME_RECORDING: nenhuma gravação ativa');
      return;
    }
    activeVideoCapture.resumeRecording();
    logger.debug('CAPTURE_RESUME_RECORDING: gravação retomada');
  });

  // ─── Recepção de chunks de vídeo do renderer ──────────────
  // O renderer captura a tela via getDisplayMedia + MediaRecorder
  // e envia chunks WebM via IPC. O main process escreve no disco.
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.RECORDING_SEND_CHUNK,
    async (event, chunkData: ArrayBuffer): Promise<void> => {
      validateSender(event);
      if (!activeVideoCapture) {
        logger.warn('RECORDING_SEND_CHUNK: nenhuma gravação ativa — chunk descartado');
        return;
      }
      if (!chunkData || chunkData.byteLength === 0) return;

      const buffer = Buffer.from(chunkData);
      activeVideoCapture.writeChunk(buffer);
    },
  );

  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.CAPTURE_APPROVE,
    async (event, captureId: string, framePayload?: FrameSelectionPayload): Promise<IpcResult<CapturePackage>> => {
      validateSender(event);
      const t0 = Date.now();
      logger.debug(`CAPTURE_APPROVE: captureId=${captureId}, frames=${framePayload?.selectedTimestamps?.length ?? 0}`);

      try {
        // 1. Localizar sessão ativa por captureId (Req 1.1)
        const session = activeSessions.get(captureId);
        if (!session) {
          logger.warn(`CAPTURE_APPROVE: sessão não encontrada — captureId=${captureId}`);
          return {
            success: false,
            error: { code: 'CAPTURE_PACKAGE_FAILED', message: `Sessão de captura não encontrada: ${captureId}` },
          };
        }

        // 2. Validar existência de artefatos (Req 1.8)
        const missingArtifacts: string[] = [];

        if (!fs.existsSync(session.capturePath)) {
          missingArtifacts.push(`artefato principal: ${session.capturePath}`);
        }

        for (const mhtmlPath of session.mhtmlPaths) {
          if (!fs.existsSync(mhtmlPath)) {
            missingArtifacts.push(`HTML preservado: ${mhtmlPath}`);
          }
        }

        if (!session.merkleRoot) {
          missingArtifacts.push('merkleRoot ausente');
        }

        if (session.forensicLogger.getEntryCount() === 0) {
          missingArtifacts.push('log forense sem entradas');
        }

        if (missingArtifacts.length > 0) {
          logger.warn(`CAPTURE_APPROVE: artefatos ausentes — ${missingArtifacts.join(', ')}`);
          return {
            success: false,
            error: {
              code: 'CAPTURE_PACKAGE_FAILED',
              message: `Artefatos ausentes: ${missingArtifacts.join('; ')}`,
            },
          };
        }

        // 2.5. Verificar integridade do vídeo antes de empacotar (Req 2.6, 3.5)
        // Apenas para capturas de vídeo — screenshots não possuem videoResult
        if (session.captureType === 'video' && session.videoResult?.integrityVerified === false) {
          logger.warn(`CAPTURE_APPROVE: vídeo com falha de integridade — captureId=${captureId}, upload bloqueado`);

          // Registrar evento de bloqueio no log forense (cadeia de custódia)
          session.forensicLogger.logEvent('capture_event', {
            event: 'video_integrity_blocked',
            timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
            details: JSON.stringify({
              captureId,
              reason: 'integrityVerified === false',
              action: 'upload bloqueado',
            }),
          } as import('../shared/types').CaptureEventLog);

          return {
            success: false,
            error: {
              code: 'VIDEO_INTEGRITY_FAILED',
              message: 'Vídeo com falha de integridade — upload bloqueado',
            },
          };
        }

        // 2.7. Verificar integridade do timestampsHash do framePayload (Req 2.9, 3.10)
        // Apenas para capturas de vídeo com framePayload presente — garante que os timestamps
        // não foram adulterados entre a seleção no renderer e a aprovação no main process
        if (session.captureType === 'video' && framePayload) {
          if (!hashWorker) hashWorker = new HashWorker();
          const recalculatedHash = await hashWorker.hashString(JSON.stringify(framePayload.selectedTimestamps));

          if (recalculatedHash !== framePayload.timestampsHash) {
            logger.warn(`CAPTURE_APPROVE: integridade do timestampsHash falhou — captureId=${captureId}, esperado=${framePayload.timestampsHash}, recalculado=${recalculatedHash}`);

            // Registrar evento de falha de integridade no log forense (cadeia de custódia)
            session.forensicLogger.logEvent('capture_event', {
              event: 'frame_integrity_failed',
              timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
              details: JSON.stringify({
                captureId,
                expectedHash: framePayload.timestampsHash,
                recalculatedHash,
                timestampCount: framePayload.selectedTimestamps.length,
              }),
            } as import('../shared/types').CaptureEventLog);

            return {
              success: false,
              error: {
                code: 'FRAME_INTEGRITY_FAILED',
                message: 'Hash dos timestamps selecionados diverge do hash recalculado — possível adulteração',
              },
            };
          }

          // Hash confere — registrar verificação bem-sucedida no log forense
          session.forensicLogger.logEvent('capture_event', {
            event: 'frame_selection_integrity_verified',
            timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
            details: JSON.stringify({
              captureId,
              timestampsHash: framePayload.timestampsHash,
              timestampCount: framePayload.selectedTimestamps.length,
              extractionMode: framePayload.extractionMode,
            }),
          } as import('../shared/types').CaptureEventLog);

          logger.debug(`CAPTURE_APPROVE: integridade do timestampsHash verificada — captureId=${captureId}, hash=${framePayload.timestampsHash.substring(0, 16)}...`);
        }

        // 3. Registrar evento 'approved' no ForensicLogger da sessão
        session.forensicLogger.logEvent('capture_event', {
          event: 'approved',
          timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
          details: JSON.stringify({
            captureId,
            captureType: session.captureType,
            framePayload: framePayload ? {
              extractionMode: framePayload.extractionMode,
              timestampCount: framePayload.selectedTimestamps.length,
            } : undefined,
          }),
        } as import('../shared/types').CaptureEventLog);

        // 3.5. Registrar session_end enriquecido antes de finalizar (ISO 27037 §7.1.3)
        const ntpClientApprove = NTPClient.getInstance();
        try {
          const sessionEndContext: import('../shared/types').EnrichedSessionEndContext = {
            summary: {
              totalArtifacts: session.mhtmlPaths.length + 1, // artefato principal + MHTMLs
              totalBytes: session.metadata.fileSizeBytes ?? 0,
              captureHashes: {
                [session.captureType]: session.metadata.sha256 ?? '',
              },
              sessionDurationMs: Date.now() - new Date(session.createdAt).getTime(),
              totalHttpRequests: 0, // calculado pelo logSessionEnd internamente
              totalDomModifications: 0, // calculado pelo logSessionEnd internamente
              totalLogEntries: 0, // calculado pelo logSessionEnd internamente
            },
            merkleRoot: session.merkleRoot,
            chainIntegrity: {
              totalEntries: session.forensicLogger.getEntryCount(),
              firstHash: '', // calculado pelo logSessionEnd internamente
              lastHash: session.forensicLogger.getLastEntryHash(),
              verified: true, // verificado pelo logSessionEnd internamente
            },
            timestamps: {
              sessionStartUTC: session.createdAt,
              sessionEndUTC: ntpClientApprove.getAdjustedTimestamp(),
              ntpSyncCount: 1,
              lastNtpOffsetMs: ntpClientApprove.getOffset(),
            },
          };
          session.forensicLogger.logSessionEnd(sessionEndContext);
        } catch (endErr) {
          logger.warn(`CAPTURE_APPROVE: falha ao registrar session_end enriquecido (não-bloqueante) — ${endErr instanceof Error ? endErr.message : String(endErr)}`);
          // Fallback: registra session_end sem enriquecimento
          session.forensicLogger.logSessionEnd();
        }

        // 4. Obter log forense e calcular hash
        const forensicEntries = session.forensicLogger.getEntries();
        const forensicLogHash = await session.forensicLogger.getLogHash();

        // 4.5. Finalizar coleta de certificados TLS (Req 4.1, 4.2)
        let tlsCertificatesFile: string | undefined;
        let tlsCertificatesHash: string | undefined;
        if (session.tlsCertificateCollector) {
          try {
            const captureDir = path.dirname(session.capturePath);
            const tlsResult = await session.tlsCertificateCollector.finalize(captureDir, captureId);
            tlsCertificatesFile = tlsResult.filePath;
            tlsCertificatesHash = tlsResult.sha256;
            logger.debug(`CAPTURE_APPROVE: TLS certificates finalizados — ${tlsResult.certificateCount} certificados, hash=${tlsResult.sha256.substring(0, 16)}...`);
          } catch (tlsErr) {
            logger.warn(`CAPTURE_APPROVE: falha ao finalizar certificados TLS — ${tlsErr instanceof Error ? tlsErr.message : String(tlsErr)}`);
          }
        }

        // 5. Construir Merkle Tree se ausente (screenshots armazenam apenas a raiz)
        let merkleTree: MerkleTree;
        if (session.merkleTree) {
          merkleTree = session.merkleTree;
        } else {
          // Reconstrói Merkle Tree a partir dos artefatos disponíveis
          if (!hashWorker) hashWorker = new HashWorker();
          const merkleBuilder = new MerkleTreeBuilder();

          const captureHash = await hashWorker.hashFile(session.capturePath);
          const leaves: import('../shared/types').MerkleLeaf[] = [
            { type: 'capture', hash: captureHash, label: path.basename(session.capturePath) },
          ];

          // Adiciona folhas para cada HTML preservado
          for (const mhtmlPath of session.mhtmlPaths) {
            const htmlHash = await hashWorker.hashFile(mhtmlPath);
            leaves.push({ type: 'html', hash: htmlHash, label: path.basename(mhtmlPath) });
          }

          // Folha de metadados
          const metadataHash = await hashWorker.hashString(JSON.stringify(session.metadata));
          leaves.push({ type: 'metadata', hash: metadataHash, label: 'metadados da sessão' });

          // Folha do log forense
          leaves.push({ type: 'forensic_log', hash: forensicLogHash, label: 'log forense' });

          // Folha de certificados TLS (Req 4.1)
          if (tlsCertificatesHash) {
            leaves.push({ type: 'tls_certificates', hash: tlsCertificatesHash, label: 'certificados TLS' });
          }

          merkleTree = await merkleBuilder.build(leaves);
          logger.debug(`CAPTURE_APPROVE: Merkle Tree reconstruída — root=${merkleTree.root}, folhas=${leaves.length}`);
        }

        // 6. Completar metadados da captura
        const completeMetadata: CaptureMetadata = {
          captureId: session.captureId,
          sessionId: session.forensicLogger.getSessionId(),
          userId: (session.metadata.userId as string) ?? '',
          captureType: session.captureType,
          url: (session.metadata.url as string) ?? '',
          pageTitle: (session.metadata.pageTitle as string) ?? '',
          timestamps: session.metadata.timestamps ?? {
            startUTC: session.createdAt,
            endUTC: NTPClient.getInstance().getAdjustedTimestamp(),
          },
          resolution: session.metadata.resolution ?? { width: 0, height: 0 },
          fileFormat: session.captureType === 'screenshot' ? 'png' : 'webm',
          fileSizeBytes: session.metadata.fileSizeBytes ?? 0,
          sha256: (session.metadata.sha256 as string) ?? '',
          htmlFiles: session.metadata.htmlFiles ?? [],
          environment: session.metadata.environment ?? {
            os: '', osVersion: '', arch: '', screenResolution: '',
            timezone: '', locale: '', lexatoVersion: '', electronVersion: '',
            chromiumVersion: '', nodeVersion: '', v8Version: '', timestampUTC: '',
          },
          pisaInitHash: (session.metadata.pisaInitHash as string) ?? '',
          merkleRoot: merkleTree.root,
          forensicLogHash,
          videoDurationSeconds: session.metadata.videoDurationSeconds,
          videoBitrate: session.metadata.videoBitrate,
          videoCodec: session.metadata.videoCodec,
          audioCodec: session.metadata.audioCodec,
        };

        // 7. Empacotar CapturePackage (Req 1.1, 2.1, 2.4, 2.8)
        // Inclui frameSelection apenas para capturas de vídeo com framePayload presente
        const capturePackage: CapturePackage = {
          captureFile: session.capturePath,
          htmlFiles: session.mhtmlPaths,
          merkleTree,
          forensicLog: forensicEntries as unknown as import('../shared/types').ForensicLogEntry[],
          metadata: completeMetadata,
          tlsCertificatesFile,
          tlsCertificatesHash,
          ...(session.captureType === 'video' && framePayload ? { frameSelection: framePayload } : {}),
          ...(session.enrichedContext ? { enrichedContext: session.enrichedContext } : {}),
        };

        logger.debug(`CAPTURE_APPROVE: pacote montado em ${Date.now() - t0}ms — tipo=${session.captureType}, artefatos=${session.mhtmlPaths.length + 1}, merkleRoot=${merkleTree.root.substring(0, 16)}...`);

        return { success: true, data: capturePackage };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`CAPTURE_APPROVE: erro ao empacotar — ${message}`);
        return {
          success: false,
          error: { code: 'CAPTURE_PACKAGE_FAILED', message },
        };
      }
    },
  );

  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.CAPTURE_REJECT,
    async (event, captureId: string, reason: string, comment?: string): Promise<IpcResult> => {
      validateSender(event);
      logger.debug(`CAPTURE_REJECT: captureId=${captureId}, reason=${reason ?? 'não informado'}, comment=${comment ? 'sim' : 'não'}`);

      try {
        // 1. Localizar sessão ativa por captureId (Req 1.2)
        const session = activeSessions.get(captureId);
        if (!session) {
          logger.warn(`CAPTURE_REJECT: sessão não encontrada — captureId=${captureId}`);
          return {
            success: false,
            error: { code: 'SESSION_NOT_FOUND', message: `Sessão de captura não encontrada: ${captureId}` },
          };
        }

        // 2. Registrar evento 'rejected' no ForensicLogger com motivo e comentário
        session.forensicLogger.logEvent('capture_event', {
          event: 'rejected',
          timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
          details: JSON.stringify({ captureId, reason, comment: comment ?? null }),
        } as import('../shared/types').CaptureEventLog);

        // 2.5. Descartar dados do coletor de certificados TLS sem gerar relatório (Req 6.3)
        session.tlsCertificateCollector?.discard();

        // 3. Desativar LockdownManager se ativo
        if (activeLockdownManager) {
          await activeLockdownManager.deactivate();
          activeLockdownManager = null;
          logger.debug('CAPTURE_REJECT: LockdownManager desativado');
        }

        // 4. Remover arquivos temporários do CAPTURES_DIR associados ao captureId
        const capturesDir = path.join(os.tmpdir(), 'lexato-captures');
        try {
          if (fs.existsSync(capturesDir)) {
            const files = fs.readdirSync(capturesDir);
            for (const file of files) {
              if (file.startsWith(captureId)) {
                const filePath = path.join(capturesDir, file);
                fs.unlinkSync(filePath);
                logger.debug(`CAPTURE_REJECT: arquivo removido — ${file}`);
              }
            }
          }
        } catch (cleanupErr) {
          // Falha na limpeza não impede a rejeição — registra e prossegue
          logger.warn(`CAPTURE_REJECT: falha ao limpar arquivos temporários — ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`);
        }

        // 5. Limpar sessão do Map activeSessions
        activeSessions.delete(captureId);
        logger.debug(`CAPTURE_REJECT: sessão removida — captureId=${captureId}`);

        // 6. Retornar IpcResult com success: true
        return { success: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`CAPTURE_REJECT: erro ao rejeitar captura — ${message}`);
        return {
          success: false,
          error: { code: 'REJECT_FAILED', message },
        };
      }
    },
  );

  // ─── Upload ───────────────────────────────────────────────
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.UPLOAD_START,
    async (event, capturePackage: CapturePackage): Promise<IpcResult> => {
      validateSender(event);
      logger.debug(`UPLOAD_START: captureId=${capturePackage?.metadata?.captureId ?? 'desconhecido'}`);

      try {
        // 1. Obter token de autenticação (Req 1.3)
        const token = await AuthManager.getInstance().getToken();
        if (!token) {
          logger.warn('UPLOAD_START: token de autenticação ausente');
          return {
            success: false,
            error: { code: 'AUTH_REQUIRED', message: 'Token de autenticação não encontrado. Faça login novamente.' },
          };
        }

        // 2. Obter referência à janela pai para emissão de progresso via IPC
        const parentWindow = BrowserWindow.fromWebContents(event.sender);

        // 3. Instanciar UploadManager com dependências injetadas (Req 1.3, 1.4)
        const forensicLog = new ForensicLogger();
        forensicLog.startSession(`upload-${capturePackage.metadata.captureId}`);

        const uploadManager = new UploadManager({
          forensicLogger: {
            logEvent: (type: string, data: Record<string, unknown>) =>
              forensicLog.logEvent(
                type as Parameters<ForensicLogger['logEvent']>[0],
                data as unknown as Parameters<ForensicLogger['logEvent']>[1],
              ),
          },
          ntpClient: NTPClient.getInstance(),
          progressEmitter: {
            emitProgress: (progress) => {
              if (parentWindow && !parentWindow.isDestroyed()) {
                parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_PROGRESS, progress);
              }
            },
          },
          config: {
            apiBaseUrl: process.env.LEXATO_API_URL ?? 'https://your-api-gateway.example.com',
            authToken: token.accessToken,
          },
        });

        logger.debug('UPLOAD_START: token JWT injetado no UploadManager (valor omitido por segurança)');

        // 4. Armazenar referência para pause/resume (Req 1.5, 1.6)
        activeUploadManager = uploadManager;

        // 5. Recuperar navigationHistory e fullpageResult da sessão ativa (Req 9.2, 1.7)
        const captureId = capturePackage.metadata.captureId;
        const session = activeSessions.get(captureId);

        let navigationHistory: NavigationEntry[] | undefined;
        let fullpageResult: FullpageScreenshotResult | undefined;

        if (session) {
          if (session.captureType === 'video') {
            // Vídeo: recupera navigationHistory, fullpageResult permanece undefined (Req 4.4, 4.5)
            navigationHistory = session.videoResult?.navigationHistory;
            fullpageResult = undefined;
          } else {
            // Screenshot: recupera fullpageResult, navigationHistory permanece undefined (Req 4.4, 4.5)
            navigationHistory = undefined;
            fullpageResult = session.fullpageResult;
          }
          logger.debug(`UPLOAD_START: sessão ativa encontrada — captureType=${session.captureType}, hasNavigationHistory=${!!navigationHistory}, hasFullpageResult=${!!fullpageResult}`);
        } else {
          // Sessão não encontrada (cenário de retry após restart ou sessão já consumida) — Req 1.8
          navigationHistory = undefined;
          fullpageResult = undefined;
          logger.warn(`UPLOAD_START: sessão ativa não encontrada — captureId=${captureId}, reason=active_session_not_found. Upload prosseguirá sem navigationHistory e fullpageResult.`);
        }

        // 6. Iniciar upload completo com todos os artefatos (Req 9.1, 9.2)
        const result = await uploadManager.uploadComplete(
          capturePackage,
          navigationHistory,
          fullpageResult,
        );

        // 7. Limpar referência após conclusão
        activeUploadManager = null;

        if (!result.success) {
          logger.warn(`UPLOAD_START: upload falhou — ${result.error}`);
          return {
            success: false,
            error: { code: 'UPLOAD_FAILED', message: result.error ?? 'Falha no upload' },
          };
        }

        logger.debug(`UPLOAD_START: upload concluído com sucesso — captureId=${capturePackage.metadata.captureId}`);
        return { success: true };
      } catch (err) {
        activeUploadManager = null;
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`UPLOAD_START: erro inesperado — ${message}`);
        return {
          success: false,
          error: { code: 'UPLOAD_FAILED', message },
        };
      }
    },
  );

  ipcMain.handle(IPC_RENDERER_TO_MAIN.UPLOAD_PAUSE, async (event): Promise<IpcResult> => {
    validateSender(event);
    if (!activeUploadManager) {
      logger.warn('UPLOAD_PAUSE: nenhum upload ativo');
      return { success: false, error: { code: 'NO_ACTIVE_UPLOAD', message: 'Nenhum upload em andamento para pausar' } };
    }
    activeUploadManager.pause();
    logger.debug('UPLOAD_PAUSE: upload pausado');
    return { success: true };
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.UPLOAD_RESUME, async (event): Promise<IpcResult> => {
    validateSender(event);
    if (!activeUploadManager) {
      logger.warn('UPLOAD_RESUME: nenhum upload ativo');
      return { success: false, error: { code: 'NO_ACTIVE_UPLOAD', message: 'Nenhum upload em andamento para retomar' } };
    }
    activeUploadManager.resume();
    logger.debug('UPLOAD_RESUME: upload retomado');
    return { success: true };
  });

  // ─── WebContentsView (Navegador embutido) ─────────────────
  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_CREATE, async (event): Promise<void> => {
    try {
      validateSender(event);
    } catch (err) {
      const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
      logger.warn(`[SEGURANCA] Sender não autorizado para CAPTURE_VIEW_CREATE — senderId=${event.sender?.id ?? 'desconhecido'}, timestamp=${ntpTimestamp}, motivo=${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    const t0 = Date.now();
    logger.debug('===== CAPTURE_VIEW_CREATE chamado =====');

    const parentWindow = BrowserWindow.fromWebContents(event.sender);
    if (!parentWindow) {
      logger.error('CAPTURE_VIEW_CREATE: janela pai não encontrada');
      return;
    }

    // Destrói view anterior se existir
    if (captureView) {
      logger.debug('CAPTURE_VIEW_CREATE: destruindo view anterior');
      try { parentWindow.contentView.removeChildView(captureView); } catch { /* já removido */ }
      captureView = null;
    }

    // Cria WebContentsView com segurança máxima
    logger.debug('CAPTURE_VIEW_CREATE: criando WebContentsView...');
    captureView = new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        devTools: false,
      },
    });

    // User-Agent realista — remove tokens "Electron" e nome do app para evitar
    // detecção de bot/navegador não suportado por sites como Google e WhatsApp Web.
    // O UA base do Electron contém: "AppName/version Chrome/version Electron/version"
    // Sites como WhatsApp Web verificam o token Chrome/ e rejeitam UAs com tokens
    // desconhecidos (ex: "Lexato Desktop/1.0.4"). Removemos tudo exceto o padrão Chrome.
    // Usa app.getName() para resiliência a mudanças de nome do app.
    const baseUA = captureView.webContents.getUserAgent();
    const appName = app.getName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // Escape regex
    const cleanUA = baseUA
      .replace(/\s*Electron\/[\d.]+\s*/g, ' ')                    // Remove "Electron/40.8.0"
      .replace(new RegExp(`\\s*${appName}/[\\d.]+\\s*`, 'gi'), ' ')  // Remove "Lexato Desktop/1.0.4"
      .replace(/\s+/g, ' ')
      .trim();
    captureView.webContents.setUserAgent(cleanUA);

    // Armazena UAs para registro no forensic-log (transparência ISO 27037)
    captureViewUserAgentOriginal = baseUA;
    captureViewUserAgent = cleanUA;

    parentWindow.contentView.addChildView(captureView);

    // View criada com bounds zerados — fica oculta até CAPTURE_VIEW_SHOW.
    // Isso permite que o overlay de preparação (renderer) fique visível
    // enquanto a página carrega em background. Sem isso, a view nativa
    // cobre o overlay do renderer por estar em camada superior.
    captureView.setBounds({
      x: 0,
      y: TOOLBAR_HEIGHT,
      width: 0,
      height: 0,
    });
    captureViewParentWindow = parentWindow;
    logger.debug(`CAPTURE_VIEW_CREATE: view criada OCULTA em ${Date.now() - t0}ms (aguardando CAPTURE_VIEW_SHOW)`);

    // Flag para controlar visibilidade da view (revelada via CAPTURE_VIEW_SHOW)
    let viewRevealed = false;

    // Atualiza bounds ao redimensionar (somente se view já estiver visível)
    const resizeHandler = () => {
      if (!captureView || !parentWindow || !viewRevealed) return;
      const bounds = parentWindow.getContentBounds();
      captureView.setBounds({
        x: 0,
        y: TOOLBAR_HEIGHT,
        width: bounds.width,
        height: Math.max(0, bounds.height - TOOLBAR_HEIGHT),
      });
    };
    parentWindow.on('resize', resizeHandler);

    // Armazena referência da flag para o handler CAPTURE_VIEW_SHOW
    // O handler SHOW seta viewRevealed = true ao revelar a view
    (captureView as unknown as Record<string, unknown>).__viewRevealedRef = {
      set: () => { viewRevealed = true; },
    };

    // Monitora mudanças de URL e título — notifica o renderer
    captureView.webContents.on('did-navigate', () => {
      if (!captureView) return;
      const url = captureView.webContents.getURL();
      logger.debug(`CaptureView did-navigate (${Date.now() - t0}ms):`, url);
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_URL_CHANGED, url);
    });

    captureView.webContents.on('did-navigate-in-page', () => {
      if (!captureView) return;
      const url = captureView.webContents.getURL();
      logger.debug(`CaptureView did-navigate-in-page (${Date.now() - t0}ms):`, url);
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_URL_CHANGED, url);
    });

    captureView.webContents.on('page-title-updated', (_e, title) => {
      logger.debug(`CaptureView page-title-updated (${Date.now() - t0}ms):`, title);
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_TITLE_CHANGED, title);
    });

    // Bloqueia URLs internas do Chromium — usa isBlockedUrl centralizado
    // para consistência com capture-view-manager (inclui about:, chrome-devtools://)
    captureView.webContents.on('will-navigate', (_e, url) => {
      if (isBlockedUrl(url)) {
        _e.preventDefault();
        logger.warn('CaptureView: navegação bloqueada (will-navigate):', url);
      }
    });

    // Notifica renderer quando a página carregou completamente
    // Também captura HTML da nova página se houver gravação ativa (após carregamento completo)
    captureView.webContents.on('did-finish-load', () => {
      if (!captureView) return;
      const url = captureView.webContents.getURL();
      logger.debug(`CaptureView did-finish-load (${Date.now() - t0}ms):`, url);
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_PAGE_LOADED, url);

      // Progresso de navegação: 90% — página carregou, aguardando sub-recursos
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_NAVIGATION_PROGRESS, 90);

      // Captura HTML da nova página durante gravação de vídeo
      // Executado no did-finish-load (não no did-navigate) para evitar
      // que savePage bloqueie o rendering durante o carregamento da página
      if (activeVideoCapture && (activeVideoCapture.getState() === 'recording' || activeVideoCapture.getState() === 'paused')) {
        // Delay de 500ms para garantir que o rendering se estabilizou
        setTimeout(() => {
          activeVideoCapture?.onPageNavigated().catch((err) => {
            logger.warn('Falha ao capturar HTML na navegação:', err);
          });
        }, 500);
      }
    });

    // Progresso de navegação: did-start-navigation → 10% (apenas frame principal)
    captureView.webContents.on('did-start-navigation', (_e, _url, _isInPlace, isMainFrame) => {
      if (!captureView || !isMainFrame) return;
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_NAVIGATION_PROGRESS, 10);
    });

    // Progresso de navegação: dom-ready → 60%
    captureView.webContents.on('dom-ready', () => {
      if (!captureView) return;
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_NAVIGATION_PROGRESS, 60);
    });

    // Notifica renderer sobre início e fim do carregamento (barra de progresso)
    captureView.webContents.on('did-start-loading', () => {
      if (!captureView) return;
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOADING_STARTED);
    });

    captureView.webContents.on('did-stop-loading', () => {
      if (!captureView) return;
      // Progresso de navegação: 100% — carregamento completo
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_NAVIGATION_PROGRESS, 100);
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOADING_STOPPED);
    });

    // Bloqueia DevTools
    captureView.webContents.on('devtools-opened', () => {
      logger.warn('CaptureView: tentativa de abrir DevTools — bloqueando');
      captureView?.webContents.closeDevTools();
    });

    // Bloqueio seletivo de atalhos perigosos no captureView (ISO 27037)
    // Intercepta Ctrl+F para redirecionar ao find bar do renderer
    captureView.webContents.on('before-input-event', (_e, input) => {
      const isModifier = input.control || input.meta;

      // Ctrl+F → redireciona para o find bar do renderer
      if (isModifier && input.key.toLowerCase() === 'f') {
        _e.preventDefault();
        parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_TOGGLE_FIND);
        return;
      }

      // Bloquear atalhos perigosos com Ctrl/Cmd
      if (isModifier) {
        const k = input.key.toLowerCase();
        if (input.shift && ['i', 'j', 'c'].includes(k)) { _e.preventDefault(); return; }
        if (['u', 's', 'p', 'o', 'n', 't', 'w', 'q', 'l'].includes(k)) { _e.preventDefault(); return; }
        if (input.shift && k === 'delete') { _e.preventDefault(); return; }
      }

      // Bloquear F12, F5, F11
      if (['F12', 'F5', 'F11'].includes(input.key)) { _e.preventDefault(); return; }
    });

    // Intercepta tentativas de abrir novas janelas (target="_blank", window.open, etc.)
    // Redireciona a navegação para o mesmo WebContentsView em vez de bloquear
    captureView.webContents.setWindowOpenHandler(({ url }) => {
      if (!captureView) return { action: 'deny' };
      // Bloqueia URLs internas do Chromium — usa isBlockedUrl centralizado
      if (isBlockedUrl(url)) {
        logger.warn('CaptureView: abertura de janela bloqueada para:', url);
        return { action: 'deny' };
      }
      // Navega no mesmo WebContentsView em vez de abrir nova janela
      logger.debug('CaptureView: redirecionando window.open para navegação interna:', url);
      captureView.webContents.loadURL(url);
      return { action: 'deny' };
    });

    // Notifica renderer quando a navegação do frame principal falha (DNS, rede, certificado, etc.)
    // Filtra: ignora sub-frames e ERR_ABORTED (-3) que ocorre em cancelamentos normais de requests
    captureView.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!captureView) return;
      // Ignora falhas de sub-frames (iframes, scripts, etc.)
      if (!isMainFrame) return;
      // Ignora ERR_ABORTED (-3) — cancelamento normal durante navegação
      if (errorCode === -3) return;

      logger.warn(`CaptureView did-fail-load (main frame): ${validatedURL} — código ${errorCode}: ${errorDescription}`);

      // Reseta progresso de navegação para 0 (falha)
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_NAVIGATION_PROGRESS, 0);

      // Injeta página de erro forense no WebContentsView (ISO 27037)
      // Usa data URL para exibir feedback visual sem dependências externas
      const errorHTML = generateErrorPageHTML(validatedURL, errorCode, errorDescription);
      captureView.webContents.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(errorHTML)}`,
      ).catch((err) => {
        logger.error('Falha ao injetar página de erro:', err);
      });

      // Notifica como "página carregada" para remover o overlay de preparação
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_PAGE_LOADED, validatedURL);
      // Envia evento específico de falha para o renderer exibir feedback ao usuário
      parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOAD_FAILED, {
        url: validatedURL,
        errorCode,
        errorDescription,
      });
    });

    logger.debug(`CAPTURE_VIEW_CREATE: setup completo em ${Date.now() - t0}ms`);
  });

  // ─── Revelar WebContentsView após overlay de preparação ─────
  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_SHOW, async (event): Promise<void> => {
    try {
      validateSender(event);
    } catch (err) {
      const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
      logger.warn(`[SEGURANCA] Sender não autorizado para CAPTURE_VIEW_SHOW — senderId=${event.sender?.id ?? 'desconhecido'}, timestamp=${ntpTimestamp}, motivo=${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    logger.debug(`CAPTURE_VIEW_SHOW chamado — captureView: ${!!captureView}, parentWindow: ${!!captureViewParentWindow}`);
    if (!captureView || !captureViewParentWindow) {
      logger.warn('CAPTURE_VIEW_SHOW: view ou janela pai não encontrada');
      return;
    }
    const { width, height } = captureViewParentWindow.getContentBounds();
    captureView.setBounds({
      x: 0,
      y: TOOLBAR_HEIGHT,
      width,
      height: Math.max(0, height - TOOLBAR_HEIGHT),
    });
    // Marca view como revelada para o resize handler
    const revealRef = (captureView as unknown as Record<string, unknown>).__viewRevealedRef as { set: () => void } | undefined;
    revealRef?.set();
    logger.info(`CAPTURE_VIEW_SHOW: view revelada — bounds: ${width}x${height - TOOLBAR_HEIGHT}`);
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_DESTROY, async (event): Promise<void> => {
    try {
      validateSender(event);
    } catch (err) {
      const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
      logger.warn(`[SEGURANCA] Sender não autorizado para CAPTURE_VIEW_DESTROY — senderId=${event.sender?.id ?? 'desconhecido'}, timestamp=${ntpTimestamp}, motivo=${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    logger.debug('CAPTURE_VIEW_DESTROY chamado — view ativo:', !!captureView);
    if (!captureView) return;

    // Para toda mídia em reprodução (vídeo, áudio, animações) antes de destruir a view.
    // Sem isso, conteúdo web continua tocando após a captura, atrapalhando a tela de aprovação.
    try {
      if (!captureView.webContents.isDestroyed()) {
        captureView.webContents.setAudioMuted(true);
        await captureView.webContents.executeJavaScript(`
          document.querySelectorAll('video, audio').forEach(el => { el.pause(); el.src = ''; el.load(); });
          if (window.__lexatoMediaStreams) { window.__lexatoMediaStreams.forEach(s => s.getTracks().forEach(t => t.stop())); }
        `).catch(() => {});
      }
    } catch {
      // Falha ao parar mídia não é crítica — a view será destruída de qualquer forma
    }

    const parentWindow = BrowserWindow.fromWebContents(event.sender);
    if (parentWindow) {
      try { parentWindow.contentView.removeChildView(captureView); } catch { /* já removido */ }
    }

    // Fecha o webContents para liberar recursos e garantir que mídia pare
    try {
      if (!captureView.webContents.isDestroyed()) {
        captureView.webContents.close();
      }
    } catch {
      // webContents pode já estar destruído
    }

    captureView = null;
    captureViewParentWindow = null;
    captureViewUserAgent = '';
    captureViewUserAgentOriginal = '';
    logger.debug('CAPTURE_VIEW_DESTROY: view destruído e mídia interrompida');
  });

  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_NAVIGATE,
    async (event, url: string): Promise<void> => {
      try {
        validateSender(event);
      } catch (err) {
        const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
        logger.warn(`[SEGURANCA] Sender não autorizado para CAPTURE_VIEW_NAVIGATE — senderId=${event.sender?.id ?? 'desconhecido'}, timestamp=${ntpTimestamp}, motivo=${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
      logger.debug('CAPTURE_VIEW_NAVIGATE:', url, '| view ativo:', !!captureView);
      if (!captureView) {
        logger.warn('CAPTURE_VIEW_NAVIGATE: nenhum view ativo');
        return;
      }
      if (url.startsWith('chrome://') || url.startsWith('chrome-extension://')) {
        logger.warn('CAPTURE_VIEW_NAVIGATE: URL bloqueada:', url);
        return;
      }
      logger.debug('CAPTURE_VIEW_NAVIGATE: iniciando loadURL...');
      try {
        await captureView.webContents.loadURL(url);
        logger.debug('CAPTURE_VIEW_NAVIGATE: loadURL concluído');
      } catch (err) {
        // Erros de navegação (DNS, rede, certificado, etc.) são tratados
        // pelo listener did-fail-load que injeta a página de erro forense.
        // Erros que não disparam did-fail-load (ex: URL inválida) são
        // tratados aqui com injeção direta da página de erro.
        const errMsg = err instanceof Error ? err.message : String(err);
        logger.warn('CAPTURE_VIEW_NAVIGATE: falha ao carregar URL:', url, '—', errMsg);

        // Injeta página de erro se o did-fail-load não foi disparado
        if (captureView) {
          const errorHTML = generateErrorPageHTML(url, -302, errMsg);
          captureView.webContents.loadURL(
            `data:text/html;charset=utf-8,${encodeURIComponent(errorHTML)}`,
          ).catch(() => { /* fallback silencioso */ });
        }
      }
    },
  );

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_GO_BACK, async (): Promise<void> => {
    if (captureView?.webContents.canGoBack()) {
      captureView.webContents.goBack();
    }
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_GO_FORWARD, async (): Promise<void> => {
    if (captureView?.webContents.canGoForward()) {
      captureView.webContents.goForward();
    }
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_RELOAD, async (): Promise<void> => {
    captureView?.webContents.reload();
  });

  // ─── Zoom do WebContentsView ──────────────────────────────
  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_ZOOM_IN, async (): Promise<number> => {
    if (!captureView) return 1;
    const current = captureView.webContents.getZoomFactor();
    const next = Math.min(current + 0.1, 3);
    captureView.webContents.setZoomFactor(next);
    return next;
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_ZOOM_OUT, async (): Promise<number> => {
    if (!captureView) return 1;
    const current = captureView.webContents.getZoomFactor();
    const next = Math.max(current - 0.1, 0.3);
    captureView.webContents.setZoomFactor(next);
    return next;
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_ZOOM_RESET, async (): Promise<number> => {
    if (!captureView) return 1;
    captureView.webContents.setZoomFactor(1);
    return 1;
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_ZOOM_GET, async (event): Promise<number> => {
    validateSender(event);
    if (!captureView) return 1;
    return captureView.webContents.getZoomFactor();
  });

  // ─── Busca na página (find-in-page) ──────────────────────
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_FIND,
    async (event, text: string, options?: { forward?: boolean; findNext?: boolean }): Promise<void> => {
      validateSender(event);
      if (!captureView || !text) return;
      captureView.webContents.findInPage(text, {
        forward: options?.forward ?? true,
        findNext: options?.findNext ?? false,
      });

      // Registra listener de resultado (uma vez por busca)
      const parentWindow = BrowserWindow.fromWebContents(event.sender);
      if (parentWindow) {
        captureView.webContents.once('found-in-page', (_e, result) => {
          parentWindow.webContents.send(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_FIND_RESULT, {
            activeMatchOrdinal: result.activeMatchOrdinal,
            matches: result.matches,
          });
        });
      }
    },
  );

  ipcMain.handle(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_FIND_STOP, async (event): Promise<void> => {
    validateSender(event);
    captureView?.webContents.stopFindInPage('clearSelection');
  });

  // ─── Preview de URL ───────────────────────────────────────
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.URL_PREVIEW,
    async (event, url: string): Promise<UrlPreviewResult | null> => {
      validateSender(event);
      try {
        return await generateUrlPreview(url);
      } catch {
        return null;
      }
    },
  );

  // ─── Controle de janela ───────────────────────────────────
  ipcMain.handle(IPC_RENDERER_TO_MAIN.WINDOW_MAXIMIZE, async (): Promise<void> => {
    const { BrowserWindow } = await import('electron');
    const win = BrowserWindow.getFocusedWindow();
    if (win && !win.isMaximized()) {
      win.maximize();
    }
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.WINDOW_UNMAXIMIZE, async (): Promise<void> => {
    const { BrowserWindow } = await import('electron');
    const win = BrowserWindow.getFocusedWindow();
    if (win && win.isMaximized()) {
      win.unmaximize();
    }
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.WINDOW_LOCK_RESIZE, async (): Promise<void> => {
    const { BrowserWindow } = await import('electron');
    const win = BrowserWindow.getFocusedWindow();
    if (win) {
      win.setResizable(false);
    }
  });

  ipcMain.handle(IPC_RENDERER_TO_MAIN.WINDOW_UNLOCK_RESIZE, async (): Promise<void> => {
    const { BrowserWindow } = await import('electron');
    const win = BrowserWindow.getFocusedWindow();
    if (win) {
      win.setResizable(true);
    }
  });

  // ─── Retorno ao modo web ──────────────────────────────────
  ipcMain.handle(IPC_RENDERER_TO_MAIN.SWITCH_TO_WEB, async (_event: unknown, targetPath?: string): Promise<void> => {
    const { WindowModeManager } = await import('./window-mode-manager');
    const windowModeManager = WindowModeManager.getInstance();
    logger.debug('SWITCH_TO_WEB: retornando ao modo web', { targetPath });
    await windowModeManager.switchToWeb(targetPath || '/');
  });

  // ─── Permissões do Sistema ────────────────────────────────

  // Instância compartilhada do PermissionsChecker com store para onboarding
  const permissionsStore = new JsonStoreAdapter();
  const permissionsCheckerWithStore = new PermissionsChecker(undefined, undefined, permissionsStore);

  /**
   * Handler: permissions:check
   * Verifica permissões do SO filtradas por tipo de captura.
   *
   * @param captureType - Tipo de captura para filtrar permissões (opcional)
   * @returns IpcResult<PermissionsCheckResult> com permissões verificadas
   *
   * @see Requisitos 1, 2, 3.5, 3.6
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.PERMISSIONS_CHECK,
    async (event, captureType?: CaptureType): Promise<IpcResult<PermissionsCheckResult>> => {
      try {
        validateSender(event);
        const result = await permissionsCheckerWithStore.checkPermissions(captureType);
        logger.debug(`PERMISSIONS_CHECK: ${result.permissions.length} permissões verificadas, allRequiredGranted=${result.allRequiredGranted}`);
        return { success: true, data: result };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`PERMISSIONS_CHECK: erro — ${message}`);
        return { success: false, error: { code: 'PERMISSIONS_CHECK_FAILED', message } };
      }
    },
  );

  /**
   * Handler: permissions:open-settings
   * Abre as configurações do SO para a permissão especificada.
   *
   * @param permissionId - Identificador da permissão
   * @returns IpcResult<void>
   *
   * @see Requisito 8
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.PERMISSIONS_OPEN_SETTINGS,
    async (event, permissionId: PermissionId): Promise<IpcResult<void>> => {
      try {
        validateSender(event);
        await permissionsCheckerWithStore.openSystemSettings(permissionId);
        logger.debug(`PERMISSIONS_OPEN_SETTINGS: configurações abertas para ${permissionId}`);
        return { success: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`PERMISSIONS_OPEN_SETTINGS: erro — ${message}`);
        return { success: false, error: { code: 'PERMISSIONS_CHECK_FAILED', message } };
      }
    },
  );

  /**
   * Handler: permissions:check-onboarding-needed
   * Verifica se o onboarding de permissões é necessário.
   *
   * @returns IpcResult<{ needed: boolean; reason: 'first_run' | 'permissions_revoked' | null }>
   *
   * @see Requisito 11
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.PERMISSIONS_CHECK_ONBOARDING,
    async (event): Promise<IpcResult<{ needed: boolean; reason: 'first_run' | 'permissions_revoked' | null }>> => {
      try {
        validateSender(event);
        const result = await permissionsCheckerWithStore.checkOnboardingNeeded();
        logger.debug(`PERMISSIONS_CHECK_ONBOARDING: needed=${result.needed}, reason=${result.reason}`);
        return { success: true, data: result };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`PERMISSIONS_CHECK_ONBOARDING: erro — ${message}`);
        return { success: false, error: { code: 'PERMISSIONS_CHECK_FAILED', message } };
      }
    },
  );

  /**
   * Handler: permissions:set-onboarding-completed
   * Persiste flag de onboarding concluído no store local.
   *
   * @returns IpcResult<void>
   *
   * @see Requisito 11
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.PERMISSIONS_SET_ONBOARDING_COMPLETED,
    async (event): Promise<IpcResult<void>> => {
      try {
        validateSender(event);
        await permissionsCheckerWithStore.setOnboardingCompleted();
        logger.debug('PERMISSIONS_SET_ONBOARDING_COMPLETED: onboarding marcado como concluído');
        return { success: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`PERMISSIONS_SET_ONBOARDING_COMPLETED: erro — ${message}`);
        return { success: false, error: { code: 'PERMISSIONS_CHECK_FAILED', message } };
      }
    },
  );

  // ─── Resolução de IP ──────────────────────────────────────────
  ipcMain.handle(IPC_RENDERER_TO_MAIN.RESOLVE_IP, async (event) => {
    try {
      validateSender(event);
    } catch (err) {
      const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
      logger.warn(`[SEGURANCA] Sender não autorizado para RESOLVE_IP — senderId=${event.sender?.id ?? 'desconhecido'}, timestamp=${ntpTimestamp}`);
      throw err;
    }
    const { resolveIP } = await import('./ip-resolver');
    return resolveIP();
  });

  // ─── Aplicativo Externo (WhatsApp Desktop) ──────────────────

  /**
   * Handler: external-app:check-installed
   * Verifica se o WhatsApp Desktop está instalado no sistema.
   *
   * @returns { installed: boolean; path: string | null }
   * @see Requisito 2.1
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CHECK_INSTALLED,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CHECK_INSTALLED,
      async (event) => {
        validateSender(event);
        const manager = ensureExternalWindowManager();
        return manager.checkInstalled();
      },
    ),
  );

  /**
   * Handler: external-app:check-running
   * Verifica se o WhatsApp Desktop está em execução.
   *
   * @returns { running: boolean; pid: number | null }
   * @see Requisito 2.2
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CHECK_RUNNING,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CHECK_RUNNING,
      async (event) => {
        validateSender(event);
        const manager = ensureExternalWindowManager();
        return manager.checkRunning();
      },
    ),
  );

  /**
   * Handler: external-app:open
   * Abre o WhatsApp Desktop via shell.openPath().
   *
   * @see Requisito 2.5
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_OPEN,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_OPEN,
      async (event) => {
        validateSender(event);
        const manager = ensureExternalWindowManager();
        await manager.openApp();
      },
    ),
  );

  /**
   * Handler: external-app:list-windows
   * Lista janelas disponíveis via desktopCapturer.
   *
   * @returns ExternalWindowInfo[]
   * @see Requisito 2.1
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_LIST_WINDOWS,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_LIST_WINDOWS,
      async (event) => {
        validateSender(event);
        const manager = ensureExternalWindowManager();
        return manager.listWindows();
      },
    ),
  );

  /**
   * Handler: external-app:start-capture
   * Inicia captura completa da janela externa.
   *
   * Orquestra:
   * 1. ExternalWindowManager.startCapture(sourceId)
   * 2. CaptureControlWindow.create()
   * 3. VideoCapture.startRecording(undefined) — sem webContents
   * 4. ExternalWindowManager.startMonitoring() + startPeriodicScreenshots()
   * 5. NetworkForensicCollector.start(pid)
   * 6. ProcessForensicCollector.collect(pid) + startMonitoring()
   *
   * @param sourceId - ID da source do desktopCapturer
   * @param pid - PID do processo WhatsApp
   * @returns { captureId: string }
   * @see Requisitos 3.1, 3A.1, 4.1, 5.1
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_START_CAPTURE,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_START_CAPTURE,
      async (event, sourceId: string) => {
        validateSender(event);
        const parentWindow = BrowserWindow.fromWebContents(event.sender);

        try {
          // Inicializa dependências
          if (!hashWorker) hashWorker = new HashWorker();
          const ntpClient = NTPClient.getInstance();
          const processScanner = new ProcessScanner();

          // Cria ForensicLogger da sessão
          externalForensicLogger = new ForensicLogger();
          externalForensicLogger.startSession(`external-${Date.now()}`);
          externalForensicLogger.logSessionStart();

          // Diretório de saída para screenshots
          const capturesDir = path.join(os.tmpdir(), 'lexato-captures');
          externalOutputDir = path.join(capturesDir, `external-${Date.now()}`);
          if (!fs.existsSync(externalOutputDir)) {
            fs.mkdirSync(externalOutputDir, { recursive: true });
          }

          // 1. ExternalWindowManager — ativa modo de captura
          const manager = ensureExternalWindowManager();
          manager.startCapture(sourceId);

          // Obtém PID do WhatsApp via ExternalWindowManager
          const runResult = await manager.checkRunning();
          const pid = runResult.pid ?? undefined;

          // 2. VideoCapture — inicia gravação sem webContents
          activeVideoCapture = new VideoCapture(
            {
              hashWorker,
              merkleTreeBuilder: new MerkleTreeBuilder(),
              forensicLogger: createForensicLoggerAdapter(externalForensicLogger),
              ntpClient,
            },
            {
              onDuration: (seconds) => {
                // Envia duração ao renderer principal
                if (parentWindow && !parentWindow.isDestroyed()) {
                  parentWindow.webContents.send(
                    IPC_MAIN_TO_RENDERER.EXTERNAL_APP_CAPTURE_DURATION,
                    seconds,
                  );
                }
              },
              onAutoStop: () => {
                // Auto-stop aos 30 minutos
                if (activeCaptureControlWindow?.isAlive()) {
                  activeCaptureControlWindow.updateState({
                    duration: 1800,
                    windowStatus: 'visible',
                    networkConnections: activeNetworkCollector?.getCurrentConnectionCount() ?? 0,
                    isRecording: false,
                    isPaused: false,
                  });
                }
                void handleExternalCaptureStop(parentWindow);
              },
              onMemoryWarning: () => {
                logger.warn('Alerta de memória durante captura externa');
              },
            },
          );

          await activeVideoCapture.startRecording(undefined);

          // 3. CaptureControlWindow — cria janela flutuante
          activeCaptureControlWindow = new CaptureControlWindowManager();
          await activeCaptureControlWindow.create();

          // Oculta a janela principal do Lexato para deixar o WhatsApp visível
          // A CaptureControlWindow flutuante fica sobreposta ao WhatsApp
          if (parentWindow && !parentWindow.isDestroyed()) {
            parentWindow.hide();
          }

          // Traz a janela do WhatsApp para o primeiro plano (restaura se minimizada)
          await manager.focusExternalWindow(pid);

          // Registra listener para ações da janela de controle
          activeCaptureControlWindow.onAction((action) => {
            switch (action) {
              case 'finish':
                void (async () => {
                  // Salva referência ao ForensicLogger antes do cleanup
                  const savedForensicLogger = externalForensicLogger;
                  try {
                    const result = await handleExternalCaptureStop(parentWindow);
                    // Registra sessão no activeSessions para CAPTURE_APPROVE
                    if (result && savedForensicLogger) {
                      const ntpClient = NTPClient.getInstance();
                      activeSessions.set(result.captureId, {
                        captureId: result.captureId,
                        captureType: 'video',
                        capturePath: result.videoPath,
                        mhtmlPaths: [],
                        merkleTree: result.merkleTree,
                        merkleRoot: result.merkleRoot,
                        forensicLogger: savedForensicLogger,
                        metadata: {
                          captureId: result.captureId,
                          sessionId: savedForensicLogger.getSessionId(),
                          userId: '',
                          captureType: 'video',
                          url: 'https://web.whatsapp.com',
                          pageTitle: 'WhatsApp Desktop',
                          timestamps: {
                            startUTC: ntpClient.getAdjustedTimestamp(),
                            endUTC: ntpClient.getAdjustedTimestamp(),
                          },
                          resolution: result.resolution,
                          fileFormat: 'webm',
                          fileSizeBytes: result.fileSizeBytes,
                          sha256: result.videoHash,
                          htmlFiles: [],
                          pisaInitHash: activePisaInitHash,
                          merkleRoot: result.merkleRoot,
                          videoDurationSeconds: result.durationSeconds,
                          videoBitrate: result.videoBitrate,
                          videoCodec: result.videoCodec,
                          audioCodec: result.audioCodec,
                        },
                        videoResult: result,
                        createdAt: ntpClient.getAdjustedTimestamp(),
                        enrichedContext: activeEnrichedContext ?? undefined,
                      });
                      logger.debug(`Sessão externa registrada: captureId=${result.captureId}`);
                    }
                    // Envia resultado ao renderer para transição para preview
                    if (result && parentWindow && !parentWindow.isDestroyed()) {
                      parentWindow.webContents.send('external-capture:result', {
                        success: true,
                        captureId: result.captureId,
                        merkleRoot: result.merkleRoot,
                        videoPath: result.videoPath,
                        durationSeconds: result.durationSeconds,
                      });
                    }
                  } catch (err) {
                    logger.error('Erro ao finalizar captura externa via botão Concluir:', err);
                    if (parentWindow && !parentWindow.isDestroyed()) {
                      parentWindow.webContents.send('external-capture:result', {
                        success: false,
                        error: err instanceof Error ? err.message : 'Erro desconhecido',
                      });
                    }
                  }
                })();
                break;
              case 'cancel':
                void handleExternalCaptureCancel(parentWindow);
                break;
              case 'capture-frame':
                void handleExternalCaptureFrame();
                break;
            }
          });

          // 4. Monitoramento da janela (polling 5s)
          manager.startMonitoring((status) => {
            // Envia status ao renderer principal
            if (parentWindow && !parentWindow.isDestroyed()) {
              parentWindow.webContents.send(
                IPC_MAIN_TO_RENDERER.EXTERNAL_APP_WINDOW_STATUS,
                status,
              );
            }

            // Atualiza janela de controle
            if (activeCaptureControlWindow?.isAlive()) {
              activeCaptureControlWindow.updateState({
                duration: activeVideoCapture?.getDurationSeconds() ?? 0,
                windowStatus: status,
                networkConnections: activeNetworkCollector?.getCurrentConnectionCount() ?? 0,
                isRecording: activeVideoCapture?.getState() === 'recording',
                isPaused: activeVideoCapture?.getState() === 'paused',
              });
            }

            // Se janela fechada, pausa gravação
            if (status === 'closed' && activeVideoCapture?.getState() === 'recording') {
              activeVideoCapture.pauseRecording();
            }
          });

          // Screenshots periódicos (15s)
          manager.startPeriodicScreenshots(externalOutputDir);

          // 5. NetworkForensicCollector — coleta de rede
          if (pid) {
            activeNetworkCollector = new NetworkForensicCollector({
              ntpClient,
              forensicLogger: createForensicLoggerAdapter(externalForensicLogger),
              hashWorker,
            });
            activeNetworkCollector.start(pid);
          } else {
            logger.warn('PID do WhatsApp não disponível — coleta de rede desabilitada');
          }

          // 6. ProcessForensicCollector — coleta de processo
          if (pid) {
            activeProcessCollector = new ProcessForensicCollector({
              ntpClient,
              forensicLogger: createForensicLoggerAdapter(externalForensicLogger),
              processScanner,
              hashWorker,
            });
            await activeProcessCollector.collect(pid);
            activeProcessCollector.startMonitoring(pid, (status) => {
              if (status === 'stopped') {
                logger.warn('Processo WhatsApp parou durante captura externa');
              }
            });
          } else {
            logger.warn('PID do WhatsApp não disponível — coleta de processo desabilitada');
          }

          // Timer de atualização de estado da CaptureControlWindow (1s)
          controlWindowStateTimer = setInterval(() => {
            if (activeCaptureControlWindow?.isAlive() && activeVideoCapture) {
              activeCaptureControlWindow.updateState({
                duration: activeVideoCapture.getDurationSeconds(),
                windowStatus: externalWindowManager?.isCapturing() ? 'visible' : 'closed',
                networkConnections: activeNetworkCollector?.getCurrentConnectionCount() ?? 0,
                isRecording: activeVideoCapture.getState() === 'recording',
                isPaused: activeVideoCapture.getState() === 'paused',
              });
            }
          }, 1000);

          logger.debug(`Captura externa iniciada: sourceId=${sourceId}, pid=${pid}`);

          return { captureId: activeVideoCapture.getState() };
        } catch (err) {
          // Cleanup em caso de erro
          cleanupExternalCapture();

          // Restaura a janela principal se foi ocultada antes do erro
          if (parentWindow && !parentWindow.isDestroyed()) {
            parentWindow.show();
            parentWindow.focus();
          }

          throw err;
        }
      },
    ),
  );

  /**
   * Handler: external-app:stop-capture
   * Para a captura externa, gera additionalLeaves e finaliza.
   *
   * @see Requisitos 7.6, 10.6
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_STOP_CAPTURE,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_STOP_CAPTURE,
      async (event) => {
        validateSender(event);
        const parentWindow = BrowserWindow.fromWebContents(event.sender);
        return handleExternalCaptureStop(parentWindow);
      },
    ),
  );

  /**
   * Handler: external-app:pause-capture
   * Pausa a captura externa.
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_PAUSE_CAPTURE,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_PAUSE_CAPTURE,
      async (event) => {
        validateSender(event);
        if (activeVideoCapture?.getState() === 'recording') {
          activeVideoCapture.pauseRecording();
        }
      },
    ),
  );

  /**
   * Handler: external-app:resume-capture
   * Retoma a captura externa.
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_RESUME_CAPTURE,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_RESUME_CAPTURE,
      async (event) => {
        validateSender(event);
        if (activeVideoCapture?.getState() === 'paused') {
          activeVideoCapture.resumeRecording();
        }
      },
    ),
  );

  /**
   * Handler: external-app:capture-frame
   * Captura screenshot manual da janela externa.
   *
   * @see Requisito 3A.12
   */
  ipcMain.handle(
    IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CAPTURE_FRAME,
    wrapIpcHandler(
      IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CAPTURE_FRAME,
      async (event) => {
        validateSender(event);
        return handleExternalCaptureFrame();
      },
    ),
  );
}

// ─── Funções auxiliares para captura externa ─────────────────────

/**
 * Garante que o ExternalWindowManager está instanciado.
 * Cria uma nova instância com dependências se necessário.
 *
 * @returns ExternalWindowManager ativo
 */
function ensureExternalWindowManager(): ExternalWindowManager {
  if (!externalWindowManager) {
    if (!hashWorker) hashWorker = new HashWorker();
    const ntpClient = NTPClient.getInstance();
    const processScanner = new ProcessScanner();

    // Cria ForensicLogger temporário se não houver sessão ativa
    const forensicLogger = externalForensicLogger ?? new ForensicLogger();
    if (!externalForensicLogger) {
      forensicLogger.startSession(`external-check-${Date.now()}`);
      forensicLogger.logSessionStart();
    }

    externalWindowManager = new ExternalWindowManager({
      ntpClient,
      forensicLogger: createForensicLoggerAdapter(forensicLogger),
      hashWorker,
      processScanner,
    });
  }
  return externalWindowManager;
}

/**
 * Para a captura externa, gera additionalLeaves e finaliza VideoCapture.
 *
 * Orquestra:
 * 1. Para NetworkForensicCollector → relatório + hash
 * 2. Para ProcessForensicCollector → relatório + hash
 * 3. Para ExternalWindowManager → lista de screenshots
 * 4. Monta additionalLeaves com hashes dos relatórios e screenshots
 * 5. VideoCapture.stopRecording(metadata, additionalLeaves)
 * 6. Destrói CaptureControlWindow
 * 7. Cleanup centralizado
 *
 * @param parentWindow - Janela pai para envio de eventos
 * @returns Resultado da captura
 * @see Requisitos 7.6, 10.6
 */
async function handleExternalCaptureStop(
  parentWindow: BrowserWindow | null,
): Promise<VideoCaptureResult | null> {
  if (!activeVideoCapture) {
    logger.warn('handleExternalCaptureStop: nenhuma captura ativa');
    return null;
  }

  try {
    const additionalLeaves: MerkleLeaf[] = [];

    // 1. Para NetworkForensicCollector
    if (activeNetworkCollector) {
      try {
        const networkResult = await activeNetworkCollector.stop();
        additionalLeaves.push({
          type: 'network_forensics',
          hash: networkResult.reportHash,
          label: 'network-forensics.md',
        });
      } catch (err) {
        logger.error('Erro ao parar NetworkForensicCollector:', err);
      }
    }

    // 2. Para ProcessForensicCollector
    if (activeProcessCollector) {
      try {
        const processResult = await activeProcessCollector.stop();
        additionalLeaves.push({
          type: 'process_forensics',
          hash: processResult.reportHash,
          label: 'process-forensics.md',
        });
      } catch (err) {
        logger.error('Erro ao parar ProcessForensicCollector:', err);
      }
    }

    // 3. Para ExternalWindowManager → screenshots
    if (externalWindowManager) {
      try {
        const { screenshots } = await externalWindowManager.stop();
        for (const screenshot of screenshots) {
          additionalLeaves.push({
            type: 'periodic_screenshot',
            hash: screenshot.hash,
            label: path.basename(screenshot.path),
          });
        }
      } catch (err) {
        logger.error('Erro ao parar ExternalWindowManager:', err);
      }
    }

    // 4. Monta metadados da sessão
    const sessionMetadata = {
      sessionId: `external-${Date.now()}`,
      userId: '',
      environment: collectEnvironmentMetadata(),
      pisaInitHash: activePisaInitHash,
    };

    // 5. VideoCapture.stopRecording com additionalLeaves
    const result = await activeVideoCapture.stopRecording(sessionMetadata, additionalLeaves);

    logger.debug(`Captura externa finalizada: captureId=${result.captureId}, folhas adicionais=${additionalLeaves.length}`);

    return result;
  } catch (err) {
    logger.error('Erro ao finalizar captura externa:', err);
    throw err;
  } finally {
    // 6. Destrói CaptureControlWindow
    if (activeCaptureControlWindow) {
      activeCaptureControlWindow.destroy();
    }

    // 7. Restaura a janela principal do Lexato
    if (parentWindow && !parentWindow.isDestroyed()) {
      parentWindow.show();
      parentWindow.focus();
    }

    // 8. Cleanup centralizado
    cleanupExternalCapture();
  }
}

/**
 * Cancela a captura externa e descarta o vídeo.
 *
 * @param parentWindow - Janela pai para envio de eventos
 * @see Requisito 10.6
 */
async function handleExternalCaptureCancel(
  parentWindow: BrowserWindow | null,
): Promise<void> {
  logger.info('Captura externa cancelada pelo usuário');

  // Destrói CaptureControlWindow
  if (activeCaptureControlWindow) {
    activeCaptureControlWindow.destroy();
  }

  // Restaura a janela principal do Lexato
  if (parentWindow && !parentWindow.isDestroyed()) {
    parentWindow.show();
    parentWindow.focus();
  }

  // Cleanup centralizado
  cleanupExternalCapture();
}

/**
 * Captura screenshot manual da janela externa (botão "Capturar Frame").
 *
 * @returns Metadados do screenshot capturado
 * @see Requisito 3A.12
 */
async function handleExternalCaptureFrame(): Promise<{ path: string; hash: string; timestamp: string } | null> {
  if (!externalWindowManager || !externalWindowManager.isCapturing()) {
    logger.warn('handleExternalCaptureFrame: nenhuma captura externa ativa');
    return null;
  }

  try {
    const screenshot = await externalWindowManager.captureManualScreenshot(externalOutputDir);

    // Envia feedback visual de frame marcado para a janela de controle
    if (screenshot && activeCaptureControlWindow?.isAlive()) {
      const duration = activeVideoCapture?.getDurationSeconds() ?? 0;
      const mins = Math.floor(duration / 60).toString().padStart(2, '0');
      const secs = (duration % 60).toString().padStart(2, '0');
      activeCaptureControlWindow.notifyFrameMarked(`${mins}:${secs}`);
    }

    return screenshot;
  } catch (err) {
    logger.error('Erro ao capturar frame manual:', err);
    return null;
  }
}

/**
 * Cleanup centralizado de todos os recursos da captura externa.
 *
 * Chamado em todos os cenários de finalização:
 * sucesso, cancelamento e erro.
 *
 * @see Requisito 10.6
 */
function cleanupExternalCapture(): void {
  logger.info('Cleanup centralizado da captura externa');

  // Para timer de atualização de estado
  if (controlWindowStateTimer) {
    clearInterval(controlWindowStateTimer);
    controlWindowStateTimer = null;
  }

  // Cleanup dos coletores
  if (activeNetworkCollector) {
    activeNetworkCollector.cleanup();
    activeNetworkCollector = null;
  }

  if (activeProcessCollector) {
    activeProcessCollector.cleanup();
    activeProcessCollector = null;
  }

  // Cleanup do ExternalWindowManager
  if (externalWindowManager) {
    externalWindowManager.cleanup();
    externalWindowManager = null;
  }

  // Cleanup da CaptureControlWindow
  if (activeCaptureControlWindow) {
    activeCaptureControlWindow.destroy();
    activeCaptureControlWindow = null;
  }

  // Reset do VideoCapture
  activeVideoCapture = null;

  // Reset do ForensicLogger externo
  externalForensicLogger = null;

  // Reset do diretório de saída
  externalOutputDir = '';
}
