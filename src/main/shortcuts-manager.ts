/**
 * ShortcutsManager — Gerenciador de atalhos globais e System Tray.
 *
 * Registra atalhos globais que funcionam mesmo com a aplicação minimizada:
 * - Durante lockdown: Ctrl+Shift+S (screenshot), Ctrl+Shift+R (vídeo), Ctrl+Shift+P (pausa), Esc (cancelar)
 * - Fora do lockdown: Ctrl+Shift+N (pré-captura), Ctrl+Shift+L (abrir/focar janela)
 *
 * Gerencia System Tray com menu de contexto e clique para alternar visibilidade.
 * Detecta conflitos de atalhos e registra no ForensicLogger.
 * Emite eventos IPC para sincronizar estado com renderer.
 *
 * @module shortcuts-manager
 * @see Requisitos 19.1, 19.2, 19.3, 19.4, 19.5, 19.6, 19.7, 19.8, 19.9, 31.1, 31.2, 31.3, 31.4, 23.3, 23.5
 */

import { app, BrowserWindow, globalShortcut, Menu, Tray, ipcMain, dialog } from 'electron';
import * as path from 'path';
import type { IForensicLogger } from '../shared/types';
import { NTPClient } from './ntp-client';

/**
 * Configuração de um atalho global.
 */
export interface ShortcutConfig {
  accelerator: string;
  action:
    | 'screenshot'
    | 'video_start_stop'
    | 'video_pause_resume'
    | 'cancel_capture'
    | 'new_capture'
    | 'toggle_window';
  context: 'lockdown' | 'normal';
}

/**
 * Dependências do ShortcutsManager.
 */
export interface ShortcutsManagerDeps {
  forensicLogger: IForensicLogger;
  mainWindow: BrowserWindow;
  app: typeof app;
}

/**
 * Gerenciador de atalhos globais e System Tray.
 *
 * Registra atalhos que funcionam mesmo com app minimizado.
 * Detecta conflitos com atalhos do SO e registra no ForensicLogger.
 * Gerencia System Tray com menu e clique para alternar visibilidade.
 */
export class ShortcutsManager {
  private deps: ShortcutsManagerDeps;
  private tray: Tray | null = null;
  private isLockdownActive: boolean = false;
  private registeredShortcuts: Map<string, ShortcutConfig> = new Map();
  private pendingCaptures: number = 0;

  constructor(deps: ShortcutsManagerDeps) {
    this.deps = deps;
  }

  /**
   * Inicializa o gerenciador: registra atalhos e cria System Tray.
   */
  async initialize(): Promise<void> {
    this.registerShortcuts();
    this.createSystemTray();
    this.setupIpcListeners();
  }

  /**
   * Registra todos os atalhos globais.
   * Detecta conflitos e registra no ForensicLogger.
   */
  private registerShortcuts(): void {
    const shortcuts: ShortcutConfig[] = [
      // Atalhos durante lockdown
      {
        accelerator: process.platform === 'darwin' ? 'Cmd+Shift+S' : 'Ctrl+Shift+S',
        action: 'screenshot',
        context: 'lockdown',
      },
      {
        accelerator: process.platform === 'darwin' ? 'Cmd+Shift+R' : 'Ctrl+Shift+R',
        action: 'video_start_stop',
        context: 'lockdown',
      },
      {
        accelerator: process.platform === 'darwin' ? 'Cmd+Shift+P' : 'Ctrl+Shift+P',
        action: 'video_pause_resume',
        context: 'lockdown',
      },
      {
        accelerator: 'Esc',
        action: 'cancel_capture',
        context: 'lockdown',
      },
      // Atalhos fora do lockdown
      {
        accelerator: process.platform === 'darwin' ? 'Cmd+Shift+N' : 'Ctrl+Shift+N',
        action: 'new_capture',
        context: 'normal',
      },
      {
        accelerator: process.platform === 'darwin' ? 'Cmd+Shift+L' : 'Ctrl+Shift+L',
        action: 'toggle_window',
        context: 'normal',
      },
    ];

    for (const shortcut of shortcuts) {
      this.registerShortcut(shortcut);
    }
  }

  /**
   * Registra um atalho individual com detecção de conflitos.
   */
  private registerShortcut(config: ShortcutConfig): void {
    try {
      const success = globalShortcut.register(config.accelerator, () => {
        this.handleShortcutAction(config);
      });

      if (success) {
        this.registeredShortcuts.set(config.accelerator, config);
      } else {
        // Atalho já está em uso por outro aplicativo
        this.handleShortcutConflict(config);
      }
    } catch (error) {
      this.deps.forensicLogger.logEvent('capture_event', {
        timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
        event: 'shortcut_register_error',
        details: `Erro ao registrar atalho ${config.accelerator}: ${error instanceof Error ? error.message : 'Erro desconhecido'}`,
      });
    }
  }

  /**
   * Trata conflito de atalho: registra no ForensicLogger e exibe aviso.
   */
  private handleShortcutConflict(config: ShortcutConfig): void {
    const message = `Atalho ${config.accelerator} já está em uso por outro aplicativo`;

    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
      event: 'shortcut_conflict',
      details: `Conflito de atalho: ${message}`,
    });

    // Exibe aviso ao usuário
    dialog.showMessageBox(this.deps.mainWindow, {
      type: 'warning',
      title: 'Atalho em Conflito',
      message,
      detail: 'O atalho não pôde ser registrado. Verifique as configurações do seu sistema.',
      buttons: ['OK'],
    });
  }

  /**
   * Trata ação de atalho: emite evento IPC para o renderer.
   */
  private handleShortcutAction(config: ShortcutConfig): void {
    // Ignora atalhos de lockdown se não estiver em lockdown
    if (config.context === 'lockdown' && !this.isLockdownActive) {
      return;
    }

    // Ignora atalhos normais se estiver em lockdown
    if (config.context === 'normal' && this.isLockdownActive) {
      return;
    }

    switch (config.action) {
      case 'screenshot':
        this.deps.mainWindow.webContents.send('shortcut:screenshot');
        break;

      case 'video_start_stop':
        this.deps.mainWindow.webContents.send('shortcut:video-start-stop');
        break;

      case 'video_pause_resume':
        this.deps.mainWindow.webContents.send('shortcut:video-pause-resume');
        break;

      case 'cancel_capture':
        this.showCancelConfirmation();
        break;

      case 'new_capture':
        this.deps.mainWindow.webContents.send('shortcut:new-capture');
        this.showWindow();
        break;

      case 'toggle_window':
        this.toggleWindowVisibility();
        break;
    }
  }

  /**
   * Exibe diálogo de confirmação para cancelar captura.
   */
  private showCancelConfirmation(): void {
    dialog
      .showMessageBox(this.deps.mainWindow, {
        type: 'question',
        title: 'Cancelar Captura',
        message: 'Deseja cancelar a captura em andamento?',
        buttons: ['Cancelar', 'Confirmar'],
        defaultId: 0,
      })
      .then((result) => {
        if (result.response === 1) {
          this.deps.mainWindow.webContents.send('shortcut:cancel-capture');
        }
      });
  }

  /**
   * Cria o ícone do System Tray com menu de contexto.
   */
  private createSystemTray(): void {
    // Caminho atualizado: migração tsc → esbuild mudou output de dist/main/main/ para dist/main/
    const iconPath = path.join(__dirname, '..', 'assets', 'tray-icon.png');

    this.tray = new Tray(iconPath);

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Abrir Lexato',
        click: () => this.showWindow(),
      },
      {
        label: 'Nova Captura',
        click: () => {
          this.showWindow();
          this.deps.mainWindow.webContents.send('shortcut:new-capture');
        },
      },
      {
        label: `Status de Capturas (${this.pendingCaptures} pendentes)`,
        enabled: false,
      },
      { type: 'separator' },
      {
        label: 'Sair',
        click: () => {
          this.cleanup();
          this.deps.app.quit();
        },
      },
    ]);

    this.tray.setContextMenu(contextMenu);

    // Clique no ícone alterna visibilidade da janela
    this.tray.on('click', () => {
      this.toggleWindowVisibility();
    });
  }

  /**
   * Alterna visibilidade da janela principal.
   */
  private toggleWindowVisibility(): void {
    if (this.deps.mainWindow.isVisible()) {
      this.deps.mainWindow.hide();
    } else {
      this.showWindow();
    }
  }

  /**
   * Mostra e foca a janela principal.
   */
  private showWindow(): void {
    this.deps.mainWindow.show();
    this.deps.mainWindow.focus();
  }

  /**
   * Configura listeners IPC para sincronizar estado.
   */
  private setupIpcListeners(): void {
    // Atualiza status de lockdown
    ipcMain.on('lockdown:status-changed', (_event, isActive: boolean) => {
      this.isLockdownActive = isActive;
    });

    // Atualiza número de capturas pendentes
    ipcMain.on('capture:pending-count', (_event, count: number) => {
      this.pendingCaptures = count;
      this.updateTrayMenu();
    });
  }

  /**
   * Atualiza o menu do System Tray com número de capturas pendentes.
   */
  private updateTrayMenu(): void {
    if (!this.tray) return;

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Abrir Lexato',
        click: () => this.showWindow(),
      },
      {
        label: 'Nova Captura',
        click: () => {
          this.showWindow();
          this.deps.mainWindow.webContents.send('shortcut:new-capture');
        },
      },
      {
        label: `Status de Capturas (${this.pendingCaptures} pendentes)`,
        enabled: false,
      },
      { type: 'separator' },
      {
        label: 'Sair',
        click: () => {
          this.cleanup();
          this.deps.app.quit();
        },
      },
    ]);

    this.tray.setContextMenu(contextMenu);
  }

  /**
   * Define se o Modo Lockdown está ativo.
   * Usado para filtrar atalhos apropriados ao contexto.
   */
  setLockdownActive(isActive: boolean): void {
    this.isLockdownActive = isActive;
  }

  /**
   * Retorna se o Modo Lockdown está ativo.
   */
  isLockdownActiveNow(): boolean {
    return this.isLockdownActive;
  }

  /**
   * Re-registra atalhos em runtime (para permitir mudanças de configuração).
   */
  reregisterShortcuts(): void {
    this.cleanup();
    this.registerShortcuts();
  }

  /**
   * Limpa recursos: desregistra atalhos e destrói System Tray.
   */
  cleanup(): void {
    globalShortcut.unregisterAll();
    this.registeredShortcuts.clear();

    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
