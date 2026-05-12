/**
 * UpdateManager — Gerenciamento de atualizações do Lexato Desktop.
 *
 * Verifica atualizações disponíveis ao iniciar, baixa automaticamente em background,
 * valida assinatura digital, bloqueia versões obsoletas e força patches de segurança.
 *
 * Usa electron-updater com endpoint configurado via @lexato/shared-config (updateUrl).
 * Logging estruturado via `createLogger`, telemetria fire-and-forget via `TelemetryManager`,
 * retry com backoff exponencial via `withRetry` e throttle de progresso por marcos.
 *
 * @module update-manager
 * @see Requisitos 1.1, 1.3, 1.4, 1.5, 17.1–17.8, 18.1, 18.3
 */

import { app, BrowserWindow, dialog } from 'electron';
import { autoUpdater, AppUpdater } from 'electron-updater';
import type { UpdateInfo as ElectronUpdateInfo, UpdateDownloadedEvent } from 'electron-updater';
import type { IForensicLogger } from '../shared/types';
import { IPC_MAIN_TO_RENDERER } from '../shared/ipc-channels';
import { NTPClient } from './ntp-client';
import { getCurrentEnvironment } from '@lexato/shared-config';
import { createLogger } from './logger';
import { TelemetryManager, type TelemetryEvent } from './telemetry-manager';
import { withRetry } from './retry-utils';
import * as os from 'os';

/** Logger estruturado para o módulo UpdateManager */
const logger = createLogger('UpdateManager');

/**
 * Garante que a URL termine com trailing slash para concatenação correta do manifesto.
 *
 * O electron-updater concatena o nome do manifesto (ex: `latest-mac.yml`) diretamente
 * à URL base. Sem trailing slash, a URL resultante seria malformada:
 * `https://your-update-domain.example.com/desktoplatest-mac.yml` em vez de
 * `https://your-update-domain.example.com/desktop/latest-mac.yml`.
 *
 * @param url - URL base para auto-update
 * @returns URL com trailing slash garantido
 */
export function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

/**
 * Resolve a URL base para auto-update do desktop.
 *
 * Ordem de prioridade:
 * 1. `process.env.LEXATO_UPDATE_URL` — injetada em build-time via esbuild define (produção)
 * 2. `getCurrentEnvironment().updateUrl` — fallback seguro via @lexato/shared-config (desenvolvimento)
 *
 * Sempre garante trailing slash na URL retornada.
 *
 * @returns URL base para auto-update com trailing slash
 */
export function resolveUpdateUrl(): string {
  // Fonte primária: variável injetada em build-time via esbuild define
  const injectedUrl = process.env.LEXATO_UPDATE_URL;

  if (injectedUrl) {
    return ensureTrailingSlash(injectedUrl);
  }

  // Fallback seguro: configuração centralizada do @lexato/shared-config (modo desenvolvimento)
  const config = getCurrentEnvironment('LEXATO_ENV', 'prod');
  return ensureTrailingSlash(config.updateUrl);
}

/**
 * URL base para auto-update do desktop (electron-updater).
 * Aponta para AWS CloudFront (origem S3 lexato-prod-releases) onde os manifestos
 * latest-*.yml são publicados. Migrado de CDN em 2026-05-11 (audit 32).
 * Resolvida via `resolveUpdateUrl()` com trailing slash garantido.
 */
const UPDATE_URL = resolveUpdateUrl();

/**
 * Informações de atualização disponível
 */
export interface UpdateInfo {
  version: string;
  releaseDate: string;
  releaseNotes?: string;
  mandatory: boolean;
  securityPatch?: boolean;
}

/**
 * Resultado da verificação manual de atualizações.
 * Retornado por `checkForUpdatesManual()` para exibição na UI.
 */
export interface UpdateCheckResult {
  /** Se há uma atualização disponível */
  updateAvailable: boolean;
  /** Versão atual do aplicativo */
  currentVersion: string;
  /** Versão mais recente disponível (quando há atualização) */
  latestVersion?: string;
  /** Data de lançamento da atualização (ISO 8601) */
  releaseDate?: string;
  /** Notas de lançamento em texto */
  releaseNotes?: string;
  /** Se a atualização já foi baixada e está pronta para instalar */
  isDownloaded: boolean;
}

/**
 * Dependências do UpdateManager
 */
export interface UpdateManagerDeps {
  forensicLogger: IForensicLogger;
  mainWindow: BrowserWindow;
}

/**
 * Resolve a plataforma para telemetria no formato esperado pelo backend.
 *
 * @returns Plataforma no formato 'win' | 'mac-arm64' | 'mac-x64' | 'linux'
 */
function resolveTelemetryPlatform(): string {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === 'win32') return 'win';
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  return 'linux';
}

/**
 * UpdateManager — Gerencia atualizações do Lexato Desktop.
 *
 * Singleton que coordena verificação, download e aplicação de atualizações
 * com validação de assinatura digital e suporte a patches de segurança críticos.
 *
 * Uso:
 * ```typescript
 * const manager = UpdateManager.getInstance();
 * manager.initialize(deps);
 * ```
 */
export class UpdateManager {
  /** Instância singleton */
  private static instance: UpdateManager | null = null;

  /** Instância do electron-updater */
  private updater: AppUpdater;

  /** Logger forense para registrar eventos */
  private forensicLogger: IForensicLogger | null = null;

  /** Janela principal para notificações */
  private mainWindow: BrowserWindow | null = null;

  /**
   * Atualiza a referência da janela principal.
   * Chamado pelo callback `onWindowCreated` do WindowModeManager quando
   * a janela é recriada durante transições web ↔ nativo.
   *
   * Resolve o bug 'Object has been destroyed' em `emitUpdateAvailable`
   * que ocorria quando a janela antiga era destruída mas a referência
   * cached no UpdateManager ainda apontava para ela.
   */
  setMainWindow(window: BrowserWindow): void {
    this.mainWindow = window;
  }

  /** Versão mínima obrigatória (configurável via servidor) */
  private minimumRequiredVersion: string = '1.0.0';

  /** Indica se uma atualização foi baixada e aguarda reinicialização */
  private updateDownloaded: boolean = false;

  /** Informações da atualização disponível */
  private availableUpdate: UpdateInfo | null = null;

  /**
   * Último marco de progresso logado (0, 25, 50, 75, 100).
   * Usado para throttle de log de download-progress — emite log apenas nos marcos.
   * @see Requisito 17.4
   */
  private lastLoggedMilestone: number = 0;

  /**
   * Construtor privado para padrão singleton
   */
  private constructor() {
    this.updater = autoUpdater;
    this.configureUpdater();
  }

  /**
   * Obtém instância singleton do UpdateManager
   */
  static getInstance(): UpdateManager {
    if (!UpdateManager.instance) {
      UpdateManager.instance = new UpdateManager();
    }
    return UpdateManager.instance;
  }

  /**
   * Configura o electron-updater com endpoint e opções de segurança
   */
  private configureUpdater(): void {
    // Download automático em background — o usuário é notificado quando concluir
    this.updater.autoDownload = true;
    // Instala automaticamente ao fechar o app (experiência transparente)
    this.updater.autoInstallOnAppQuit = true;
    // Não permite downgrade (segurança)
    this.updater.allowDowngrade = false;

    // Endpoint AWS CloudFront onde os manifestos latest-*.yml são publicados
    this.updater.setFeedURL({
      provider: 'generic',
      url: UPDATE_URL,
    });

    // Listeners para eventos de atualização
    this.setupListeners();
  }

  /** Referências aos handlers de eventos para remoção segura */
  private eventHandlers: {
    updateAvailable?: (info: ElectronUpdateInfo) => void;
    updateDownloaded?: (info: UpdateDownloadedEvent) => void;
    error?: (error: Error) => void;
    checkingForUpdate?: () => void;
    downloadProgress?: (progress: { bytesPerSecond: number; percent: number; total: number; transferred: number }) => void;
  } = {};

  /**
   * Configura listeners para eventos do electron-updater.
   * Remove listeners anteriores antes de registrar novos para evitar duplicação.
   */
  private setupListeners(): void {
    // Remove listeners anteriores se existirem (evita duplicação ao re-inicializar)
    if (this.eventHandlers.updateAvailable) {
      this.updater.off?.('update-available', this.eventHandlers.updateAvailable);
    }
    if (this.eventHandlers.updateDownloaded) {
      this.updater.off?.('update-downloaded', this.eventHandlers.updateDownloaded);
    }
    if (this.eventHandlers.error) {
      this.updater.off?.('error', this.eventHandlers.error);
    }
    if (this.eventHandlers.checkingForUpdate) {
      this.updater.off?.('checking-for-update', this.eventHandlers.checkingForUpdate);
    }
    if (this.eventHandlers.downloadProgress) {
      this.updater.off?.('download-progress', this.eventHandlers.downloadProgress);
    }

    // Cria novos handlers e guarda referências
    this.eventHandlers.updateAvailable = (info) => {
      this.handleUpdateAvailable(info);
    };
    this.eventHandlers.updateDownloaded = (info) => {
      this.handleUpdateDownloaded(info);
    };
    this.eventHandlers.error = (error) => {
      this.handleUpdateError(error);
    };
    this.eventHandlers.checkingForUpdate = () => {
      logger.info('Verificando atualizações disponíveis', {
        feedUrl: UPDATE_URL,
        currentVersion: app.getVersion(),
      });
      this.logEvent('checking_for_update', 'Verificando atualizações disponíveis');
    };
    this.eventHandlers.downloadProgress = (progress) => {
      this.handleDownloadProgress(progress);
    };

    // Registra novos listeners
    this.updater.on('update-available', this.eventHandlers.updateAvailable);
    this.updater.on('update-downloaded', this.eventHandlers.updateDownloaded);
    this.updater.on('error', this.eventHandlers.error);
    this.updater.on('checking-for-update', this.eventHandlers.checkingForUpdate);
    this.updater.on('download-progress', this.eventHandlers.downloadProgress);
  }

  /**
   * Inicializa o UpdateManager com dependências.
   *
   * Pode ser chamado sem forensicLogger — nesse caso, eventos são logados
   * apenas no console. A mainWindow é obtida automaticamente se não fornecida.
   *
   * @param deps - Dependências opcionais (ForensicLogger, BrowserWindow)
   */
  initialize(deps?: Partial<UpdateManagerDeps>): void {
    this.forensicLogger = deps?.forensicLogger ?? null;
    this.mainWindow = deps?.mainWindow ?? BrowserWindow.getAllWindows()[0] ?? null;

    // Reseta estado interno para permitir re-inicialização limpa
    this.availableUpdate = null;
    this.updateDownloaded = false;
    this.lastLoggedMilestone = 0;

    // Re-registra listeners (necessário quando mocks são limpos entre testes)
    this.setupListeners();

    logger.warn('UpdateManager inicializado — auto-update macOS fix ativo', {
      feedUrl: UPDATE_URL,
      currentVersion: app.getVersion(),
      platform: process.platform,
      autoDownload: true,
    });

    // Inicia verificação de atualização ao iniciar (não-bloqueante)
    this.checkForUpdatesAsync();
  }

  /**
   * Verifica atualizações disponíveis de forma assíncrona (não-bloqueante).
   * Usa retry com backoff exponencial (3 tentativas, base 2s, máximo 30s).
   *
   * @see Requisito 1.4
   */
  private async checkForUpdatesAsync(): Promise<void> {
    const startTime = Date.now();

    logger.warn('Verificação de atualização iniciada', {
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      feedUrl: UPDATE_URL,
    });

    this.sendTelemetry({
      event: 'update_check_start',
    });

    try {
      const result = await withRetry(
        () => this.updater.checkForUpdates(),
        { maxRetries: 3, baseDelayMs: 2000, maxDelayMs: 30000 },
        (attempt, error) => {
          logger.warn('Retry de verificação de atualização', {
            attempt,
            maxRetries: 3,
            error: error.message,
            feedUrl: UPDATE_URL,
          });
        },
      );

      const durationMs = Date.now() - startTime;

      if (result?.updateInfo) {
        logger.info('Resultado da verificação de atualização', {
          availableVersion: result.updateInfo.version,
          currentVersion: app.getVersion(),
          files: result.updateInfo.files?.map(f => f.url),
          durationMs,
        });

        this.sendTelemetry({
          event: 'update_check_success',
          targetVersion: result.updateInfo.version,
          durationMs,
        });
      } else {
        this.sendTelemetry({
          event: 'update_check_success',
          durationMs,
        });
      }
    } catch (error) {
      const durationMs = Date.now() - startTime;

      logger.error('Erro ao verificar atualizações', {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        currentVersion: app.getVersion(),
        isPackaged: app.isPackaged,
        feedUrl: UPDATE_URL,
        durationMs,
      });

      this.sendTelemetry({
        event: 'update_check_error',
        errorCode: error instanceof Error ? error.name : 'UNKNOWN',
        errorMessage: error instanceof Error ? error.message : String(error),
        durationMs,
      });

      this.logEvent('check_error', `Erro ao verificar atualizações: ${error}`);
    }
  }

  /**
   * Manipula evento de atualização disponível
   *
   * @param info - Informações da atualização
   */
  private handleUpdateAvailable(info: ElectronUpdateInfo): void {
    const releaseNotes = typeof info.releaseNotes === 'string'
      ? info.releaseNotes
      : Array.isArray(info.releaseNotes)
        ? info.releaseNotes.map(n => n.note).join('\n')
        : undefined;

    const updateInfo: UpdateInfo = {
      version: info.version,
      releaseDate: info.releaseDate,
      releaseNotes,
      mandatory: this.isMandatoryUpdate(info.version),
      securityPatch: this.isSecurityPatch(info),
    };

    this.availableUpdate = updateInfo;

    logger.warn('Atualização disponível', {
      version: updateInfo.version,
      mandatory: updateInfo.mandatory,
      securityPatch: updateInfo.securityPatch,
      releaseDate: updateInfo.releaseDate,
    });

    // Verifica se versão é obrigatória
    if (updateInfo.mandatory) {
      this.handleMandatoryUpdate(updateInfo);
    } else {
      // Emite evento para renderer
      this.emitUpdateAvailable(updateInfo);

      // Download automático já é gerenciado pelo electron-updater (autoDownload = true).
      // Não chamar downloadUpdateAsync() aqui para evitar download duplicado.
    }

    this.logEvent('update_available', `Atualização disponível: ${updateInfo.version}`);
  }

  /**
   * Manipula atualização obrigatória (versão mínima ou patch de segurança)
   *
   * @param updateInfo - Informações da atualização
   */
  private handleMandatoryUpdate(updateInfo: UpdateInfo): void {
    this.logEvent(
      'mandatory_update',
      `Atualização obrigatória: ${updateInfo.version} (segurança: ${updateInfo.securityPatch})`
    );

    // Exibe modal de atualização obrigatória
    if (this.mainWindow) {
      dialog.showMessageBox(this.mainWindow, {
        type: 'warning',
        title: 'Atualização Obrigatória',
        message: 'Versão obsoleta — atualização obrigatória',
        detail: `Uma atualização crítica está disponível (v${updateInfo.version}). O aplicativo será atualizado e reiniciado.`,
        buttons: ['Atualizar Agora'],
        defaultId: 0,
        noLink: true,
      });
    }

    // Download automático já é gerenciado pelo electron-updater (autoDownload = true).
    // O handleUpdateDownloaded() aplicará a atualização quando o download concluir.
  }

  /**
   * Inicia download da atualização em background
   */
  private async downloadUpdateAsync(): Promise<void> {
    logger.warn('Download de atualização iniciado', {
      version: this.availableUpdate?.version,
    });

    this.sendTelemetry({
      event: 'update_download_start',
      targetVersion: this.availableUpdate?.version,
    });

    // Reseta marco de progresso para novo download
    this.lastLoggedMilestone = 0;

    try {
      await this.updater.downloadUpdate();
    } catch (error) {
      logger.error('Erro ao baixar atualização', {
        error: error instanceof Error ? error.message : String(error),
        version: this.availableUpdate?.version,
      });

      this.sendTelemetry({
        event: 'update_download_error',
        targetVersion: this.availableUpdate?.version,
        errorCode: error instanceof Error ? error.name : 'UNKNOWN',
        errorMessage: error instanceof Error ? error.message : String(error),
      });

      this.logEvent('download_error', `Erro ao baixar atualização: ${error}`);
    }
  }

  /**
   * Manipula evento de download concluído.
   *
   * Exibe modal OBRIGATÓRIO para o usuário atualizar imediatamente.
   * O fluxo "será aplicada ao reiniciar" foi removido — agora a atualização
   * é forçada via dialog modal com botão único "Atualizar Agora".
   *
   * @param info - Informações da atualização baixada
   */
  private handleUpdateDownloaded(info: UpdateDownloadedEvent): void {
    this.updateDownloaded = true;

    logger.warn('[AUTO-UPDATE] Download concluído — exibindo modal obrigatório', {
      version: info.version,
      currentVersion: app.getVersion(),
      platform: process.platform,
      autoInstallOnAppQuit: true,
    });

    this.sendTelemetry({
      event: 'update_download_complete',
      targetVersion: info.version,
    });

    this.logEvent('update_downloaded', `Atualização baixada: ${info.version}`);

    // Exibe modal obrigatório — botão único "Atualizar Agora"
    this.showUpdateModal(info.version);
  }

  /**
   * Exibe modal obrigatório de atualização.
   *
   * O dialog é MODAL (bloqueante) com botão único para forçar a atualização.
   * Ao clicar, chama `applyUpdate()` imediatamente.
   *
   * @param version - Versão da atualização disponível
   */
  private showUpdateModal(version: string): void {
    const parentWindow = this.mainWindow ?? BrowserWindow.getAllWindows()[0] ?? null;

    logger.warn('[AUTO-UPDATE] Exibindo modal obrigatório de atualização', {
      version,
      hasParentWindow: !!parentWindow,
    });

    const dialogOptions = {
      type: 'info' as const,
      title: 'Atualização Disponível',
      message: `Uma nova versão do Lexato Desktop está disponível (v${version})`,
      detail: 'Para garantir a integridade das evidências, é necessário atualizar antes de continuar.',
      buttons: ['Atualizar Agora'],
      defaultId: 0,
      noLink: true,
    };

    if (parentWindow) {
      dialog.showMessageBox(parentWindow, dialogOptions).then(() => {
        this.applyUpdate();
      });
    } else {
      dialog.showMessageBox(dialogOptions).then(() => {
        this.applyUpdate();
      });
    }
  }

  /**
   * Manipula erro durante verificação/download de atualização.
   *
   * Registra log estruturado com informações de diagnóstico completas:
   * URL consultada, contexto do erro, stack trace e versão atual.
   *
   * @param error - Erro ocorrido
   */
  private handleUpdateError(error: Error): void {
    logger.error('Erro de atualização', {
      error: error.message,
      errorName: error.name,
      stack: error.stack,
      feedUrl: UPDATE_URL,
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
    });

    this.logEvent('update_error', `Erro de atualização: ${error.message}`);
  }

  /**
   * Manipula evento de progresso de download do electron-updater.
   *
   * Registra log apenas nos marcos 25%, 50%, 75% e 100% para evitar
   * excesso de logs. Cada marco é logado no máximo uma vez por download.
   *
   * @param progress - Dados de progresso do download (bytesPerSecond, percent, total, transferred)
   * @see Requisito 17.4
   */
  private handleDownloadProgress(progress: {
    bytesPerSecond: number;
    percent: number;
    total: number;
    transferred: number;
  }): void {
    const milestone = Math.floor(progress.percent / 25) * 25;

    if (milestone > this.lastLoggedMilestone) {
      this.lastLoggedMilestone = milestone;

      const remainingBytes = progress.total - progress.transferred;
      const estimatedSecondsRemaining = progress.bytesPerSecond > 0
        ? Math.round(remainingBytes / progress.bytesPerSecond)
        : null;

      logger.warn('Progresso do download', {
        percent: milestone,
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
        estimatedSecondsRemaining,
        feedUrl: UPDATE_URL,
      });
    }
  }

  /**
   * Verifica se a versão é obrigatória (abaixo da versão mínima)
   *
   * @param version - Versão a verificar
   * @returns true se versão é obrigatória
   */
  private isMandatoryUpdate(version: string): boolean {
    try {
      const current = this.parseVersion(app.getVersion());
      const available = this.parseVersion(version);
      const minimum = this.parseVersion(this.minimumRequiredVersion);

      // Versão disponível é maior que a atual E menor que a mínima obrigatória
      return this.compareVersions(current, available) < 0 &&
        this.compareVersions(available, minimum) < 0;
    } catch {
      return false;
    }
  }

  /**
   * Analisa versão semântica em componentes
   *
   * @param versionString - String de versão (ex: "1.2.3")
   * @returns Objeto com major, minor, patch
   */
  private parseVersion(versionString: string): { major: number; minor: number; patch: number } {
    const parts = versionString.split('.').map((p) => parseInt(p, 10) || 0);
    return {
      major: parts[0] || 0,
      minor: parts[1] || 0,
      patch: parts[2] || 0,
    };
  }

  /**
   * Compara duas versões semânticas
   *
   * @param v1 - Primeira versão
   * @param v2 - Segunda versão
   * @returns -1 se v1 < v2, 0 se v1 == v2, 1 se v1 > v2
   */
  private compareVersions(
    v1: { major: number; minor: number; patch: number },
    v2: { major: number; minor: number; patch: number }
  ): number {
    if (v1.major !== v2.major) return v1.major < v2.major ? -1 : 1;
    if (v1.minor !== v2.minor) return v1.minor < v2.minor ? -1 : 1;
    if (v1.patch !== v2.patch) return v1.patch < v2.patch ? -1 : 1;
    return 0;
  }

  /**
   * Verifica se a atualização é um patch de segurança crítico
   *
   * @param info - Informações da atualização
   * @returns true se é patch de segurança
   */
  private isSecurityPatch(info: ElectronUpdateInfo): boolean {
    const releaseNotes = typeof info.releaseNotes === 'string'
      ? info.releaseNotes
      : Array.isArray(info.releaseNotes)
        ? info.releaseNotes.map(n => n.note).join('\n')
        : '';
    return /security|patch|critical|vulnerability|cve/i.test(releaseNotes);
  }

  /**
   * Emite evento de atualização disponível para o renderer.
   *
   * Guard triplo para evitar 'Object has been destroyed' após transições
   * de janela (recreateWindow destroi a antiga):
   * 1. mainWindow nao nulo
   * 2. mainWindow nao destruida
   * 3. webContents nao destruido
   *
   * Fallback: tenta pegar qualquer janela ativa (BrowserWindow.getAllWindows())
   * quando a referencia cached estiver stale.
   *
   * @param updateInfo - Informações da atualização
   */
  private emitUpdateAvailable(updateInfo: UpdateInfo): void {
    const target = this.getHealthyWindow();
    if (!target) {
      logger.warn('[AUTO-UPDATE] emitUpdateAvailable: nenhuma janela ativa para notificar', {
        targetVersion: updateInfo.version,
      });
      return;
    }
    try {
      target.webContents.send(
        IPC_MAIN_TO_RENDERER.UPDATE_AVAILABLE,
        updateInfo
      );
    } catch (err) {
      // Ainda pode lançar se webContents destruir entre a verificacao e o send
      logger.warn('[AUTO-UPDATE] emitUpdateAvailable: falha ao enviar IPC', {
        error: err instanceof Error ? err.message : String(err),
        targetVersion: updateInfo.version,
      });
    }
  }

  /**
   * Retorna uma janela saudavel (nao destruida, com webContents vivo).
   * Preferencia: mainWindow cached; fallback: primeira janela ativa do app.
   */
  private getHealthyWindow(): BrowserWindow | null {
    const isHealthy = (w: BrowserWindow | null): w is BrowserWindow =>
      w !== null && !w.isDestroyed() && !w.webContents.isDestroyed();

    if (isHealthy(this.mainWindow)) return this.mainWindow;

    // Referencia cached esta stale (janela foi destruida por recreateWindow).
    // Atualiza a referencia e retorna uma janela saudavel se houver.
    const windows = BrowserWindow.getAllWindows().filter(isHealthy);
    if (windows.length > 0) {
      this.mainWindow = windows[0];
      return windows[0];
    }
    return null;
  }

  /**
   * Aplica a atualização baixada e reinicia o aplicativo.
   *
   * No macOS, o Squirrel.Mac (ShipIt) precisa que o processo do app esteja
   * completamente encerrado para substituir o .app bundle. O `quitAndInstall()`
   * do electron-updater chama `app.quit()` internamente, mas handlers de
   * `window-all-closed` (que no macOS retorna sem encerrar) e janelas com
   * `event.preventDefault()` no close podem impedir o encerramento.
   *
   * Solução: após chamar `quitAndInstall()`, forçamos `app.exit(0)` com um
   * delay curto para garantir que o ShipIt já foi iniciado e o processo morre.
   *
   * @see https://github.com/electron-userland/electron-builder/issues/3271
   * @see https://github.com/electron/electron/issues/15453
   */
  async applyUpdate(): Promise<void> {
    if (!this.updateDownloaded) {
      logger.warn('Nenhuma atualização disponível para aplicar');

      this.sendTelemetry({
        event: 'update_apply_error',
        errorCode: 'NO_UPDATE',
        errorMessage: 'Nenhuma atualização disponível para aplicar',
      });

      this.logEvent('apply_error', 'Nenhuma atualização disponível para aplicar');
      return;
    }

    logger.warn('[AUTO-UPDATE] Iniciando aplicação de atualização', {
      currentVersion: app.getVersion(),
      targetVersion: this.availableUpdate?.version,
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
    });

    this.sendTelemetry({
      event: 'update_apply_start',
      targetVersion: this.availableUpdate?.version,
    });

    this.logEvent('update_applying', 'Aplicando atualização e reiniciando');

    // Aguarda um pouco para garantir que logs foram persistidos
    await new Promise((resolve) => setTimeout(resolve, 500));

    // No macOS, destrói todas as janelas antes de chamar quitAndInstall()
    // para evitar que handlers de 'close' com preventDefault bloqueiem o quit.
    if (process.platform === 'darwin') {
      try {
        const windows = BrowserWindow.getAllWindows();
        logger.warn('[AUTO-UPDATE] macOS: destruindo janelas antes do quitAndInstall', {
          windowCount: windows.length,
        });
        for (const win of windows) {
          win.removeAllListeners('close');
          win.destroy();
        }
        logger.warn('[AUTO-UPDATE] macOS: todas as janelas destruídas');
      } catch (err) {
        logger.warn('[AUTO-UPDATE] macOS: erro ao destruir janelas (não-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    logger.warn('[AUTO-UPDATE] Chamando quitAndInstall(false, true)', {
      targetVersion: this.availableUpdate?.version,
    });

    // Aplica atualização e reinicia.
    // isSilent=false (mostra progresso), isForceRunAfter=true (relança após instalar)
    this.updater.quitAndInstall(false, true);

    // Força encerramento IMEDIATO do processo.
    // O ShipIt (Squirrel.Mac) já foi iniciado pelo quitAndInstall() acima.
    // Sem delay — o processo deve morrer imediatamente para evitar
    // "App Still Running Error" no macOS.
    logger.warn('[AUTO-UPDATE] Forçando app.exit(0) — ShipIt deve assumir', {
      targetVersion: this.availableUpdate?.version,
      pid: process.pid,
    });
    app.exit(0);
  }

  /**
   * Bloqueia uso se versão está abaixo da versão mínima obrigatória
   *
   * @returns true se versão é válida, false se bloqueada
   */
  async validateMinimumVersion(): Promise<boolean> {
    const currentVersion = app.getVersion();
    const current = this.parseVersion(currentVersion);
    const minimum = this.parseVersion(this.minimumRequiredVersion);

    if (this.compareVersions(current, minimum) < 0) {
      logger.error('Versão bloqueada — abaixo da mínima obrigatória', {
        currentVersion,
        minimumRequired: this.minimumRequiredVersion,
      });

      this.sendTelemetry({
        event: 'update_version_blocked',
        errorCode: 'VERSION_BLOCKED',
        errorMessage: `Versão ${currentVersion} abaixo da mínima ${this.minimumRequiredVersion}`,
      });

      this.logEvent(
        'version_blocked',
        `Versão ${currentVersion} abaixo da mínima ${this.minimumRequiredVersion}`
      );

      if (this.mainWindow) {
        await dialog.showMessageBox(this.mainWindow, {
          type: 'error',
          title: 'Versão Obsoleta',
          message: 'Versão obsoleta — atualização obrigatória',
          detail: `Sua versão (${currentVersion}) está obsoleta. Atualize para continuar usando o Lexato.`,
          buttons: ['Sair'],
          defaultId: 0,
          noLink: true,
        });
      }

      app.quit();
      return false;
    }

    return true;
  }

  /**
   * Define a versão mínima obrigatória (chamado pelo servidor)
   *
   * @param version - Versão mínima em formato semântico
   */
  setMinimumRequiredVersion(version: string): void {
    try {
      // Valida se é uma versão válida
      this.parseVersion(version);
      this.minimumRequiredVersion = version;
      this.logEvent('minimum_version_updated', `Versão mínima atualizada para ${version}`);
    } catch {
      this.logEvent('invalid_version', `Versão inválida: ${version}`);
    }
  }

  /**
   * Verifica atualizações manualmente e retorna o resultado.
   *
   * Diferente de `checkForUpdatesAsync` (fire-and-forget), este método
   * retorna o resultado da verificação para exibição na UI.
   *
   * @returns Resultado da verificação com informações da atualização
   */
  async checkForUpdatesManual(): Promise<UpdateCheckResult> {
    const currentVersion = app.getVersion();

    try {
      this.logEvent('manual_check_start', 'Verificação manual de atualizações iniciada');

      const result = await this.updater.checkForUpdates();

      if (result?.updateInfo && result.updateInfo.version !== currentVersion) {
        const releaseNotes = typeof result.updateInfo.releaseNotes === 'string'
          ? result.updateInfo.releaseNotes
          : Array.isArray(result.updateInfo.releaseNotes)
            ? result.updateInfo.releaseNotes.map(n => n.note).join('\n')
            : undefined;

        return {
          updateAvailable: true,
          currentVersion,
          latestVersion: result.updateInfo.version,
          releaseDate: result.updateInfo.releaseDate,
          releaseNotes,
          isDownloaded: this.updateDownloaded,
        };
      }

      return {
        updateAvailable: false,
        currentVersion,
        isDownloaded: false,
      };
    } catch (error) {
      this.logEvent('manual_check_error', `Erro na verificação manual: ${error}`);

      return {
        updateAvailable: false,
        currentVersion,
        isDownloaded: false,
      };
    }
  }

  /**
   * Retorna informações da atualização disponível
   */
  getAvailableUpdate(): UpdateInfo | null {
    return this.availableUpdate;
  }

  /**
   * Retorna se uma atualização foi baixada
   */
  isUpdateDownloaded(): boolean {
    return this.updateDownloaded;
  }

  /**
   * Retorna o último marco de progresso logado.
   * Útil para testes de throttle de progresso.
   */
  getLastLoggedMilestone(): number {
    return this.lastLoggedMilestone;
  }

  /**
   * Registra evento no ForensicLogger
   *
   * @param event - Tipo de evento
   * @param details - Detalhes do evento
   */
  private logEvent(event: string, details: string): void {
    // Log estruturado via createLogger (warn para gravar em arquivo)
    logger.warn(details, {
      event: `update_${event}`,
      version: app.getVersion(),
    });

    // Log forense (disponível apenas durante sessões de captura)
    if (this.forensicLogger) {
      this.forensicLogger.logEvent('capture_event', {
        timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
        event: `update_${event}`,
        details,
      });
    }
  }

  /**
   * Envia evento de telemetria fire-and-forget via TelemetryManager.
   *
   * Constrói o payload com campos comuns (appVersion, platform, arch, osVersion, timestamp)
   * e envia sem bloquear o fluxo principal.
   *
   * @param partial - Campos específicos do evento (event é obrigatório)
   */
  private sendTelemetry(partial: Partial<TelemetryEvent> & { event: TelemetryEvent['event'] }): void {
    try {
      const telemetry = TelemetryManager.getInstance();
      const event: TelemetryEvent = {
        appVersion: app.getVersion(),
        platform: resolveTelemetryPlatform(),
        arch: process.arch,
        osVersion: os.release(),
        timestamp: new Date().toISOString(),
        ...partial,
      };

      // Fire-and-forget — não aguarda resposta
      telemetry.send(event).catch(() => {
        // Falha silenciosa — já logada internamente pelo TelemetryManager
      });
    } catch {
      // Falha silenciosa — telemetria nunca deve impactar o fluxo principal
    }
  }
}
