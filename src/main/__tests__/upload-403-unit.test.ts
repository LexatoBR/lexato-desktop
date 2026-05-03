/**
 * Testes unitários dos novos métodos do UploadManager — Upload Flow 403 Fix
 *
 * Cobre: detectCaptureType, buildAuthHeaders, extractCompleteMetadata,
 * uploadScreenshot, uploadVideo, SHA-256 no uploadSinglePart, e tratamento de erro 401/403.
 *
 * @module upload-403-unit.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as crypto from 'crypto';
import {
  UploadManager,
  PART_SIZE,
  type IUploadForensicLogger,
  type IUploadNTPClient,
  type IUploadProgressEmitter,
  type UploadManagerDeps,
} from '../upload-manager';

// ─── Tipos auxiliares ───────────────────────────────────────────

interface CapturedFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

// ─── Mocks globais ──────────────────────────────────────────────

vi.mock('fs', () => ({
  statSync: vi.fn().mockReturnValue({ size: 8 * 1024 * 1024 }),
  openSync: vi.fn().mockReturnValue(42),
  readSync: vi.fn().mockImplementation((_fd: number, buffer: Buffer) => {
    buffer.fill(0xAB);
    return buffer.length;
  }),
  closeSync: vi.fn(),
  existsSync: vi.fn().mockReturnValue(false),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  readdirSync: vi.fn().mockReturnValue([]),
  readFileSync: vi.fn().mockImplementation(() => {
    const buf = Buffer.alloc(8 * 1024 * 1024);
    buf.fill(0xAB);
    return buf;
  }),
  unlinkSync: vi.fn(),
}));

/**
 * Mock de fs/promises — o código usa fsPromises.stat(), fsPromises.readFile()
 * e fsPromises.open() (leitura assíncrona para não bloquear o main process).
 */
vi.mock('fs/promises', () => ({
  stat: vi.fn().mockResolvedValue({ size: 8 * 1024 * 1024 }),
  readFile: vi.fn().mockImplementation(() => {
    const buf = Buffer.alloc(8 * 1024 * 1024);
    buf.fill(0xAB);
    return Promise.resolve(buf);
  }),
  open: vi.fn().mockResolvedValue({
    read: vi.fn().mockImplementation((buffer: Buffer) => {
      buffer.fill(0xAB);
      return Promise.resolve({ bytesRead: buffer.length, buffer });
    }),
    close: vi.fn().mockResolvedValue(undefined),
  }),
}));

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

function createMockDeps(authToken = 'test-jwt-token-abc123'): UploadManagerDeps {
  return {
    forensicLogger: { logEvent: vi.fn() } satisfies IUploadForensicLogger,
    ntpClient: {
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
    } satisfies IUploadNTPClient,
    progressEmitter: { emitProgress: vi.fn() } satisfies IUploadProgressEmitter,
    config: { apiBaseUrl: 'https://your-api-gateway.example.com', authToken },
  };
}

function createCapturingFetchMock(): {
  fetchMock: typeof globalThis.fetch;
  captured: CapturedFetchCall[];
} {
  const captured: CapturedFetchCall[] = [];

  const fetchMock = vi.fn().mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';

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

    let body: unknown = null;
    if (init?.body && typeof init.body === 'string') {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }

    captured.push({ url, method, headers, body });

    // Resposta wrappada: código espera presignBody.data
    if (url.includes('/upload/presign') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          evidenceId: 'ev-001',
          uploadUrl: 'https://s3.amazonaws.com/bucket/screenshot?signed=true',
          bucket: 'test-bucket',
          key: 'screenshots/ev-001.png',
          expiresAt: '2025-01-16T10:00:00.000Z',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Resposta double-wrapped: código espera responseBody.data.data
    if (url.includes('/video/start') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            uploadId: 'upload-vid-001',
            captureId: 'cap-vid-001',
            s3Key: 'videos/cap-vid-001.webm',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Resposta double-wrapped: código espera chunkBody.data.data
    if (url.includes('/video/chunk') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            presignedUrl: 'https://s3.amazonaws.com/bucket/chunk?signed=true',
            checksumSha256: 'abc123',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.includes('s3.amazonaws.com') && method === 'PUT') {
      return new Response(null, { status: 200, headers: { ETag: '"etag-1"' } });
    }

    if (url.includes('/upload/complete') && method === 'POST') {
      return new Response(JSON.stringify({ acknowledged: true }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }

    // Resposta double-wrapped: código espera completeBody.data.data
    if (url.includes('/video/complete') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            url: 'https://your-cdn-domain.example.com/v.webm',
            key: 'videos/v.webm',
            evidenceId: 'ev-1',
            status: 'uploaded',
            confirmationDeadline: '2025-01-20T00:00:00Z',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return new Response(null, { status: 404 });
  }) as unknown as typeof globalThis.fetch;

  return { fetchMock, captured };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('Upload 403 Fix — Testes Unitários', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  // ─── 4.1: detectCaptureType() ──────────────────────────────────

  describe('4.1 detectCaptureType()', () => {
    it('retorna "video" quando metadata.captureType = "video"', () => {
      const manager = new UploadManager(createMockDeps());
      const result = (manager as any).detectCaptureType('/tmp/file.xyz', { captureType: 'video' });
      expect(result).toBe('video');
    });

    it('retorna "screenshot" quando metadata.captureType = "screenshot"', () => {
      const manager = new UploadManager(createMockDeps());
      const result = (manager as any).detectCaptureType('/tmp/file.xyz', { captureType: 'screenshot' });
      expect(result).toBe('screenshot');
    });

    it('retorna "video" para extensão .webm sem captureType', () => {
      const manager = new UploadManager(createMockDeps());
      const result = (manager as any).detectCaptureType('/tmp/evidence.webm', {});
      expect(result).toBe('video');
    });

    it('retorna "video" para extensão .mp4 sem captureType', () => {
      const manager = new UploadManager(createMockDeps());
      const result = (manager as any).detectCaptureType('/tmp/evidence.mp4', {});
      expect(result).toBe('video');
    });

    it('retorna "screenshot" para extensão .png sem captureType', () => {
      const manager = new UploadManager(createMockDeps());
      const result = (manager as any).detectCaptureType('/tmp/evidence.png', {});
      expect(result).toBe('screenshot');
    });

    it('retorna "screenshot" para extensão .webp sem captureType', () => {
      const manager = new UploadManager(createMockDeps());
      const result = (manager as any).detectCaptureType('/tmp/evidence.webp', {});
      expect(result).toBe('screenshot');
    });

    it('retorna "screenshot" (fallback) para extensão desconhecida sem captureType', () => {
      const manager = new UploadManager(createMockDeps());
      const result = (manager as any).detectCaptureType('/tmp/evidence.dat', {});
      expect(result).toBe('screenshot');
    });
  });

  // ─── 4.2: buildAuthHeaders() ─────────────────────────────────

  describe('4.2 buildAuthHeaders()', () => {
    it('retorna Content-Type e Authorization com Bearer token', () => {
      const token = 'my-supabase-jwt-token-xyz';
      const manager = new UploadManager(createMockDeps(token));
      const headers = (manager as any).buildAuthHeaders();

      expect(headers).toEqual({
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      });
    });

    it('inclui o token exatamente como recebido, sem modificação', () => {
      const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test-payload.signature';
      const manager = new UploadManager(createMockDeps(token));
      const headers = (manager as any).buildAuthHeaders();

      expect(headers['Authorization']).toBe(`Bearer ${token}`);
    });
  });

  // ─── 4.3: extractCompleteMetadata() ──────────────────────────

  describe('4.3 extractCompleteMetadata()', () => {
    it('mapeia todos os campos de CaptureMetadata corretamente', () => {
      const manager = new UploadManager(createMockDeps());
      const metadata = {
        url: 'https://example.com/page',
        pageTitle: 'Página de Teste',
        sha256: 'abc123def456',
        resolution: { width: 1920, height: 1080 },
        fileSizeBytes: 5_000_000,
        videoDurationSeconds: 60,
      };

      const result = (manager as any).extractCompleteMetadata(metadata);

      expect(result.originalUrl).toBe('https://example.com/page');
      expect(result.pageTitle).toBe('Página de Teste');
      expect(result.contentHash).toBe('abc123def456');
      expect(result.dimensions).toEqual({ width: 1920, height: 1080 });
      expect(result.fileSize).toBe(5_000_000);
      expect(result.durationMs).toBe(60_000);
    });

    it('retorna undefined (não null) para campos ausentes', () => {
      const manager = new UploadManager(createMockDeps());
      const result = (manager as any).extractCompleteMetadata({});

      expect(result.originalUrl).toBeUndefined();
      expect(result.pageTitle).toBeUndefined();
      expect(result.contentHash).toBeUndefined();
      expect(result.dimensions).toBeUndefined();
      expect(result.fileSize).toBeUndefined();
      expect(result.durationMs).toBeUndefined();
    });
  });

  // ─── 4.4: uploadScreenshot() ───────────────────────────────────

  describe('4.4 uploadScreenshot() com mock de fetch', () => {
    it('chama presign, PUT e complete com headers e body corretos', async () => {
      const { fetchMock, captured } = createCapturingFetchMock();
      globalThis.fetch = fetchMock;

      const token = 'screenshot-jwt-token';
      const manager = new UploadManager(createMockDeps(token));

      const result = await manager.upload('/tmp/evidence.png', 'cap-ss-001', {
        captureType: 'screenshot',
        url: 'https://example.com',
        pageTitle: 'Test Page',
      });

      expect(result.success).toBe(true);

      // 1. Presign: POST /upload/presign
      const presignCall = captured.find(c => c.url.includes('/upload/presign'));
      expect(presignCall).toBeDefined();
      expect(presignCall!.method).toBe('POST');
      expect(presignCall!.headers['Authorization']).toBe(`Bearer ${token}`);
      const presignBody = presignCall!.body as Record<string, unknown>;
      expect(presignBody).toHaveProperty('contentType');
      expect(presignBody).toHaveProperty('contentLength');
      expect(presignBody).toHaveProperty('storageType');
      expect(presignBody).toHaveProperty('evidenceId', 'cap-ss-001');
      expect(presignBody).toHaveProperty('checksumSha256');

      // 2. PUT ao S3 com x-amz-checksum-sha256 (sem Authorization)
      const putCall = captured.find(c => c.url.includes('s3.amazonaws.com') && c.method === 'PUT');
      expect(putCall).toBeDefined();
      expect(putCall!.headers).toHaveProperty('x-amz-checksum-sha256');
      expect(putCall!.headers).not.toHaveProperty('Authorization');

      // 3. Complete: POST /upload/complete
      const completeCall = captured.find(c => c.url.includes('/upload/complete'));
      expect(completeCall).toBeDefined();
      expect(completeCall!.method).toBe('POST');
      expect(completeCall!.headers['Authorization']).toBe(`Bearer ${token}`);
      const completeBody = completeCall!.body as Record<string, unknown>;
      expect(completeBody).toHaveProperty('captureId', 'cap-ss-001');
      expect(completeBody).toHaveProperty('storageType');
      expect(completeBody).toHaveProperty('files');
      expect(completeBody).toHaveProperty('completedAt');
    });
  });

  // ─── 4.5: uploadVideo() ──────────────────────────────────────

  describe('4.5 uploadVideo() com mock de fetch — sequência completa', () => {
    it('chama start, chunk, PUT e complete com headers e body corretos', async () => {
      const { fetchMock, captured } = createCapturingFetchMock();
      globalThis.fetch = fetchMock;

      const token = 'video-jwt-token';
      const manager = new UploadManager(createMockDeps(token));

      const metadata = {
        captureType: 'video',
        url: 'https://example.com/video-page',
        pageTitle: 'Vídeo de Teste',
        sha256: 'video-hash-abc',
        resolution: { width: 1280, height: 720 },
        fileSizeBytes: 8 * 1024 * 1024,
        videoDurationSeconds: 30,
      };

      const result = await manager.upload('/tmp/evidence.webm', 'cap-vid-001', metadata);

      expect(result.success).toBe(true);

      // 1. Start: POST /video/start com Authorization
      const startCall = captured.find(c => c.url.includes('/video/start'));
      expect(startCall).toBeDefined();
      expect(startCall!.method).toBe('POST');
      expect(startCall!.headers['Authorization']).toBe(`Bearer ${token}`);
      const startBody = startCall!.body as Record<string, unknown>;
      expect(startBody).toHaveProperty('captureId', 'cap-vid-001');
      expect(startBody).toHaveProperty('storageType');

      // 2. Chunk: POST /video/chunk com Authorization
      const chunkCalls = captured.filter(c => c.url.includes('/video/chunk'));
      expect(chunkCalls.length).toBeGreaterThanOrEqual(1);
      for (const chunk of chunkCalls) {
        expect(chunk.headers['Authorization']).toBe(`Bearer ${token}`);
        const chunkBody = chunk.body as Record<string, unknown>;
        expect(chunkBody).toHaveProperty('captureId');
        expect(chunkBody).toHaveProperty('uploadId');
        expect(chunkBody).toHaveProperty('partNumber');
        expect(chunkBody).toHaveProperty('checksumSha256');
        expect(chunkBody).toHaveProperty('sizeBytes');
      }

      // 3. PUT ao S3 com x-amz-checksum-sha256
      const putCalls = captured.filter(c => c.url.includes('s3.amazonaws.com') && c.method === 'PUT');
      expect(putCalls.length).toBeGreaterThanOrEqual(1);
      for (const put of putCalls) {
        expect(put.headers).toHaveProperty('x-amz-checksum-sha256');
      }

      // 4. Complete: POST /video/complete com Authorization e metadados
      const completeCall = captured.find(c => c.url.includes('/video/complete'));
      expect(completeCall).toBeDefined();
      expect(completeCall!.method).toBe('POST');
      expect(completeCall!.headers['Authorization']).toBe(`Bearer ${token}`);
      const completeBody = completeCall!.body as Record<string, unknown>;
      expect(completeBody).toHaveProperty('captureId');
      expect(completeBody).toHaveProperty('uploadId');
      expect(completeBody).toHaveProperty('parts');
      expect(completeBody).toHaveProperty('originalUrl', 'https://example.com/video-page');
      expect(completeBody).toHaveProperty('pageTitle', 'Vídeo de Teste');
      expect(completeBody).toHaveProperty('contentHash', 'video-hash-abc');
      expect(completeBody).toHaveProperty('dimensions');
      expect(completeBody).toHaveProperty('fileSize');
      expect(completeBody).toHaveProperty('durationMs', 30_000);
    });
  });

  // ─── 4.6: SHA-256 em vez de MD5 ────────────────────────────────

  describe('4.6 Cálculo SHA-256 em vez de MD5 no upload', () => {
    it('envia x-amz-checksum-sha256 com valor SHA-256 base64 correto no PUT ao S3', async () => {
      const { fetchMock, captured } = createCapturingFetchMock();
      globalThis.fetch = fetchMock;

      const manager = new UploadManager(createMockDeps());

      await manager.upload('/tmp/evidence.png', 'cap-sha-001', { captureType: 'screenshot' });

      // Calcula SHA-256 esperado do buffer determinístico (0xAB * 8MB)
      const expectedBuffer = Buffer.alloc(8 * 1024 * 1024);
      expectedBuffer.fill(0xAB);
      const expectedSha256 = crypto.createHash('sha256').update(expectedBuffer).digest('base64');

      const putCall = captured.find(c => c.url.includes('s3.amazonaws.com') && c.method === 'PUT');
      expect(putCall).toBeDefined();

      // Header correto: x-amz-checksum-sha256 (não Content-MD5)
      expect(putCall!.headers).toHaveProperty('x-amz-checksum-sha256');
      expect(putCall!.headers).not.toHaveProperty('Content-MD5');

      // Valor é SHA-256 em base64
      expect(putCall!.headers['x-amz-checksum-sha256']).toBe(expectedSha256);
    });

    it('SHA-256 no body do presign é consistente com o header do PUT', async () => {
      const { fetchMock, captured } = createCapturingFetchMock();
      globalThis.fetch = fetchMock;

      const manager = new UploadManager(createMockDeps());

      await manager.upload('/tmp/evidence.png', 'cap-sha-002', { captureType: 'screenshot' });

      const presignCall = captured.find(c => c.url.includes('/upload/presign'));
      const putCall = captured.find(c => c.url.includes('s3.amazonaws.com') && c.method === 'PUT');

      const presignSha256 = (presignCall!.body as Record<string, unknown>).checksumSha256;
      const putSha256 = putCall!.headers['x-amz-checksum-sha256'];

      expect(presignSha256).toBe(putSha256);
    });
  });

  // ─── 4.7: Tratamento de erro 401/403 ─────────────────────────

  describe('4.7 Tratamento de erro 401/403', () => {
    it('retorna { success: false } quando presign retorna 403', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 }),
      ) as unknown as typeof globalThis.fetch;

      const manager = new UploadManager(createMockDeps());
      const result = await manager.upload('/tmp/evidence.png', 'cap-403', { captureType: 'screenshot' });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error).toContain('403');
    });

    it('retorna { success: false } quando presign retorna 401', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }),
      ) as unknown as typeof globalThis.fetch;

      const manager = new UploadManager(createMockDeps());
      const result = await manager.upload('/tmp/evidence.png', 'cap-401', { captureType: 'screenshot' });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error).toContain('401');
    });

    it('retorna { success: false } quando video/start retorna 403', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 }),
      ) as unknown as typeof globalThis.fetch;

      const manager = new UploadManager(createMockDeps());
      const result = await manager.upload('/tmp/evidence.webm', 'cap-vid-403', { captureType: 'video' });

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });
  });
});
