/**
 * Testes unitários do handler EVIDENCE_CERTIFY.
 *
 * Cobre cenários específicos de mapeamento HTTP, envio de JWT e validação de captureId.
 *
 * Valida: Requisitos 9.2, 9.4, 9.5, 9.6
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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


// ─── Mocks de módulos auxiliares ────────────────────────────────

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

/** Cria evento IPC falso com senderFrame válido para validateSender */
function createFakeIpcEvent(): Electron.IpcMainInvokeEvent {
  return {
    senderFrame: { url: 'file:///app/index.html' },
    sender: { id: 1, send: vi.fn() },
  } as unknown as Electron.IpcMainInvokeEvent;
}

let originalFetch: typeof globalThis.fetch;

/**
 * Configura mock de fetch global que retorna resposta HTTP com status e body.
 * Retorna a instância do mock para inspeção de chamadas.
 */
function setupFetchMock(
  status: number,
  body?: Record<string, unknown>,
): ReturnType<typeof vi.fn> {
  const responseBody = body ?? (status === 200
    ? { status: 'processing', chainOfCustodyId: 'coc-123' }
    : { error: `HTTP ${status}` });

  const mockFn = vi.fn().mockImplementation(async () => {
    return new Response(JSON.stringify(responseBody), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  globalThis.fetch = mockFn as unknown as typeof globalThis.fetch;
  return mockFn;
}

// ═══════════════════════════════════════════════════════════════════
// Testes unitários do handler EVIDENCE_CERTIFY
// ═══════════════════════════════════════════════════════════════════

describe('Handler EVIDENCE_CERTIFY — testes unitários', () => {
  let handler: ((...args: unknown[]) => unknown) | undefined;

  beforeEach(async () => {
    registeredHandlers.clear();
    originalFetch = globalThis.fetch;

    mockGetToken.mockResolvedValue({
      accessToken: 'jwt-token-valido',
      userId: 'user-abc-123',
    });

    const { registerIpcHandlers } = await import('../ipc-handlers');
    registerIpcHandlers();

    handler = registeredHandlers.get('evidence:certify');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('handler está registrado no canal evidence:certify', () => {
    expect(handler).toBeDefined();
    expect(typeof handler).toBe('function');
  });

  // ─── Req 9.4: HTTP 402 → INSUFFICIENT_CREDITS ──────────────

  describe('Req 9.4: HTTP 402 → INSUFFICIENT_CREDITS', () => {
    it('retorna error.code INSUFFICIENT_CREDITS para status 402', async () => {
      setupFetchMock(402);
      const event = createFakeIpcEvent();

      const result = await handler!(event, 'capture-uuid-001', 'approve') as IpcResult;

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error!.code).toBe('INSUFFICIENT_CREDITS');
      expect(result.error!.message).toBeTruthy();
    });

    it('retorna INSUFFICIENT_CREDITS independente da action (approve/discard)', async () => {
      setupFetchMock(402);
      const event = createFakeIpcEvent();

      const resultApprove = await handler!(event, 'capture-001', 'approve') as IpcResult;
      const resultDiscard = await handler!(event, 'capture-001', 'discard') as IpcResult;

      expect(resultApprove.error!.code).toBe('INSUFFICIENT_CREDITS');
      expect(resultDiscard.error!.code).toBe('INSUFFICIENT_CREDITS');
    });
  });

  // ─── Req 9.5: HTTP 409 → ALREADY_PROCESSED ─────────────────

  describe('Req 9.5: HTTP 409 → ALREADY_PROCESSED', () => {
    it('retorna error.code ALREADY_PROCESSED para status 409', async () => {
      setupFetchMock(409);
      const event = createFakeIpcEvent();

      const result = await handler!(event, 'capture-uuid-002', 'approve') as IpcResult;

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error!.code).toBe('ALREADY_PROCESSED');
      expect(result.error!.message).toBeTruthy();
    });
  });

  // ─── Req 9.6: HTTP 503 → SERVICE_UNAVAILABLE ───────────────

  describe('Req 9.6: HTTP 503 → SERVICE_UNAVAILABLE', () => {
    it('retorna error.code SERVICE_UNAVAILABLE para status 503', async () => {
      setupFetchMock(503);
      const event = createFakeIpcEvent();

      const result = await handler!(event, 'capture-uuid-003', 'approve') as IpcResult;

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error!.code).toBe('SERVICE_UNAVAILABLE');
      expect(result.error!.message).toBeTruthy();
    });
  });

  // ─── HTTP 200 → sucesso com status e chainOfCustodyId ──────

  describe('HTTP 200 → sucesso', () => {
    it('retorna success: true com data.status e data.chainOfCustodyId', async () => {
      setupFetchMock(200, { status: 'processing', chainOfCustodyId: 'coc-xyz-789' });
      const event = createFakeIpcEvent();

      const result = await handler!(event, 'capture-uuid-004', 'approve') as IpcResult<{
        status: string;
        chainOfCustodyId?: string;
      }>;

      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.data!.status).toBe('processing');
      expect(result.data!.chainOfCustodyId).toBe('coc-xyz-789');
      expect(result.error).toBeUndefined();
    });
  });

  // ─── Req 9.2: Token JWT no header Authorization ────────────

  describe('Req 9.2: Token JWT enviado no header Authorization', () => {
    it('envia Authorization: Bearer <accessToken> na requisição', async () => {
      const fetchMock = setupFetchMock(200);
      const event = createFakeIpcEvent();

      await handler!(event, 'capture-uuid-005', 'approve');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];

      expect(url).toContain('/evidence/certify');
      expect(options.method).toBe('POST');
      expect(options.headers).toBeDefined();

      const headers = options.headers as Record<string, string>;
      expect(headers['Authorization']).toBe('Bearer jwt-token-valido');
      expect(headers['Content-Type']).toBe('application/json');
    });

    it('retorna AUTH_REQUIRED quando token não está disponível', async () => {
      mockGetToken.mockResolvedValue(null);
      const event = createFakeIpcEvent();

      const result = await handler!(event, 'capture-uuid-006', 'approve') as IpcResult;

      expect(result.success).toBe(false);
      expect(result.error!.code).toBe('AUTH_REQUIRED');
    });

    it('envia evidenceId e action no body da requisição', async () => {
      const fetchMock = setupFetchMock(200);
      const event = createFakeIpcEvent();

      await handler!(event, 'my-capture-id', 'discard');

      const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(options.body as string) as { evidenceId: string; action: string };

      expect(body.evidenceId).toBe('my-capture-id');
      expect(body.action).toBe('discard');
    });
  });

  // ─── Validação de formato do captureId ──────────────────────

  describe('Validação de formato do captureId', () => {
    it('aceita captureId no formato UUID válido', async () => {
      setupFetchMock(200);
      const event = createFakeIpcEvent();

      const result = await handler!(
        event,
        '550e8400-e29b-41d4-a716-446655440000',
        'approve',
      ) as IpcResult;

      expect(result.success).toBe(true);
    });

    it('envia captureId como evidenceId no body independente do formato', async () => {
      const fetchMock = setupFetchMock(200);
      const event = createFakeIpcEvent();

      await handler!(event, 'qualquer-formato-id', 'approve');

      const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(options.body as string) as { evidenceId: string };
      expect(body.evidenceId).toBe('qualquer-formato-id');
    });
  });

  // ─── Erros genéricos e de rede ──────────────────────────────

  describe('Erros genéricos e de rede', () => {
    it('HTTP 500 retorna CERTIFICATION_FAILED', async () => {
      setupFetchMock(500);
      const event = createFakeIpcEvent();

      const result = await handler!(event, 'capture-err', 'approve') as IpcResult;

      expect(result.success).toBe(false);
      expect(result.error!.code).toBe('CERTIFICATION_FAILED');
    });

    it('erro de rede (fetch throw) retorna CERTIFICATION_FAILED', async () => {
      globalThis.fetch = vi.fn().mockRejectedValue(
        new Error('Network error'),
      ) as unknown as typeof globalThis.fetch;
      const event = createFakeIpcEvent();

      const result = await handler!(event, 'capture-net-err', 'approve') as IpcResult;

      expect(result.success).toBe(false);
      expect(result.error!.code).toBe('CERTIFICATION_FAILED');
      expect(result.error!.message).toContain('Network error');
    });
  });
});
