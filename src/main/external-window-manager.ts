/**
 * ExternalWindowManager — Gerenciador de janelas de aplicativos externos.
 *
 * Encapsula todo o estado de captura externa (sourceId, modo ativo,
 * referências aos coletores) em vez de usar variáveis globais no main.ts.
 *
 * Responsabilidades:
 * - Detectar instalação e execução do WhatsApp Desktop
 * - Listar e identificar janelas via desktopCapturer
 * - Monitorar estado da janela (visível/minimizada/fechada) via polling
 * - Capturar screenshots periódicos e manuais com hash SHA-256
 * - Fornecer acessores (isCapturing, getSourceId) para o setDisplayMediaRequestHandler
 * - Cleanup centralizado de timers e estado
 *
 * @module external-window-manager
 * @see Requisitos 2.1, 2.2, 2.5, 2.6, 3.4, 3A.12, 10.6
 */

import { desktopCapturer, shell } from 'electron';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { createObservabilityLogger, type ObservabilityLogger } from './observability-logger';
import type { IForensicLogger, IHashWorker } from '../shared/types';
import type { ProcessScanner } from './process-scanner';
import type { NTPClient } from './ntp-client';

/** Logger estruturado do módulo com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('EXTERNAL_WINDOW');

// ─── Constantes ─────────────────────────────────────────────────

/** Intervalo de monitoramento da janela em milissegundos (5 segundos) */
const MONITOR_INTERVAL_MS = 5_000;

/** Intervalo de screenshots periódicos em milissegundos (15 segundos) */
const SCREENSHOT_INTERVAL_MS = 15_000;

/** Tamanho do thumbnail para listagem de janelas */
const LIST_THUMBNAIL_SIZE = { width: 320, height: 240 };

/** Nome do aplicativo para busca em processos e janelas */
const WHATSAPP_PROCESS_NAME = 'WhatsApp';

// ─── Caminhos de instalação por plataforma ──────────────────────

/**
 * Caminhos conhecidos de instalação do WhatsApp Desktop.
 * macOS: /Applications/WhatsApp.app
 * Windows: %LOCALAPPDATA%\WhatsApp ou %LOCALAPPDATA%\Programs\WhatsApp
 */
const INSTALL_PATHS: Record<string, string[]> = {
  darwin: ['/Applications/WhatsApp.app'],
  win32: [
    path.join(process.env.LOCALAPPDATA ?? '', 'WhatsApp'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'WhatsApp'),
  ],
};

/**
 * Caminhos do executável do WhatsApp Desktop para shell.openPath().
 * macOS: /Applications/WhatsApp.app
 * Windows: %LOCALAPPDATA%\WhatsApp\WhatsApp.exe
 */
const EXECUTABLE_PATHS: Record<string, string[]> = {
  darwin: ['/Applications/WhatsApp.app'],
  win32: [
    path.join(process.env.LOCALAPPDATA ?? '', 'WhatsApp', 'WhatsApp.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'WhatsApp', 'WhatsApp.exe'),
  ],
};

// ─── Interfaces ─────────────────────────────────────────────────

/**
 * Informações de uma janela externa detectada via desktopCapturer.
 *
 * @see Requisito 2.1 — Detecção e validação do WhatsApp Desktop
 */
export interface ExternalWindowInfo {
  /** Identificador da source do desktopCapturer (ex: "window:12345:0") */
  sourceId: string;
  /** Nome da janela conforme reportado pelo SO */
  name: string;
  /** Thumbnail da janela em Data URL (base64 PNG) */
  thumbnail: string;
  /** Ícone do aplicativo em Data URL, ou null se indisponível */
  appIcon: string | null;
}

/**
 * Metadados de um screenshot capturado (periódico ou manual).
 *
 * @see Requisito 3.4 — Screenshots periódicos hasheados
 */
export interface ScreenshotInfo {
  /** Caminho absoluto do arquivo PNG salvo */
  path: string;
  /** Hash SHA-256 do arquivo PNG (hexadecimal, 64 caracteres) */
  hash: string;
  /** Timestamp UTC (ISO 8601) com correção NTP */
  timestamp: string;
}

/**
 * Status da janela monitorada.
 *
 * @see Requisito 3.4 — Monitoramento contínuo da janela
 */
export type WindowStatus = 'visible' | 'minimized' | 'closed';

/**
 * Dependências injetáveis do ExternalWindowManager.
 * Segue o padrão de injeção de dependências do projeto (ScreenshotCaptureDeps, etc.).
 */
export interface ExternalWindowManagerDeps {
  /** Cliente NTP para timestamps corrigidos */
  ntpClient: NTPClient;
  /** Logger forense da sessão ativa */
  forensicLogger: IForensicLogger;
  /** Worker de hash SHA-256 em thread separada */
  hashWorker: IHashWorker;
  /** Scanner de processos para verificar execução */
  processScanner: ProcessScanner;
}

// ─── ExternalWindowManager ──────────────────────────────────────

/**
 * Gerenciador de janelas de aplicativos externos para captura forense.
 *
 * Encapsula todo o estado de captura externa, substituindo variáveis
 * globais no main.ts. O setDisplayMediaRequestHandler consulta
 * `isCapturing()` e `getSourceId()` para decidir qual source retornar.
 *
 * Ciclo de vida:
 * 1. Instanciar com dependências
 * 2. checkInstalled() / checkRunning() / listWindows() — pré-captura
 * 3. startCapture(sourceId) — ativa modo de captura
 * 4. startMonitoring() / startPeriodicScreenshots() — durante captura
 * 5. stop() — para timers, retorna screenshots
 * 6. cleanup() — reset completo do estado
 *
 * @see Requisitos 2.1, 2.2, 2.5, 2.6, 3.4, 8.7, 10.6
 */
export class ExternalWindowManager {
  // ─── Estado encapsulado ─────────────────────────────────────

  /** Source ID da janela sendo capturada (ex: "window:12345:0") */
  private activeSourceId: string | null = null;

  /** Indica se uma captura externa está ativa */
  private isActive: boolean = false;

  /** Timer do monitoramento de janela (polling 5s) */
  private monitorTimer: ReturnType<typeof setInterval> | null = null;

  /** Timer dos screenshots periódicos (15s) */
  private screenshotTimer: ReturnType<typeof setInterval> | null = null;

  /** Lista de screenshots capturados durante a sessão */
  private screenshots: ScreenshotInfo[] = [];

  /** Último status conhecido da janela monitorada */
  private lastWindowStatus: WindowStatus = 'visible';

  // ─── Dependências ───────────────────────────────────────────

  private readonly ntpClient: NTPClient;
  private readonly forensicLogger: IForensicLogger;
  private readonly hashWorker: IHashWorker;
  private readonly processScanner: ProcessScanner;

  /**
   * Cria uma instância do ExternalWindowManager.
   *
   * @param deps - Dependências injetáveis (NTPClient, ForensicLogger, HashWorker, ProcessScanner)
   */
  constructor(deps: ExternalWindowManagerDeps) {
    this.ntpClient = deps.ntpClient;
    this.forensicLogger = deps.forensicLogger;
    this.hashWorker = deps.hashWorker;
    this.processScanner = deps.processScanner;
  }

  // ─── Acessores para o setDisplayMediaRequestHandler ─────────

  /**
   * Retorna se uma captura de aplicativo externo está ativa.
   * Consultado pelo setDisplayMediaRequestHandler para decidir
   * se deve retornar a source da janela externa.
   *
   * @returns true se captura externa está ativa, false caso contrário
   * @see Requisito 8.7 — ExternalWindowManager encapsula estado
   */
  isCapturing(): boolean {
    return this.isActive;
  }

  /**
   * Retorna o sourceId da captura ativa.
   * Consultado pelo setDisplayMediaRequestHandler para encontrar
   * a source correta via desktopCapturer.getSources().
   *
   * @returns sourceId da janela sendo capturada, ou null se inativo
   * @see Requisito 8.7 — ExternalWindowManager encapsula estado
   */
  getSourceId(): string | null {
    return this.activeSourceId;
  }

  // ─── Detecção e validação ───────────────────────────────────

  /**
   * Verifica se o WhatsApp Desktop está instalado no sistema.
   *
   * Verifica caminhos conhecidos por plataforma:
   * - macOS: /Applications/WhatsApp.app
   * - Windows: %LOCALAPPDATA%\WhatsApp ou %LOCALAPPDATA%\Programs\WhatsApp
   *
   * @returns Objeto com flag de instalação e caminho encontrado
   * @see Requisito 2.1 — Verificação de instalação
   */
  async checkInstalled(): Promise<{ installed: boolean; path: string | null }> {
    const span = logger.startOperation('checkInstalled');
    const platform = process.platform;
    const paths = INSTALL_PATHS[platform] ?? [];

    for (const installPath of paths) {
      try {
        await fsPromises.access(installPath, fs.constants.F_OK);

        logger.endOperation(span, 'success', { platform, path: installPath });
        this.forensicLogger.logEvent('capture_event', {
          event: 'session_start',
          timestampUTC: this.ntpClient.getAdjustedTimestamp(),
          details: `WhatsApp Desktop detectado: ${installPath}`,
        });

        return { installed: true, path: installPath };
      } catch {
        // Caminho não encontrado, tentar próximo
      }
    }

    logger.endOperation(span, 'failure', {
      platform,
      reason: 'Nenhum caminho de instalação encontrado',
    });

    return { installed: false, path: null };
  }

  /**
   * Verifica se o WhatsApp Desktop está em execução.
   * Usa ProcessScanner.listProcesses() e filtra por nome "WhatsApp".
   *
   * @returns Objeto com flag de execução e PID do processo
   * @see Requisito 2.2 — Verificação de execução via ProcessScanner
   */
  async checkRunning(): Promise<{ running: boolean; pid: number | null }> {
    const span = logger.startOperation('checkRunning');

    try {
      const processes = await this.processScanner.listProcesses();
      const whatsappProcess = processes.find(
        (p) => p.name.toLowerCase().includes(WHATSAPP_PROCESS_NAME.toLowerCase()),
      );

      if (whatsappProcess) {
        logger.endOperation(span, 'success', {
          pid: whatsappProcess.pid,
          processName: whatsappProcess.name,
        });

        this.forensicLogger.logEvent('capture_event', {
          event: 'session_start',
          timestampUTC: this.ntpClient.getAdjustedTimestamp(),
          details: `WhatsApp Desktop em execução: PID ${whatsappProcess.pid}`,
        });

        return { running: true, pid: whatsappProcess.pid };
      }

      logger.endOperation(span, 'failure', { reason: 'Processo WhatsApp não encontrado' });
      return { running: false, pid: null };
    } catch (err) {
      logger.endOperation(span, 'failure', { error: err });
      return { running: false, pid: null };
    }
  }

  /**
   * Abre o WhatsApp Desktop via shell.openPath().
   * Tenta caminhos conhecidos por plataforma até encontrar um válido.
   *
   * @throws Error se nenhum caminho de executável for encontrado
   * @see Requisito 2.5 — Abrir WhatsApp via shell.openPath()
   */
  async openApp(): Promise<void> {
    const span = logger.startOperation('openApp');
    const platform = process.platform;
    const paths = EXECUTABLE_PATHS[platform] ?? [];

    for (const execPath of paths) {
      try {
        await fsPromises.access(execPath, fs.constants.F_OK);
        const result = await shell.openPath(execPath);

        if (result === '') {
          // shell.openPath retorna string vazia em sucesso
          logger.endOperation(span, 'success', { platform, path: execPath });

          this.forensicLogger.logEvent('capture_event', {
            event: 'session_start',
            timestampUTC: this.ntpClient.getAdjustedTimestamp(),
            details: `WhatsApp Desktop aberto via shell.openPath: ${execPath}`,
          });

          return;
        }

        logger.warn(`shell.openPath retornou erro: ${result}`);
      } catch {
        // Caminho não encontrado, tentar próximo
      }
    }

    logger.endOperation(span, 'failure', {
      platform,
      reason: 'Nenhum executável encontrado',
    });

    throw new Error(
      `Não foi possível abrir o WhatsApp Desktop. Plataforma: ${platform}`,
    );
  }

  // ─── Listagem e identificação de janelas ────────────────────

  /**
   * Lista todas as janelas disponíveis via desktopCapturer.
   *
   * Retorna sources do tipo 'window' com thumbnails de 320x240
   * e ícones de aplicativo quando disponíveis.
   *
   * @returns Lista de janelas com sourceId, nome, thumbnail e ícone
   * @see Requisito 2.1 — Listagem de janelas via desktopCapturer
   */
  async listWindows(): Promise<ExternalWindowInfo[]> {
    const span = logger.startOperation('listWindows');

    try {
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: LIST_THUMBNAIL_SIZE,
        fetchWindowIcons: true,
      });

      const windows: ExternalWindowInfo[] = sources.map((source) => ({
        sourceId: source.id,
        name: source.name,
        thumbnail: source.thumbnail.toDataURL(),
        appIcon: source.appIcon ? source.appIcon.toDataURL() : null,
      }));

      logger.endOperation(span, 'success', { windowCount: windows.length });
      return windows;
    } catch (err) {
      logger.endOperation(span, 'failure', { error: err });
      return [];
    }
  }

  /**
   * Encontra a janela do WhatsApp Desktop entre as sources disponíveis.
   * Filtra por nome contendo "WhatsApp" (case-insensitive).
   *
   * @returns Informações da janela do WhatsApp, ou null se não encontrada
   * @see Requisito 2.1 — Identificação da janela do WhatsApp
   */
  async findWhatsAppWindow(): Promise<ExternalWindowInfo | null> {
    const span = logger.startOperation('findWhatsAppWindow');

    const windows = await this.listWindows();
    const whatsappWindow = windows.find(
      (w) => w.name.toLowerCase().includes(WHATSAPP_PROCESS_NAME.toLowerCase()),
    );

    if (whatsappWindow) {
      logger.endOperation(span, 'success', {
        sourceId: whatsappWindow.sourceId,
        name: whatsappWindow.name,
      });
      return whatsappWindow;
    }

    logger.endOperation(span, 'failure', {
      reason: 'Janela do WhatsApp não encontrada',
      availableWindows: windows.map((w) => w.name),
    });
    return null;
  }

  // ─── Controle de captura ────────────────────────────────────

  /**
   * Inicia o modo de captura externa.
   * Armazena o sourceId e ativa o flag de captura. O setDisplayMediaRequestHandler
   * passa a retornar a source correspondente a este sourceId.
   *
   * @param sourceId - Identificador da source do desktopCapturer (ex: "window:12345:0")
   * @see Requisito 8.7 — ExternalWindowManager encapsula estado
   */
  startCapture(sourceId: string): void {
    logger.info(`Captura externa iniciada: sourceId=${sourceId}`);

    this.activeSourceId = sourceId;
    this.isActive = true;
    this.screenshots = [];
    this.lastWindowStatus = 'visible';

    this.forensicLogger.logEvent('capture_event', {
      event: 'recording_started',
      timestampUTC: this.ntpClient.getAdjustedTimestamp(),
      details: `Captura externa iniciada: sourceId=${sourceId}`,
    });
  }

  // ─── Monitoramento da janela ────────────────────────────────

  /**
   * Inicia monitoramento contínuo da janela capturada (polling 5s).
   *
   * A cada ciclo, consulta desktopCapturer.getSources() e compara
   * os IDs disponíveis com o activeSourceId. Detecta:
   * - Janela fechada: sourceId não encontrado nas sources
   * - Janela minimizada: source encontrada mas thumbnail vazio/mínimo
   * - Janela visível: source encontrada com thumbnail válido
   *
   * @param onStatusChange - Callback invocado quando o status muda
   * @see Requisito 3.4 — Monitoramento contínuo da janela (5s)
   */
  startMonitoring(
    onStatusChange: (status: WindowStatus) => void,
  ): void {
    if (this.monitorTimer) {
      logger.warn('Monitoramento já está ativo, ignorando chamada duplicada');
      return;
    }

    logger.info('Monitoramento de janela iniciado (intervalo: 5s)');

    this.monitorTimer = setInterval(async () => {
      try {
        const currentStatus = await this.checkWindowStatus();

        if (currentStatus !== this.lastWindowStatus) {
          logger.info(
            `Status da janela alterado: ${this.lastWindowStatus} -> ${currentStatus}`,
          );

          this.forensicLogger.logEvent('capture_event', {
            event: 'screenshot_taken',
            timestampUTC: this.ntpClient.getAdjustedTimestamp(),
            details: `Status da janela alterado: ${this.lastWindowStatus} -> ${currentStatus}`,
          });

          this.lastWindowStatus = currentStatus;
          onStatusChange(currentStatus);
        }
      } catch (err) {
        logger.error('Erro no monitoramento de janela', err as Error);
      }
    }, MONITOR_INTERVAL_MS);
  }

  /**
   * Verifica o status atual da janela capturada.
   *
   * @returns Status da janela: 'visible', 'minimized' ou 'closed'
   */
  private async checkWindowStatus(): Promise<WindowStatus> {
    if (!this.activeSourceId) return 'closed';

    try {
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 1, height: 1 },
      });

      const source = sources.find((s) => s.id === this.activeSourceId);

      if (!source) {
        return 'closed';
      }

      // Thumbnail vazio ou muito pequeno indica janela minimizada.
      // desktopCapturer retorna thumbnail com tamanho 0x0 para janelas minimizadas.
      const size = source.thumbnail.getSize();
      if (size.width === 0 || size.height === 0) {
        return 'minimized';
      }

      return 'visible';
    } catch {
      // Erro ao consultar sources — considerar como fechada por segurança
      return 'closed';
    }
  }

  // ─── Screenshots periódicos e manuais ───────────────────────

  /**
   * Inicia captura de screenshots periódicos da janela (a cada 15s).
   *
   * Cada screenshot é salvo como PNG no diretório especificado,
   * com hash SHA-256 calculado e registrado no ForensicLogger.
   *
   * @param outputDir - Diretório onde os PNGs serão salvos
   * @see Requisito 3.4 — Screenshots periódicos (15s) hasheados
   */
  startPeriodicScreenshots(outputDir: string): void {
    if (this.screenshotTimer) {
      logger.warn('Screenshots periódicos já estão ativos, ignorando chamada duplicada');
      return;
    }

    logger.info(`Screenshots periódicos iniciados (intervalo: 15s, dir: ${outputDir})`);

    this.screenshotTimer = setInterval(async () => {
      try {
        await this.captureAndSaveScreenshot(outputDir, 'periodic');
      } catch (err) {
        // Falha em screenshot periódico não deve interromper a captura
        logger.error('Erro ao capturar screenshot periódico', err as Error);
      }
    }, SCREENSHOT_INTERVAL_MS);
  }

  /**
   * Captura screenshot manual da janela (botão "Capturar Frame").
   *
   * Usa desktopCapturer.getSources com thumbnailSize nativo para
   * obter a melhor resolução possível. Salva como PNG, calcula
   * hash SHA-256 e registra no ForensicLogger.
   *
   * @param outputDir - Diretório onde o PNG será salvo
   * @returns Metadados do screenshot capturado
   * @throws Error se a janela não for encontrada ou captura falhar
   * @see Requisito 3A.12 — Screenshot manual via "Capturar Frame"
   */
  async captureManualScreenshot(
    outputDir: string,
  ): Promise<ScreenshotInfo> {
    const span = logger.startOperation('captureManualScreenshot');

    try {
      const screenshot = await this.captureAndSaveScreenshot(outputDir, 'manual');
      logger.endOperation(span, 'success', {
        path: screenshot.path,
        hash: screenshot.hash,
      });
      return screenshot;
    } catch (err) {
      logger.endOperation(span, 'failure', { error: err });
      throw err;
    }
  }

  /**
   * Captura screenshot da janela ativa e salva como PNG.
   * Método interno compartilhado entre screenshots periódicos e manuais.
   *
   * @param outputDir - Diretório de saída
   * @param type - Tipo do screenshot ('periodic' ou 'manual')
   * @returns Metadados do screenshot capturado
   */
  private async captureAndSaveScreenshot(
    outputDir: string,
    type: 'periodic' | 'manual',
  ): Promise<ScreenshotInfo> {
    if (!this.activeSourceId) {
      throw new Error('Nenhuma captura externa ativa para screenshot');
    }

    // Usa thumbnailSize grande para resolução nativa
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1920, height: 1080 },
    });

    const source = sources.find((s) => s.id === this.activeSourceId);
    if (!source) {
      throw new Error(`Janela não encontrada: sourceId=${this.activeSourceId}`);
    }

    const thumbnailSize = source.thumbnail.getSize();
    if (thumbnailSize.width === 0 || thumbnailSize.height === 0) {
      throw new Error('Janela minimizada — screenshot não disponível');
    }

    // Gera nome do arquivo com timestamp
    const timestamp = this.ntpClient.getAdjustedTimestamp();
    const safeTimestamp = timestamp.replace(/[:.]/g, '-');
    const filename = `screenshot-${type}-${safeTimestamp}.png`;
    const filePath = path.join(outputDir, filename);

    // Garante que o diretório existe
    await fsPromises.mkdir(outputDir, { recursive: true });

    // Salva PNG
    const pngBuffer = source.thumbnail.toPNG();
    await fsPromises.writeFile(filePath, pngBuffer);

    // Calcula hash SHA-256
    const hash = await this.hashWorker.hashBuffer(pngBuffer);

    const screenshotInfo: ScreenshotInfo = {
      path: filePath,
      hash,
      timestamp,
    };

    // Registra no array interno
    this.screenshots.push(screenshotInfo);

    // Registra no ForensicLogger
    this.forensicLogger.logEvent('capture_event', {
      event: 'screenshot_taken',
      timestampUTC: timestamp,
      details: `Screenshot ${type} capturado: ${filename}, SHA-256: ${hash}`,
    });

    logger.info(
      `Screenshot ${type} salvo: ${filename} (${pngBuffer.length} bytes, hash: ${hash.substring(0, 16)}...)`,
    );

    return screenshotInfo;
  }

  // ─── Foco na janela externa ───────────────────────────────────

  /**
   * Traz a janela do WhatsApp Desktop para o primeiro plano.
   *
   * Restaura a janela caso esteja minimizada e a coloca em foco.
   * Usa APIs nativas por plataforma:
   * - macOS: AppleScript via osascript (`tell application "WhatsApp" to activate`)
   * - Windows: PowerShell com AppActivate via PID
   *
   * Falhas são logadas mas não interrompem o fluxo — o usuário pode
   * trazer a janela manualmente se necessário.
   *
   * @param pid - PID do processo WhatsApp (usado no Windows para identificar a janela)
   * @see Requisito 3.1 — Garantir visibilidade da janela ao iniciar captura
   */
  async focusExternalWindow(pid?: number): Promise<void> {
    const span = logger.startOperation('focusExternalWindow');
    const platform = process.platform;

    try {
      if (platform === 'darwin') {
        // macOS: AppleScript `activate` traz a janela para frente e restaura se minimizada
        await new Promise<void>((resolve, reject) => {
          execFile(
            'osascript',
            ['-e', 'tell application "WhatsApp" to activate'],
            { timeout: 5_000 },
            (error) => {
              if (error) reject(error);
              else resolve();
            },
          );
        });

        logger.endOperation(span, 'success', { platform, method: 'osascript' });
      } else if (platform === 'win32' && pid) {
        // Windows: PowerShell AppActivate via PID para trazer a janela ao primeiro plano
        const script = `
          Add-Type -AssemblyName Microsoft.VisualBasic
          [Microsoft.VisualBasic.Interaction]::AppActivate(${pid})
        `;

        await new Promise<void>((resolve, reject) => {
          execFile(
            'powershell',
            ['-NoProfile', '-NonInteractive', '-Command', script],
            { timeout: 5_000 },
            (error) => {
              if (error) reject(error);
              else resolve();
            },
          );
        });

        logger.endOperation(span, 'success', { platform, method: 'powershell', pid });
      } else {
        // Linux ou PID indisponível — log informativo, sem ação
        logger.info(`Foco automático não suportado na plataforma ${platform}`);
        logger.endOperation(span, 'skipped', { platform, reason: 'plataforma não suportada' });
      }
    } catch (err) {
      // Falha ao focar não deve interromper a captura
      logger.warn('Não foi possível trazer a janela do WhatsApp para o primeiro plano', {
        error: err instanceof Error ? err.message : String(err),
        platform,
      });
      logger.endOperation(span, 'failure', { error: err });
    }
  }

  // ─── Finalização ────────────────────────────────────────────

  /**
   * Para monitoramento e screenshots periódicos.
   * Retorna a lista completa de screenshots capturados durante a sessão.
   *
   * Não reseta o estado de captura (activeSourceId, isActive) —
   * isso é feito pelo cleanup().
   *
   * @returns Objeto com lista de screenshots e seus hashes
   * @see Requisito 10.6 — Parar todos os timers
   */
  async stop(): Promise<{ screenshots: ScreenshotInfo[] }> {
    const span = logger.startOperation('stop');

    // Para timer de monitoramento
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
      logger.info('Timer de monitoramento parado');
    }

    // Para timer de screenshots periódicos
    if (this.screenshotTimer) {
      clearInterval(this.screenshotTimer);
      this.screenshotTimer = null;
      logger.info('Timer de screenshots periódicos parado');
    }

    const result = { screenshots: [...this.screenshots] };

    this.forensicLogger.logEvent('capture_event', {
      event: 'recording_stopped',
      timestampUTC: this.ntpClient.getAdjustedTimestamp(),
      details: `Captura externa finalizada. Screenshots: ${this.screenshots.length}`,
    });

    logger.endOperation(span, 'success', {
      screenshotCount: this.screenshots.length,
    });

    return result;
  }

  /**
   * Cleanup completo — para todos os timers, reseta estado e limpa referências.
   *
   * Deve ser chamado em todos os cenários de finalização:
   * sucesso, cancelamento e erro. Garante que nenhum timer
   * ou referência permaneça ativa após a captura.
   *
   * @see Requisito 10.6 — Cleanup completo de recursos
   */
  cleanup(): void {
    logger.info('Cleanup completo do ExternalWindowManager');

    // Para timers se ainda estiverem ativos
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }

    if (this.screenshotTimer) {
      clearInterval(this.screenshotTimer);
      this.screenshotTimer = null;
    }

    // Reseta estado de captura
    this.activeSourceId = null;
    this.isActive = false;
    this.screenshots = [];
    this.lastWindowStatus = 'visible';
  }
}
