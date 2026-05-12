import * as path from 'path';
import { validateEnvironment } from './env-validator';

// Variáveis obrigatórias são injetadas em build-time via esbuild define.
// Não é mais necessário carregar .env em runtime — o env-loader foi removido.
validateEnvironment();

import { app, BrowserWindow, desktopCapturer, dialog, Menu, session, protocol, net, ipcMain, shell } from 'electron';

// Desabilita bloqueio de cookies de terceiros no Chromium.
// Necessário porque o Electron carrega your-app-domain.example.com (modo web) que faz
// requests cross-origin para your-supabase-domain.example.com (Supabase customizado).
app.commandLine.appendSwitch('disable-features', 'ThirdPartyCookieDeprecationTrial,BlockThirdPartyCookies');
import * as os from 'os';
import * as fs from 'fs';
import { registerIpcHandlers, getActiveCaptureView, getActiveForensicLogger } from './ipc-handlers';
import { AuthManager } from './auth-manager';
import { CertificatePinningManager } from './certificate-pinning-manager';
import { WindowModeManager } from './window-mode-manager';
import { SessionSyncManager } from './session-sync-manager';
import { IPC_DESKTOP_BRIDGE } from '../shared/ipc-channels';
import type { PermissionId } from '../shared/types';
import { NTPClient } from './ntp-client';
import { statfs } from 'fs/promises';
import { createLogger } from './logger';
import { createObservabilityLogger } from './observability-logger';
import { DesktopNotificationManager } from './desktop-notification-manager';
import { fetchDesktopConfig } from './desktop-config-fetcher';
import { UpdateManager } from './update-manager';
import { registerDiagnosticsHandlers } from './ipc-diagnostics-handlers';
import { saveDiagnosticsReport } from './diagnostics-history';
import * as tls from 'tls';

const logger = createLogger('MAIN');
const obsLogger = createObservabilityLogger('MAIN');

// ─── PERF-02: Lazy loading de módulos não essenciais ao startup ─
// DiagnosticsRunner, HashWorker, ProcessScanner e PermissionsChecker
// são usados apenas no handler de diagnóstico, não no caminho crítico
// de inicialização. Carregá-los sob demanda reduz o tempo de startup.

let _diagnosticsRunner: typeof import('./diagnostics-runner') | null = null;
/** Carrega o módulo DiagnosticsRunner sob demanda com cache */
async function getDiagnosticsRunner(): Promise<typeof import('./diagnostics-runner')> {
  if (!_diagnosticsRunner) _diagnosticsRunner = await import('./diagnostics-runner');
  return _diagnosticsRunner;
}

let _hashWorker: typeof import('./hash-worker') | null = null;
/** Carrega o módulo HashWorker sob demanda com cache */
async function getHashWorker(): Promise<typeof import('./hash-worker')> {
  if (!_hashWorker) _hashWorker = await import('./hash-worker');
  return _hashWorker;
}

let _processScanner: typeof import('./process-scanner') | null = null;
/** Carrega o módulo ProcessScanner sob demanda com cache */
async function getProcessScanner(): Promise<typeof import('./process-scanner')> {
  if (!_processScanner) _processScanner = await import('./process-scanner');
  return _processScanner;
}

let _permissionsChecker: typeof import('./permissions-checker') | null = null;
/** Carrega o módulo PermissionsChecker sob demanda com cache */
async function getPermissionsChecker(): Promise<typeof import('./permissions-checker')> {
  if (!_permissionsChecker) _permissionsChecker = await import('./permissions-checker');
  return _permissionsChecker;
}

// ─── Supressão de logs internos do Chromium (macOS) ─────────────
// O Chromium no macOS emite ERROR logs ao ler certificados do keychain
// do sistema que possuem extensões de política vazias (policy qualifiers
// SEQUENCE vazia). Isso é um bug conhecido do Chromium/BoringSSL ao
// parsear certificados do macOS trust store — não afeta a segurança
// nem o funcionamento da aplicação.
// Ref: net/cert/internal/trust_store_mac.cc
//
// --log-level=3 suprime mensagens de nível FATAL apenas no stderr,
// mantendo logs WARNING e acima no console da aplicação.
// Isso NÃO desabilita a verificação de certificados — apenas silencia
// o log de parsing de certificados malformados do keychain do sistema.
app.commandLine.appendSwitch('log-level', '3');

// ─── Resiliência contra erros não capturados ────────────────────
process.on('uncaughtException', (error) => {
  obsLogger.error(
    'Exceção não capturada no main process',
    JSON.stringify({
      stackTrace: error.stack ?? 'indisponível',
      sourceModule: error.message?.match(/at\s+(\w+)\./)?.[1] ?? 'desconhecido',
      appState: {
        isReady: typeof app.isReady === 'function' ? app.isReady() : false,
        platform: process.platform,
        pid: process.pid,
        uptime: process.uptime(),
      },
      recoverable: false,
    }),
    error,
  );
});

process.on('unhandledRejection', (reason) => {
  const errorObj = reason instanceof Error ? reason : new Error(String(reason));
  obsLogger.error(
    'Promise rejeitada sem handler no main process',
    JSON.stringify({
      reason: reason instanceof Error ? reason.message : String(reason),
      stackTrace: reason instanceof Error ? reason.stack : 'indisponível',
      appState: {
        isReady: typeof app.isReady === 'function' ? app.isReady() : false,
        platform: process.platform,
        pid: process.pid,
        uptime: process.uptime(),
      },
      recoverable: false,
    }),
    errorObj,
  );
});

/** Janela principal da aplicação */
let mainWindow: BrowserWindow | null = null;

// Registra protocolo customizado para deep link antes do app estar pronto
const authManager = AuthManager.getInstance();
authManager.registerProtocol();
logger.debug('Protocolo OAuth registrado');

// ─── Instâncias dos gerenciadores do modo híbrido ───────────────
const windowModeManager = WindowModeManager.getInstance();
const sessionSyncManager = SessionSyncManager.getInstance();

// Registra callback para atualizar referência da janela principal
// quando o WindowModeManager recriar o BrowserWindow (transições web ↔ nativo)
windowModeManager.onWindowCreated((window) => {
  mainWindow = window;
  logger.debug('Referência da janela principal atualizada via WindowModeManager');

  // Atualiza referência no UpdateManager para evitar 'Object has been destroyed'
  // quando emitUpdateAvailable tenta enviar IPC para janela destruída (audit 32)
  try {
    const um = UpdateManager.getInstance();
    um.setMainWindow(window);
  } catch {
    // UpdateManager pode não estar inicializado ainda no primeiro switchToWeb
  }

  window.on('closed', () => {
    mainWindow = null;
  });
});

// ─── Validação de origem para handlers da bridge desktop ────────

/**
 * Verifica se a URL de origem pertence ao domínio permitido (your-app-domain.example.com).
 * Utilizada pelos handlers IPC da bridge desktop para rejeitar requisições
 * de origens não autorizadas.
 *
 * @param url - URL completa do remetente (ex: https://your-app-domain.example.com/diagnostics)
 * @returns true se o hostname é exatamente your-app-domain.example.com, false caso contrário
 * @see Requisitos 2.3, 2.4
 */
export function isAllowedWebOrigin(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'your-app-domain.example.com';
  } catch {
    return false;
  }
}

// ─── Funções auxiliares para DiagnosticsRunner ──────────────────

/**
 * Verifica conectividade HTTP com um endpoint via HEAD request.
 * Utiliza `net.fetch` do Electron para respeitar certificate pinning.
 *
 * @param url - URL do endpoint a verificar
 * @param timeoutMs - Timeout em milissegundos
 * @returns Objeto com status da conexão e latência medida
 */
async function httpCheck(url: string, timeoutMs: number): Promise<{ ok: boolean; latencyMs: number }> {
  const start = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    await net.fetch(url, { method: 'HEAD', signal: controller.signal });
    clearTimeout(timer);
    return { ok: true, latencyMs: Date.now() - start };
  } catch {
    return { ok: false, latencyMs: Date.now() - start };
  }
}

/**
 * Verifica espaço livre em disco no diretório especificado.
 * Utiliza `fs.statfs` (Node.js 18+) para obter informações do filesystem.
 *
 * @param dirPath - Caminho do diretório a verificar
 * @returns Objeto com bytes livres disponíveis
 */
async function diskSpaceCheck(dirPath: string): Promise<{ freeBytes: number }> {
  const stats = await statfs(dirPath);
  return { freeBytes: stats.bavail * stats.bsize };
}

/**
 * Verifica certificado TLS de um domínio via tls.connect().
 * Retorna informações de validade, emissor e dias até expiração.
 *
 * @param domain - Domínio a verificar (ex: 'your-api-gateway.example.com')
 * @param port - Porta TLS (geralmente 443)
 * @returns Resultado da verificação TLS
 */
async function tlsCheck(domain: string, port: number): Promise<import('./diagnostics-runner').TLSCheckResult> {
  return new Promise((resolve) => {
    const socket = tls.connect({ host: domain, port, servername: domain, timeout: 10_000 }, () => {
      try {
        const cert = socket.getPeerCertificate();
        if (!cert || !cert.valid_to) {
          socket.destroy();
          resolve({ domain, valid: false, daysUntilExpiry: -1 });
          return;
        }

        const validTo = new Date(cert.valid_to);
        const validFrom = new Date(cert.valid_from);
        const now = new Date();
        const daysUntilExpiry = Math.floor((validTo.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

        socket.destroy();
        resolve({
          domain,
          valid: socket.authorized ?? true,
          daysUntilExpiry,
          issuer: cert.issuer?.O ?? cert.issuer?.CN ?? 'Desconhecido',
          validFrom: validFrom.toISOString(),
          validTo: validTo.toISOString(),
        });
      } catch {
        socket.destroy();
        resolve({ domain, valid: false, daysUntilExpiry: -1 });
      }
    });

    socket.on('error', () => {
      socket.destroy();
      resolve({ domain, valid: false, daysUntilExpiry: -1 });
    });

    socket.on('timeout', () => {
      socket.destroy();
      resolve({ domain, valid: false, daysUntilExpiry: -1 });
    });
  });
}

/**
 * Obtém hash de referência do servidor para verificação de integridade.
 *
 * @param version - Versão do app (ex: '1.0.28')
 * @param platform - Plataforma (ex: 'darwin')
 * @returns Hash SHA-256 de referência ou null se indisponível
 */
async function fetchReferenceHash(version: string, platform: string): Promise<string | null> {
  try {
    const platformMap: Record<string, string> = {
      darwin: 'mac',
      win32: 'win',
      linux: 'linux',
    };
    const platformKey = platformMap[platform] ?? platform;
    const url = `https://your-update-domain.example.com/desktop/v${version}/pisa-hashes/${platformKey}.json`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const response = await net.fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!response.ok) return null;

    const data = await response.json() as Record<string, string>;
    // Retorna o primeiro hash encontrado (o executável principal)
    const hashes = Object.values(data);
    return hashes.length > 0 ? hashes[0] : null;
  } catch {
    return null;
  }
}

// ─── Protocolo lexato-capture:// para servir arquivos de captura ──
// Registra como privilegiado antes do app estar pronto (requisito do Electron).
// Permite que o renderer acesse vídeos/screenshots via <video src="lexato-capture://captureId">
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'lexato-capture',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      // bypassCSP necessário porque o Chromium não reconhece schemes customizados
      // nas diretivas CSP (img-src, media-src). Sem bypass, o renderer bloqueia
      // requests para lexato-capture:// mesmo com o scheme listado na CSP.
      // Seguro: o handler só serve arquivos locais do diretório de capturas,
      // com sanitização de captureId (apenas alfanuméricos, hífens e underscores).
      bypassCSP: true,
    },
  },
]);
logger.debug('Esquema lexato-capture registrado como privilegiado');

// ─── Handler IPC: desktop:get-app-version (sincrono) ────────────
// Responde ao sendSync do preload-web.ts com a versao do app.
// Registrado antes de whenReady para estar disponivel quando o preload executar.
// Valida que o sender e o webContents da janela principal (nao um webContents arbitrario).
// Nao usa validateOrigin porque o preload executa durante o loading (data: URL),
// antes de your-app-domain.example.com ser carregado.
ipcMain.on(IPC_DESKTOP_BRIDGE.GET_APP_VERSION, (event) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  const currentMainWindow = windowModeManager.getMainWindow();
  if (!senderWindow || !currentMainWindow || senderWindow.id !== currentMainWindow.id) {
    logger.warn('desktop:GET_APP_VERSION rejeitado — sender não e a janela principal');
    event.returnValue = '';
    return;
  }
  event.returnValue = app.getVersion();
});

// ─── Handler IPC: desktop:start-capture (fire-and-forget) ───────
// Recebe pedido de captura do web app via preload-web.ts.
// Valida origem, verifica créditos, sincroniza sessão e transita para modo nativo.
ipcMain.on(IPC_DESKTOP_BRIDGE.START_CAPTURE, async (event) => {
  const senderUrl = event.sender.getURL();
  logger.debug('desktop:start-capture recebido de:', senderUrl);

  // Valida que a mensagem vem do domínio permitido (your-app-domain.example.com)
  if (!windowModeManager.validateOrigin(senderUrl)) {
    logger.warn('desktop:start-capture rejeitado — origem inválida:', senderUrl);
    return;
  }

  try {
    // Sincroniza sessão dos cookies ANTES de verificar — garante que os cookies
    // do Supabase sejam extraídos e armazenados no keychain
    let currentSession = await sessionSyncManager.syncNow();

    // Fallback: tenta cache em memória ou keychain via AuthManager
    if (!currentSession) {
      currentSession = await authManager.getToken();
    }

    if (!currentSession) {
      logger.error('desktop:start-capture — nenhuma sessão ativa encontrada');
      return;
    }

    // Verifica saldo de créditos antes de prosseguir
    const credits = await authManager.getCreditsBalance(currentSession.userId);

    if (credits.balance <= 0) {
      logger.debug('desktop:start-capture — créditos insuficientes');
      event.sender.send(IPC_DESKTOP_BRIDGE.INSUFFICIENT_CREDITS, { balance: credits.balance });
      return;
    }

    logger.debug('Sessão sincronizada, transitando para modo nativo...');

    // Transita para modo nativo — carrega PreCapturePage
    await windowModeManager.switchToNative('pre-capture');
    logger.debug('Transição para modo nativo (pre-capture) concluída');
  } catch (err) {
    logger.error('Erro no handler desktop:start-capture:', err);

    // Se a transição falhou e não há janela visível, restaura o modo web
    const currentWindow = windowModeManager.getMainWindow();
    if (!currentWindow || currentWindow.isDestroyed()) {
      logger.warn('desktop:start-capture — janela perdida após erro, restaurando modo web');
      try {
        await windowModeManager.switchToWeb('/');
      } catch (restoreErr) {
        logger.error('Falha ao restaurar modo web após erro:', restoreErr);
      }
    }
  }
});

// ─── Handler IPC: desktop:run-diagnostics (invoke/handle) ───────
// Executa diagnóstico completo dos subsistemas do Lexato Desktop.
// Valida origem (apenas your-app-domain.example.com), instancia DiagnosticsRunner
// com dependências reais e retorna relatório consolidado.
// Progresso em tempo real enviado via canal dedicado.
ipcMain.handle(IPC_DESKTOP_BRIDGE.RUN_DIAGNOSTICS, async (event) => {
  const senderUrl = event.senderFrame?.url ?? '';

  // Validação de origem — aceita apenas o domínio permitido
  if (!isAllowedWebOrigin(senderUrl)) {
    logger.warn('Requisição de diagnóstico rejeitada — origem inválida:', senderUrl);
    return null;
  }

  try {
    // PERF-02: Módulos carregados sob demanda — não bloqueiam o startup
    const [diagnosticsModule, hashModule, scannerModule, permissionsModule] = await Promise.all([
      getDiagnosticsRunner(),
      getHashWorker(),
      getProcessScanner(),
      getPermissionsChecker(),
    ]);

    const runner = new diagnosticsModule.DiagnosticsRunner({
      ntpClient: NTPClient.getInstance(),
      hashWorker: new hashModule.HashWorker(),
      processScanner: new scannerModule.ProcessScanner(),
      permissionsChecker: new permissionsModule.PermissionsChecker(),
      certificatePinningManager: CertificatePinningManager.getInstance(),
      httpCheck,
      diskSpaceCheck,
      updateManager: UpdateManager.getInstance(),
      tlsCheck,
      fetchReferenceHash,
    });

    const report = await runner.execute((progress) => {
      event.sender.send(IPC_DESKTOP_BRIDGE.DIAGNOSTICS_PROGRESS, progress);
    });

    // Persiste relatório no histórico local (máximo 5)
    if (report) {
      try {
        saveDiagnosticsReport(report);
      } catch (err) {
        logger.warn('Falha ao salvar histórico de diagnóstico:', err);
      }
    }

    return report;
  } catch (err) {
    logger.error('Erro ao executar diagnóstico:', err);
    return null;
  }
});

// ─── Handler IPC: desktop:open-permission-settings ──────────────
// Abre as configurações do SO na seção da permissão especificada.
// Valida origem (apenas your-app-domain.example.com) e permissionId contra lista fixa.
// Requisitos: 3.3, 3.4

/** IDs de permissão válidos para abertura de configurações do SO */
const VALID_PERMISSION_IDS: readonly PermissionId[] = [
  'screen_recording',
  'accessibility',
  'notifications',
  'screen_capture',
  'uac',
  'geolocation',
] as const;

ipcMain.handle(IPC_DESKTOP_BRIDGE.OPEN_PERMISSION_SETTINGS, async (event, permissionId: string) => {
  const senderUrl = event.senderFrame?.url ?? '';

  if (!isAllowedWebOrigin(senderUrl)) {
    logger.warn('open-permission-settings rejeitado — origem inválida:', senderUrl);
    return;
  }

  if (!VALID_PERMISSION_IDS.includes(permissionId as PermissionId)) {
    logger.warn('open-permission-settings rejeitado — permissionId inválido:', permissionId);
    return;
  }

  try {
    const permissionsModule = await getPermissionsChecker();
    const checker = new permissionsModule.PermissionsChecker();
    await checker.openSystemSettings(permissionId as PermissionId);
  } catch (err) {
    logger.error('Erro ao abrir configurações de permissão:', err);
  }
});

// ─── Handler IPC: desktop:get-geolocation ───────────────────────
// Obtém geolocalização do usuário via IP lookup no main process.
// Usa ip-api.com (gratuito, sem chave) como fonte primária.
// Retorna dados no formato GeoLocationData esperado pelo hook use-geolocation.
// Independente de permissões do navegador (CoreLocation/Google Geolocation API).
ipcMain.handle(IPC_DESKTOP_BRIDGE.GET_GEOLOCATION, async (event) => {
  const senderUrl = event.senderFrame?.url ?? '';

  if (!isAllowedWebOrigin(senderUrl)) {
    logger.warn('get-geolocation rejeitado — origem inválida:', senderUrl);
    return null;
  }

  try {
    // ip-api.com retorna dados completos de geolocalização por IP (gratuito para uso não-comercial)
    const response = await net.fetch(
      'http://ip-api.com/json/?fields=status,message,country,countryCode,region,regionName,city,zip,lat,lon,timezone,isp,org,as,query,mobile,proxy,hosting',
      { method: 'GET' },
    );

    if (!response.ok) {
      logger.warn('get-geolocation — ip-api.com retornou status:', response.status);
      return null;
    }

    const data = await response.json() as Record<string, unknown>;

    if (data.status !== 'success') {
      logger.warn('get-geolocation — ip-api.com retornou erro:', data.message);
      return null;
    }

    // Mapear para formato GeoLocationData do hook use-geolocation
    const geoData = {
      ip: data.query as string,
      country: data.country as string,
      countryCode: data.countryCode as string,
      region: data.regionName as string,
      city: data.city as string,
      latitude: data.lat as number,
      longitude: data.lon as number,
      isp: data.isp as string,
      source: 'ip-geolocation' as const,
      asn: data.as as string,
      asnOrg: data.org as string,
      ipType: data.hosting ? 'datacenter' as const
        : data.mobile ? 'mobile' as const
        : 'residential' as const,
      vpnDetected: (data.proxy as boolean) || false,
      postalCode: data.zip as string,
    };

    logger.debug('get-geolocation — dados obtidos com sucesso:', geoData.city, geoData.country);
    return geoData;
  } catch (err) {
    logger.error('Erro ao obter geolocalização:', err);
    return null;
  }
});

// ─── Menu da aplicação — pt-BR com atalhos nativos do macOS ──────────
// No macOS, atalhos de edição (Cmd+C/V/X/A/Z) são roteados pelo sistema
// de menus. Menu.setApplicationMenu(null) remove o menu e quebra esses
// atalhos. A solução é definir o menu completo com roles do Electron
// (mantém accelerators e ações nativas) e labels em pt-BR.
const isMac = process.platform === 'darwin';
const appMenu = Menu.buildFromTemplate([
  // Submenu do app (macOS) — primeiro item é sempre o menu do app
  ...(isMac
    ? [{
        label: app.name,
        submenu: [
          { role: 'about' as const, label: 'Sobre o Lexato' },
          {
            label: 'Buscar Atualizações...',
            click: async () => {
              try {
                const updateManager = UpdateManager.getInstance();
                const result = await updateManager.checkForUpdatesManual();
                if (result.updateAvailable && result.isDownloaded) {
                  // Update já baixado — aplica imediatamente
                  updateManager.applyUpdate();
                } else if (!result.updateAvailable) {
                  // Sem atualização disponível — informa o usuário
                  dialog.showMessageBox({
                    type: 'info',
                    title: 'Sem Atualizações',
                    message: 'Você está usando a versão mais recente do Lexato Desktop.',
                    detail: `Versão atual: ${result.currentVersion}`,
                    buttons: ['OK'],
                  });
                }
                // Se updateAvailable && !isDownloaded, o download está em andamento
                // e o modal será exibido automaticamente quando concluir
              } catch (err) {
                logger.error('Erro ao buscar atualizações manualmente:', err);
              }
            },
          },
          { type: 'separator' as const },
          { role: 'services' as const, label: 'Serviços' },
          { type: 'separator' as const },
          { role: 'hide' as const, label: 'Ocultar Lexato' },
          { role: 'hideOthers' as const, label: 'Ocultar Outros' },
          { role: 'unhide' as const, label: 'Mostrar Todos' },
          { type: 'separator' as const },
          { role: 'quit' as const, label: 'Sair do Lexato' },
        ],
      }]
    : []),
  // Submenu Editar
  {
    label: 'Editar',
    submenu: [
      { role: 'undo' as const, label: 'Desfazer' },
      { role: 'redo' as const, label: 'Refazer' },
      { type: 'separator' as const },
      { role: 'cut' as const, label: 'Recortar' },
      { role: 'copy' as const, label: 'Copiar' },
      { role: 'paste' as const, label: 'Colar' },
      ...(isMac
        ? [{ role: 'pasteAndMatchStyle' as const, label: 'Colar sem Formatação' }]
        : []),
      { role: 'delete' as const, label: 'Apagar' },
      { role: 'selectAll' as const, label: 'Selecionar Tudo' },
    ],
  },
  // Submenu Janela
  {
    label: 'Janela',
    submenu: [
      { role: 'minimize' as const, label: 'Minimizar' },
      { role: 'zoom' as const, label: 'Zoom' },
      ...(isMac
        ? [
            { type: 'separator' as const },
            { role: 'front' as const, label: 'Trazer Todas para Frente' },
          ]
        : [
            { role: 'close' as const, label: 'Fechar' },
          ]),
    ],
  },
  // Submenu Ajuda
  {
    label: 'Ajuda',
    submenu: [
      {
        label: 'Documentação',
        click: () => { shell.openExternal('https://www.lexato.com.br/docs'); },
      },
      {
        label: 'Suporte',
        click: () => { shell.openExternal('https://your-app-domain.example.com/suporte'); },
      },
    ],
  },
]);
Menu.setApplicationMenu(appMenu);

// ─── Geolocalização: injetar Google API Key para Windows/Linux ──────────
// No macOS, o Chromium usa CoreLocation (GPS nativo) e não precisa da chave.
// No Windows/Linux, o Chromium usa a Google Geolocation API (rede) que requer
// GOOGLE_API_KEY definida antes de qualquer janela ser aberta.
// A chave é buscada do backend via desktop-config-fetcher (cache 24h).
// Se indisponível, o fallback é geolocalização por IP (ip-api.com).
if (process.platform !== 'darwin') {
  fetchDesktopConfig().then((config) => {
    if (config?.googleGeolocationApiKey) {
      process.env.GOOGLE_API_KEY = config.googleGeolocationApiKey;
      logger.debug('Google API Key injetada para geolocalização (Windows/Linux)');
    }
  }).catch(() => {
    // Falha silenciosa — geolocalização por IP será usada como fallback
  });
}

// Inicialização da aplicação
app.whenReady().then(async () => {
  logger.debug('app.whenReady() — iniciando aplicação');

  // ─── Handler do protocolo lexato-capture:// ───────────────────
  // Serve arquivos de captura (vídeo .webm, screenshot .png) do diretório temporário.
  // URL format: lexato-capture://{captureId}
  // Busca: {CAPTURES_DIR}/{captureId}.webm ou {captureId}.png
  const capturesDir = path.join(os.tmpdir(), 'lexato-captures');
  protocol.handle('lexato-capture', (request) => {
    // Extrai captureId da URL: lexato-capture://captureId
    const url = new URL(request.url);
    const captureId = url.hostname || url.pathname.replace(/^\/+/, '');

    if (!captureId) {
      return new Response('ID de captura ausente', { status: 400 });
    }

    // Sanitiza captureId — permite apenas alfanuméricos, hífens e underscores
    if (!/^[\w-]+$/.test(captureId)) {
      return new Response('ID de captura inválido', { status: 400 });
    }

    // Tenta .webm primeiro (vídeo), depois _fullpage.png (screenshot fullpage), depois .png (screenshot legado)
    const webmPath = path.join(capturesDir, `${captureId}.webm`);
    const fullpagePngPath = path.join(capturesDir, `${captureId}_fullpage.png`);
    const pngPath = path.join(capturesDir, `${captureId}.png`);

    let filePath: string;
    let contentType: string;
    if (fs.existsSync(webmPath)) {
      filePath = webmPath;
      contentType = 'video/webm';
    } else if (fs.existsSync(fullpagePngPath)) {
      filePath = fullpagePngPath;
      contentType = 'image/png';
    } else if (fs.existsSync(pngPath)) {
      filePath = pngPath;
      contentType = 'image/png';
    } else {
      logger.warn(`lexato-capture: arquivo não encontrado para captureId=${captureId}`);
      return new Response('Arquivo de captura não encontrado', { status: 404 });
    }

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const rangeHeader = request.headers.get('Range');

    // ─── PERF-03: Helper para criar ReadableStream a partir de fs.createReadStream ──
    // Evita readFileSync que bloqueia o main process e carrega o arquivo inteiro em memória.
    // Reutilizado tanto para Range Requests quanto para requests completos.
    const createStreamResponse = (start?: number, end?: number): ReadableStream => {
      const nodeStream = fs.createReadStream(filePath, start !== undefined ? { start, end } : undefined);
      let closed = false;

      return new ReadableStream({
        start(controller) {
          nodeStream.on('data', (chunk: string | Buffer) => {
            if (!closed) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              try { controller.enqueue(buf); } catch { closed = true; }
            }
          });
          nodeStream.on('end', () => {
            if (!closed) {
              closed = true;
              try { controller.close(); } catch { /* já fechado */ }
            }
          });
          nodeStream.on('error', (err) => {
            if (!closed) {
              closed = true;
              try { controller.error(err); } catch { /* já fechado */ }
            }
          });
        },
        cancel() {
          closed = true;
          nodeStream.destroy();
        },
      });
    };

    // Suporte a Range Requests — necessário para seeking em <video>
    if (rangeHeader && contentType === 'video/webm') {
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (match) {
        const start = parseInt(match[1], 10);
        const end = match[2] ? parseInt(match[2], 10) : fileSize - 1;
        const chunkSize = end - start + 1;

        return new Response(createStreamResponse(start, end), {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Content-Length': String(chunkSize),
            'Accept-Ranges': 'bytes',
          },
        });
      }
    }

    // PERF-03: Request completo via streaming — não carrega arquivo inteiro em memória
    return new Response(createStreamResponse(), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(fileSize),
        'Accept-Ranges': 'bytes',
      },
    });
  });
  logger.debug('Handler do protocolo lexato-capture registrado');

  // ─── Handler de erros de certificado (macOS) ──────────────────
  // Intercepta erros de certificado do Chromium de forma graciosa.
  // Certificados com extensões malformadas no keychain do macOS
  // geram erros de parsing que não afetam a segurança real.
  // Este handler loga o erro e permite que a verificação padrão
  // do Chromium decida se a conexão é segura.
  app.on('certificate-error', (_event, _webContents, url, error, _certificate, callback) => {
    logger.warn(`Erro de certificado interceptado — URL: ${url}, Erro: ${error}`);

    // Se sessão de captura ativa, registra no log forense com timestamp NTP (Requisito 9.1, 9.3)
    const activeLogger = getActiveForensicLogger();
    if (activeLogger) {
      activeLogger.logEvent('capture_event', {
        event: 'certificate_error',
        timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
        details: JSON.stringify({ url, error, accepted: false }),
      });
    }

    // NÃO ignoramos o erro cegamente (isso seria inseguro).
    // Deixamos o Chromium rejeitar a conexão normalmente.
    // O callback(false) mantém o comportamento padrão seguro.
    callback(false);
  });

  // ─── Inicia SessionSyncManager (monitoramento de cookies) ─────
  sessionSyncManager.startMonitoring();
  logger.debug('SessionSyncManager — monitoramento de cookies iniciado');

  // ─── Inicia em modo web via WindowModeManager ─────────────────
  // Carrega your-app-domain.example.com em vez do index.html local.
  // O WindowModeManager cria o BrowserWindow internamente e notifica
  // via onWindowCreated callback (registrado acima).
  await windowModeManager.switchToWeb();
  logger.debug('Modo web iniciado — your-app-domain.example.com carregado');

  // ─── Intercepta getDisplayMedia() para captura de tela + áudio ──
  // Configura o handler que responde a navigator.mediaDevices.getDisplayMedia()
  // chamado pelo renderer. Captura apenas o conteúdo do WebContentsView (navegador embutido),
  // excluindo as barras de segurança e ação da interface do Lexato.
  // Se o captureView não estiver ativo, faz fallback para captura de tela inteira.
  // Adaptado para suportar captura de aplicativo externo (WhatsApp Desktop):
  // consulta ExternalWindowManager.isCapturing() antes do fluxo padrão.
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      // Se captura de aplicativo externo está ativa, retorna janela externa
      // Requisito 3.1 — setDisplayMediaRequestHandler adaptado para modo whatsapp_desktop
      const { getExternalWindowManager } = await import('./ipc-handlers');
      const externalWindowManager = getExternalWindowManager();
      if (externalWindowManager?.isCapturing()) {
        const sourceId = externalWindowManager.getSourceId();
        if (sourceId) {
          const sources = await desktopCapturer.getSources({ types: ['window'] });
          const source = sources.find(s => s.id === sourceId);
          if (source) {
            logger.debug(`setDisplayMediaRequestHandler — capturando janela externa: ${source.name} (sourceId=${sourceId})`);
            callback({ video: source });
            return;
          }
          logger.error(`setDisplayMediaRequestHandler — janela externa não encontrada: sourceId=${sourceId}`);
        }
        // Fallback: se janela não encontrada, rejeita
        callback({});
        return;
      }

      // Fluxo existente: captura WebContentsView (área de navegação)
      const activeCaptureView = getActiveCaptureView();
      if (activeCaptureView) {
        const frame = activeCaptureView.webContents.mainFrame;
        logger.debug('setDisplayMediaRequestHandler — capturando WebContentsView (apenas área de navegação)');
        callback({ video: frame, audio: 'loopback' });
        return;
      }

      // Fallback: captura tela inteira se não houver captureView ativo
      logger.warn('setDisplayMediaRequestHandler — captureView não ativo, usando fallback de tela inteira');
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      if (sources.length === 0) {
        logger.error('Nenhuma fonte de tela disponível para captura');
        callback({});
        return;
      }
      logger.debug('setDisplayMediaRequestHandler — fonte selecionada:', sources[0].name);
      callback({ video: sources[0], audio: 'loopback' });
    } catch (err) {
      logger.error('Erro no setDisplayMediaRequestHandler:', err);
      callback({});
    }
  });
  logger.debug('setDisplayMediaRequestHandler configurado');

  // ─── CORS bypass para Supabase customizado (your-supabase-domain.example.com) ──────
  // O Electron/Chromium bloqueia requests cross-origin do renderer
  // (your-app-domain.example.com -> your-supabase-domain.example.com) no nível de rede,
  // antes mesmo de enviar o request ao servidor.
  // Os headers Sec-Fetch-* indicam ao Chromium que é cross-site,
  // e o preflight OPTIONS falha com net::ERR_FAILED.
  //
  // Solução: modificar Sec-Fetch-* nos requests ao Supabase para
  // que o Chromium os trate como same-origin, e garantir que os
  // headers CORS estejam presentes nas respostas.
  const LEXATO_WEB_ORIGIN = 'https://your-app-domain.example.com';

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...details.responseHeaders };

    // CSP é definido apenas no mainFrame — sub-recursos herdam o CSP do documento
    if (details.resourceType !== 'mainFrame') {
      callback({ responseHeaders });
      return;
    }

    // ─── Determina o contexto da requisição ─────────────────────
    // 1. Modo web (your-app-domain.example.com): CSP permissiva para o web app Lexato
    // 2. Renderer nativo (file://, data:): CSP restritiva para proteger o renderer
    // 3. Sites externos (capture view, url-preview): preserva CSP original do site
    //    — não devemos injetar CSP restritiva em sites de terceiros que precisam
    //    carregar seus próprios recursos (imagens, CSS, scripts, fontes)

    const isWebMode = details.url.startsWith(LEXATO_WEB_ORIGIN);
    const isLocalRenderer = details.url.startsWith('file://') || details.url.startsWith('data:');

    if (isWebMode) {
      // CSP para modo web: permite your-app-domain.example.com + Supabase customizado
      const csp = [
        "default-src 'self' https://your-app-domain.example.com https://*.supabase.co https://your-supabase-domain.example.com",
        "script-src 'self' 'unsafe-inline' https://your-app-domain.example.com",
        "connect-src 'self' https://your-app-domain.example.com https://*.supabase.co wss://*.supabase.co https://your-supabase-domain.example.com wss://your-supabase-domain.example.com https://your-api-gateway.example.com",
        "img-src 'self' https: data: blob:",
        "style-src 'self' 'unsafe-inline' https://your-app-domain.example.com",
        "font-src 'self' https://your-app-domain.example.com data:",
        "media-src 'self' lexato-capture:",
        "frame-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
      ].join('; ');

      callback({
        responseHeaders: {
          ...responseHeaders,
          'Content-Security-Policy': [csp],
        },
      });
      return;
    }

    if (isLocalRenderer) {
      // CSP para modo nativo: restritivo, apenas 'self' + APIs necessárias
      const csp = "default-src 'self';" +
        " script-src 'self' 'unsafe-inline';" +
        " style-src 'self' 'unsafe-inline';" +
        " img-src 'self' https://www.google.com https://icons.duckduckgo.com data: blob:;" +
        " media-src 'self' blob: mediastream:;" +
        " connect-src 'self' https://your-api-gateway.example.com https://*.supabase.co wss://*.supabase.co https://your-supabase-domain.example.com wss://your-supabase-domain.example.com https://api.ipify.org;" +
        " font-src 'self';" +
        " object-src 'none';" +
        " base-uri 'self'";

      callback({
        responseHeaders: {
          ...responseHeaders,
          'Content-Security-Policy': [csp],
        },
      });
      return;
    }

    // Sites externos (capture view, url-preview, etc.):
    // Preserva headers originais — não injeta CSP da Lexato.
    // Remove apenas frame-ancestors que impediria embedding em WebContentsView.
    const existingCsp = responseHeaders['Content-Security-Policy'] ?? responseHeaders['content-security-policy'];
    if (existingCsp) {
      const cleaned = existingCsp.map((policy: string) =>
        policy.replace(/frame-ancestors\s+[^;]*(;|$)/gi, '').trim()
      ).filter(Boolean);
      if (cleaned.length > 0) {
        responseHeaders['Content-Security-Policy'] = cleaned;
      } else {
        delete responseHeaders['Content-Security-Policy'];
        delete responseHeaders['content-security-policy'];
      }
    }
    callback({ responseHeaders });
  });
  logger.debug('CSP global e CORS bypass configurados');

  // ─── Permission Request Handler ───────────────────────────
  // Permite permissões necessárias para captura, clipboard e geolocalização forense.
  // Nega notificações e todas as demais.
  // clipboard-read e clipboard-sanitized-write são necessários para que
  // navigator.clipboard funcione no sandbox do Electron (Ctrl+C/V e botão "Copiar Relatório").
  // geolocation é necessário para enriquecimento forense com coordenadas precisas.
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback) => {
      const allowed = [
        'media',
        'display-capture',
        'clipboard-read',
        'clipboard-sanitized-write',
        'geolocation',
      ].includes(permission);
      callback(allowed);
    },
  );
  logger.debug('Permission Request Handler configurado');

  // ─── Permission Check Handler ─────────────────────────────
  // Complementa o setPermissionRequestHandler para tratamento completo
  // de permissões. O Electron requer ambos os handlers para que
  // verificações síncronas de permissão (ex: clipboard) funcionem
  // corretamente no sandbox do Chromium.
  session.defaultSession.setPermissionCheckHandler(
    (_webContents, permission) => {
      const allowed = [
        'media',
        'display-capture',
        'clipboard-read',
        'clipboard-sanitized-write',
        'geolocation',
      ].includes(permission);
      return allowed;
    },
  );
  logger.debug('Permission Check Handler configurado');

  registerIpcHandlers();
  registerDiagnosticsHandlers();
  logger.debug('IPC handlers registrados');

  // Inicializa certificate pinning antes de qualquer conexão HTTPS (Requisito 18.1)
  const pinningManager = CertificatePinningManager.getInstance();
  pinningManager.initialize();
  logger.debug('Certificate pinning inicializado');

  // Tenta restaurar sessão existente do keychain (fallback para sessões anteriores)
  logger.debug('Restaurando sessão do keychain...');
  const restoredToken = await authManager.restoreSession();
  logger.debug('Sessão restaurada (ou inexistente)');

  // ─── Limpeza do cache PISA no startup ──────────────────────────
  // Remove o cache local de hashes de referência para forçar consulta
  // fresca ao servidor na próxima captura. Garante que após auto-update,
  // o PISA não use hashes stale da versão anterior.
  try {
    const pisaCachePath = path.join(os.tmpdir(), '.lexato-hash-cache.json');
    if (fs.existsSync(pisaCachePath)) {
      fs.unlinkSync(pisaCachePath);
      logger.debug('Cache PISA local removido no startup');
    }
  } catch {
    // Falha silenciosa — cache será limpo na próxima execução do PISA
  }

  // ─── Auto-update: verifica atualizações ao iniciar ────────────
  // Inicializa o UpdateManager para verificar e baixar atualizações
  // automaticamente em background. Com code signing Apple, o macOS
  // aceita os binários atualizados sem bloqueio do Gatekeeper.
  try {
    const { UpdateManager } = await import('./update-manager');
    const updateManager = UpdateManager.getInstance();
    updateManager.initialize();
    logger.debug('UpdateManager inicializado — verificação de atualizações em background');

    // Registra handlers IPC para controle de atualizações via bridge desktop
    const { registerUpdateHandlers } = await import('./ipc-update-handlers');
    registerUpdateHandlers();
  } catch (updateErr) {
    logger.error('Falha ao inicializar UpdateManager (não-bloqueante):', updateErr);
  }

  // Inicia listener de notificações nativas se houver sessão ativa
  if (restoredToken) {
    DesktopNotificationManager.getInstance()
      .start(restoredToken.userId)
      .catch((err) => logger.error('Falha ao iniciar listener de notificações:', err));
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      windowModeManager.switchToWeb().catch((err) => {
        logger.error('Erro ao recriar janela no activate:', err);
      });
    }
  });
});

app.on('window-all-closed', () => {
  // No macOS, apps continuam ativos mesmo sem janelas abertas.
  // Exceção: se há um update baixado aguardando instalação (autoInstallOnAppQuit),
  // o app DEVE encerrar para que o ShipIt (Squirrel.Mac) possa substituir o .app bundle.
  if (process.platform === 'darwin') {
    const updateManager = UpdateManager.getInstance();
    if (updateManager.isUpdateDownloaded()) {
      logger.warn('[AUTO-UPDATE] macOS window-all-closed: update baixado — chamando app.quit() para ShipIt', {
        currentVersion: app.getVersion(),
        pid: process.pid,
      });
      app.quit();
    } else {
      logger.debug('macOS window-all-closed: sem update pendente — app permanece ativo');
    }
    return;
  }

  // Durante transições de modo (web → nativo ou vice-versa), a janela antiga
  // é destruída e uma nova é criada. Nesse intervalo, window-all-closed dispara
  // mas o app NÃO deve encerrar — a nova janela está sendo preparada.
  if (windowModeManager.isTransitioning()) {
    logger.debug('window-all-closed ignorado — transição de modo em andamento');
    return;
  }

  app.quit();
});

export { mainWindow };
