/**
 * Testes de preservação por propriedade — CREDITS_CONSUME
 *
 * Property 2: Preservation — Comportamentos ortogonais inalterados
 * (token ausente, HTTP 402, inputs inválidos)
 *
 * Metodologia observation-first: cada teste observa e captura o comportamento
 * atual do código NÃO corrigido, estabelecendo baseline para garantir que
 * a correção do endpoint e body não introduza regressões.
 *
 * RESULTADO ESPERADO: Todos os testes PASSAM no código não corrigido.
 *
 * Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6
 *
 * @module credit-consume-preservation.property.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';

// ─── Captura de chamadas fetch ──────────────────────────────────

let fetchCallCount = 0;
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
 * Configura mock de fetch global que retorna resposta HTTP customizada.
 * Rastreia quantidade de chamadas para verificar se fetch foi invocado.
 *
 * @param status - Código HTTP da resposta
 * @param body - Body da resposta JSON
 */
function setupFetchMockWithStatus(status: number, body: Record<string, unknown>): void {
  fetchCallCount = 0;
  globalThis.fetch = vi.fn().mockImplementation(async () => {
    fetchCallCount++;
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
}

// ═══════════════════════════════════════════════════════════════════
// Property 2: Preservation — Comportamentos ortogonais inalterados
// ═══════════════════════════════════════════════════════════════════

describe('Property 2: Preservation — CREDITS_CONSUME comportamentos ortogonais', () => {
  beforeEach(async () => {
    registeredHandlers.clear();
    originalFetch = globalThis.fetch;
    fetchCallCount = 0;

    // Registra os handlers IPC chamando a função exportada
    const { registerIpcHandlers } = await import('../ipc-handlers');
    registerIpcHandlers();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // ─── PBT 1: Token ausente retorna AUTH_REQUIRED sem fetch ─────

  /**
   * Preservação: quando getToken() retorna null, o handler DEVE retornar
   * AUTH_REQUIRED sem fazer nenhuma chamada HTTP, independente do captureId.
   *
   * Observação: o handler verifica token antes de montar a requisição.
   * Se token é null, retorna imediatamente sem fetch.
   *
   * Validates: Requirements 3.2
   */
  describe('Token ausente — AUTH_REQUIRED sem chamada HTTP', () => {
    it('Para qualquer captureId, quando token é null, resultado é AUTH_REQUIRED sem fetch', async () => {
      const handler = registeredHandlers.get('credits:consume');
      expect(handler).toBeDefined();

      // Token null — simula usuário não autenticado
      mockGetToken.mockResolvedValue(null);
      setupFetchMockWithStatus(200, { success: true });

      await fc.assert(
        fc.asyncProperty(
          fc.uuid(),
          async (captureId) => {
            fetchCallCount = 0;
            const event = createFakeIpcEvent();

            const result = await handler!(event, captureId) as {
              success: boolean;
              error?: { code: string; message: string };
            };

            // Deve retornar erro AUTH_REQUIRED
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(result.error!.code).toBe('AUTH_REQUIRED');

            // Nenhuma chamada HTTP deve ter sido feita
            expect(fetchCallCount).toBe(0);
          },
        ),
        { numRuns: 20 },
      );
    });
  });

  // ─── PBT 2: HTTP 402 retorna INSUFFICIENT_CREDITS ────────────

  /**
   * Preservação: quando o backend retorna HTTP 402, o handler DEVE retornar
   * INSUFFICIENT_CREDITS, independente do captureId.
   *
   * Observação: o handler trata status 402 como caso especial antes do
   * tratamento genérico de !response.ok.
   *
   * Validates: Requirements 3.3
   */
  describe('HTTP 402 — INSUFFICIENT_CREDITS', () => {
    it('Para qualquer captureId, quando fetch retorna 402, resultado é INSUFFICIENT_CREDITS', async () => {
      const handler = registeredHandlers.get('credits:consume');
      expect(handler).toBeDefined();

      // Token válido para que o handler prossiga com a requisição HTTP
      mockGetToken.mockResolvedValue({ accessToken: 'valid-jwt-token-abc123' });
      setupFetchMockWithStatus(402, { error: 'Insufficient credits' });

      await fc.assert(
        fc.asyncProperty(
          fc.uuid(),
          async (captureId) => {
            const event = createFakeIpcEvent();

            const result = await handler!(event, captureId) as {
              success: boolean;
              error?: { code: string; message: string };
            };

            // Deve retornar erro INSUFFICIENT_CREDITS
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
            expect(result.error!.code).toBe('INSUFFICIENT_CREDITS');
          },
        ),
        { numRuns: 20 },
      );
    });
  });

  // ─── PBT 3: Inputs inválidos — handler retorna resultado estruturado ──

  /**
   * Preservação: para qualquer input (incluindo strings vazias e valores
   * não-UUID), o handler DEVE retornar um resultado estruturado com
   * propriedade `success` booleana, sem lançar exceção não tratada.
   *
   * Observação: o handler atual NÃO valida captureId antes do fetch.
   * Inputs inválidos passam direto para a requisição HTTP. O handler
   * retorna resultado estruturado em todos os casos (success ou error).
   *
   * Validates: Requirements 3.1
   */
  describe('Inputs variados — handler retorna resultado estruturado sem exceção', () => {
    it('Para qualquer string (incluindo vazia), handler retorna resultado com success booleano', async () => {
      const handler = registeredHandlers.get('credits:consume');
      expect(handler).toBeDefined();

      // Token válido para que o handler prossiga com a requisição HTTP
      mockGetToken.mockResolvedValue({ accessToken: 'valid-jwt-token-abc123' });
      setupFetchMockWithStatus(200, {
        success: true,
        remainingBalance: 9,
        consumedCredits: 1,
        transactionId: 'txn-test-001',
        timestamp: '2025-01-15T10:30:00.000Z',
      });

      await fc.assert(
        fc.asyncProperty(
          fc.oneof(
            fc.uuid(),
            fc.constant(''),
            fc.string({ minLength: 0, maxLength: 100 }),
            fc.constant('   '),
            fc.constant('not-a-uuid'),
          ),
          async (captureId) => {
            const event = createFakeIpcEvent();

            // Handler NÃO deve lançar exceção — sempre retorna resultado estruturado
            const result = await handler!(event, captureId) as {
              success: boolean;
              error?: { code: string; message: string };
              data?: boolean;
            };

            // Propriedade: resultado sempre tem `success` como booleano
            expect(typeof result.success).toBe('boolean');

            // Propriedade: se sucesso, data é true; se falha, error tem code
            if (result.success) {
              expect(result.data).toBe(true);
            } else {
              expect(result.error).toBeDefined();
              expect(typeof result.error!.code).toBe('string');
            }
          },
        ),
        { numRuns: 20 },
      );
    });
  });
});
