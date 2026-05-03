/**
 * CaptureControlWindowManager — Gerencia a janela flutuante de controle de captura.
 *
 * Durante a captura do WhatsApp Desktop, uma janela flutuante compacta
 * é exibida sobre a tela com indicadores de gravação e controles.
 * Esta janela é um BrowserWindow separado com setContentProtection(true),
 * garantindo que não apareça nas capturas de tela/vídeo.
 *
 * Propriedades da janela:
 * - alwaysOnTop: true (nível floating)
 * - frame: false (sem barra de título nativa)
 * - transparent: true
 * - resizable: false
 * - skipTaskbar: true
 * - ~360x200 pixels
 * - setContentProtection(true) — invisível em capturas
 *
 * Comunicação via IPC:
 * - control-window:update-state — main envia estado atualizado
 * - control-window:action — janela envia ações do usuário
 * - control-window:ready — janela sinaliza que está pronta
 *
 * @module capture-control-window
 * @see Requisitos 3A.1–3A.12
 */

import { BrowserWindow, screen, ipcMain, dialog } from 'electron';
import * as path from 'path';
import { createObservabilityLogger, type ObservabilityLogger } from './observability-logger';
import { IPC_CONTROL_WINDOW } from '../shared/ipc-channels';

/** Logger estruturado do módulo com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('CONTROL_WINDOW');

// ─── Interfaces ─────────────────────────────────────────────────

/**
 * Estado enviado à janela de controle via IPC.
 * Atualizado periodicamente pelo orquestrador.
 *
 * @see Requisito 3A.4 — Elementos exibidos na janela de controle
 */
export interface CaptureControlState {
  /** Segundos de gravação decorridos */
  duration: number;
  /** Status da janela do WhatsApp monitorada */
  windowStatus: 'visible' | 'minimized' | 'closed';
  /** Contagem de conexões de rede ativas */
  networkConnections: number;
  /** Indica se a gravação está ativa */
  isRecording: boolean;
  /** Indica se a gravação está pausada */
  isPaused: boolean;
}

/**
 * Ações que o usuário pode executar na janela de controle.
 *
 * @see Requisito 3A.5 — Botões da janela de controle
 */
export type ControlWindowAction = 'finish' | 'cancel' | 'capture-frame';

// ─── Constantes ─────────────────────────────────────────────────

/** Largura da janela de controle em pixels */
const WINDOW_WIDTH = 420;

/** Altura da janela de controle em pixels */
const WINDOW_HEIGHT = 140;

/** Margem do canto da tela em pixels */
const SCREEN_MARGIN = 20;

// ─── CaptureControlWindowManager ────────────────────────────────

/**
 * Gerencia a criação, comunicação e destruição da janela flutuante de controle.
 *
 * Ciclo de vida:
 * 1. create() — instancia BrowserWindow com proteção contra captura
 * 2. updateState(state) — envia estado atualizado via IPC
 * 3. onAction(callback) — registra listener para ações do usuário
 * 4. destroy() — destrói janela e limpa listeners
 *
 * @see Requisitos 3A.1–3A.12
 */
export class CaptureControlWindowManager {
  /** Referência ao BrowserWindow da janela de controle */
  private window: BrowserWindow | null = null;

  /** Callback registrado para ações do usuário */
  private actionCallback: ((action: ControlWindowAction) => void) | null = null;

  /** Handler IPC para ações da janela de controle */
  private actionHandler: ((_event: Electron.IpcMainEvent, action: ControlWindowAction) => void) | null = null;

  /** Handler IPC para sinalização de janela pronta */
  private readyHandler: (() => void) | null = null;

  /**
   * Cria a janela flutuante de controle.
   *
   * Instancia BrowserWindow com propriedades de segurança e posicionamento:
   * - alwaysOnTop com nível floating
   * - frame: false, transparent: true
   * - setContentProtection(true) para invisibilidade em capturas
   * - Posicionada no canto inferior direito da tela
   *
   * @returns Promise que resolve quando a janela está pronta
   * @see Requisitos 3A.1, 3A.2, 3A.3
   */
  async create(): Promise<void> {
    const span = logger.startOperation('create');

    if (this.window && !this.window.isDestroyed()) {
      logger.warn('Janela de controle já existe, destruindo antes de recriar');
      this.destroy();
    }

    // Determina o caminho do preload compilado
    // Em runtime: dist/main/ → ../preload/main/control-window-preload.js
    const preloadPath = path.join(__dirname, '..', 'preload', 'main', 'control-window-preload.js');

    this.window = new BrowserWindow({
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
      alwaysOnTop: true,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      hasShadow: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      backgroundColor: '#0D0F11',
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    // Proteção contra captura — invisível em screenshots e gravações
    // Windows: WDA_EXCLUDEFROMCAPTURE; macOS: NSWindowSharingNone
    // Requisito 3A.2
    this.window.setContentProtection(true);

    // Nível floating para ficar acima de janelas normais
    // Requisito 3A.1
    this.window.setAlwaysOnTop(true, 'floating');

    // Posiciona no canto inferior direito da tela
    // Requisito 3A.1
    const primaryDisplay = screen.getPrimaryDisplay();
    const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;
    this.window.setPosition(
      screenWidth - WINDOW_WIDTH - SCREEN_MARGIN,
      screenHeight - WINDOW_HEIGHT - SCREEN_MARGIN,
    );

    // Tratar evento close da janela: pausar gravação, confirmar antes de descartar
    // Requisito 3A.10
    this.window.on('close', (event) => {
      event.preventDefault();

      // Notifica o orquestrador via callback de ação
      if (this.actionCallback) {
        // Exibe diálogo de confirmação antes de cancelar
        const choice = dialog.showMessageBoxSync(this.window!, {
          type: 'warning',
          title: 'Cancelar gravação?',
          message: 'A gravação será interrompida e o vídeo será descartado.',
          detail: 'Deseja realmente cancelar a captura?',
          buttons: ['Continuar gravando', 'Cancelar captura'],
          defaultId: 0,
          cancelId: 0,
        });

        if (choice === 1) {
          this.actionCallback('cancel');
        }
      }
    });

    // Carrega o HTML da interface de controle
    const htmlPath = path.join(__dirname, '..', 'renderer', 'control-window.html');
    await this.window.loadFile(htmlPath);

    // Exibe a janela após carregamento
    this.window.show();

    logger.endOperation(span, 'success', {
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
      contentProtection: true,
    });
  }

  /**
   * Envia estado atualizado para a janela de controle via IPC.
   * Chamado periodicamente pelo orquestrador (duração a cada 1s,
   * status e rede sob demanda).
   *
   * @param state - Estado atual da captura
   * @see Requisito 3A.4
   */
  updateState(state: CaptureControlState): void {
    if (!this.window || this.window.isDestroyed()) return;

    this.window.webContents.send(
      IPC_CONTROL_WINDOW.CONTROL_WINDOW_UPDATE_STATE,
      state,
    );
  }

  /**
   * Notifica a janela de controle que um frame foi marcado com sucesso.
   * Envia o timestamp formatado para exibição de feedback visual temporário.
   *
   * @param timestamp - Timestamp formatado do frame marcado (ex: "01:23")
   */
  notifyFrameMarked(timestamp: string): void {
    if (!this.window || this.window.isDestroyed()) return;

    this.window.webContents.send(
      IPC_CONTROL_WINDOW.CONTROL_WINDOW_FRAME_MARKED,
      timestamp,
    );
  }

  /**
   * Registra callback para ações do usuário na janela de controle.
   * Ações possíveis: 'finish', 'cancel', 'capture-frame'.
   *
   * @param callback - Função invocada quando o usuário executa uma ação
   * @see Requisito 3A.5
   */
  onAction(callback: (action: ControlWindowAction) => void): void {
    this.actionCallback = callback;

    // Registra handler IPC para receber ações da janela de controle
    this.actionHandler = (_event: Electron.IpcMainEvent, action: ControlWindowAction) => {
      logger.info(`Ação recebida da janela de controle: ${action}`);
      callback(action);
    };

    logger.info(`Registrando listener IPC para ${IPC_CONTROL_WINDOW.CONTROL_WINDOW_ACTION}`);
    ipcMain.on(IPC_CONTROL_WINDOW.CONTROL_WINDOW_ACTION, this.actionHandler);
  }

  /**
   * Destrói a janela de controle e limpa todos os listeners IPC.
   *
   * Deve ser chamado em todos os cenários de finalização:
   * sucesso (Concluir), cancelamento (Cancelar) e erro.
   *
   * @see Requisito 3A.8
   */
  destroy(): void {
    logger.info('Destruindo janela de controle');

    // Remove listeners IPC
    if (this.actionHandler) {
      ipcMain.removeListener(IPC_CONTROL_WINDOW.CONTROL_WINDOW_ACTION, this.actionHandler);
      this.actionHandler = null;
    }

    if (this.readyHandler) {
      ipcMain.removeListener(IPC_CONTROL_WINDOW.CONTROL_WINDOW_READY, this.readyHandler);
      this.readyHandler = null;
    }

    this.actionCallback = null;

    // Destrói a janela
    if (this.window && !this.window.isDestroyed()) {
      // Remove o handler de close para evitar diálogo de confirmação durante destroy()
      this.window.removeAllListeners('close');
      this.window.destroy();
    }

    this.window = null;
  }

  /**
   * Verifica se a janela de controle existe e não foi destruída.
   *
   * @returns true se a janela está ativa, false caso contrário
   */
  isAlive(): boolean {
    return this.window !== null && !this.window.isDestroyed();
  }

  /**
   * Retorna a referência ao BrowserWindow da janela de controle.
   * Útil para operações avançadas (ex: foco, posicionamento).
   *
   * @returns BrowserWindow ou null se não existe
   */
  getWindow(): BrowserWindow | null {
    return this.window;
  }
}
