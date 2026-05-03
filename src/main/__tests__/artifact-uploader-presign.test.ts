/**
 * Testes unitarios para ArtifactUploader.presignAndUpload() (metodo privado).
 *
 * Como presignAndUpload e privado, testamos indiretamente via uploadForensicLog(),
 * que e o metodo publico mais simples que delega diretamente ao presignAndUpload.
 *
 * Cenarios: presign + PUT com sucesso, presign non-ok com retry, PUT non-ok com retry,
 * retries esgotados, Authorization header, x-amz-checksum-sha256, storageType standard,
 * resposta flat (responseBody.data), getAuthToken chamado antes de cada tentativa,
 * eventos forenses (artifact_upload_started, artifact_upload_completed, artifact_upload_failed).
 *
 * Valida: Requisitos 2.1-2.6, 7.3, 7.6, 8.1-8.3, 8.5, 11.1-11.3
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as crypto from 'crypto';
import type { CapturePackage, CaptureMetadata } from '../../shared/types';
import {
  ArtifactUploader,
  type ArtifactUploaderConfig,
  MAX_PART_RETRIES,
} from '../artifact-uploader';

// ─── Mock do fetch global ───────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ─── Helpers ────────────────────────────────────────────────────

function createMockConfig(overrides?: Partial<ArtifactUploaderConfig>): ArtifactUploaderConfig {
  return {
    apiBaseUrl: 'https://your-api-gateway.example.com',
    authToken: 'initial-jwt-token',
    getAuthToken: vi.fn().mockResolvedValue('refreshed-jwt-token'),
    timeout: 30_000,
    forensicLogger: {
      logEvent: vi.fn(),
    },
    ntpClient: {
      getAdjustedTimestamp: vi.fn().mockReturnValue('2026-03-15T10:00:00.000Z'),
    },
    observabilityLogger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      startOperation: vi.fn().mockReturnValue({
        operationName: 'test',
        startTime: Date.now(),
        context: {},
      }),
      endOperation: vi.fn(),
      withContext: vi.fn(),
    } as any,
    onProgress: vi.fn(),
    ...overrides,
  };
}

/** Cria CapturePackage minimo para testes via uploadForensicLog */
function createMinimalPackage(): CapturePackage {
  const logEntries = [{ type: 'capture_event' as const, data: { timestampUTC: '2026-03-15T10:00:00.000Z', event: 'session_start' as const } }];
  const serialized = JSON.stringify(logEntries, null, 2);
  const logHash = crypto.createHash('sha256').update(Buffer.from(serialized, 'utf-8')).digest('hex');

  return {
    captureFile: '/tmp/capture.png',
    htmlFiles: [],
    merkleTree: { root: 'abc', leaves: [], nodes: [], depth: 0 },
    forensicLog: logEntries,
    metadata: {
      captureId: 'test-capture-id',
      sessionId: 'test-session-id',
      userId: 'test-user-id',
      captureType: 'screenshot',
      url: 'https://example.com',
      pageTitle: 'Test',
      timestamps: { startUTC: '2026-03-15T10:00:00.000Z', endUTC: '2026-03-15T10:00:05.000Z' },
      resolution: { width: 1920, height: 1080 },
      fileFormat: 'png',
      fileSizeBytes: 1024,
      sha256: 'abc123',
      htmlFiles: [],
      environment: {} as any,
      pisaInitHash: 'pisa-hash',
      merkleRoot: 'merkle-root',
      forensicLogHash: logHash,
    },
  };
}

/** Cria resposta de presign bem-sucedida */
function makePresignOkResponse() {
  return {
    ok: true,
    json: async () => ({
      success: true,
      data: {
        evidenceId: 'test-capture-id',
        uploadUrl: 'https://s3.amazonaws.com/presigned-url',
        bucket: 'lexato-evidences',
        key: 'evidences/test-capture-id/forensic-log.json',
        expiresAt: '2026-03-15T11:00:00.000Z',
      },
    }),
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('ArtifactUploader.presignAndUpload (via uploadForensicLog)', () => {
  let config: ArtifactUploaderConfig;
  let uploader: ArtifactUploader;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    config = createMockConfig();
    uploader = new ArtifactUploader(config, 'test-capture-id');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // ─── Fluxo presign + PUT com sucesso ────────────────────────

  describe('Fluxo presign + PUT com sucesso', () => {
    it('faz POST /upload/presign seguido de PUT ao S3 e retorna resultado', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return makePresignOkResponse();
        return { ok: true }; // PUT
      });

      const pkg = createMinimalPackage();
      const { result } = await uploader.uploadForensicLog(pkg);

      expect(result).not.toBeNull();
      expect(result!.type).toBe('forensic_log');
      expect(result!.contentType).toBe('application/json');
      expect(result!.success).toBe(true);
      expect(result!.objectKey).toBe('evidences/test-capture-id/forensic-log.json');
      expect(result!.bucket).toBe('lexato-evidences');
      // 2 chamadas: 1 POST presign + 1 PUT S3
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  // ─── Authorization header no presign ────────────────────────

  describe('Authorization header', () => {
    it('inclui Authorization: Bearer token no POST ao backend', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return makePresignOkResponse();
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      await uploader.uploadForensicLog(pkg);

      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      expect(presignCall).toBeDefined();
      const headers = presignCall![1].headers as Record<string, string>;
      expect(headers['Authorization']).toBe('Bearer refreshed-jwt-token');
    });
  });

  // ─── x-amz-checksum-sha256 no PUT ──────────────────────────

  describe('x-amz-checksum-sha256 header no PUT', () => {
    it('inclui x-amz-checksum-sha256 em base64 no PUT ao S3', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return makePresignOkResponse();
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      await uploader.uploadForensicLog(pkg);

      const putCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const headers = putCall![1].headers as Record<string, string>;
      expect(headers['x-amz-checksum-sha256']).toBeDefined();
      // Verifica que e base64 valido
      const decoded = Buffer.from(headers['x-amz-checksum-sha256'], 'base64');
      expect(decoded.length).toBe(32); // SHA-256 = 32 bytes
    });
  });

  // ─── storageType: 'standard' ────────────────────────────────

  describe('storageType no presign body', () => {
    it('envia storageType: standard no body do presign', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return makePresignOkResponse();
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      await uploader.uploadForensicLog(pkg);

      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const body = JSON.parse(presignCall![1].body as string);
      expect(body.storageType).toBe('standard');
    });
  });

  // ─── Resposta flat (responseBody.data) ──────────────────────

  describe('Resposta flat do presign', () => {
    it('parseia resposta como responseBody.data (flat, não double-wrapped)', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              data: {
                evidenceId: 'test-capture-id',
                uploadUrl: 'https://s3.amazonaws.com/custom-url',
                bucket: 'custom-bucket',
                key: 'custom/key/forensic-log.json',
                expiresAt: '2026-03-15T11:00:00.000Z',
              },
            }),
          };
        }
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      const { result } = await uploader.uploadForensicLog(pkg);

      expect(result!.objectKey).toBe('custom/key/forensic-log.json');
      expect(result!.bucket).toBe('custom-bucket');
      // Verifica que o PUT foi feito para a URL retornada pelo presign
      const putCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'PUT',
      );
      expect(putCall![0]).toBe('https://s3.amazonaws.com/custom-url');
    });
  });

  // ─── getAuthToken chamado antes de cada tentativa ───────────

  describe('getAuthToken chamado antes de cada tentativa', () => {
    it('chama getAuthToken antes de cada tentativa de presign', async () => {
      // Primeira tentativa falha, segunda sucede
      let postCount = 0;
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') {
          postCount++;
          if (postCount === 1) return { ok: false, status: 500 };
          return makePresignOkResponse();
        }
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      await uploader.uploadForensicLog(pkg);

      // getAuthToken deve ter sido chamado 2 vezes (1 por tentativa)
      expect(config.getAuthToken).toHaveBeenCalledTimes(2);
    });
  });

  // ─── Presign non-ok com retry e backoff ─────────────────────

  describe('Presign non-ok com retry', () => {
    it('retenta quando presign retorna non-ok e sucede na segunda tentativa', async () => {
      let postCount = 0;
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') {
          postCount++;
          if (postCount === 1) return { ok: false, status: 503 };
          return makePresignOkResponse();
        }
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      const { result } = await uploader.uploadForensicLog(pkg);

      expect(result).not.toBeNull();
      expect(result!.success).toBe(true);
      // 2 POST (1 falha + 1 sucesso) + 1 PUT
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });
  });

  // ─── PUT non-ok com retry ──────────────────────────────────

  describe('PUT non-ok com retry', () => {
    it('retenta quando PUT retorna non-ok e sucede na segunda tentativa', async () => {
      let putCount = 0;
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return makePresignOkResponse();
        putCount++;
        if (putCount === 1) return { ok: false, status: 500 };
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      const { result } = await uploader.uploadForensicLog(pkg);

      expect(result).not.toBeNull();
      expect(result!.success).toBe(true);
    });
  });

  // ─── Retries esgotados — lanca erro ────────────────────────

  describe('Retries esgotados', () => {
    it('lanca erro quando presign falha em todas as tentativas (fallback inline)', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return { ok: false, status: 500 };
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      // uploadForensicLog captura o erro e retorna forensicLogInline como fallback
      const { result, forensicLogInline } = await uploader.uploadForensicLog(pkg);

      expect(result).toBeNull();
      expect(forensicLogInline).toBeDefined();
      expect(typeof forensicLogInline).toBe('string');
      // Deve ter tentado MAX_PART_RETRIES vezes
      const postCalls = mockFetch.mock.calls.filter(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      expect(postCalls.length).toBe(MAX_PART_RETRIES);
    });

    it('lanca erro quando PUT falha em todas as tentativas (fallback inline)', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return makePresignOkResponse();
        return { ok: false, status: 500 };
      });

      const pkg = createMinimalPackage();
      const { result, forensicLogInline } = await uploader.uploadForensicLog(pkg);

      expect(result).toBeNull();
      expect(forensicLogInline).toBeDefined();
    });
  });

  // ─── Eventos forenses ──────────────────────────────────────

  describe('Eventos forenses (ForensicLogger)', () => {
    it('registra artifact_upload_started antes do upload', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return makePresignOkResponse();
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      await uploader.uploadForensicLog(pkg);

      expect(config.forensicLogger.logEvent).toHaveBeenCalledWith(
        'artifact_upload_started',
        expect.objectContaining({
          captureId: 'test-capture-id',
          artifactType: 'forensic_log',
          sha256: expect.any(String),
          fileSizeBytes: expect.any(Number),
        }),
      );
    });

    it('registra artifact_upload_completed apos sucesso', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return makePresignOkResponse();
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      await uploader.uploadForensicLog(pkg);

      expect(config.forensicLogger.logEvent).toHaveBeenCalledWith(
        'artifact_upload_completed',
        expect.objectContaining({
          captureId: 'test-capture-id',
          artifactType: 'forensic_log',
          objectKey: expect.any(String),
          sha256: expect.any(String),
        }),
      );
    });

    it('registra artifact_upload_failed quando todas as tentativas falham', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return { ok: false, status: 500 };
        return { ok: true };
      });

      const pkg = createMinimalPackage();
      await uploader.uploadForensicLog(pkg);

      expect(config.forensicLogger.logEvent).toHaveBeenCalledWith(
        'artifact_upload_failed',
        expect.objectContaining({
          captureId: 'test-capture-id',
          artifactType: 'forensic_log',
          errorCode: expect.stringContaining('PRESIGN_HTTP_500'),
          attemptCount: MAX_PART_RETRIES,
        }),
      );
    });
  });
});
