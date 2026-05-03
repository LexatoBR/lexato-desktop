/**
 * Testes de propriedade — Mapeamento de respostas HTTP no handler EVIDENCE_CERTIFY.
 *
 * Usa fast-check para verificar que qualquer codigo de status HTTP retornado
 * pelo endpoint `/api/evidence/certify` e mapeado corretamente para IpcResult.
 *
 * Feature: forensic-log-enrichment, Property 5: Mapeamento de respostas HTTP no handler EVIDENCE_CERTIFY
 * Valida: Requisitos 10.3, 10.4
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import type { IpcResult } from '../../shared/types';

// ─── Captura de handlers registrados via ipcMain.handle ─────────

const registeredHandlers: Map<string, (...args: unknown[]) => unknown> = new Map();

// ─── Mock do electron ───────────────────────────────────────────

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    setAsDefaultProtocolClient: vi.fn(),
    once: vi.fn(),
    removeAllListeners: vi.fn(),
    getPath: vi.fn().mockReturnValue('/tmp'),
    getVersion: vi.fn().mockReturnValue('1.0.0'),
    getLocale: vi.fn().mockReturnValue('pt-BR'),
    getAppPath: vi.fn().mockReturnValue('/app'),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  BrowserWindow: {
    fromWebContents: vi.fn().mockReturnValue(null),
  },
  WebContentsView: vi.fn(),
  globalShortcut: { register: vi.fn(), unregister: vi.fn(), unregisterAll: vi.fn() },
  clipboard: { writeText: vi.fn(), readText: vi.fn() },
  shell: { openExternal: vi.fn() },
}));

// ─── Mock do AuthManager ────────────────────────────────────────

const mockGetToken = vi.fn();

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: () => ({
      getToken: mockGetToken,
      startOAuthFlow: vi.fn(),
      signInWithEmail: vi.fn(),
      logout: vi.fn(),
      getUserProfile: vi.fn(),
      getCreditsBalance: vi.fn(),
    }),
  },
}));

// ─── Mocks de modulos auxiliares ────────────────────────────────

vi.mock('../logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: vi.fn().mockReturnValue({
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
  }),
}));

vi.mock('../observability-logger', () => ({
  ObservabilityLogger: {
    getInstance: () => ({
      info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(),
    }),
  },
  createObservabilityLogger: vi.fn().mockReturnValue({
    info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue({ operationId: 'test' }),
    endOperation: vi.fn(),
  }),
}));

vi.mock('../desktop-notification-manager', () => ({
  DesktopNotificationManager: {
    getInstance: () => ({
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

vi.mock('dgram', () => ({ createSocket: vi.fn() }));
vi.mock('dns', () => ({
  lookup: vi.fn((_h: string, _f: number, cb: (e: Error | null, a: string) => void) => cb(null, '127.0.0.1')),
}));

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: () => ({
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-06-01T12:00:00.000Z'),
      getOffset: vi.fn().mockReturnValue(0),
    }),
  },
}));

vi.mock('../forensic-logger', () => ({
  ForensicLogger: vi.fn().mockImplementation(() => ({
    startSession: vi.fn(), logSessionStart: vi.fn(), logSessionEnd: vi.fn(),
    logEvent: vi.fn(), logDomainInfo: vi.fn(), logDnsResolution: vi.fn(),
    getEntries: vi.fn().mockReturnValue([]),
    getLogHash: vi.fn().mockResolvedValue('abc123'),
    getSessionId: vi.fn().mockReturnValue('session-1'),
    getEntryCount: vi.fn().mockReturnValue(0),
    getLastEntryHash: vi.fn().mockReturnValue(''),
  })),
}));

vi.mock('../forensic-enrichment-collector', () => ({
  collectEnrichmentData: vi.fn().mockResolvedValue({}),
  collectDomainInfo: vi.fn().mockResolvedValue({}),
  collectDnsResolution: vi.fn().mockResolvedValue({}),
}));

vi.mock('../ipc-utils', () => ({
  createForensicLoggerAdapter: vi.fn().mockReturnValue({ logEvent: vi.fn() }),
  registerImmediateTimestamp: vi.fn().mockResolvedValue(undefined),
  collectEnvironmentMetadataWithIP: vi.fn().mockResolvedValue({}),
  collectEnvironmentMetadata: vi.fn().mockResolvedValue({}),
}));

vi.mock('../pisa-engine', () => ({ PISAEngine: vi.fn() }));
vi.mock('../lockdown-manager', () => ({ LockdownManager: vi.fn() }));
vi.mock('../hash-worker', () => ({ HashWorker: vi.fn() }));
vi.mock('../merkle-tree-builder', () => ({ MerkleTreeBuilder: vi.fn() }));
vi.mock('../permissions-checker', () => ({ PermissionsChecker: vi.fn() }));
vi.mock('../process-scanner', () => ({ ProcessScanner: vi.fn() }));
vi.mock('../video-capture', () => ({ VideoCapture: vi.fn() }));
vi.mock('../screenshot-capture', () => ({ captureFullpageScreenshot: vi.fn() }));
vi.mock('../capture-request-interceptor', () => ({ CaptureRequestInterceptor: vi.fn() }));
vi.mock('../tls-certificate-collector', () => ({ TLSCertificateCollector: vi.fn() }));
vi.mock('../upload-manager', () => ({ UploadManager: vi.fn() }));
vi.mock('../ip-resolver', () => ({ resolveIP: vi.fn() }));
vi.mock('../url-preview', () => ({ generateUrlPreview: vi.fn() }));
vi.mock('../error-pages', () => ({ generateErrorPageHTML: vi.fn() }));
vi.mock('../json-store-adapter', () => ({ JsonStoreAdapter: vi.fn() }));
vi.mock('../window-mode-manager', () => ({
  WindowModeManager: { getInstance: () => ({ setBackgroundThrottling: vi.fn() }) },
}));

// ─── Helpers ────────────────────────────────────────────────────

/** Cria evento IPC falso com senderFrame valido para validateSender */
function createFakeIpcEvent(): Electron.IpcMainInvokeEvent {
  return {
    senderFrame: { url: 'file:///app/index.html' },
    sender: { id: 1, send: vi.fn() },
  } as unknown as Electron.IpcMainInvokeEvent;
}

let originalFetch: typeof globalThis.fetch;

/**
 * Configura mock de fetch global que retorna resposta HTTP com status e body.
 * Para status 200, retorna JSON parseavel. Para outros, retorna texto.
 */
function setupFetchMock(status: number, body?: Record<string, unknown>): void {
  const responseBody = body ?? (status === 200
    ? { status: 'processing', chainOfCustodyId: 'coc-123' }
    : { error: `HTTP ${status}` });

  globalThis.fetch = vi.fn().mockImplementation(async () => {
    return new Response(JSON.stringify(responseBody), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
}

// ─── Arbitrarios ────────────────────────────────────────────────

/** Gera codigos HTTP especificos que o handler mapeia explicitamente */
const knownStatusArb = fc.constantFrom(200, 402, 409, 503);

/** Gera codigos HTTP de erro genericos (4xx/5xx excluindo 402, 409, 503) */
const genericErrorStatusArb = fc.integer({ min: 400, max: 599 })
  .filter(s => s !== 402 && s !== 409 && s !== 503);

/** Gera qualquer codigo HTTP valido (100-599) */
const anyHttpStatusArb = fc.oneof(
  knownStatusArb,
  genericErrorStatusArb,
  fc.integer({ min: 100, max: 199 }), // 1xx informativos (tratados como !ok)
  fc.integer({ min: 300, max: 399 }), // 3xx redirecionamentos (tratados como !ok)
);

/** Gera captureId no formato UUID */
const captureIdArb = fc.uuid();

/** Gera action valida */
const actionArb = fc.constantFrom('approve' as const, 'discard' as const);

// ═══════════════════════════════════════════════════════════════════
// Propriedade 5: Mapeamento de respostas HTTP no handler EVIDENCE_CERTIFY
// ═══════════════════════════════════════════════════════════════════

describe('Feature: forensic-log-enrichment, Property 5: Mapeamento de respostas HTTP no handler EVIDENCE_CERTIFY', () => {
  beforeEach(async () => {
    registeredHandlers.clear();
    originalFetch = globalThis.fetch;

    // Token valido para que o handler prossiga com a requisicao HTTP
    mockGetToken.mockResolvedValue({
      accessToken: 'mock-jwt-token',
      userId: 'user-123',
    });

    // Registra os handlers IPC
    const { registerIpcHandlers } = await import('../ipc-handlers');
    registerIpcHandlers();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  /**
   * Validates: Requirements 10.3
   *
   * Para status HTTP 200, o handler deve retornar IpcResult com success: true
   * e data contendo status e chainOfCustodyId.
   */
  it('status 200 retorna success: true com data.status e data.chainOfCustodyId', async () => {
    const handler = registeredHandlers.get('evidence:certify');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        captureIdArb,
        actionArb,
        async (captureId, action) => {
          const responseBody = { status: 'processing', chainOfCustodyId: `coc-${captureId}` };
          setupFetchMock(200, responseBody);

          const event = createFakeIpcEvent();
          const result = await handler!(event, captureId, action) as IpcResult<{ status: string; chainOfCustodyId?: string }>;

          expect(result.success).toBe(true);
          expect(result.data).toBeDefined();
          expect(result.data!.status).toBe('processing');
          expect(result.data!.chainOfCustodyId).toBe(`coc-${captureId}`);
          expect(result.error).toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Validates: Requirements 10.4
   *
   * Para status HTTP 402, o handler deve retornar IpcResult com
   * success: false e error.code: 'INSUFFICIENT_CREDITS'.
   */
  it('status 402 retorna error.code INSUFFICIENT_CREDITS', async () => {
    const handler = registeredHandlers.get('evidence:certify');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        captureIdArb,
        actionArb,
        async (captureId, action) => {
          setupFetchMock(402);

          const event = createFakeIpcEvent();
          const result = await handler!(event, captureId, action) as IpcResult;

          expect(result.success).toBe(false);
          expect(result.error).toBeDefined();
          expect(result.error!.code).toBe('INSUFFICIENT_CREDITS');
          expect(result.error!.message).toBeTruthy();
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Validates: Requirements 10.4
   *
   * Para status HTTP 409, o handler deve retornar IpcResult com
   * success: false e error.code: 'ALREADY_PROCESSED'.
   */
  it('status 409 retorna error.code ALREADY_PROCESSED', async () => {
    const handler = registeredHandlers.get('evidence:certify');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        captureIdArb,
        actionArb,
        async (captureId, action) => {
          setupFetchMock(409);

          const event = createFakeIpcEvent();
          const result = await handler!(event, captureId, action) as IpcResult;

          expect(result.success).toBe(false);
          expect(result.error).toBeDefined();
          expect(result.error!.code).toBe('ALREADY_PROCESSED');
          expect(result.error!.message).toBeTruthy();
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Validates: Requirements 10.4
   *
   * Para status HTTP 503, o handler deve retornar IpcResult com
   * success: false e error.code: 'SERVICE_UNAVAILABLE'.
   */
  it('status 503 retorna error.code SERVICE_UNAVAILABLE', async () => {
    const handler = registeredHandlers.get('evidence:certify');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        captureIdArb,
        actionArb,
        async (captureId, action) => {
          setupFetchMock(503);

          const event = createFakeIpcEvent();
          const result = await handler!(event, captureId, action) as IpcResult;

          expect(result.success).toBe(false);
          expect(result.error).toBeDefined();
          expect(result.error!.code).toBe('SERVICE_UNAVAILABLE');
          expect(result.error!.message).toBeTruthy();
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Validates: Requirements 10.4
   *
   * Para qualquer status HTTP de erro (4xx/5xx) que não seja 402, 409 ou 503,
   * o handler deve retornar IpcResult com success: false e error.code: 'CERTIFICATION_FAILED'.
   */
  it('outros erros HTTP retornam error.code CERTIFICATION_FAILED', async () => {
    const handler = registeredHandlers.get('evidence:certify');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        captureIdArb,
        actionArb,
        genericErrorStatusArb,
        async (captureId, action, status) => {
          setupFetchMock(status);

          const event = createFakeIpcEvent();
          const result = await handler!(event, captureId, action) as IpcResult;

          expect(result.success).toBe(false);
          expect(result.error).toBeDefined();
          expect(result.error!.code).toBe('CERTIFICATION_FAILED');
          expect(result.error!.message).toContain(String(status));
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Validates: Requirements 10.3, 10.4
   *
   * Propriedade universal: para qualquer codigo HTTP, o handler retorna
   * um IpcResult valido com a estrutura correta de mapeamento.
   */
  it('qualquer codigo HTTP retorna IpcResult valido com mapeamento correto', async () => {
    const handler = registeredHandlers.get('evidence:certify');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        captureIdArb,
        actionArb,
        anyHttpStatusArb,
        async (captureId, action, status) => {
          setupFetchMock(status);

          const event = createFakeIpcEvent();
          const result = await handler!(event, captureId, action) as IpcResult<{ status: string; chainOfCustodyId?: string }>;

          // Estrutura basica do IpcResult sempre presente
          expect(typeof result.success).toBe('boolean');

          if (status === 200) {
            // Sucesso: success true, data presente, sem erro
            expect(result.success).toBe(true);
            expect(result.data).toBeDefined();
            expect(result.error).toBeUndefined();
          } else {
            // Erro: success false, erro presente com code e message
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(typeof result.error!.code).toBe('string');
            expect(result.error!.code.length).toBeGreaterThan(0);
            expect(typeof result.error!.message).toBe('string');
            expect(result.error!.message.length).toBeGreaterThan(0);

            // Mapeamento especifico por status
            if (status === 402) {
              expect(result.error!.code).toBe('INSUFFICIENT_CREDITS');
            } else if (status === 409) {
              expect(result.error!.code).toBe('ALREADY_PROCESSED');
            } else if (status === 503) {
              expect(result.error!.code).toBe('SERVICE_UNAVAILABLE');
            } else {
              expect(result.error!.code).toBe('CERTIFICATION_FAILED');
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
