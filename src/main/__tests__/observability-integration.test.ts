/**
 * Testes de integracao para observabilidade dos modulos do pipeline.
 *
 * Verifica que cada modulo emite logs com campos corretos nos cenarios
 * de sucesso e falha, usando mocks do ObservabilityLogger para capturar
 * e verificar chamadas de log.
 *
 * Valida: Requisitos 2.1-2.10, 4.1-4.9, 6.1-6.6, 7.1-7.6
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Estado compartilhado (hoisted para estar disponivel nos mocks) ─

interface LogCall {
  level: 'debug' | 'info' | 'warn' | 'error';
  args: unknown[];
}

interface MockLogger {
  debug: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  startOperation: ReturnType<typeof vi.fn>;
  endOperation: ReturnType<typeof vi.fn>;
  withContext: ReturnType<typeof vi.fn>;
  calls: LogCall[];
  spans: { operation: string; context?: Record<string, unknown> }[];
  endSpans: { result: string; details?: Record<string, unknown> }[];
  _reset: () => void;
}

const {
  mockLoggerInstances,
  mockCookiesGet,
  mockCookiesOn,
  mockCookiesRemoveListener,
} = vi.hoisted(() => {
  const mockLoggerInstances = new Map<string, MockLogger>();
  const mockCookiesGet = vi.fn().mockResolvedValue([]);
  const mockCookiesOn = vi.fn();
  const mockCookiesRemoveListener = vi.fn();
  return { mockLoggerInstances, mockCookiesGet, mockCookiesOn, mockCookiesRemoveListener };
});


/**
 * Cria um mock do ObservabilityLogger que captura todas as chamadas.
 */
function createMockObservabilityLogger(): MockLogger {
  const calls: LogCall[] = [];
  const spans: { operation: string; context?: Record<string, unknown> }[] = [];
  const endSpans: { result: string; details?: Record<string, unknown> }[] = [];

  const mockLogger: MockLogger = {
    debug: vi.fn((...args: unknown[]) => calls.push({ level: 'debug', args })),
    info: vi.fn((...args: unknown[]) => calls.push({ level: 'info', args })),
    warn: vi.fn((...args: unknown[]) => calls.push({ level: 'warn', args })),
    error: vi.fn((...args: unknown[]) => calls.push({ level: 'error', args })),
    startOperation: vi.fn((operation: string, context?: Record<string, unknown>) => {
      spans.push({ operation, context });
      return { operationName: operation, startTime: Date.now(), context: context ?? {} };
    }),
    endOperation: vi.fn((
      _span: unknown,
      result: string,
      details?: Record<string, unknown>,
    ) => {
      endSpans.push({ result, details });
    }),
    withContext: vi.fn(function (this: MockLogger) { return this; }),
    calls,
    spans,
    endSpans,
    _reset() {
      calls.length = 0;
      spans.length = 0;
      endSpans.length = 0;
      mockLogger.debug.mockClear();
      mockLogger.info.mockClear();
      mockLogger.warn.mockClear();
      mockLogger.error.mockClear();
      mockLogger.startOperation.mockClear();
      mockLogger.endOperation.mockClear();
    },
  };

  return mockLogger;
}

// ─── Mocks de modulos ───────────────────────────────────────────

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
  session: {
    defaultSession: {
      cookies: {
        get: (...args: unknown[]) => mockCookiesGet(...args),
        on: (...args: unknown[]) => mockCookiesOn(...args),
        removeListener: (...args: unknown[]) => mockCookiesRemoveListener(...args),
      },
    },
  },
}));

vi.mock('fs', () => ({
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  statSync: vi.fn(() => ({ size: 16 * 1024 * 1024 })),
  openSync: vi.fn(() => 1),
  readSync: vi.fn(),
  closeSync: vi.fn(),
  readdirSync: vi.fn(() => []),
  mkdirSync: vi.fn(),
  unlinkSync: vi.fn(),
}));

vi.mock('../secure-store', () => ({
  setPassword: vi.fn().mockResolvedValue(undefined),
  getPassword: vi.fn().mockResolvedValue(null),
  deletePassword: vi.fn().mockResolvedValue(true),
}));

vi.mock('../observability-logger', () => ({
  createObservabilityLogger: vi.fn((moduleName: string) => {
    const existing = mockLoggerInstances.get(moduleName);
    if (existing) return existing;
    const logger = createMockObservabilityLogger();
    mockLoggerInstances.set(moduleName, logger);
    return logger;
  }),
}));

/** Retorna o logger mock de um modulo, garantindo que existe */
function getLogger(moduleName: string): MockLogger {
  const logger = mockLoggerInstances.get(moduleName);
  if (!logger) throw new Error(`Logger para modulo '${moduleName}' não foi criado`);
  return logger;
}


// ─── Helpers para PISAEngine ────────────────────────────────────

import type {
  PISADependencies,
  IProcessScanner,
  INTPClient,
  IForensicLogger,
  IHashWorker,
  INetworkClient,
  IPermissionsChecker,
  ISystemInfo,
} from '../pisa-engine';

function createPisaDeps(overrides?: Partial<PISADependencies>): PISADependencies {
  return {
    processScanner: {
      scan: vi.fn().mockResolvedValue({ clean: true, detectedProcesses: [] }),
    } as IProcessScanner,
    ntpClient: {
      sync: vi.fn().mockResolvedValue({ offset: 50, reliable: true, blocked: false }),
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:00:00.000Z'),
    } as INTPClient,
    forensicLogger: { logEvent: vi.fn() } as IForensicLogger,
    hashWorker: {
      hashFile: vi.fn().mockResolvedValue('a'.repeat(64)),
      hashString: vi.fn().mockResolvedValue('b'.repeat(64)),
    } as IHashWorker,
    networkClient: {
      checkEndpoint: vi.fn().mockResolvedValue(true),
      fetchReferenceHash: vi.fn().mockResolvedValue({
        executableHash: 'a'.repeat(64),
        chromiumHash: 'a'.repeat(64),
      }),
    } as INetworkClient,
    permissionsChecker: {
      checkPermissions: vi.fn().mockResolvedValue({ granted: true, missing: [] }),
    } as IPermissionsChecker,
    systemInfo: {
      getExecutablePath: vi.fn().mockReturnValue('/usr/bin/lexato'),
      getChromiumPath: vi.fn().mockReturnValue('/usr/lib/chromium'),
      getScreenResolution: vi.fn().mockReturnValue('1920x1080'),
      getAppVersion: vi.fn().mockReturnValue('1.0.0'),
      getElectronVersion: vi.fn().mockReturnValue('40.0.0'),
      getChromiumVersion: vi.fn().mockReturnValue('144.0.0'),
    } as ISystemInfo,
    isPackaged: false,
    ...overrides,
  };
}

// ─── Helpers para CaptureViewManager ────────────────────────────

import type {
  ICaptureViewWindow,
  ICaptureViewInstance,
  CaptureViewFactory,
} from '../capture-view-manager';

function createMockWebContents() {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  return {
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(listener);
    }),
    removeListener: vi.fn(),
    loadURL: vi.fn().mockResolvedValue(undefined),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    canGoBack: vi.fn().mockReturnValue(true),
    canGoForward: vi.fn().mockReturnValue(true),
    getURL: vi.fn().mockReturnValue('https://exemplo.com.br'),
    getTitle: vi.fn().mockReturnValue('Exemplo'),
    isDevToolsOpened: vi.fn().mockReturnValue(false),
    closeDevTools: vi.fn(),
    _listeners: listeners,
    _emit(event: string, ...args: unknown[]) {
      const handlers = listeners.get(event) ?? [];
      handlers.forEach((h) => h(...args));
    },
  };
}

function createMockView(webContents: ReturnType<typeof createMockWebContents>): ICaptureViewInstance {
  return { webContents, setBounds: vi.fn() };
}

function createMockWindow(): ICaptureViewWindow & { _emit: (event: string) => void } {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  return {
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    getBounds: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
    getContentBounds: vi.fn().mockReturnValue({ width: 1280, height: 772 }),
    webContents: { send: vi.fn() },
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(listener);
    }),
    removeListener: vi.fn(),
    _emit(event: string) {
      const handlers = listeners.get(event) ?? [];
      handlers.forEach((h) => h());
    },
  };
}

// ─── Imports dos modulos sob teste ──────────────────────────────

import { PISAEngine } from '../pisa-engine';
import { CaptureViewManager } from '../capture-view-manager';
import { UploadManager } from '../upload-manager';
import { SessionSyncManager } from '../session-sync-manager';


// ─── Testes ─────────────────────────────────────────────────────

describe('Observabilidade - Integracao com modulos do pipeline', () => {
  beforeEach(() => {
    for (const logger of mockLoggerInstances.values()) {
      logger._reset();
    }
  });

  // ─── PISAEngine (Requisitos 2.1, 2.2, 2.3) ───────────────────

  describe('PISAEngine — logs de observabilidade', () => {
    it('deve emitir log INFO de inicio e conclusao do PISA com sucesso (Req 2.1, 2.2)', async () => {
      const deps = createPisaDeps();
      const engine = new PISAEngine(deps);

      await engine.execute({ captureType: 'screenshot', targetUrl: 'https://exemplo.com.br' });

      const pisaLogger = getLogger('PISA');

      expect(pisaLogger.startOperation).toHaveBeenCalledWith(
        'pisaCheck',
        expect.objectContaining({
          captureType: 'screenshot',
          targetUrl: 'https://exemplo.com.br',
        }),
      );

      const infoMessages = pisaLogger.calls
        .filter((c) => c.level === 'info')
        .map((c) => String(c.args[0]));
      expect(infoMessages.some((m) => m.includes('PISA iniciado'))).toBe(true);
      expect(infoMessages.some((m) => m.includes('PISA concluido com sucesso'))).toBe(true);

      expect(pisaLogger.endOperation).toHaveBeenCalledWith(
        expect.any(Object),
        'success',
        expect.objectContaining({ result: 'PISA_OK' }),
      );
    });

    it('deve emitir log ERROR quando PISA falha na conectividade (Req 2.3)', async () => {
      const deps = createPisaDeps({
        networkClient: {
          checkEndpoint: vi.fn().mockResolvedValue(false),
          fetchReferenceHash: vi.fn().mockResolvedValue({
            executableHash: 'a'.repeat(64),
            chromiumHash: 'a'.repeat(64),
          }),
        },
      });
      const engine = new PISAEngine(deps);

      await engine.execute();

      const pisaLogger = getLogger('PISA');

      const errorMessages = pisaLogger.calls
        .filter((c) => c.level === 'error')
        .map((c) => String(c.args[0]));
      expect(errorMessages.some((m) => m.includes('PISA falhou'))).toBe(true);

      expect(pisaLogger.endOperation).toHaveBeenCalledWith(
        expect.any(Object),
        'failure',
        expect.objectContaining({ recoverable: false }),
      );
    });

    it('deve emitir log ERROR quando PISA falha na verificacao de processos (Req 2.3)', async () => {
      const deps = createPisaDeps({
        processScanner: {
          scan: vi.fn().mockResolvedValue({
            clean: false,
            detectedProcesses: [
              { name: 'obs64.exe', pid: 1, category: 'screen_recorder', platform: 'windows' },
            ],
          }),
        },
      });
      const engine = new PISAEngine(deps);

      await engine.execute();

      const pisaLogger = getLogger('PISA');
      const errorCalls = pisaLogger.calls.filter((c) => c.level === 'error');
      expect(errorCalls.length).toBeGreaterThan(0);

      const errorJson = String(errorCalls[0].args[1]);
      expect(errorJson).toContain('PISA_ERR_PROCESS');
    });
  });

  // ─── CaptureViewManager (Requisitos 6.1-6.6) ─────────────────

  describe('CaptureViewManager — logs de observabilidade', () => {
    it('deve emitir log INFO ao criar WebContentsView (Req 6.1)', () => {
      const mockWC = createMockWebContents();
      const mockView = createMockView(mockWC);
      const mockWin = createMockWindow();
      const factory: CaptureViewFactory = vi.fn().mockReturnValue(mockView);

      const manager = new CaptureViewManager(factory);
      manager.create(mockWin, 'https://exemplo.com.br');

      const bvLogger = getLogger('BROWSERVIEW');

      const infoCalls = bvLogger.calls.filter((c) => c.level === 'info');
      expect(infoCalls.length).toBeGreaterThan(0);

      const createMsg = infoCalls.find((c) => String(c.args[0]).includes('criado'));
      expect(createMsg).toBeDefined();

      const createJson = String(createMsg!.args[1]);
      expect(createJson).toContain('https://exemplo.com.br');
      expect(createJson).toContain('nodeIntegration');
    });

    it('deve emitir log INFO ao destruir WebContentsView com URL final (Req 6.2)', () => {
      const mockWC = createMockWebContents();
      const mockView = createMockView(mockWC);
      const mockWin = createMockWindow();
      const factory: CaptureViewFactory = vi.fn().mockReturnValue(mockView);

      const manager = new CaptureViewManager(factory);
      manager.create(mockWin, 'https://exemplo.com.br');

      const bvLogger = getLogger('BROWSERVIEW');
      bvLogger._reset();

      manager.destroy();

      expect(bvLogger.endOperation).toHaveBeenCalledWith(
        expect.any(Object),
        'success',
        expect.objectContaining({ finalUrl: 'https://exemplo.com.br' }),
      );
    });

    it('deve emitir log WARN para navegacao bloqueada (Req 6.3)', () => {
      const mockWC = createMockWebContents();
      const mockView = createMockView(mockWC);
      const mockWin = createMockWindow();
      const factory: CaptureViewFactory = vi.fn().mockReturnValue(mockView);

      const manager = new CaptureViewManager(factory);
      manager.create(mockWin, 'https://exemplo.com.br');

      const bvLogger = getLogger('BROWSERVIEW');
      bvLogger._reset();

      manager.navigate('chrome://settings');

      const warnCalls = bvLogger.calls.filter((c) => c.level === 'warn');
      expect(warnCalls.length).toBeGreaterThan(0);
      expect(String(warnCalls[0].args[0])).toContain('bloqueada');
    });

    it('deve emitir log DEBUG para navegacao valida (Req 6.4)', () => {
      const mockWC = createMockWebContents();
      const mockView = createMockView(mockWC);
      const mockWin = createMockWindow();
      const factory: CaptureViewFactory = vi.fn().mockReturnValue(mockView);

      const manager = new CaptureViewManager(factory);
      manager.create(mockWin, 'https://exemplo.com.br');

      const bvLogger = getLogger('BROWSERVIEW');
      bvLogger._reset();

      manager.navigate('https://outro.com.br');

      const debugCalls = bvLogger.calls.filter((c) => c.level === 'debug');
      expect(debugCalls.length).toBeGreaterThan(0);
      expect(String(debugCalls[0].args[1])).toContain('https://outro.com.br');
    });

    it('deve emitir log ERROR para falha de carregamento (Req 6.5)', () => {
      const mockWC = createMockWebContents();
      const mockView = createMockView(mockWC);
      const mockWin = createMockWindow();
      const factory: CaptureViewFactory = vi.fn().mockReturnValue(mockView);

      const manager = new CaptureViewManager(factory);
      manager.create(mockWin, 'https://exemplo.com.br');

      const bvLogger = getLogger('BROWSERVIEW');
      bvLogger._reset();

      mockWC._emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://invalido.xyz');

      const errorCalls = bvLogger.calls.filter((c) => c.level === 'error');
      expect(errorCalls.length).toBeGreaterThan(0);

      const errorJson = String(errorCalls[0].args[1]);
      expect(errorJson).toContain('https://invalido.xyz');
      expect(errorJson).toContain('-105');
    });

    it('deve emitir log DEBUG para redimensionamento (Req 6.6)', () => {
      const mockWC = createMockWebContents();
      const mockView = createMockView(mockWC);
      const mockWin = createMockWindow();
      const factory: CaptureViewFactory = vi.fn().mockReturnValue(mockView);

      const manager = new CaptureViewManager(factory);
      manager.create(mockWin, 'https://exemplo.com.br');

      const bvLogger = getLogger('BROWSERVIEW');
      bvLogger._reset();

      mockWin.getContentBounds = vi.fn().mockReturnValue({ width: 1400, height: 900 });
      mockWin._emit('resize');

      const debugCalls = bvLogger.calls.filter((c) => c.level === 'debug');
      expect(debugCalls.length).toBeGreaterThan(0);
      expect(String(debugCalls[0].args[0])).toContain('Redimensionamento');
    });
  });


  // ─── UploadManager (Requisitos 4.1-4.9) ─────────────────────

  describe('UploadManager — logs de observabilidade', () => {
    it('deve emitir log INFO de inicio do upload (Req 4.1)', async () => {
      const manager = new UploadManager({
        forensicLogger: { logEvent: vi.fn() },
        ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:00:00.000Z') },
        progressEmitter: { emitProgress: vi.fn() },
        config: { apiBaseUrl: 'https://your-api-gateway.example.com', timeout: 5000 },
      });

      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('Network error'));

      await manager.upload('/tmp/test.webm', 'cap-001', {});

      globalThis.fetch = originalFetch;

      const uploadLogger = getLogger('UPLOAD');

      expect(uploadLogger.startOperation).toHaveBeenCalledWith(
        'uploadMultipart',
        expect.objectContaining({ captureId: 'cap-001' }),
      );

      const infoCalls = uploadLogger.calls.filter((c) => c.level === 'info');
      const startMsg = infoCalls.find((c) => String(c.args[0]).includes('Upload iniciado'));
      expect(startMsg).toBeDefined();

      const startJson = String(startMsg!.args[1]);
      expect(startJson).toContain('cap-001');
      expect(startJson).toContain('captureType');
    });

    it('deve emitir log ERROR quando upload falha (Req 4.3, 4.9)', async () => {
      const uploadLogger = getLogger('UPLOAD');
      uploadLogger._reset();

      const manager = new UploadManager({
        forensicLogger: { logEvent: vi.fn() },
        ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:00:00.000Z') },
        progressEmitter: { emitProgress: vi.fn() },
        config: { apiBaseUrl: 'https://your-api-gateway.example.com', timeout: 5000 },
      });

      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('Timeout'));

      const result = await manager.upload('/tmp/test.webm', 'cap-002', {});

      globalThis.fetch = originalFetch;

      expect(result.success).toBe(false);

      // O upload falha no catch geral e registra endOperation com failure
      expect(uploadLogger.endOperation).toHaveBeenCalledWith(
        expect.any(Object),
        'failure',
        expect.objectContaining({ captureId: 'cap-002' }),
      );
    });

    it('deve emitir log INFO para pausa e retomada do upload (Req 4.8)', () => {
      const uploadLogger = getLogger('UPLOAD');
      uploadLogger._reset();

      const manager = new UploadManager({
        forensicLogger: { logEvent: vi.fn() },
        ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:00:00.000Z') },
        progressEmitter: { emitProgress: vi.fn() },
        config: { apiBaseUrl: 'https://your-api-gateway.example.com' },
      });

      manager.pause();

      const pauseCalls = uploadLogger.calls.filter(
        (c) => c.level === 'info' && String(c.args[0]).includes('pausado'),
      );
      expect(pauseCalls.length).toBeGreaterThan(0);

      manager.resume();

      const resumeCalls = uploadLogger.calls.filter(
        (c) => c.level === 'info' && String(c.args[0]).includes('retomado'),
      );
      expect(resumeCalls.length).toBeGreaterThan(0);
    });
  });

  // ─── SessionSyncManager (Requisitos 7.1-7.6) ─────────────────

  describe('SessionSyncManager — logs de observabilidade', () => {
    it('deve emitir log INFO ao iniciar monitoramento (Req 7.1)', () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      const ssLogger = getLogger('SESSION_SYNC');

      const infoCalls = ssLogger.calls.filter((c) => c.level === 'info');
      const startMsg = infoCalls.find((c) =>
        String(c.args[0]).includes('Monitoramento de cookies iniciado'),
      );
      expect(startMsg).toBeDefined();

      const startJson = String(startMsg!.args[1]);
      expect(startJson).toContain('intervaloDebounceMs');

      manager.reset();
    });

    it('deve emitir log DEBUG para mudanca de cookie (Req 7.2)', () => {
      let cookieHandler: ((...args: unknown[]) => void) | null = null;
      mockCookiesOn.mockImplementation((_event: string, handler: (...args: unknown[]) => void) => {
        cookieHandler = handler;
      });

      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      const ssLogger = getLogger('SESSION_SYNC');
      ssLogger._reset();

      expect(cookieHandler).not.toBeNull();
      cookieHandler!(
        {},
        { name: 'sb-abc-auth-token', value: 'test', domain: 'your-app-domain.example.com' },
        'explicit',
        false,
      );

      const debugCalls = ssLogger.calls.filter((c) => c.level === 'debug');
      const cookieMsg = debugCalls.find((c) =>
        String(c.args[0]).includes('Mudanca de cookie detectada'),
      );
      expect(cookieMsg).toBeDefined();

      manager.reset();
    });

    it('deve emitir log INFO para extracao de token bem-sucedida (Req 7.3)', async () => {
      const validSession = {
        access_token: 'test-access',
        refresh_token: 'test-refresh',
        expires_at: 1700000000,
        user: { id: 'user-123' },
      };
      const encoded = Buffer.from(JSON.stringify(validSession)).toString('base64url');

      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      const manager = SessionSyncManager.getInstance();
      const ssLogger = getLogger('SESSION_SYNC');
      ssLogger._reset();

      const token = await manager.extractTokenFromCookies();

      expect(token).not.toBeNull();

      const infoCalls = ssLogger.calls.filter((c) => c.level === 'info');
      const tokenMsg = infoCalls.find((c) =>
        String(c.args[0]).includes('Token extraido'),
      );
      expect(tokenMsg).toBeDefined();

      manager.reset();
    });

    it('deve emitir log ERROR para falha de extracao de token (Req 7.4)', async () => {
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: 'invalid-not-base64!!!' },
      ]);

      const manager = SessionSyncManager.getInstance();
      const ssLogger = getLogger('SESSION_SYNC');
      ssLogger._reset();

      const token = await manager.extractTokenFromCookies();

      expect(token).toBeNull();

      const errorCalls = ssLogger.calls.filter((c) => c.level === 'error');
      const failMsg = errorCalls.find((c) =>
        String(c.args[0]).includes('Falha na extracao'),
      );
      expect(failMsg).toBeDefined();

      manager.reset();
    });
  });
});
