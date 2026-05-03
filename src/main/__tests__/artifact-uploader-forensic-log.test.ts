/**
 * Testes unitarios para ArtifactUploader.uploadForensicLog().
 *
 * Cenarios: serializacao e upload com sucesso, SHA-256 mismatch com metadata
 * (warning logado mas upload prossegue), upload falha com fallback inline.
 *
 * Valida: Requisitos 3.1-3.7, 7.2, Propriedades 8, 13
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as crypto from 'crypto';
import type { CapturePackage, ForensicLogEntry } from '../../shared/types';
import {
  ArtifactUploader,
  type ArtifactUploaderConfig,
} from '../artifact-uploader';

// ─── Mock do fetch global ───────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ─── Helpers ────────────────────────────────────────────────────

function createMockConfig(overrides?: Partial<ArtifactUploaderConfig>): ArtifactUploaderConfig {
  return {
    apiBaseUrl: 'https://your-api-gateway.example.com',
    authToken: 'test-jwt-token',
    getAuthToken: vi.fn().mockResolvedValue('test-jwt-token'),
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

function makePresignOkResponse(key = 'evidences/test-capture-id/forensic-log.json') {
  return {
    ok: true,
    json: async () => ({
      success: true,
      data: {
        evidenceId: 'test-capture-id',
        uploadUrl: 'https://s3.amazonaws.com/presigned-url',
        bucket: 'lexato-evidences',
        key,
        expiresAt: '2026-03-15T11:00:00.000Z',
      },
    }),
  };
}

function setupSuccessfulFetchMock(): void {
  mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
    if (options.method === 'POST') return makePresignOkResponse();
    return { ok: true };
  });
}

/** Cria log forense de teste e calcula hash correspondente */
function createForensicLog(): { entries: ForensicLogEntry[]; hash: string } {
  const entries: ForensicLogEntry[] = [
    { type: 'capture_event', data: { timestampUTC: '2026-03-15T10:00:00.000Z', event: 'session_start' } },
    { type: 'capture_event', data: { timestampUTC: '2026-03-15T10:00:05.000Z', event: 'screenshot_taken' } },
  ];
  const serialized = JSON.stringify(entries, null, 2);
  const hash = crypto.createHash('sha256').update(Buffer.from(serialized, 'utf-8')).digest('hex');
  return { entries, hash };
}

function createPackageWithLog(
  forensicLog: ForensicLogEntry[],
  forensicLogHash: string,
): CapturePackage {
  return {
    captureFile: '/tmp/capture.png',
    htmlFiles: [],
    merkleTree: { root: 'abc', leaves: [], nodes: [], depth: 0 },
    forensicLog,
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
      forensicLogHash,
    },
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('ArtifactUploader.uploadForensicLog', () => {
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

  // ─── Serializacao e upload com sucesso ──────────────────────

  describe('Upload com sucesso', () => {
    it('serializa forensicLog com JSON.stringify(log, null, 2) e envia', async () => {
      setupSuccessfulFetchMock();
      const { entries, hash } = createForensicLog();
      const pkg = createPackageWithLog(entries, hash);

      const { result, forensicLogInline } = await uploader.uploadForensicLog(pkg);

      expect(result).not.toBeNull();
      expect(result!.type).toBe('forensic_log');
      expect(result!.contentType).toBe('application/json');
      expect(result!.success).toBe(true);
      expect(forensicLogInline).toBeUndefined();
    });

    it('envia com key forensic-log.json e contentType application/json', async () => {
      setupSuccessfulFetchMock();
      const { entries, hash } = createForensicLog();
      const pkg = createPackageWithLog(entries, hash);

      await uploader.uploadForensicLog(pkg);

      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const body = JSON.parse(presignCall![1].body as string);
      expect(body.key).toBe('forensic-log.json');
      expect(body.contentType).toBe('application/json');
    });

    it('calcula SHA-256 do JSON serializado e envia checksumSha256 no presign', async () => {
      setupSuccessfulFetchMock();
      const { entries, hash } = createForensicLog();
      const pkg = createPackageWithLog(entries, hash);

      await uploader.uploadForensicLog(pkg);

      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const body = JSON.parse(presignCall![1].body as string);
      expect(body.checksumSha256).toBeDefined();
      // checksumSha256 deve ser base64 do hash
      const expectedBase64 = Buffer.from(hash, 'hex').toString('base64');
      expect(body.checksumSha256).toBe(expectedBase64);
    });

    it('retorna sizeBytes correspondente ao tamanho do JSON serializado', async () => {
      setupSuccessfulFetchMock();
      const { entries, hash } = createForensicLog();
      const pkg = createPackageWithLog(entries, hash);

      const { result } = await uploader.uploadForensicLog(pkg);

      const expectedSize = Buffer.from(JSON.stringify(entries, null, 2), 'utf-8').length;
      expect(result!.sizeBytes).toBe(expectedSize);
    });
  });

  // ─── SHA-256 mismatch com metadata ─────────────────────────

  describe('SHA-256 mismatch com metadata', () => {
    it('loga warning quando SHA-256 diverge do metadata.forensicLogHash mas prossegue com upload', async () => {
      setupSuccessfulFetchMock();
      const { entries } = createForensicLog();
      // Hash incorreto no metadata — simula log com entradas adicionais de upload
      const pkg = createPackageWithLog(entries, 'hash-incorreto-que-nao-corresponde');

      const { result, forensicLogInline } = await uploader.uploadForensicLog(pkg);

      // Upload deve prosseguir com sucesso apesar do mismatch
      expect(result).not.toBeNull();
      expect(result!.success).toBe(true);
      expect(forensicLogInline).toBeUndefined();

      // Warning deve ter sido logado no observabilityLogger
      expect(config.observabilityLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('SHA-256 do log forense diverge'),
        expect.any(String),
      );
    });
  });

  // ─── Upload falha com fallback inline ──────────────────────

  describe('Upload falha com fallback inline', () => {
    it('retorna forensicLogInline quando upload falha apos todas as tentativas', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return { ok: false, status: 500 };
        return { ok: true };
      });

      const { entries, hash } = createForensicLog();
      const pkg = createPackageWithLog(entries, hash);

      const { result, forensicLogInline } = await uploader.uploadForensicLog(pkg);

      expect(result).toBeNull();
      expect(forensicLogInline).toBeDefined();
      // forensicLogInline deve ser o JSON serializado com indentacao de 2 espacos
      const expectedJson = JSON.stringify(entries, null, 2);
      expect(forensicLogInline).toBe(expectedJson);
    });

    it('retorna result null quando upload falha', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return { ok: false, status: 500 };
        return { ok: true };
      });

      const { entries, hash } = createForensicLog();
      const pkg = createPackageWithLog(entries, hash);

      const { result } = await uploader.uploadForensicLog(pkg);

      expect(result).toBeNull();
    });

    it('loga warning sobre fallback inline quando upload falha', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return { ok: false, status: 500 };
        return { ok: true };
      });

      const { entries, hash } = createForensicLog();
      const pkg = createPackageWithLog(entries, hash);

      await uploader.uploadForensicLog(pkg);

      expect(config.observabilityLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Upload do log forense falhou'),
        expect.any(String),
      );
    });
  });
});
