/**
 * Testes unitários complementares — CREDITS_CONSUME
 *
 * Verifica o comportamento do handler corrigido com valores específicos:
 *   4.1 Fluxo de sucesso (HTTP 200)
 *   4.2 Saldo insuficiente (HTTP 402)
 *   4.3 Erro genérico do servidor (HTTP 500)
 *
 * Validates: Requirements 2.1, 2.2, 2.3, 2.4, 3.3
 *
 * @module credit-consume-unit.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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

/** Armazena handlers registrados via ipcMain.handle */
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

/**
 * Cria um evento IPC falso com senderFrame válido.
 * validateSender aceita origens file://, lexato-capture:// e localhost.
 */
function createFakeIpcEvent(): Electron.IpcMainInvokeEvent {
  return {
    senderFrame: { url: 'file:///app/index.html' },
    sender: { id: 1, send: vi.fn() },
  } as unknown as Electron.IpcMainInvokeEvent;
}

/**
 * Configura mock de fetch global que captura URL, headers e body,
 * retornando resposta HTTP customizada.
 *
 * @param status - Código HTTP da resposta
 * @param body - Body da resposta JSON
 */
function setupFetchMock(status: number, body: Record<string, unknown>): void {
  capturedFetchCalls = [];
  globalThis.fetch = vi.fn().mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';

    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
      Object.assign(headers, init.headers);
    }

    let parsedBody: Record<string, unknown> | null = null;
    if (init?.body && typeof init.body === 'string') {
      try { parsedBody = JSON.parse(init.body); } catch { parsedBody = null; }
    }

    capturedFetchCalls.push({ url, method, headers, body: parsedBody });

    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
}

// ─── Constantes ─────────────────────────────────────────────────

const API_BASE_URL = 'https://your-api-gateway.example.com';
const ENDPOINT_CORRETO = `${API_BASE_URL}/v1/payments/consume-credit`;
const CAPTURE_ID = '4aed714e-1234-5678-abcd-ef0123456789';
const AUTH_TOKEN = 'valid-jwt-token-abc123';

// ═══════════════════════════════════════════════════════════════════
// Testes unitários complementares — CREDITS_CONSUME
// ═══════════════════════════════════════════════════════════════════

describe('Testes unitários — CREDITS_CONSUME handler corrigido', () => {
  beforeEach(async () => {
    registeredHandlers.clear();
    originalFetch = globalThis.fetch;
    capturedFetchCalls = [];

    // Token válido para que o handler prossiga com a requisição HTTP
    mockGetToken.mockResolvedValue({ accessToken: AUTH_TOKEN });

    // Registra os handlers IPC
    const { registerIpcHandlers } = await import('../ipc-handlers');
    registerIpcHandlers();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // ─── 4.1 Fluxo de sucesso (HTTP 200) ─────────────────────────

  /**
   * Verifica que o handler retorna sucesso quando o backend responde HTTP 200,
   * e que a URL, headers e body da requisição estão corretos.
   *
   * Validates: Requirements 2.1, 2.2, 2.3
   */
  it('4.1 — HTTP 200: retorna { success: true, data: true } com URL, headers e body corretos', async () => {
    const handler = registeredHandlers.get('credits:consume');
    expect(handler).toBeDefined();

    setupFetchMock(200, { success: true, remainingBalance: 9 });

    const event = createFakeIpcEvent();
    const result = await handler!(event, CAPTURE_ID) as {
      success: boolean;
      data?: boolean;
    };

    // Resultado de sucesso
    expect(result.success).toBe(true);
    expect(result.data).toBe(true);

    // Verificação da requisição HTTP
    expect(capturedFetchCalls).toHaveLength(1);
    const chamada = capturedFetchCalls[0];

    // URL correta: /v1/payments/consume-credit
    expect(chamada.url).toBe(ENDPOINT_CORRETO);

    // Método POST
    expect(chamada.method).toBe('POST');

    // Headers corretos
    expect(chamada.headers['Authorization']).toBe(`Bearer ${AUTH_TOKEN}`);
    expect(chamada.headers['Content-Type']).toBe('application/json');

    // Body com evidenceId (não captureId)
    expect(chamada.body).toEqual({ evidenceId: CAPTURE_ID });
  });

  // ─── 4.2 Saldo insuficiente (HTTP 402) ───────────────────────

  /**
   * Verifica que o handler retorna INSUFFICIENT_CREDITS quando o backend
   * responde HTTP 402 (saldo insuficiente).
   *
   * Validates: Requirements 2.4
   */
  it('4.2 — HTTP 402: retorna { success: false, error: { code: INSUFFICIENT_CREDITS } }', async () => {
    const handler = registeredHandlers.get('credits:consume');
    expect(handler).toBeDefined();

    setupFetchMock(402, { error: 'Insufficient credits' });

    const event = createFakeIpcEvent();
    const result = await handler!(event, CAPTURE_ID) as {
      success: boolean;
      error?: { code: string; message: string };
    };

    // Resultado de erro tipado
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error!.code).toBe('INSUFFICIENT_CREDITS');
  });

  // ─── 4.3 Erro genérico do servidor (HTTP 500) ────────────────

  /**
   * Verifica que o handler retorna CREDITS_CONSUME_FAILED quando o backend
   * responde com erro HTTP genérico (500, 503, etc.).
   *
   * Validates: Requirements 3.3
   */
  it('4.3 — HTTP 500: retorna { success: false, error: { code: CREDITS_CONSUME_FAILED } }', async () => {
    const handler = registeredHandlers.get('credits:consume');
    expect(handler).toBeDefined();

    setupFetchMock(500, { error: 'Internal Server Error' });

    const event = createFakeIpcEvent();
    const result = await handler!(event, CAPTURE_ID) as {
      success: boolean;
      error?: { code: string; message: string };
    };

    // Resultado de erro genérico
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error!.code).toBe('CREDITS_CONSUME_FAILED');
  });
});
