/**
 * Teste de propriedade — URLs de requisição do CREDITS_CONSUME
 *
 * Feature: electron-chromium-security-update, Property 7: URLs de requisição correspondem ao padrão esperado
 *
 * Para qualquer combinação válida de evidenceId e captureType, a URL
 * construída pelo handler de consumo de créditos deve corresponder ao
 * padrão `{API_URL}/payments/consume-credit` com os parâmetros corretos no body.
 *
 * **Valida: Requisito 9.4**
 *
 * @module credit-consume-url.property.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';

// ─── Captura de chamadas fetch ──────────────────────────────────

interface CapturedFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

let capturedFetchCalls: CapturedFetchCall[] = [];
let originalFetch: typeof globalThis.fetch;

// ─── Mock do authManager ────────────────────────────────────────

const mockGetToken = vi.fn();

const mockAuthManagerInstance = {
  getToken: mockGetToken,
  getUserProfile: vi.fn(),
  getCreditsBalance: vi.fn(),
  login: vi.fn(),
  loginWithEmail: vi.fn(),
  logout: vi.fn(),
};

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: vi.fn().mockReturnValue(mockAuthManagerInstance),
  },
}));

// ─── Mock do logger ─────────────────────────────────────────────

vi.mock('../logger', () => ({
  createLogger: vi.fn().mockReturnValue({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// ─── Mock do electron ───────────────────────────────────────────

const registeredHandlers: Map<string, (...args: unknown[]) => unknown> = new Map();

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    setAsDefaultProtocolClient: vi.fn(),
    once: vi.fn(),
    removeAllListeners: vi.fn(),
    getPath: vi.fn().mockReturnValue('/tmp'),
    getVersion: vi.fn().mockReturnValue('1.0.0'),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  BrowserWindow: vi.fn().mockImplementation(() => ({
    webContents: { send: vi.fn(), id: 1 },
    on: vi.fn(),
    once: vi.fn(),
  })),
  WebContentsView: vi.fn(),
  globalShortcut: { register: vi.fn(), unregister: vi.fn(), unregisterAll: vi.fn() },
  clipboard: { writeText: vi.fn(), readText: vi.fn() },
  shell: { openExternal: vi.fn() },
}));

// ─── Mocks de módulos auxiliares ────────────────────────────────

vi.mock('../url-preview', () => ({ generateUrlPreview: vi.fn() }));
vi.mock('../video-capture', () => ({ VideoCapture: vi.fn() }));
vi.mock('../hash-worker', () => ({ HashWorker: vi.fn() }));
vi.mock('../merkle-tree-builder', () => ({ MerkleTreeBuilder: vi.fn() }));
vi.mock('../forensic-logger', () => ({ ForensicLogger: vi.fn().mockImplementation(() => ({
  startSession: vi.fn(), logEvent: vi.fn(), getEntries: vi.fn().mockReturnValue([]),
})) }));
vi.mock('../ntp-client', () => ({
  NTPClient: { getInstance: vi.fn().mockReturnValue({
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
    getOffset: vi.fn().mockReturnValue(0),
    sync: vi.fn().mockResolvedValue({ offset: 0, reliable: true, blocked: false }),
  }) },
}));
vi.mock('../pisa-engine', () => ({ PISAEngine: vi.fn() }));
vi.mock('../process-scanner', () => ({ ProcessScanner: vi.fn() }));
vi.mock('../permissions-checker', () => ({ PermissionsChecker: vi.fn() }));
vi.mock('../lockdown-manager', () => ({ LockdownManager: vi.fn() }));
vi.mock('../json-store-adapter', () => ({ JsonStoreAdapter: vi.fn() }));
vi.mock('../upload-manager', () => ({ UploadManager: vi.fn() }));
vi.mock('../error-pages', () => ({ generateErrorPageHTML: vi.fn() }));
vi.mock('../tls-certificate-collector', () => ({ TLSCertificateCollector: vi.fn() }));
vi.mock('../ipc-utils', () => ({
  createForensicLoggerAdapter: vi.fn(),
  collectEnvironmentMetadata: vi.fn(),
  collectEnvironmentMetadataWithIP: vi.fn(),
  registerImmediateTimestamp: vi.fn(),
}));
vi.mock('../observability-logger', () => ({
  createObservabilityLogger: vi.fn().mockReturnValue({
    info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue({ operationId: 'test' }),
    endOperation: vi.fn(),
  }),
}));

// ─── Helpers ────────────────────────────────────────────────────

function createFakeIpcEvent(): Electron.IpcMainInvokeEvent {
  return {
    senderFrame: { url: 'file:///app/index.html' },
    sender: { id: 1, send: vi.fn() },
  } as unknown as Electron.IpcMainInvokeEvent;
}

function setupFetchMock(): void {
  capturedFetchCalls = [];
  globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';

    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
      Object.assign(headers, init.headers);
    }

    let body: Record<string, unknown> | null = null;
    if (init?.body && typeof init.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = null; }
    }

    capturedFetchCalls.push({ url, method, headers, body });

    return new Response(JSON.stringify({ success: true, remainingBalance: 9 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
}

// ─── Constantes ─────────────────────────────────────────────────

const API_BASE_URL = 'https://your-api-gateway.example.com';
const EXPECTED_ENDPOINT = `${API_BASE_URL}/v1/payments/consume-credit`;

// ═══════════════════════════════════════════════════════════════════
// Property 7: URLs de requisição correspondem ao padrão esperado
// ═══════════════════════════════════════════════════════════════════

describe('Property 7: URLs de requisição correspondem ao padrão esperado', () => {
  beforeEach(async () => {
    registeredHandlers.clear();
    originalFetch = globalThis.fetch;

    mockGetToken.mockResolvedValue({ accessToken: 'valid-jwt-token' });
    setupFetchMock();

    const { registerIpcHandlers } = await import('../ipc-handlers');
    registerIpcHandlers();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // Feature: electron-chromium-security-update, Property 7: URLs de requisição correspondem ao padrão esperado
  it('para qualquer evidenceId UUID e captureType, a URL deve ser {API_URL}/payments/consume-credit', async () => {
    const handler = registeredHandlers.get('credits:consume');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.oneof(fc.constant('screenshot'), fc.constant('video')),
        async (evidenceId, _captureType) => {
          capturedFetchCalls = [];
          const event = createFakeIpcEvent();

          await handler!(event, evidenceId);

          // Deve ter feito exatamente 1 chamada fetch
          expect(capturedFetchCalls.length).toBe(1);

          const chamada = capturedFetchCalls[0];

          // URL corresponde ao padrão esperado
          expect(chamada.url).toBe(EXPECTED_ENDPOINT);

          // Método é POST
          expect(chamada.method).toBe('POST');

          // Body contém evidenceId correto
          expect(chamada.body).toHaveProperty('evidenceId', evidenceId);

          // Headers obrigatórios presentes
          expect(chamada.headers['Content-Type']).toBe('application/json');
          expect(chamada.headers['Authorization']).toMatch(/^Bearer .+/);
        },
      ),
      { numRuns: 100, verbose: true, endOnFailure: true },
    );
  });
});
