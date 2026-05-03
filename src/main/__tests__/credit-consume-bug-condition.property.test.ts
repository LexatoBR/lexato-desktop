/**
 * Teste exploratório da condição de bug — CREDITS_CONSUME
 *
 * Property 1: Bug Condition — Endpoint e campo do body incorretos
 * no handler CREDITS_CONSUME de ipc-handlers.ts.
 *
 * CRITICO: Este teste DEVE FALHAR no código não corrigido.
 * A falha confirma que os 2 defeitos existem:
 *   1. URL usa `/v1/credits/consume` em vez de `/v1/payments/consume-credit`
 *   2. Body envia `{ captureId }` em vez de `{ evidenceId: captureId }`
 *
 * NÃO tente corrigir o teste ou o código quando ele falhar.
 * Após a correção (task 3), este mesmo teste será re-executado e DEVE PASSAR.
 *
 * Validates: Requirements 1.1, 1.2, 2.1, 2.2
 *
 * @module credit-consume-bug-condition.property.test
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
 * Configura mock de fetch global que captura URL e body das requisições.
 * Retorna HTTP 200 com body de sucesso para simular backend funcional.
 */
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

    return new Response(JSON.stringify({
      success: true,
      remainingBalance: 9,
      consumedCredits: 1,
      transactionId: 'txn-test-001',
      timestamp: '2025-01-15T10:30:00.000Z',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof globalThis.fetch;
}

// ─── Constantes ─────────────────────────────────────────────────

const API_BASE_URL = 'https://your-api-gateway.example.com';

/** Endpoint correto conforme registrado no API Gateway (infra/cdk/lib/nested/api-routes.ts) */
const ENDPOINT_CORRETO = `${API_BASE_URL}/v1/payments/consume-credit`;

// ═══════════════════════════════════════════════════════════════════
// Property 1: Bug Condition — Endpoint e body incorretos
// ═══════════════════════════════════════════════════════════════════

describe('Property 1: Bug Condition — CREDITS_CONSUME endpoint e body incorretos', () => {
  beforeEach(async () => {
    registeredHandlers.clear();
    originalFetch = globalThis.fetch;

    // Token válido para que o handler prossiga com a requisição HTTP
    mockGetToken.mockResolvedValue({ accessToken: 'valid-jwt-token-abc123' });

    setupFetchMock();

    // Registra os handlers IPC chamando a função exportada
    const { registerIpcHandlers } = await import('../ipc-handlers');
    registerIpcHandlers();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  /**
   * Caso 1: Verifica que a URL da requisição HTTP é o endpoint correto.
   *
   * Comportamento esperado (pós-correção):
   *   URL = `${apiBaseUrl}/v1/payments/consume-credit`
   *
   * Comportamento atual (bug):
   *   URL = `${apiBaseUrl}/v1/credits/consume`
   *
   * Este teste DEVE FALHAR no código não corrigido — a falha confirma
   * que o endpoint está errado (Req 1.1, 2.1).
   *
   * Validates: Requirements 1.1, 2.1
   */
  it('Caso 1: URL da requisição deve ser /v1/payments/consume-credit', async () => {
    const handler = registeredHandlers.get('credits:consume');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        async (captureId) => {
          capturedFetchCalls = [];
          const event = createFakeIpcEvent();

          await handler!(event, captureId);

          // Deve ter feito exatamente 1 chamada fetch
          expect(capturedFetchCalls.length).toBe(1);

          const chamada = capturedFetchCalls[0];

          // Endpoint correto: /v1/payments/consume-credit
          // Bug: código usa /v1/credits/consume
          expect(chamada.url).toBe(ENDPOINT_CORRETO);
        },
      ),
      { numRuns: 5 },
    );
  });

  /**
   * Caso 2: Verifica que o body da requisição contém { evidenceId: captureId }.
   *
   * Comportamento esperado (pós-correção):
   *   body = { evidenceId: captureId }
   *
   * Comportamento atual (bug):
   *   body = { captureId: captureId }
   *
   * Este teste DEVE FALHAR no código não corrigido — a falha confirma
   * que o campo do body está errado (Req 1.2, 2.2).
   *
   * Validates: Requirements 1.2, 2.2
   */
  it('Caso 2: Body da requisição deve conter { evidenceId: captureId }', async () => {
    const handler = registeredHandlers.get('credits:consume');
    expect(handler).toBeDefined();

    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        async (captureId) => {
          capturedFetchCalls = [];
          const event = createFakeIpcEvent();

          await handler!(event, captureId);

          expect(capturedFetchCalls.length).toBe(1);

          const chamada = capturedFetchCalls[0];

          // Campo correto: evidenceId (conforme ConsumeCreditsBodySchema)
          // Bug: código envia { captureId } em vez de { evidenceId }
          expect(chamada.body).toHaveProperty('evidenceId', captureId);
          expect(chamada.body).not.toHaveProperty('captureId');
        },
      ),
      { numRuns: 5 },
    );
  });
});
