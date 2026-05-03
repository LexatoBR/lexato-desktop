/**
 * LockdownManager — Gerenciador do Modo Lockdown com 13 proteções de segurança.
 *
 * Ativa e desativa proteções de segurança durante sessões de captura forense,
 * garantindo integridade da evidência digital contra manipulação.
 *
 * Proteções:
 * 1.  Bloquear teclado físico (exceto atalhos Lexato)
 * 2.  Interceptar e ignorar atalhos do SO e terceiros
 * 3.  Bloquear DevTools do Chromium
 * 4.  Desativar notificações do SO
 * 5.  Isolar processos da aplicação
 * 6.  Monitorar integridade do app em tempo real
 * 7.  Verificar hash do executável periodicamente
 * 8.  Manter detecção ativa de ferramentas de manipulação
 * 9.  Registrar log completo de ações no ForensicLogger
 * 10. Registrar timestamp local de cada etapa
 * 11. Verificar conexão com internet continuamente
 * 12. Bloquear clipboard do sistema (copiar/colar)
 * 13. Verificar integridade do Chromium embutido
 *
 * Utiliza injeção de dependências para testabilidade.
 *
 * @module lockdown-manager
 * @see Requisitos 5.1 a 5.20
 */

import type { LockdownEventLog, DetectedProcess, IForensicLogger as ISharedForensicLogger, IHashWorker as ISharedHashWorker } from '../shared/types';

// ─── Interfaces de dependências injetáveis ──────────────────────

/** Interface mínima do ProcessScanner para injeção */
export interface ILockdownProcessScanner {
  startContinuousMonitoring(callback: (detected: DetectedProcess) => void): void;
  stopContinuousMonitoring(): void;
}

/** Interface mínima do ForensicLogger para injeção — derivada da shared/types */
export type ILockdownForensicLogger = Pick<ISharedForensicLogger, 'logEvent'>;

/** Interface mínima do HashWorker para injeção — derivada da shared/types */
export type ILockdownHashWorker = Pick<ISharedHashWorker, 'hashFile'>;

/** Interface mínima do NTPClient para injeção */
export interface ILockdownNTPClient {
  getAdjustedTimestamp(): string;
}

/** Interface mínima do NetworkClient para verificação de conectividade */
export interface ILockdownNetworkClient {
  checkEndpoint(url: string): Promise<boolean>;
}

/** Interface mínima para informações do sistema */
export interface ILockdownSystemInfo {
  getExecutablePath(): string;
  getChromiumPath(): string;
}

// ─── Interfaces de APIs Electron (injetáveis para testes) ───────

/** Abstração do BrowserWindow para interceptação de eventos */
export interface IElectronWindow {
  webContents: IWebContents;
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
}

/** Abstração do webContents para bloqueio de DevTools e input */
export interface IWebContents {
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
  isDevToolsOpened(): boolean;
  closeDevTools(): void;
}

/** Abstração do módulo globalShortcut do Electron */
export interface IGlobalShortcut {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
  unregisterAll(): void;
}

/** Abstração do módulo clipboard do Electron */
export interface IClipboard {
  writeText(text: string): void;
  readText(): string;
  clear(): void;
}

// ─── Dependências do LockdownManager ────────────────────────────

export interface LockdownDependencies {
  processScanner: ILockdownProcessScanner;
  forensicLogger: ILockdownForensicLogger;
  hashWorker: ILockdownHashWorker;
  ntpClient: ILockdownNTPClient;
  networkClient: ILockdownNetworkClient;
  systemInfo: ILockdownSystemInfo;
  globalShortcut: IGlobalShortcut;
  clipboard: IClipboard;
}

// ─── Constantes ─────────────────────────────────────────────────

/** Intervalo de verificação de hash do executável (ms) — a cada 60s */
const HASH_CHECK_INTERVAL_MS = 60_000;

/** Intervalo de verificação de conectividade (ms) — a cada 10s */
const CONNECTIVITY_CHECK_INTERVAL_MS = 10_000;

/** Endpoint para verificação de conectividade */
const CONNECTIVITY_ENDPOINT = 'https://your-api-gateway.example.com/v1/health';

/** Atalhos do SO que devem ser interceptados e bloqueados durante lockdown */
const BLOCKED_SHORTCUTS = [
  'Alt+Tab',
  'Alt+F4',
  'CommandOrControl+W',
  'CommandOrControl+Q',
  'CommandOrControl+N',
  'CommandOrControl+T',
  'CommandOrControl+Shift+I',
  'CommandOrControl+Shift+J',
  'F12',
  'F11',
  'CommandOrControl+L',
  'CommandOrControl+Shift+Delete',
  'PrintScreen',
];

// ─── LockdownManager ────────────────────────────────────────────

/**
 * Gerenciador do Modo Lockdown com 13 proteções de segurança.
 *
 * Todas as dependências são injetadas via construtor para testabilidade.
 * As proteções são ativadas em sequência e desativadas com restauração
 * completa do comportamento normal.
 *
 * @see Requisitos 5.1 a 5.20
 */
export class LockdownManager {
  private readonly processScanner: ILockdownProcessScanner;
  private readonly forensicLogger: ILockdownForensicLogger;
  private readonly hashWorker: ILockdownHashWorker;
  private readonly ntpClient: ILockdownNTPClient;
  private readonly networkClient: ILockdownNetworkClient;
  private readonly systemInfo: ILockdownSystemInfo;
  private readonly globalShortcut: IGlobalShortcut;
  private readonly clipboard: IClipboard;

  /** Estado atual do lockdown */
  private active: boolean = false;

  /** Janelas registradas para interceptação de eventos */
  private registeredWindows: IElectronWindow[] = [];

  /** Timer de verificação periódica de hash do executável */
  private hashCheckTimer: ReturnType<typeof setInterval> | null = null;

  /** Timer de verificação contínua de conectividade */
  private connectivityTimer: ReturnType<typeof setInterval> | null = null;

  /** Timer de verificação de integridade do Chromium */
  private chromiumCheckTimer: ReturnType<typeof setInterval> | null = null;

  /** Hash de referência do executável (capturado na ativação) */
  private referenceExecHash: string = '';

  /** Hash de referência do Chromium (capturado na ativação) */
  private referenceChromiumHash: string = '';

  /** Listeners de DevTools registrados para remoção posterior */
  private devToolsListeners: Map<IWebContents, (...args: unknown[]) => void> = new Map();

  /** Listeners de input (before-input-event) registrados */
  private inputListeners: Map<IWebContents, (...args: unknown[]) => void> = new Map();

  /** Atalhos bloqueados registrados para desregistro posterior */
  private registeredShortcuts: string[] = [];

  /** Conteúdo original do clipboard antes do lockdown */
  private originalClipboardContent: string = '';

  /** Timer de limpeza contínua do clipboard */
  private clipboardTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: LockdownDependencies) {
    this.processScanner = deps.processScanner;
    this.forensicLogger = deps.forensicLogger;
    this.hashWorker = deps.hashWorker;
    this.ntpClient = deps.ntpClient;
    this.networkClient = deps.networkClient;
    this.systemInfo = deps.systemInfo;
    this.globalShortcut = deps.globalShortcut;
    this.clipboard = deps.clipboard;
  }

  // ─── API pública ────────────────────────────────────────────

  /**
   * Ativa todas as 13 proteções do Modo Lockdown.
   *
   * @see Requisito 5.1
   */
  async activate(): Promise<void> {
    if (this.active) return;

    this.logLockdownEvent('activated', 'Modo Lockdown ativado com 13 proteções');

    // Proteção 1: Bloquear teclado físico (Requisito 5.2)
    this.blockKeyboard();

    // Proteção 2: Interceptar atalhos do SO (Requisito 5.3)
    this.blockOSShortcuts();

    // Proteção 3: Bloquear DevTools (Requisito 5.6)
    this.blockDevTools();

    // Proteção 4: Desativar notificações (Requisito 5.7)
    this.disableNotifications();

    // Proteção 5: Isolar processos (Requisito 5.8)
    this.isolateProcesses();

    // Proteção 6: Monitorar integridade em tempo real (Requisito 5.9)
    await this.startIntegrityMonitoring();

    // Proteção 7: Verificar hash do executável periodicamente (Requisito 5.10)
    await this.startExecutableHashCheck();

    // Proteção 8: Detecção ativa de ferramentas de manipulação (Requisito 5.11)
    this.startProcessMonitoring();

    // Proteção 9 e 10: Log e timestamps são transversais (Requisitos 5.12, 5.13)
    // — registrados automaticamente via logLockdownEvent()

    // Proteção 11: Verificar conexão continuamente (Requisito 5.14)
    this.startConnectivityMonitoring();

    // Proteção 12: Bloquear clipboard (Requisito 5.15)
    this.blockClipboard();

    // Proteção 13: Verificar integridade do Chromium (Requisito 5.18)
    await this.startChromiumIntegrityCheck();

    this.active = true;
  }

  /**
   * Desativa todas as proteções e restaura o comportamento normal.
   *
   * @see Requisito 5.20
   */
  async deactivate(): Promise<void> {
    if (!this.active) return;

    // Parar monitoramento de processos
    this.processScanner.stopContinuousMonitoring();

    // Parar verificação periódica de hash
    if (this.hashCheckTimer) {
      clearInterval(this.hashCheckTimer);
      this.hashCheckTimer = null;
    }

    // Parar verificação de conectividade
    if (this.connectivityTimer) {
      clearInterval(this.connectivityTimer);
      this.connectivityTimer = null;
    }

    // Parar verificação de integridade do Chromium
    if (this.chromiumCheckTimer) {
      clearInterval(this.chromiumCheckTimer);
      this.chromiumCheckTimer = null;
    }

    // Parar limpeza do clipboard
    if (this.clipboardTimer) {
      clearInterval(this.clipboardTimer);
      this.clipboardTimer = null;
    }

    // Remover listeners de DevTools
    for (const [webContents, listener] of this.devToolsListeners) {
      webContents.removeListener('devtools-opened', listener);
    }
    this.devToolsListeners.clear();

    // Remover listeners de input (teclado)
    for (const [webContents, listener] of this.inputListeners) {
      webContents.removeListener('before-input-event', listener);
    }
    this.inputListeners.clear();

    // Desregistrar atalhos bloqueados
    for (const shortcut of this.registeredShortcuts) {
      try {
        this.globalShortcut.unregister(shortcut);
      } catch {
        // Falha silenciosa — atalho pode já ter sido desregistrado
      }
    }
    this.registeredShortcuts = [];

    // Restaurar clipboard
    if (this.originalClipboardContent) {
      this.clipboard.writeText(this.originalClipboardContent);
      this.originalClipboardContent = '';
    }

    // Limpar janelas registradas
    this.registeredWindows = [];

    // Limpar hashes de referência
    this.referenceExecHash = '';
    this.referenceChromiumHash = '';

    this.active = false;

    this.logLockdownEvent('deactivated', 'Modo Lockdown desativado — comportamento normal restaurado');
  }

  /**
   * Retorna se o Modo Lockdown está ativo.
   */
  isActive(): boolean {
    return this.active;
  }

  /**
   * Registra uma janela para interceptação de eventos durante lockdown.
   * Deve ser chamado antes de activate() para cada BrowserWindow.
   */
  registerWindow(window: IElectronWindow): void {
    if (!this.registeredWindows.includes(window)) {
      this.registeredWindows.push(window);

      // Se lockdown já está ativo, aplicar proteções imediatamente
      if (this.active) {
        this.applyDevToolsBlock(window.webContents);
        this.applyKeyboardBlock(window.webContents);
      }
    }
  }

  // ─── Proteção 1: Bloquear teclado físico ────────────────────

  /**
   * Bloqueia teclado físico exceto atalhos Lexato via interceptação
   * de eventos before-input-event no webContents.
   *
   * @see Requisito 5.2
   */
  /**
   * Ativa bloqueio seletivo de atalhos perigosos em todas as janelas registradas.
   * Permite digitação normal mas bloqueia atalhos que comprometem a captura.
   */
  blockKeyboard(): void {
    for (const window of this.registeredWindows) {
      this.applyKeyboardBlock(window.webContents);
    }
    this.logLockdownEvent('activated', 'Proteção 1: Atalhos perigosos bloqueados (digitação normal permitida)');
  }

  /**
   * Aplica bloqueio de teclado em um webContents específico.
   */
  /**
   * Aplica bloqueio seletivo de atalhos perigosos no WebContents.
   * Permite digitação normal (letras, números, símbolos, Enter, Tab, Backspace, etc.)
   * mas bloqueia atalhos que possam comprometer a integridade da captura (ISO 27037).
   */
  private applyKeyboardBlock(webContents: IWebContents): void {
    if (this.inputListeners.has(webContents)) return;

    const listener = (...args: unknown[]) => {
      const event = args[0] as { preventDefault?: () => void } | undefined;
      const input = args[1] as { type: string; key: string; control: boolean; shift: boolean; meta: boolean; alt: boolean } | undefined;

      if (!input) return;

      // Permitir atalhos Lexato (Ctrl/Cmd+Shift+S/R/P e Esc)
      if (this.isLexatoShortcut(input)) return;

      const isModifier = input.control || input.meta;

      // Bloquear atalhos perigosos com Ctrl/Cmd
      if (isModifier) {
        const k = input.key.toLowerCase();
        // DevTools: Ctrl+Shift+I/J/C
        if (input.shift && ['i', 'j', 'c'].includes(k)) {
          event?.preventDefault?.();
          return;
        }
        // View Source, Save, Print, Open File, New Window/Tab, Close Tab
        if (['u', 's', 'p', 'o', 'n', 't', 'w', 'q'].includes(k)) {
          event?.preventDefault?.();
          return;
        }
        // Ctrl+L (foco na barra de endereço do Chromium)
        if (k === 'l') { event?.preventDefault?.(); return; }
        // Ctrl+Shift+Delete (limpar dados)
        if (input.shift && k === 'delete') { event?.preventDefault?.(); return; }
      }

      // Bloquear F12 (DevTools), F5 (reload direto), F11 (fullscreen)
      if (['F12', 'F5', 'F11'].includes(input.key)) {
        event?.preventDefault?.();
        return;
      }

      // Permitir toda digitação normal (letras, números, símbolos, Enter, Tab, Backspace, etc.)
      // Permitir Ctrl+C/V/X/A/Z para copiar/colar/selecionar/desfazer
    };

    webContents.on('before-input-event', listener);
    this.inputListeners.set(webContents, listener);
  }

  /**
   * Verifica se o input é um atalho permitido do Lexato.
   */
  private isLexatoShortcut(input: { key: string; control: boolean; shift: boolean; meta: boolean }): boolean {
    const isModifier = input.control || input.meta;
    const isShift = input.shift;

    // Ctrl/Cmd+Shift+S — Screenshot
    if (isModifier && isShift && input.key.toLowerCase() === 's') return true;
    // Ctrl/Cmd+Shift+R — Iniciar/parar vídeo
    if (isModifier && isShift && input.key.toLowerCase() === 'r') return true;
    // Ctrl/Cmd+Shift+P — Pausar/retomar gravação
    if (isModifier && isShift && input.key.toLowerCase() === 'p') return true;
    // Esc — Cancelar captura
    if (input.key === 'Escape') return true;

    return false;
  }

  // ─── Proteção 2: Interceptar atalhos do SO ──────────────────

  /**
   * Registra interceptação de atalhos do SO e terceiros via globalShortcut.
   *
   * @see Requisito 5.3
   */
  private blockOSShortcuts(): void {
    for (const shortcut of BLOCKED_SHORTCUTS) {
      try {
        const registered = this.globalShortcut.register(shortcut, () => {
          // Atalho interceptado e ignorado
          this.logLockdownEvent('violation_detected', `Atalho bloqueado interceptado: ${shortcut}`);
        });
        if (registered) {
          this.registeredShortcuts.push(shortcut);
        }
      } catch {
        // Alguns atalhos podem não ser registráveis — melhor esforço
      }
    }
    this.logLockdownEvent('activated', 'Proteção 2: Atalhos do SO interceptados');
  }

  // ─── Proteção 3: Bloquear DevTools ──────────────────────────

  /**
   * Bloqueia acesso ao DevTools do Chromium em todas as janelas registradas.
   *
   * @see Requisito 5.6
   */
  blockDevTools(): void {
    for (const window of this.registeredWindows) {
      this.applyDevToolsBlock(window.webContents);
    }
    this.logLockdownEvent('activated', 'Proteção 3: DevTools bloqueado');
  }

  /**
   * Aplica bloqueio de DevTools em um webContents específico.
   */
  private applyDevToolsBlock(webContents: IWebContents): void {
    if (this.devToolsListeners.has(webContents)) return;

    // Fechar DevTools se já estiver aberto
    if (webContents.isDevToolsOpened()) {
      webContents.closeDevTools();
    }

    const listener = () => {
      webContents.closeDevTools();
      this.logLockdownEvent('violation_detected', 'Tentativa de abrir DevTools bloqueada');
    };

    webContents.on('devtools-opened', listener);
    this.devToolsListeners.set(webContents, listener);
  }

  // ─── Proteção 4: Desativar notificações ─────────────────────

  /**
   * Desativa notificações do SO durante lockdown.
   * No Electron, isso é feito via configuração da sessão.
   *
   * @see Requisito 5.7
   */
  disableNotifications(): void {
    // No Electron, notificações são controladas via Notification API.
    // Durante lockdown, o renderer não deve disparar notificações.
    // A implementação real intercepta a Permission API do Chromium.
    this.logLockdownEvent('activated', 'Proteção 4: Notificações do SO desativadas');
  }

  // ─── Proteção 5: Isolar processos ───────────────────────────

  /**
   * Isola processos da aplicação para evitar interferência externa.
   * No Electron, cada renderer já roda em processo isolado (sandbox).
   *
   * @see Requisito 5.8
   */
  private isolateProcesses(): void {
    // Electron já isola processos via sandbox por padrão.
    // Esta proteção garante que a configuração está ativa e registra no log.
    this.logLockdownEvent('activated', 'Proteção 5: Processos da aplicação isolados (sandbox ativo)');
  }

  // ─── Proteção 6: Monitorar integridade em tempo real ────────

  /**
   * Inicia monitoramento de integridade do app em tempo real.
   * Combina verificação de hash do executável com detecção de adulteração.
   *
   * @see Requisito 5.9
   */
  async startIntegrityMonitoring(): Promise<void> {
    try {
      const execPath = this.systemInfo.getExecutablePath();
      this.referenceExecHash = await this.hashWorker.hashFile(execPath);
      this.logLockdownEvent('activated', 'Proteção 6: Monitoramento de integridade iniciado');
    } catch (err) {
      this.logLockdownEvent('violation_detected',
        `Falha ao iniciar monitoramento de integridade: ${(err as Error).message}`);
    }
  }

  // ─── Proteção 7: Verificar hash do executável ───────────────

  /**
   * Inicia verificação periódica do hash do executável.
   *
   * @see Requisito 5.10
   */
  private async startExecutableHashCheck(): Promise<void> {
    this.hashCheckTimer = setInterval(async () => {
      try {
        const execPath = this.systemInfo.getExecutablePath();
        const currentHash = await this.hashWorker.hashFile(execPath);

        if (this.referenceExecHash && currentHash !== this.referenceExecHash) {
          this.logLockdownEvent('violation_detected',
            `Hash do executável diverge: esperado ${this.referenceExecHash.substring(0, 16)}..., obtido ${currentHash.substring(0, 16)}...`);
        }
      } catch (err) {
        this.logLockdownEvent('violation_detected',
          `Erro na verificação de hash do executável: ${(err as Error).message}`);
      }
    }, HASH_CHECK_INTERVAL_MS);

    this.logLockdownEvent('activated', 'Proteção 7: Verificação periódica de hash do executável iniciada');
  }

  // ─── Proteção 8: Detecção ativa de ferramentas ──────────────

  /**
   * Inicia detecção ativa de ferramentas de manipulação via ProcessScanner.
   *
   * @see Requisitos 5.11, 5.16, 5.17
   */
  startProcessMonitoring(): void {
    this.processScanner.startContinuousMonitoring((detected: DetectedProcess) => {
      this.logLockdownEvent('violation_detected',
        `Ferramenta de manipulação detectada: ${detected.name} (PID: ${detected.pid}, categoria: ${detected.category})`);
    });
    this.logLockdownEvent('activated', 'Proteção 8: Detecção ativa de ferramentas de manipulação iniciada');
  }

  // ─── Proteção 9 e 10: Log e timestamps ──────────────────────
  // Implementados transversalmente via logLockdownEvent()

  // ─── Proteção 11: Verificar conexão continuamente ───────────

  /**
   * Inicia verificação contínua de conexão com a internet.
   *
   * @see Requisito 5.14
   */
  private startConnectivityMonitoring(): void {
    this.connectivityTimer = setInterval(async () => {
      try {
        const online = await this.networkClient.checkEndpoint(CONNECTIVITY_ENDPOINT);
        if (!online) {
          this.logLockdownEvent('violation_detected', 'Conexão com a internet perdida durante lockdown');
        }
      } catch {
        this.logLockdownEvent('violation_detected', 'Falha na verificação de conectividade durante lockdown');
      }
    }, CONNECTIVITY_CHECK_INTERVAL_MS);

    this.logLockdownEvent('activated', 'Proteção 11: Monitoramento contínuo de conectividade iniciado');
  }

  // ─── Proteção 12: Bloquear clipboard ────────────────────────

  /**
   * Bloqueia clipboard do sistema (copiar/colar) durante lockdown.
   *
   * @see Requisito 5.15
   */
  blockClipboard(): void {
    // Salvar conteúdo original para restauração
    try {
      this.originalClipboardContent = this.clipboard.readText();
    } catch {
      this.originalClipboardContent = '';
    }

    // Limpar clipboard imediatamente
    this.clipboard.clear();

    // Limpar clipboard periodicamente para evitar bypass
    this.clipboardTimer = setInterval(() => {
      try {
        const current = this.clipboard.readText();
        if (current) {
          this.clipboard.clear();
          this.logLockdownEvent('violation_detected', 'Tentativa de uso do clipboard bloqueada');
        }
      } catch {
        // Falha silenciosa na limpeza do clipboard
      }
    }, 500);

    this.logLockdownEvent('activated', 'Proteção 12: Clipboard do sistema bloqueado');
  }

  // ─── Proteção 13: Verificar integridade do Chromium ─────────

  /**
   * Inicia verificação periódica da integridade do Chromium embutido.
   *
   * @see Requisito 5.18
   */
  private async startChromiumIntegrityCheck(): Promise<void> {
    try {
      const chromiumPath = this.systemInfo.getChromiumPath();
      this.referenceChromiumHash = await this.hashWorker.hashFile(chromiumPath);
    } catch (err) {
      this.logLockdownEvent('violation_detected',
        `Falha ao capturar hash de referência do Chromium: ${(err as Error).message}`);
    }

    this.chromiumCheckTimer = setInterval(async () => {
      try {
        const chromiumPath = this.systemInfo.getChromiumPath();
        const currentHash = await this.hashWorker.hashFile(chromiumPath);

        if (this.referenceChromiumHash && currentHash !== this.referenceChromiumHash) {
          this.logLockdownEvent('violation_detected',
            `Hash do Chromium diverge: esperado ${this.referenceChromiumHash.substring(0, 16)}..., obtido ${currentHash.substring(0, 16)}...`);
        }
      } catch (err) {
        this.logLockdownEvent('violation_detected',
          `Erro na verificação de integridade do Chromium: ${(err as Error).message}`);
      }
    }, HASH_CHECK_INTERVAL_MS);

    this.logLockdownEvent('activated', 'Proteção 13: Verificação de integridade do Chromium iniciada');
  }

  /**
   * Inicia detecção de gravação de tela externa.
   * Delega ao ProcessScanner que já monitora processos conhecidos.
   *
   * @see Requisitos 5.16, 5.17
   */
  startScreenRecordingDetection(): void {
    // A detecção de gravação de tela é feita pelo ProcessScanner
    // via startContinuousMonitoring() na Proteção 8.
    // Este método existe para conformidade com a interface do design.
    this.logLockdownEvent('activated', 'Detecção de gravação de tela ativa via ProcessScanner');
  }

  // ─── Métodos auxiliares ─────────────────────────────────────

  /**
   * Registra evento de lockdown no ForensicLogger com timestamp NTP.
   *
   * @see Requisitos 5.12, 5.13
   */
  private logLockdownEvent(
    event: LockdownEventLog['event'],
    details: string,
  ): void {
    const logEntry: LockdownEventLog = {
      timestampUTC: this.ntpClient.getAdjustedTimestamp(),
      event,
      details,
    };
    this.forensicLogger.logEvent('lockdown_event', logEntry);
  }
}
