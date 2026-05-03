/**
 * Testes unitários para o LockdownManager.
 *
 * Testa ativação e desativação de cada proteção, restauração do
 * comportamento normal e registro de eventos no ForensicLogger.
 *
 * Todas as dependências são mockadas via injeção de dependências.
 *
 * @see Requisitos 5.1 a 5.20
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  LockdownManager,
  type LockdownDependencies,
  type ILockdownProcessScanner,
  type ILockdownForensicLogger,
  type ILockdownHashWorker,
  type ILockdownNTPClient,
  type ILockdownNetworkClient,
  type ILockdownSystemInfo,
  type IGlobalShortcut,
  type IClipboard,
  type IElectronWindow,
  type IWebContents,
} from '../lockdown-manager';

// ─── Helpers para criar mocks ───────────────────────────────────

function createMockProcessScanner(overrides?: Partial<ILockdownProcessScanner>): ILockdownProcessScanner {
  return {
    startContinuousMonitoring: vi.fn(),
    stopContinuousMonitoring: vi.fn(),
    ...overrides,
  };
}

function createMockForensicLogger(overrides?: Partial<ILockdownForensicLogger>): ILockdownForensicLogger {
  return {
    logEvent: vi.fn(),
    ...overrides,
  };
}

function createMockHashWorker(overrides?: Partial<ILockdownHashWorker>): ILockdownHashWorker {
  return {
    hashFile: vi.fn().mockResolvedValue('a'.repeat(64)),
    ...overrides,
  };
}

function createMockNTPClient(overrides?: Partial<ILockdownNTPClient>): ILockdownNTPClient {
  return {
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:00:00.000Z'),
    ...overrides,
  };
}

function createMockNetworkClient(overrides?: Partial<ILockdownNetworkClient>): ILockdownNetworkClient {
  return {
    checkEndpoint: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function createMockSystemInfo(overrides?: Partial<ILockdownSystemInfo>): ILockdownSystemInfo {
  return {
    getExecutablePath: vi.fn().mockReturnValue('/usr/bin/lexato'),
    getChromiumPath: vi.fn().mockReturnValue('/usr/lib/chromium/chromium'),
    ...overrides,
  };
}

function createMockGlobalShortcut(overrides?: Partial<IGlobalShortcut>): IGlobalShortcut {
  return {
    register: vi.fn().mockReturnValue(true),
    unregister: vi.fn(),
    unregisterAll: vi.fn(),
    ...overrides,
  };
}

function createMockClipboard(overrides?: Partial<IClipboard>): IClipboard {
  return {
    writeText: vi.fn(),
    readText: vi.fn().mockReturnValue(''),
    clear: vi.fn(),
    ...overrides,
  };
}

function createMockWebContents(overrides?: Partial<IWebContents>): IWebContents {
  return {
    on: vi.fn(),
    removeListener: vi.fn(),
    isDevToolsOpened: vi.fn().mockReturnValue(false),
    closeDevTools: vi.fn(),
    ...overrides,
  };
}

function createMockWindow(webContents?: IWebContents): IElectronWindow {
  return {
    webContents: webContents ?? createMockWebContents(),
    on: vi.fn(),
    removeListener: vi.fn(),
  };
}

function createDeps(overrides?: Partial<LockdownDependencies>): LockdownDependencies {
  return {
    processScanner: createMockProcessScanner(),
    forensicLogger: createMockForensicLogger(),
    hashWorker: createMockHashWorker(),
    ntpClient: createMockNTPClient(),
    networkClient: createMockNetworkClient(),
    systemInfo: createMockSystemInfo(),
    globalShortcut: createMockGlobalShortcut(),
    clipboard: createMockClipboard(),
    ...overrides,
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('LockdownManager', () => {
  let deps: LockdownDependencies;

  beforeEach(() => {
    vi.useFakeTimers();
    deps = createDeps();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  // ─── Ativação e desativação ───────────────────────────────

  describe('activate() e deactivate()', () => {
    it('deve ativar o Modo Lockdown com todas as 13 proteções (Requisito 5.1)', async () => {
      const manager = new LockdownManager(deps);
      expect(manager.isActive()).toBe(false);

      await manager.activate();
      expect(manager.isActive()).toBe(true);
    });

    it('deve desativar o Modo Lockdown e restaurar comportamento normal (Requisito 5.20)', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();
      expect(manager.isActive()).toBe(true);

      await manager.deactivate();
      expect(manager.isActive()).toBe(false);
    });

    it('não deve ativar duas vezes se já estiver ativo', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();
      const logCountAfterFirst = vi.mocked(deps.forensicLogger.logEvent).mock.calls.length;

      await manager.activate();
      // Não deve ter registrado novos eventos
      expect(vi.mocked(deps.forensicLogger.logEvent).mock.calls.length).toBe(logCountAfterFirst);
    });

    it('não deve desativar se já estiver inativo', async () => {
      const manager = new LockdownManager(deps);
      await manager.deactivate();
      // Não deve ter registrado evento de desativação
      expect(deps.forensicLogger.logEvent).not.toHaveBeenCalled();
    });
  });

  // ─── Proteção 1: Bloqueio seletivo de atalhos perigosos ──

  describe('Proteção 1: Bloqueio seletivo de atalhos (Requisito 5.2)', () => {
    it('deve registrar listener before-input-event nas janelas registradas', async () => {
      const webContents = createMockWebContents();
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();

      expect(webContents.on).toHaveBeenCalledWith('before-input-event', expect.any(Function));
    });

    it('deve permitir atalhos Lexato (Ctrl+Shift+S)', async () => {
      const listeners: Map<string, (...args: unknown[]) => void> = new Map();
      const webContents = createMockWebContents({
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
          listeners.set(event, listener);
        }),
      });
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();

      const inputListener = listeners.get('before-input-event');
      expect(inputListener).toBeDefined();

      // Simular atalho Lexato — não deve chamar preventDefault
      const mockEvent = { preventDefault: vi.fn() };
      inputListener!(mockEvent, { type: 'keyDown', key: 's', control: true, shift: true, meta: false });
      expect(mockEvent.preventDefault).not.toHaveBeenCalled();
    });

    it('deve permitir digitação normal (teclas não são bloqueadas)', async () => {
      const listeners: Map<string, (...args: unknown[]) => void> = new Map();
      const webContents = createMockWebContents({
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
          listeners.set(event, listener);
        }),
      });
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();

      const inputListener = listeners.get('before-input-event');
      expect(inputListener).toBeDefined();

      // Simular tecla normal — NÃO deve chamar preventDefault (digitação permitida)
      const mockEvent = { preventDefault: vi.fn() };
      inputListener!(mockEvent, { type: 'keyDown', key: 'a', control: false, shift: false, meta: false, alt: false });
      expect(mockEvent.preventDefault).not.toHaveBeenCalled();
    });

    it('deve bloquear atalhos perigosos (Ctrl+U view source)', async () => {
      const listeners: Map<string, (...args: unknown[]) => void> = new Map();
      const webContents = createMockWebContents({
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
          listeners.set(event, listener);
        }),
      });
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();

      const inputListener = listeners.get('before-input-event');
      expect(inputListener).toBeDefined();

      // Simular Ctrl+U (view source) — deve chamar preventDefault
      const mockEvent = { preventDefault: vi.fn() };
      inputListener!(mockEvent, { type: 'keyDown', key: 'u', control: true, shift: false, meta: false, alt: false });
      expect(mockEvent.preventDefault).toHaveBeenCalled();
    });

    it('deve remover listeners de input ao desativar', async () => {
      const webContents = createMockWebContents();
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();
      await manager.deactivate();

      expect(webContents.removeListener).toHaveBeenCalledWith('before-input-event', expect.any(Function));
    });
  });

  // ─── Proteção 2: Interceptar atalhos do SO ────────────────

  describe('Proteção 2: Interceptar atalhos do SO (Requisito 5.3)', () => {
    it('deve registrar atalhos bloqueados via globalShortcut', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();

      expect(deps.globalShortcut.register).toHaveBeenCalled();
      // Deve ter registrado múltiplos atalhos
      expect(vi.mocked(deps.globalShortcut.register).mock.calls.length).toBeGreaterThan(5);
    });

    it('deve desregistrar atalhos ao desativar', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();
      await manager.deactivate();

      expect(deps.globalShortcut.unregister).toHaveBeenCalled();
    });
  });

  // ─── Proteção 3: Bloquear DevTools ────────────────────────

  describe('Proteção 3: Bloquear DevTools (Requisito 5.6)', () => {
    it('deve registrar listener devtools-opened nas janelas', async () => {
      const webContents = createMockWebContents();
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();

      expect(webContents.on).toHaveBeenCalledWith('devtools-opened', expect.any(Function));
    });

    it('deve fechar DevTools se já estiver aberto ao ativar', async () => {
      const webContents = createMockWebContents({
        isDevToolsOpened: vi.fn().mockReturnValue(true),
      });
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();

      expect(webContents.closeDevTools).toHaveBeenCalled();
    });

    it('deve fechar DevTools quando tentativa de abertura é detectada', async () => {
      const listeners: Map<string, (...args: unknown[]) => void> = new Map();
      const webContents = createMockWebContents({
        on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
          listeners.set(event, listener);
        }),
      });
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();

      const devToolsListener = listeners.get('devtools-opened');
      expect(devToolsListener).toBeDefined();

      // Simular abertura de DevTools
      devToolsListener!();
      expect(webContents.closeDevTools).toHaveBeenCalled();
    });

    it('deve remover listener de DevTools ao desativar', async () => {
      const webContents = createMockWebContents();
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      await manager.activate();
      await manager.deactivate();

      expect(webContents.removeListener).toHaveBeenCalledWith('devtools-opened', expect.any(Function));
    });
  });

  // ─── Proteção 8: Detecção ativa de processos ──────────────

  describe('Proteção 8: Detecção ativa de ferramentas (Requisito 5.11)', () => {
    it('deve iniciar monitoramento contínuo de processos ao ativar', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();

      expect(deps.processScanner.startContinuousMonitoring).toHaveBeenCalledWith(expect.any(Function));
    });

    it('deve parar monitoramento de processos ao desativar', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();
      await manager.deactivate();

      expect(deps.processScanner.stopContinuousMonitoring).toHaveBeenCalled();
    });

    it('deve registrar violação quando ferramenta de manipulação é detectada', async () => {
      let capturedCallback: ((detected: unknown) => void) | null = null;
      deps.processScanner = createMockProcessScanner({
        startContinuousMonitoring: vi.fn((cb) => { capturedCallback = cb; }),
        stopContinuousMonitoring: vi.fn(),
      });

      const manager = new LockdownManager(deps);
      await manager.activate();

      expect(capturedCallback).not.toBeNull();

      // Simular detecção de processo malicioso
      capturedCallback!({
        name: 'obs64.exe',
        pid: 1234,
        category: 'screen_recorder',
        platform: 'windows',
      });

      // Deve ter registrado violação no logger
      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      const violationLog = logCalls.find(([, data]) =>
        (data as { event: string }).event === 'violation_detected' &&
        (data as { details: string }).details.includes('obs64.exe'),
      );
      expect(violationLog).toBeDefined();
    });
  });

  // ─── Proteção 12: Bloquear clipboard ──────────────────────

  describe('Proteção 12: Bloquear clipboard (Requisito 5.15)', () => {
    it('deve limpar clipboard ao ativar', async () => {
      deps.clipboard = createMockClipboard({
        readText: vi.fn().mockReturnValue('conteúdo original'),
      });

      const manager = new LockdownManager(deps);
      await manager.activate();

      expect(deps.clipboard.clear).toHaveBeenCalled();
    });

    it('deve limpar clipboard periodicamente durante lockdown', async () => {
      deps.clipboard = createMockClipboard({
        readText: vi.fn()
          .mockReturnValueOnce('original')  // Leitura inicial para salvar
          .mockReturnValueOnce('tentativa de colar'), // Leitura periódica
      });

      const manager = new LockdownManager(deps);
      await manager.activate();

      // Avançar timer para disparar limpeza periódica
      vi.advanceTimersByTime(600);

      expect(vi.mocked(deps.clipboard.clear).mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('deve restaurar clipboard original ao desativar', async () => {
      deps.clipboard = createMockClipboard({
        readText: vi.fn().mockReturnValue('conteúdo original'),
      });

      const manager = new LockdownManager(deps);
      await manager.activate();
      await manager.deactivate();

      expect(deps.clipboard.writeText).toHaveBeenCalledWith('conteúdo original');
    });
  });

  // ─── Proteção 7: Verificação periódica de hash ────────────

  describe('Proteção 7: Verificação periódica de hash (Requisito 5.10)', () => {
    it('deve verificar hash do executável periodicamente', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();

      // hashFile é chamado na ativação (referência exec + Chromium)
      const initialCalls = vi.mocked(deps.hashWorker.hashFile).mock.calls.length;

      // Avançar timer para disparar verificação periódica (60s)
      await vi.advanceTimersByTimeAsync(60_001);

      // Deve ter chamado hashFile novamente (executável + Chromium periódicos)
      expect(vi.mocked(deps.hashWorker.hashFile).mock.calls.length).toBeGreaterThan(initialCalls);
    });

    it('deve registrar violação quando hash do executável diverge', async () => {
      deps.hashWorker = createMockHashWorker({
        hashFile: vi.fn()
          .mockResolvedValueOnce('hash-referencia-exec')  // Proteção 6: referência executável
          .mockResolvedValueOnce('hash-referencia-chromium')  // Proteção 13: referência Chromium
          .mockResolvedValueOnce('hash-diferente-exec')  // Verificação periódica executável
          .mockResolvedValueOnce('hash-referencia-chromium'),  // Verificação periódica Chromium
      });

      const manager = new LockdownManager(deps);
      await manager.activate();

      // Avançar timer para disparar verificação
      await vi.advanceTimersByTimeAsync(60_000);

      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      const violationLog = logCalls.find(([, data]) =>
        (data as { event: string }).event === 'violation_detected' &&
        (data as { details: string }).details.includes('Hash do executável diverge'),
      );
      expect(violationLog).toBeDefined();
    });

    it('deve parar verificação de hash ao desativar', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();
      await manager.deactivate();

      const callsAfterDeactivate = vi.mocked(deps.hashWorker.hashFile).mock.calls.length;

      // Avançar timer — não deve disparar mais verificações
      await vi.advanceTimersByTimeAsync(120_000);
      expect(vi.mocked(deps.hashWorker.hashFile).mock.calls.length).toBe(callsAfterDeactivate);
    });
  });

  // ─── Proteção 11: Verificação de conectividade ────────────

  describe('Proteção 11: Verificação de conectividade (Requisito 5.14)', () => {
    it('deve verificar conectividade periodicamente', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();

      // Avançar timer para disparar verificação
      await vi.advanceTimersByTimeAsync(10_000);

      expect(deps.networkClient.checkEndpoint).toHaveBeenCalled();
    });

    it('deve registrar violação quando conexão é perdida', async () => {
      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(false),
      });

      const manager = new LockdownManager(deps);
      await manager.activate();

      await vi.advanceTimersByTimeAsync(10_000);

      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      const violationLog = logCalls.find(([, data]) =>
        (data as { event: string }).event === 'violation_detected' &&
        (data as { details: string }).details.includes('Conexão com a internet perdida'),
      );
      expect(violationLog).toBeDefined();
    });
  });

  // ─── Proteção 13: Integridade do Chromium ─────────────────

  describe('Proteção 13: Integridade do Chromium (Requisito 5.18)', () => {
    it('deve capturar hash de referência do Chromium na ativação', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();

      expect(deps.hashWorker.hashFile).toHaveBeenCalledWith('/usr/lib/chromium/chromium');
    });

    it('deve registrar violação quando hash do Chromium diverge', async () => {
      deps.hashWorker = createMockHashWorker({
        hashFile: vi.fn()
          .mockResolvedValueOnce('hash-exec-ref')       // Proteção 6: referência executável
          .mockResolvedValueOnce('hash-chromium-ref')    // Proteção 13: referência Chromium
          .mockResolvedValueOnce('hash-exec-ref')        // Verificação periódica executável
          .mockResolvedValueOnce('hash-chromium-diferente'), // Verificação periódica Chromium
      });

      const manager = new LockdownManager(deps);
      await manager.activate();

      await vi.advanceTimersByTimeAsync(60_000);

      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      const violationLog = logCalls.find(([, data]) =>
        (data as { event: string }).event === 'violation_detected' &&
        (data as { details: string }).details.includes('Hash do Chromium diverge'),
      );
      expect(violationLog).toBeDefined();
    });
  });

  // ─── Registro de eventos no ForensicLogger ────────────────

  describe('Registro de eventos no ForensicLogger (Requisitos 5.12, 5.13)', () => {
    it('deve registrar evento de ativação no ForensicLogger', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();

      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      const activationLog = logCalls.find(([, data]) =>
        (data as { event: string }).event === 'activated' &&
        (data as { details: string }).details.includes('Modo Lockdown ativado'),
      );
      expect(activationLog).toBeDefined();
    });

    it('deve registrar evento de desativação no ForensicLogger', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();
      await manager.deactivate();

      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      const deactivationLog = logCalls.find(([, data]) =>
        (data as { event: string }).event === 'deactivated' &&
        (data as { details: string }).details.includes('Modo Lockdown desativado'),
      );
      expect(deactivationLog).toBeDefined();
    });

    it('deve incluir timestamp NTP em cada evento registrado', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();

      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      for (const [type, data] of logCalls) {
        expect(type).toBe('lockdown_event');
        expect((data as { timestampUTC: string }).timestampUTC).toBe('2025-01-15T10:00:00.000Z');
      }
    });

    it('deve registrar todas as 13 proteções como eventos individuais', async () => {
      const manager = new LockdownManager(deps);
      const window = createMockWindow();
      manager.registerWindow(window);
      await manager.activate();

      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      const activationEvents = logCalls.filter(([, data]) =>
        (data as { event: string }).event === 'activated',
      );

      // Deve ter pelo menos: 1 geral + proteções individuais
      // Proteções 1-8, 11-13 = 12 proteções com log individual + 1 ativação geral
      expect(activationEvents.length).toBeGreaterThanOrEqual(12);
    });
  });

  // ─── registerWindow ───────────────────────────────────────

  describe('registerWindow()', () => {
    it('deve aplicar proteções imediatamente se lockdown já estiver ativo', async () => {
      const manager = new LockdownManager(deps);
      await manager.activate();

      const webContents = createMockWebContents();
      const window = createMockWindow(webContents);
      manager.registerWindow(window);

      // Deve ter aplicado DevTools e keyboard block
      expect(webContents.on).toHaveBeenCalledWith('devtools-opened', expect.any(Function));
      expect(webContents.on).toHaveBeenCalledWith('before-input-event', expect.any(Function));
    });

    it('não deve registrar a mesma janela duas vezes', async () => {
      const webContents = createMockWebContents();
      const window = createMockWindow(webContents);
      const manager = new LockdownManager(deps);

      manager.registerWindow(window);
      manager.registerWindow(window);
      await manager.activate();

      // Deve ter registrado listener apenas uma vez
      const devToolsCalls = vi.mocked(webContents.on).mock.calls.filter(
        ([event]) => event === 'devtools-opened',
      );
      expect(devToolsCalls.length).toBe(1);
    });
  });
});
