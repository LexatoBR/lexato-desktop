/**
 * Testes de integração dos fluxos completos de upload — Upload Flow 403 Fix
 *
 * Cobre fluxos end-to-end com mocks de backend:
 * - 5.1: Screenshot completo (presign → PUT → complete)
 * - 5.2: Vídeo multipart completo (start → N × chunk+PUT → complete)
 * - 5.3: Pause/resume durante upload de vídeo multipart
 * - 5.4: Retomada de upload após crash simulado
 *
 * @module upload-403-integration.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  UploadManager,
  PART_SIZE,
  type IUploadForensicLogger,
  type IUploadNTPClient,
  type IUploadProgressEmitter,
  type UploadManagerDeps,
} from '../upload-manager';
import type { UploadProgress } from '../../shared/types';

// ─── Mocks globais ──────────────────────────────────────────────

const statSizeMap = new Map<string, number>();

vi.mock('fs', () => {
  return {
    statSync: vi.fn().mockImplementation((filePath: string) => {
      const size = statSizeMap.get(filePath) ?? 8 * 1024 * 1024;
      return { size };
    }),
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
    readFileSync: vi.fn().mockImplementation((filePath: string) => {
      const size = statSizeMap.get(filePath) ?? 8 * 1024 * 1024;
      const buf = Buffer.alloc(size);
      buf.fill(0xAB);
      return buf;
    }),
    unlinkSync: vi.fn(),
  };
});

// Mock de fs/promises — o código real usa fsPromises.stat(), fsPromises.readFile(), fsPromises.open()
vi.mock('fs/promises', () => {
  return {
    stat: vi.fn().mockImplementation(async (filePath: string) => {
      const size = statSizeMap.get(filePath) ?? 8 * 1024 * 1024;
      return { size };
    }),
    readFile: vi.fn().mockImplementation(async (filePath: string) => {
      const size = statSizeMap.get(filePath) ?? 8 * 1024 * 1024;
      const buf = Buffer.alloc(size);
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
  };
});

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn().mockReturnValue(false),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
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

// ─── Tipos auxiliares ───────────────────────────────────────────

interface CapturedFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

// ─── Helpers ────────────────────────────────────────────────────

function createMockDeps(authToken = 'integration-jwt-token'): {
  deps: UploadManagerDeps;
  progressEvents: UploadProgress[];
} {
  const progressEvents: UploadProgress[] = [];
  const deps: UploadManagerDeps = {
    forensicLogger: { logEvent: vi.fn() } satisfies IUploadForensicLogger,
    ntpClient: {
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
    } satisfies IUploadNTPClient,
    progressEmitter: {
      emitProgress: vi.fn().mockImplementation((progress: UploadProgress) => {
        progressEvents.push({ ...progress });
      }),
    } satisfies IUploadProgressEmitter,
    config: { apiBaseUrl: 'https://your-api-gateway.example.com', authToken },
  };
  return { deps, progressEvents };
}


/**
 * Cria mock de fetch que captura chamadas e retorna respostas realistas.
 * URLs sem prefixo /v1/ (o código real usa ${apiBaseUrl}/upload/presign, etc.)
 * Respostas wrapped conforme o código real espera:
 * - presign: { success: true, data: { evidenceId, uploadUrl, ... } }
 * - video/start, video/chunk: { success: true, data: { success: true, data: { ... } } } (double-wrapped)
 * - video/complete: { success: true, data: { success: true, data: { ... } } } (double-wrapped)
 */
function createIntegrationFetchMock(options?: {
  onPut?: (putCount: number) => void;
}): {
  fetchMock: typeof globalThis.fetch;
  captured: CapturedFetchCall[];
} {
  const captured: CapturedFetchCall[] = [];
  let putCount = 0;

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

    // Screenshot presign — wrapped: { success, data: { ... } }
    if (url.includes('/upload/presign') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          evidenceId: 'ev-integ-001',
          uploadUrl: 'https://s3.amazonaws.com/lexato-bucket/screenshots/ev-integ-001.png?X-Amz-Signature=abc',
          bucket: 'lexato-bucket',
          key: 'screenshots/ev-integ-001.png',
          expiresAt: '2025-01-16T10:00:00.000Z',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Screenshot/upload complete
    if (url.includes('/upload/complete') && method === 'POST') {
      return new Response(JSON.stringify({
        acknowledged: true,
        evidenceId: 'ev-integ-001',
        status: 'uploaded',
        updatedAt: '2025-01-15T10:31:00.000Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Video start — double-wrapped: { success, data: { success, data: { ... } } }
    if (url.includes('/video/start') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            uploadId: 'upload-integ-vid-001',
            captureId: 'cap-integ-vid-001',
            s3Key: 'videos/cap-integ-vid-001.webm',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // Video chunk — double-wrapped: { success, data: { success, data: { ... } } }
    if (url.includes('/video/chunk') && method === 'POST') {
      const chunkBody = body as Record<string, unknown>;
      const partNumber = chunkBody?.partNumber ?? 1;
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            presignedUrl: `https://s3.amazonaws.com/lexato-bucket/videos/part-${partNumber}?X-Amz-Signature=chunk${partNumber}`,
            checksumSha256: 'server-computed-sha256',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // S3 PUT
    if (url.includes('s3.amazonaws.com') && method === 'PUT') {
      putCount++;
      options?.onPut?.(putCount);
      return new Response(null, {
        status: 200,
        headers: { ETag: `"etag-part-${putCount}"` },
      });
    }

    // Video complete — double-wrapped: { success, data: { success, data: { ... } } }
    if (url.includes('/video/complete') && method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          success: true,
          data: {
            url: 'https://your-cdn-domain.example.com/videos/cap-integ-vid-001.webm',
            key: 'videos/cap-integ-vid-001.webm',
            evidenceId: 'ev-integ-vid-001',
            status: 'uploaded',
            confirmationDeadline: '2025-01-20T00:00:00.000Z',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return new Response(null, { status: 404 });
  }) as unknown as typeof globalThis.fetch;

  return { fetchMock, captured };
}

// ─── Testes de Integração ───────────────────────────────────────

describe('Upload 403 Fix — Testes de Integração', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });


  // ─── 5.1: Fluxo completo de screenshot ──────────────────────

  describe('5.1 Fluxo completo de screenshot com mocks de backend', () => {
    it('executa sequência presign → PUT → complete e emite progresso 0% → 100%', async () => {
      const { fetchMock, captured } = createIntegrationFetchMock();
      globalThis.fetch = fetchMock;

      const { deps, progressEvents } = createMockDeps();
      const manager = new UploadManager(deps);

      const result = await manager.upload('/tmp/evidence-screenshot.png', 'cap-ss-integ-001', {
        captureType: 'screenshot',
        url: 'https://example.com/pagina-teste',
        pageTitle: 'Página de Teste Integração',
        sha256: 'screenshot-hash-abc123',
        resolution: { width: 1920, height: 1080 },
        fileSizeBytes: 8 * 1024 * 1024,
      });

      // Resultado final deve ser sucesso
      expect(result.success).toBe(true);

      // Verifica sequência de chamadas: presign → PUT → complete
      const callOrder = captured.map(c => {
        if (c.url.includes('/upload/presign')) return 'presign';
        if (c.url.includes('s3.amazonaws.com') && c.method === 'PUT') return 'put';
        if (c.url.includes('/upload/complete')) return 'complete';
        return 'unknown';
      });

      const presignIdx = callOrder.indexOf('presign');
      const putIdx = callOrder.indexOf('put');
      const completeIdx = callOrder.indexOf('complete');

      expect(presignIdx).toBeGreaterThanOrEqual(0);
      expect(putIdx).toBeGreaterThan(presignIdx);
      expect(completeIdx).toBeGreaterThan(putIdx);

      // Verifica que presign recebeu body correto
      const presignCall = captured.find(c => c.url.includes('/upload/presign'))!;
      const presignBody = presignCall.body as Record<string, unknown>;
      expect(presignBody.evidenceId).toBe('cap-ss-integ-001');
      expect(presignBody.contentType).toBe('image/png');
      expect(presignBody.storageType).toBe('standard');
      expect(presignBody.checksumSha256).toBeDefined();

      // Verifica que PUT ao S3 tem SHA-256 e não Authorization
      const putCall = captured.find(c => c.url.includes('s3.amazonaws.com') && c.method === 'PUT')!;
      expect(putCall.headers['x-amz-checksum-sha256']).toBeDefined();
      expect(putCall.headers['Authorization']).toBeUndefined();

      // Verifica que complete recebeu body correto
      const completeCall = captured.find(c => c.url.includes('/upload/complete'))!;
      expect(completeCall.headers['Authorization']).toBe('Bearer integration-jwt-token');
      const completeBody = completeCall.body as Record<string, unknown>;
      expect(completeBody.captureId).toBe('cap-ss-integ-001');
      expect(completeBody.storageType).toBe('standard');
      expect(completeBody.files).toBeDefined();
      expect(completeBody.completedAt).toBeDefined();

      // Verifica progresso: deve ter pelo menos 2 emissões (0% e 100%)
      expect(progressEvents.length).toBeGreaterThanOrEqual(2);
      expect(progressEvents[0].percentage).toBe(0);
      expect(progressEvents[progressEvents.length - 1].percentage).toBe(100);
    });
  });


  // ─── 5.2: Fluxo completo de vídeo multipart ─────────────────

  describe('5.2 Fluxo completo de vídeo multipart com mocks de backend', () => {
    it('executa sequência start → N × (chunk + PUT) → complete com 2 partes', async () => {
      const { fetchMock, captured } = createIntegrationFetchMock();
      globalThis.fetch = fetchMock;

      // Configura tamanho de 16 MB (2 partes de 8 MB)
      const fileSize = 16 * 1024 * 1024;
      const filePath = '/tmp/evidence-video.webm';
      statSizeMap.set(filePath, fileSize);

      const { deps, progressEvents } = createMockDeps();
      const manager = new UploadManager(deps);

      const metadata = {
        captureType: 'video',
        url: 'https://example.com/video-page',
        pageTitle: 'Vídeo de Teste Integração',
        sha256: 'video-hash-integ-abc',
        resolution: { width: 1280, height: 720 },
        fileSizeBytes: fileSize,
        videoDurationSeconds: 45,
      };

      const result = await manager.upload(filePath, 'cap-vid-integ-001', metadata);

      expect(result.success).toBe(true);

      // Verifica que video/start foi chamado
      const startCall = captured.find(c => c.url.includes('/video/start'));
      expect(startCall).toBeDefined();
      expect(startCall!.method).toBe('POST');
      expect(startCall!.headers['Authorization']).toBe('Bearer integration-jwt-token');
      const startBody = startCall!.body as Record<string, unknown>;
      expect(startBody.captureId).toBe('cap-vid-integ-001');
      expect(startBody.storageType).toBe('standard');

      // Verifica que video/chunk foi chamado para cada parte (2 partes)
      const chunkCalls = captured.filter(c => c.url.includes('/video/chunk'));
      expect(chunkCalls.length).toBe(2);
      for (let i = 0; i < chunkCalls.length; i++) {
        const chunkBody = chunkCalls[i].body as Record<string, unknown>;
        expect(chunkBody.captureId).toBe('cap-vid-integ-001');
        expect(chunkBody.uploadId).toBe('upload-integ-vid-001');
        expect(chunkBody.partNumber).toBeDefined();
        expect(chunkBody.checksumSha256).toBeDefined();
        expect(chunkBody.sizeBytes).toBeDefined();
        expect(chunkCalls[i].headers['Authorization']).toBe('Bearer integration-jwt-token');
      }

      // Verifica que PUT ao S3 foi chamado para cada parte (2 PUTs)
      const putCalls = captured.filter(c => c.url.includes('s3.amazonaws.com') && c.method === 'PUT');
      expect(putCalls.length).toBe(2);
      for (const put of putCalls) {
        expect(put.headers['x-amz-checksum-sha256']).toBeDefined();
        expect(put.headers['Authorization']).toBeUndefined();
      }

      // Verifica que video/complete foi chamado com metadados
      const completeCall = captured.find(c => c.url.includes('/video/complete'));
      expect(completeCall).toBeDefined();
      expect(completeCall!.headers['Authorization']).toBe('Bearer integration-jwt-token');
      const completeBody = completeCall!.body as Record<string, unknown>;
      expect(completeBody.captureId).toBe('cap-vid-integ-001');
      expect(completeBody.uploadId).toBe('upload-integ-vid-001');
      expect(completeBody.parts).toBeDefined();
      expect(Array.isArray(completeBody.parts)).toBe(true);
      expect((completeBody.parts as unknown[]).length).toBe(2);
      expect(completeBody.originalUrl).toBe('https://example.com/video-page');
      expect(completeBody.pageTitle).toBe('Vídeo de Teste Integração');
      expect(completeBody.contentHash).toBe('video-hash-integ-abc');
      expect(completeBody.dimensions).toEqual({ width: 1280, height: 720 });
      expect(completeBody.fileSize).toBe(fileSize);
      expect(completeBody.durationMs).toBe(45_000);

      // Verifica sequência: start antes de chunks, chunks antes de complete
      const startIdx = captured.findIndex(c => c.url.includes('/video/start'));
      const firstChunkIdx = captured.findIndex(c => c.url.includes('/video/chunk'));
      const completeIdx = captured.findIndex(c => c.url.includes('/video/complete'));
      expect(startIdx).toBeLessThan(firstChunkIdx);
      expect(firstChunkIdx).toBeLessThan(completeIdx);

      // Verifica que progresso foi emitido após cada lote de partes
      expect(progressEvents.length).toBeGreaterThanOrEqual(2);
      // Último progresso deve ter 100%
      const lastProgress = progressEvents[progressEvents.length - 1];
      expect(lastProgress.percentage).toBe(100);
      expect(lastProgress.completedParts).toBe(2);
      expect(lastProgress.totalParts).toBe(2);

      // Limpa
      statSizeMap.delete(filePath);
    });
  });


  // ─── 5.3: Pause/resume durante upload de vídeo multipart ────

  describe('5.3 Fluxo com pause/resume durante upload de vídeo multipart', () => {
    it('pausa após primeiro PUT, retoma e completa com sucesso', async () => {
      // Configura tamanho de 24 MB (3 partes de 8 MB) para garantir múltiplos lotes
      const fileSize = 24 * 1024 * 1024;
      const filePath = '/tmp/evidence-video-pause.webm';
      statSizeMap.set(filePath, fileSize);

      const managerRef: { current: UploadManager | null } = { current: null };
      const pauseCalled = { value: false };

      // Mock de fetch que chama pause() após o primeiro PUT bem-sucedido
      const { fetchMock, captured } = createIntegrationFetchMock({
        onPut: (putCount) => {
          if (putCount === 1 && !pauseCalled.value) {
            pauseCalled.value = true;
            managerRef.current!.pause();
          }
        },
      });
      globalThis.fetch = fetchMock;

      const { deps, progressEvents } = createMockDeps();
      const manager = new UploadManager(deps);
      managerRef.current = manager;

      const metadata = {
        captureType: 'video',
        url: 'https://example.com/video-pause-test',
        pageTitle: 'Vídeo Pause/Resume',
        sha256: 'video-hash-pause',
        resolution: { width: 1920, height: 1080 },
        fileSizeBytes: fileSize,
        videoDurationSeconds: 120,
      };

      // Inicia upload em background e agenda resume após breve delay
      const uploadPromise = manager.upload(filePath, 'cap-vid-pause-001', metadata);

      // Aguarda um tick para que o pause seja processado, depois resume
      const resumeInterval = setInterval(() => {
        const state = manager.getState();
        if (state && pauseCalled.value) {
          const fs = require('fs');
          // Verifica que estado foi persistido (writeFileSync chamado)
          expect(fs.writeFileSync).toHaveBeenCalled();
          manager.resume();
          clearInterval(resumeInterval);
        }
      }, 50);

      const result = await uploadPromise;
      clearInterval(resumeInterval);

      // Resultado final deve ser sucesso
      expect(result.success).toBe(true);

      // Verifica que pause foi de fato chamado
      expect(pauseCalled.value).toBe(true);

      // Verifica que todas as 3 partes foram enviadas (3 chunks + 3 PUTs)
      const chunkCalls = captured.filter(c => c.url.includes('/video/chunk'));
      const putCalls = captured.filter(c => c.url.includes('s3.amazonaws.com') && c.method === 'PUT');
      expect(chunkCalls.length).toBe(3);
      expect(putCalls.length).toBe(3);

      // Verifica que video/complete foi chamado
      const completeCall = captured.find(c => c.url.includes('/video/complete'));
      expect(completeCall).toBeDefined();

      // Verifica progresso final
      const lastProgress = progressEvents[progressEvents.length - 1];
      expect(lastProgress.percentage).toBe(100);
      expect(lastProgress.completedParts).toBe(3);

      // Limpa
      statSizeMap.delete(filePath);
    });
  });


  // ─── 5.4: Retomada de upload após crash simulado ─────────────

  describe('5.4 Retomada de upload após crash simulado', () => {
    it('restaura estado persistido e retoma upload das partes pendentes', async () => {
      const { fetchMock, captured } = createIntegrationFetchMock();
      globalThis.fetch = fetchMock;

      const fileSize = 24 * 1024 * 1024; // 3 partes
      const filePath = '/tmp/evidence-video-crash.webm';
      statSizeMap.set(filePath, fileSize);

      // Simula estado persistido: parte 1 já completada, partes 2 e 3 pendentes
      const persistedState = {
        captureId: 'cap-vid-crash-001',
        uploadId: 'upload-integ-vid-001',
        totalParts: 3,
        partSize: PART_SIZE,
        completedParts: [{ partNumber: 1, etag: '"etag-part-1"' }],
        pendingParts: [2, 3],
        failedParts: [],
        filePath,
        createdAt: '2025-01-15T10:00:00.000Z',
        expiresAt: '2025-01-16T10:00:00.000Z',
      };

      // Mock fs.existsSync para retornar true para o arquivo de estado
      const fs = await import('fs');
      const existsSyncMock = fs.existsSync as ReturnType<typeof vi.fn>;
      existsSyncMock.mockImplementation((p: string) => {
        if (typeof p === 'string' && p.includes('cap-vid-crash-001.json')) return true;
        return false;
      });

      // Mock fs.readFileSync para retornar o estado persistido quando lido como estado
      const readFileSyncMock = fs.readFileSync as ReturnType<typeof vi.fn>;
      readFileSyncMock.mockImplementation((p: string) => {
        if (typeof p === 'string' && p.includes('cap-vid-crash-001.json')) {
          // Retorna Buffer com JSON do estado (formato legado sem criptografia)
          return Buffer.from(JSON.stringify(persistedState), 'utf-8');
        }
        // Para leitura de chunks do arquivo de vídeo, retorna buffer preenchido
        const buf = Buffer.alloc(fileSize);
        buf.fill(0xAB);
        return buf;
      });

      const { deps, progressEvents } = createMockDeps();
      const manager = new UploadManager(deps);

      const metadata = {
        captureType: 'video',
        url: 'https://example.com/video-crash-test',
        pageTitle: 'Vídeo Crash Recovery',
        sha256: 'video-hash-crash',
        resolution: { width: 1920, height: 1080 },
        fileSizeBytes: fileSize,
        videoDurationSeconds: 90,
      };

      // Chama upload com mesmo captureId — deve detectar estado persistido
      const result = await manager.upload(filePath, 'cap-vid-crash-001', metadata);

      expect(result.success).toBe(true);

      // Verifica que NÃO chamou video/start (já temos uploadId do estado)
      const startCalls = captured.filter(c => c.url.includes('/video/start'));
      expect(startCalls.length).toBe(0);

      // Verifica que chamou video/chunk apenas para partes pendentes (2 e 3)
      const chunkCalls = captured.filter(c => c.url.includes('/video/chunk'));
      expect(chunkCalls.length).toBe(2);
      const chunkPartNumbers = chunkCalls.map(c => (c.body as Record<string, unknown>).partNumber);
      expect(chunkPartNumbers).toContain(2);
      expect(chunkPartNumbers).toContain(3);

      // Verifica que PUT ao S3 foi chamado para as 2 partes pendentes
      const putCalls = captured.filter(c => c.url.includes('s3.amazonaws.com') && c.method === 'PUT');
      expect(putCalls.length).toBe(2);

      // Verifica que video/complete foi chamado com todas as 3 partes
      const completeCall = captured.find(c => c.url.includes('/video/complete'));
      expect(completeCall).toBeDefined();
      const completeBody = completeCall!.body as Record<string, unknown>;
      const parts = completeBody.parts as Array<{ partNumber: number; etag: string }>;
      expect(parts.length).toBe(3);

      // Verifica progresso final
      const lastProgress = progressEvents[progressEvents.length - 1];
      expect(lastProgress.completedParts).toBe(3);
      expect(lastProgress.totalParts).toBe(3);

      // Limpa
      statSizeMap.delete(filePath);
    });
  });
});
