/**
 * Teste exploratório da condição de bug — Upload Flow 403 Fix
 *
 * Este teste codifica o comportamento ESPERADO (correto) do UploadManager.
 * No código NÃO-CORRIGIDO, todos os 4 casos DEVEM FALHAR, confirmando
 * que os bugs existem.
 *
 * Caso 1: Requisições HTTP sem Authorization header
 * Caso 2: Vídeo usa endpoint errado (/v1/upload/presign em vez de /v1/video/start)
 * Caso 3: PUT ao S3 usa Content-MD5 em vez de x-amz-checksum-sha256
 * Caso 4: Body do complete não contém metadados de vídeo
 *
 * Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8
 *
 * @module upload-403-bug-condition.property.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import {
  UploadManager,
  PART_SIZE,
  type IUploadForensicLogger,
  type IUploadNTPClient,
  type IUploadProgressEmitter,
  type UploadManagerDeps,
} from '../upload-manager';

// ─── Tipos auxiliares para captura de chamadas HTTP ─────────────

interface CapturedFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

// ─── Mocks globais ──────────────────────────────────────────────

// Mock do módulo fs para simular operações de arquivo síncronas
vi.mock('fs', () => ({
  statSync: vi.fn().mockReturnValue({ size: 8 * 1024 * 1024 }), // 1 parte de 8 MB
  openSync: vi.fn().mockReturnValue(42),
  readSync: vi.fn().mockImplementation((_fd: number, buffer: Buffer) => {
    // Preenche buffer com dados determinísticos para hash reprodutível
    buffer.fill(0xAB);
    return buffer.length;
  }),
  closeSync: vi.fn(),
  existsSync: vi.fn().mockReturnValue(false),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  readdirSync: vi.fn().mockReturnValue([]),
  readFileSync: vi.fn().mockImplementation((_filePath: string) => {
    // Retorna buffer determinístico para que uploadScreenshot() consiga ler o arquivo
    const buf = Buffer.alloc(8 * 1024 * 1024);
    buf.fill(0xAB);
    return buf;
  }),
  unlinkSync: vi.fn(),
}));

// Mock de fs/promises — o código real usa fsPromises.stat(), fsPromises.readFile(), fsPromises.open()
vi.mock('fs/promises', () => ({
  stat: vi.fn().mockImplementation(async () => ({
    size: 8 * 1024 * 1024,
  })),
  readFile: vi.fn().mockImplementation(async () => {
    const buf = Buffer.alloc(8 * 1024 * 1024);
    buf.fill(0xAB);
    return buf;
  }),
  open: vi.fn().mockImplementation(async () => ({
    read: vi.fn().mockImplementation(async (buffer: Buffer) => {
      buffer.fill(0xAB);
      return { bytesRead: buffer.length, buffer };
    }),
    close: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn().mockReturnValue(false),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
}));

// Mock do observability-logger para evitar side effects
vi.mock('../observability-logger', () => ({
  createObservabilityLogger: vi.fn().mockReturnValue({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue({ operationId: 'test-span' }),
    endOperation: vi.fn(),
  }),
}));

// ─── Helpers ────────────────────────────────────────────────────

function createMockDeps(): UploadManagerDeps {
  return {
    forensicLogger: { logEvent: vi.fn() } satisfies IUploadForensicLogger,
    ntpClient: {
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
    } satisfies IUploadNTPClient,
    progressEmitter: { emitProgress: vi.fn() } satisfies IUploadProgressEmitter,
    config: { apiBaseUrl: 'https://your-api-gateway.example.com', authToken: 'test-jwt-token-for-bug-check' },
  };
}

/**
 * Cria um mock de fetch que retorna respostas bem-sucedidas para
 * que o fluxo de upload progrida por todas as etapas, permitindo
 * capturar URLs, headers e bodies de cada chamada.
 *
 * URLs sem prefixo /v1/ (o código real usa ${apiBaseUrl}/upload/presign, etc.)
 * Respostas wrapped conforme o código real espera:
 * - presign: { success: true, data: { ... } }
 * - video/start, video/chunk: { success: true, data: { success: true, data: { ... } } } (double-wrapped)
 * - video/complete: { success: true, data: { success: true, data: { ... } } } (double-wrapped)
 */
function createCapturingFetchMock(): {
  fetchMock: typeof globalThis.fetch;
  captured: CapturedFetchCall[];
} {
  const captured: CapturedFetchCall[] = [];

  const fetchMock = vi.fn().mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';

    // Extrai headers como Record<string, string>
    const headers: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((value, key) => { headers[key] = value; });
      } else if (Array.isArray(init.headers)) {
        for (const [key, value] of init.headers) { headers[key] = value; }
      } else {
        Object.assign(headers, init.headers);
      }
    }

    // Parseia body se for JSON string
    let body: unknown = null;
    if (init?.body && typeof init.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }

    captured.push({ url, method, headers, body });

    // Resposta para POST /upload/presign (screenshot single-file) — wrapped
    if (url.includes('/upload/presign') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          evidenceId: 'test-evidence-id',
          uploadUrl: 'https://s3.amazonaws.com/test-bucket/screenshot?signed=true',
          bucket: 'test-bucket',
          key: 'screenshots/test-evidence-id.png',
          expiresAt: '2025-01-16T10:00:00.000Z',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Resposta para POST /video/start — double-wrapped
    if (url.includes('/video/start') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            uploadId: 'test-video-upload-id',
            captureId: 'test-capture-id',
            s3Key: 'videos/test-capture-id.webm',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Resposta para POST /video/chunk — double-wrapped
    if (url.includes('/video/chunk') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            presignedUrl: 'https://s3.amazonaws.com/test-bucket/chunk?signed=true',
            checksumSha256: 'abc123',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Resposta para PUT ao S3 (presigned URL)
    if (url.includes('s3.amazonaws.com') && method === 'PUT') {
      return new Response(null, {
        status: 200,
        headers: { ETag: '"etag-part-1"' },
      });
    }

    // Resposta para POST /upload/complete
    if (url.includes('/upload/complete') && method === 'POST') {
      return new Response(JSON.stringify({ acknowledged: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Resposta para POST /video/complete — double-wrapped
    if (url.includes('/video/complete') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            url: 'https://your-cdn-domain.example.com/video.webm',
            key: 'videos/test.webm',
            evidenceId: 'ev-1',
            status: 'uploaded',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Fallback
    return new Response(null, { status: 404 });
  }) as unknown as typeof globalThis.fetch;

  return { fetchMock, captured };
}

// ─── Testes exploratórios da condição de bug ────────────────────

describe('UploadManager — Bug Condition Exploration (DEVE FALHAR no código não-corrigido)', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  /**
   * Caso 1: Missing Auth — Requisições HTTP sem Authorization
   *
   * Propriedade esperada: Todas as requisições HTTP ao backend
   * DEVEM incluir header `Authorization: Bearer <token>`.
   *
   * No código não-corrigido, UploadManagerConfig não possui authToken,
   * então NENHUMA requisição inclui Authorization. O teste FALHA.
   *
   * Validates: Requirements 1.1, 1.2
   */
  it('Caso 1: todas as requisições ao backend devem incluir Authorization header', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          captureId: fc.constant('capture-auth-test-001'),
          filePath: fc.constant('/tmp/test-evidence.png'),
          captureType: fc.constant('screenshot' as const),
        }),
        async ({ captureId, filePath, captureType }) => {
          const { fetchMock, captured } = createCapturingFetchMock();
          globalThis.fetch = fetchMock;

          const deps = createMockDeps();
          const manager = new UploadManager(deps);

          await manager.upload(filePath, captureId, { captureType });

          // Filtra apenas requisições ao backend (não ao S3)
          const backendCalls = captured.filter(
            (c) => c.url.includes('your-api-gateway.example.com'),
          );

          // Deve haver pelo menos uma requisição ao backend
          expect(backendCalls.length).toBeGreaterThan(0);

          // PROPRIEDADE: Toda requisição ao backend deve ter Authorization
          for (const call of backendCalls) {
            expect(call.headers).toHaveProperty('Authorization');
            expect(call.headers['Authorization']).toMatch(/^Bearer .+/);
          }
        },
      ),
      { numRuns: 1 },
    );
  });

  /**
   * Caso 2: Wrong Video Endpoints — Vídeo usa endpoint errado
   *
   * Propriedade esperada: Upload de vídeo DEVE chamar `/video/start`
   * como primeiro endpoint, não `/upload/presign`.
   *
   * No código não-corrigido, o UploadManager sempre chama
   * `/upload/presign` independente do captureType. O teste FALHA.
   *
   * Validates: Requirements 1.3, 1.4
   */
  it('Caso 2: upload de vídeo deve usar endpoint /video/start (não /upload/presign)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          captureId: fc.constant('capture-video-test-001'),
          filePath: fc.constant('/tmp/test-video.webm'),
        }),
        async ({ captureId, filePath }) => {
          const { fetchMock, captured } = createCapturingFetchMock();
          globalThis.fetch = fetchMock;

          const deps = createMockDeps();
          const manager = new UploadManager(deps);

          // Chama upload com captureType = 'video'
          await manager.upload(filePath, captureId, { captureType: 'video' });

          // Filtra requisições ao backend
          const backendCalls = captured.filter(
            (c) => c.url.includes('your-api-gateway.example.com'),
          );

          expect(backendCalls.length).toBeGreaterThan(0);

          // O primeiro endpoint chamado para vídeo DEVE ser /video/start
          const firstCall = backendCalls[0];
          expect(firstCall.url).toContain('/video/start');

          // NÃO deve chamar /upload/presign para vídeo
          const presignCalls = backendCalls.filter((c) =>
            c.url.includes('/upload/presign'),
          );
          expect(presignCalls).toHaveLength(0);
        },
      ),
      { numRuns: 1 },
    );
  });

  /**
   * Caso 3: Wrong Checksum — PUT ao S3 usa MD5 em vez de SHA-256
   *
   * Propriedade esperada: O PUT ao S3 DEVE enviar header
   * `x-amz-checksum-sha256` (SHA-256 em base64), NÃO `Content-MD5`.
   *
   * No código não-corrigido, uploadSinglePart() calcula MD5 via
   * crypto.createHash('md5') e envia Content-MD5. O teste FALHA.
   *
   * Validates: Requirements 1.5
   */
  it('Caso 3: PUT ao S3 deve usar x-amz-checksum-sha256 (não Content-MD5)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          captureId: fc.constant('capture-checksum-test-001'),
          filePath: fc.constant('/tmp/test-evidence.png'),
          captureType: fc.constant('screenshot' as const),
        }),
        async ({ captureId, filePath, captureType }) => {
          const { fetchMock, captured } = createCapturingFetchMock();
          globalThis.fetch = fetchMock;

          const deps = createMockDeps();
          const manager = new UploadManager(deps);

          await manager.upload(filePath, captureId, { captureType });

          // Filtra PUTs ao S3
          const s3Puts = captured.filter(
            (c) => c.url.includes('s3.amazonaws.com') && c.method === 'PUT',
          );

          // Deve haver pelo menos um PUT ao S3
          expect(s3Puts.length).toBeGreaterThan(0);

          // PROPRIEDADE: Todo PUT ao S3 deve ter x-amz-checksum-sha256
          for (const put of s3Puts) {
            expect(put.headers).toHaveProperty('x-amz-checksum-sha256');
            // NÃO deve ter Content-MD5
            expect(put.headers).not.toHaveProperty('Content-MD5');
          }
        },
      ),
      { numRuns: 1 },
    );
  });

  /**
   * Caso 4: Missing Video Metadata — Body do complete sem metadados
   *
   * Propriedade esperada: O body do POST /video/complete DEVE conter
   * os metadados extraídos de CaptureMetadata: originalUrl, pageTitle,
   * contentHash, dimensions, fileSize, durationMs.
   *
   * No código não-corrigido, completeUpload() envia apenas
   * { captureId, uploadId, parts }. O teste FALHA.
   *
   * Validates: Requirements 1.6, 1.7, 1.8
   */
  it('Caso 4: body do complete de vídeo deve conter metadados de CaptureMetadata', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          captureId: fc.constant('capture-metadata-test-001'),
          filePath: fc.constant('/tmp/test-video.webm'),
        }),
        async ({ captureId, filePath }) => {
          const { fetchMock, captured } = createCapturingFetchMock();
          globalThis.fetch = fetchMock;

          const deps = createMockDeps();
          const manager = new UploadManager(deps);

          // Metadados completos como viriam de CaptureMetadata
          const metadata = {
            captureType: 'video',
            url: 'https://example.com/page',
            pageTitle: 'Página de Teste',
            sha256: 'abc123def456',
            resolution: { width: 1920, height: 1080 },
            fileSizeBytes: 8 * 1024 * 1024,
            videoDurationSeconds: 120,
          };

          await manager.upload(filePath, captureId, metadata);

          // Filtra chamadas de complete (tanto /upload/complete quanto /video/complete)
          const completeCalls = captured.filter(
            (c) =>
              c.url.includes('your-api-gateway.example.com') &&
              c.method === 'POST' &&
              (c.url.includes('/complete')),
          );

          // Deve haver pelo menos uma chamada de complete
          expect(completeCalls.length).toBeGreaterThan(0);

          const completeBody = completeCalls[completeCalls.length - 1].body as Record<string, unknown>;

          // PROPRIEDADE: Body do complete deve conter metadados de vídeo
          expect(completeBody).toHaveProperty('originalUrl');
          expect(completeBody).toHaveProperty('pageTitle');
          expect(completeBody).toHaveProperty('contentHash');
          expect(completeBody).toHaveProperty('dimensions');
          expect(completeBody).toHaveProperty('fileSize');
          expect(completeBody).toHaveProperty('durationMs');
        },
      ),
      { numRuns: 1 },
    );
  });
});
