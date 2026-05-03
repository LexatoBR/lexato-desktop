/**
 * Testes unitarios para ArtifactUploader.uploadThumbnails() e
 * ArtifactUploader.uploadScreenshotThumbnail().
 *
 * uploadThumbnails — cenarios: 0 thumbnails, N thumbnails, falha individual.
 * uploadScreenshotThumbnail — cenarios: fullpageResult disponivel,
 *   fullpageResult undefined, arquivo PNG não encontrado em disco.
 *
 * Valida: Requisitos 4.1-4.8, Propriedade 9
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as crypto from 'crypto';
import type { NavigationEntry, FullpageScreenshotResult } from '../../shared/types';
import {
  ArtifactUploader,
  type ArtifactUploaderConfig,
} from '../artifact-uploader';

// ─── Mock do fetch global ───────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ─── Mock do fs ─────────────────────────────────────────────────

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return {
    ...actual,
    existsSync: vi.fn(),
    promises: {
      ...actual.promises,
      readFile: vi.fn(),
    },
  };
});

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

function makePresignOkResponse(key: string) {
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
    if (options.method === 'POST') {
      return makePresignOkResponse('evidences/test-capture-id/thumbnails/0.png');
    }
    return { ok: true };
  });
}

/** Cria um PNG ficticio em base64 e retorna entry + buffer + sha256 */
function createThumbnailEntry(index: number, withThumbnail = true): NavigationEntry {
  const pngBuffer = Buffer.from(`fake-png-content-${index}`, 'utf-8');
  const base64 = pngBuffer.toString('base64');
  return {
    url: `https://site${index}.com/page`,
    pageTitle: `Page ${index}`,
    capturedAt: '2026-03-15T10:00:00.000Z',
    index,
    thumbnail: withThumbnail ? `data:image/png;base64,${base64}` : undefined,
  };
}

// ─── Testes uploadThumbnails ────────────────────────────────────

describe('ArtifactUploader.uploadThumbnails', () => {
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

  // ─── 0 thumbnails ──────────────────────────────────────────

  describe('0 thumbnails (navigationHistory vazio)', () => {
    it('retorna array vazio quando navigationHistory e vazio', async () => {
      const results = await uploader.uploadThumbnails([]);
      expect(results).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('retorna array vazio quando navigationHistory e undefined/null', async () => {
      const results = await uploader.uploadThumbnails(undefined as any);
      expect(results).toEqual([]);
    });
  });

  // ─── Entradas sem thumbnail ────────────────────────────────

  describe('Entradas sem campo thumbnail', () => {
    it('pula entradas sem thumbnail preenchido', async () => {
      setupSuccessfulFetchMock();
      const entries: NavigationEntry[] = [
        createThumbnailEntry(0, false), // sem thumbnail
        createThumbnailEntry(1, true),  // com thumbnail
      ];

      const results = await uploader.uploadThumbnails(entries);

      // Apenas 1 upload (entry com thumbnail)
      expect(results).toHaveLength(1);
      // 1 POST presign + 1 PUT = 2 chamadas
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('retorna array vazio quando nenhuma entrada tem thumbnail', async () => {
      const entries: NavigationEntry[] = [
        createThumbnailEntry(0, false),
        createThumbnailEntry(1, false),
      ];

      const results = await uploader.uploadThumbnails(entries);

      expect(results).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  // ─── N thumbnails com sucesso ──────────────────────────────

  describe('N thumbnails com sucesso', () => {
    it('envia N thumbnails e retorna N resultados', async () => {
      setupSuccessfulFetchMock();
      const entries: NavigationEntry[] = [
        createThumbnailEntry(0),
        createThumbnailEntry(1),
        createThumbnailEntry(2),
      ];

      const results = await uploader.uploadThumbnails(entries);

      expect(results).toHaveLength(3);
      results.forEach((r) => {
        expect(r.type).toBe('thumbnail');
        expect(r.contentType).toBe('image/png');
        expect(r.success).toBe(true);
      });
      // 3 presign + 3 PUT = 6 chamadas
      expect(mockFetch).toHaveBeenCalledTimes(6);
    });

    it('usa key thumbnails/{index}.png para cada thumbnail', async () => {
      setupSuccessfulFetchMock();
      const entries: NavigationEntry[] = [createThumbnailEntry(0), createThumbnailEntry(1)];

      await uploader.uploadThumbnails(entries);

      const presignCalls = mockFetch.mock.calls.filter(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const keys = presignCalls.map(([, opts]: [string, RequestInit]) => {
        const body = JSON.parse(opts.body as string);
        return body.key;
      });
      expect(keys).toContain('thumbnails/0.png');
      expect(keys).toContain('thumbnails/1.png');
    });

    it('decodifica base64 com prefixo data URI corretamente', async () => {
      setupSuccessfulFetchMock();
      const entries: NavigationEntry[] = [createThumbnailEntry(0)];

      const results = await uploader.uploadThumbnails(entries);

      // O buffer decodificado deve ter tamanho > 0
      expect(results[0].sizeBytes).toBeGreaterThan(0);
    });
  });

  // ─── Falha individual ──────────────────────────────────────

  describe('Falha individual de thumbnail', () => {
    it('continua com demais thumbnails quando um falha', async () => {
      let presignCount = 0;
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') {
          presignCount++;
          // Primeiras 3 chamadas POST (retries do primeiro thumbnail) falham
          if (presignCount <= 3) return { ok: false, status: 500 };
          return makePresignOkResponse('evidences/test-capture-id/thumbnails/1.png');
        }
        return { ok: true };
      });

      const entries: NavigationEntry[] = [
        createThumbnailEntry(0),
        createThumbnailEntry(1),
      ];

      const results = await uploader.uploadThumbnails(entries);

      // Apenas o segundo thumbnail deve ter sido enviado
      expect(results).toHaveLength(1);
    });

    it('loga warning quando thumbnail individual falha', async () => {
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') return { ok: false, status: 500 };
        return { ok: true };
      });

      const entries: NavigationEntry[] = [createThumbnailEntry(0)];

      await uploader.uploadThumbnails(entries);

      expect(config.observabilityLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Falha no upload de thumbnail'),
        expect.any(String),
      );
    });
  });
});


// ─── Testes uploadScreenshotThumbnail ───────────────────────────

describe('ArtifactUploader.uploadScreenshotThumbnail', () => {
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

  // ─── fullpageResult disponivel ─────────────────────────────

  describe('fullpageResult disponivel', () => {
    it('le arquivo PNG de disco, calcula SHA-256 e envia com sucesso', async () => {
      const pngBuffer = Buffer.from('fake-viewport-png-content', 'utf-8');
      const thumbnailHash = crypto.createHash('sha256').update(pngBuffer).digest('hex');

      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.promises.readFile).mockResolvedValue(pngBuffer);

      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') {
          return makePresignOkResponse('evidences/test-capture-id/thumbnails/viewport.png');
        }
        return { ok: true };
      });

      const fullpageResult: FullpageScreenshotResult = {
        captureId: 'test-capture-id',
        merkleRoot: 'root',
        fullpagePath: '/tmp/fullpage.png',
        mhtmlPath: '/tmp/page.mhtml',
        fullpageHash: 'fullpage-hash',
        mhtmlHash: 'mhtml-hash',
        segments: [],
        domModifications: [],
        resolution: { width: 1920, height: 5000 },
        fileSizeBytes: 1024,
        totalPageHeight: 5000,
        captureTimeMs: 3000,
        thumbnailPath: '/tmp/thumbnail-viewport.png',
        thumbnailHash,
        favicon: null,
        faviconPath: null,
        faviconHash: null,
        domOriginalHash: 'dom-hash',
        integrityVerified: true,
      };

      const result = await uploader.uploadScreenshotThumbnail(fullpageResult);

      expect(result).not.toBeNull();
      expect(result!.type).toBe('thumbnail');
      expect(result!.contentType).toBe('image/png');
      expect(result!.success).toBe(true);
      expect(result!.sizeBytes).toBe(pngBuffer.length);

      // Verifica que o presign usou key thumbnails/viewport.png
      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const body = JSON.parse(presignCall![1].body as string);
      expect(body.key).toBe('thumbnails/viewport.png');
      expect(body.contentType).toBe('image/png');
    });

    it('loga warning quando SHA-256 diverge do fullpageResult.thumbnailHash mas prossegue', async () => {
      const pngBuffer = Buffer.from('fake-viewport-png-content', 'utf-8');

      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.promises.readFile).mockResolvedValue(pngBuffer);

      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') {
          return makePresignOkResponse('evidences/test-capture-id/thumbnails/viewport.png');
        }
        return { ok: true };
      });

      const fullpageResult: FullpageScreenshotResult = {
        captureId: 'test-capture-id',
        merkleRoot: 'root',
        fullpagePath: '/tmp/fullpage.png',
        mhtmlPath: '/tmp/page.mhtml',
        fullpageHash: 'fullpage-hash',
        mhtmlHash: 'mhtml-hash',
        segments: [],
        domModifications: [],
        resolution: { width: 1920, height: 5000 },
        fileSizeBytes: 1024,
        totalPageHeight: 5000,
        captureTimeMs: 3000,
        thumbnailPath: '/tmp/thumbnail-viewport.png',
        thumbnailHash: 'hash-incorreto-que-nao-corresponde',
        favicon: null,
        faviconPath: null,
        faviconHash: null,
        domOriginalHash: 'dom-hash',
        integrityVerified: true,
      };

      const result = await uploader.uploadScreenshotThumbnail(fullpageResult);

      // Upload deve prosseguir apesar do mismatch
      expect(result).not.toBeNull();
      expect(result!.success).toBe(true);

      // Warning deve ter sido logado
      expect(config.observabilityLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('SHA-256 do thumbnail de screenshot diverge'),
        expect.any(String),
      );
    });
  });

  // ─── fullpageResult undefined ──────────────────────────────

  describe('fullpageResult undefined', () => {
    it('retorna null quando fullpageResult e undefined', async () => {
      const result = await uploader.uploadScreenshotThumbnail(undefined);

      expect(result).toBeNull();
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('loga warning sobre sessao não encontrada', async () => {
      await uploader.uploadScreenshotThumbnail(undefined);

      expect(config.observabilityLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('fullpageResult indisponível'),
        expect.any(String),
      );
    });
  });

  // ─── Arquivo PNG não encontrado em disco ───────────────────

  describe('Arquivo PNG não encontrado em disco', () => {
    it('retorna null quando arquivo PNG não existe', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);

      const fullpageResult: FullpageScreenshotResult = {
        captureId: 'test-capture-id',
        merkleRoot: 'root',
        fullpagePath: '/tmp/fullpage.png',
        mhtmlPath: '/tmp/page.mhtml',
        fullpageHash: 'fullpage-hash',
        mhtmlHash: 'mhtml-hash',
        segments: [],
        domModifications: [],
        resolution: { width: 1920, height: 5000 },
        fileSizeBytes: 1024,
        totalPageHeight: 5000,
        captureTimeMs: 3000,
        thumbnailPath: '/tmp/nonexistent-thumbnail.png',
        thumbnailHash: 'some-hash',
        favicon: null,
        faviconPath: null,
        faviconHash: null,
        domOriginalHash: 'dom-hash',
        integrityVerified: true,
      };

      const result = await uploader.uploadScreenshotThumbnail(fullpageResult);

      expect(result).toBeNull();
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('loga warning sobre arquivo não encontrado', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);

      const fullpageResult: FullpageScreenshotResult = {
        captureId: 'test-capture-id',
        merkleRoot: 'root',
        fullpagePath: '/tmp/fullpage.png',
        mhtmlPath: '/tmp/page.mhtml',
        fullpageHash: 'fullpage-hash',
        mhtmlHash: 'mhtml-hash',
        segments: [],
        domModifications: [],
        resolution: { width: 1920, height: 5000 },
        fileSizeBytes: 1024,
        totalPageHeight: 5000,
        captureTimeMs: 3000,
        thumbnailPath: '/tmp/nonexistent-thumbnail.png',
        thumbnailHash: 'some-hash',
        favicon: null,
        faviconPath: null,
        faviconHash: null,
        domOriginalHash: 'dom-hash',
        integrityVerified: true,
      };

      await uploader.uploadScreenshotThumbnail(fullpageResult);

      expect(config.observabilityLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Arquivo PNG do thumbnail não encontrado'),
        expect.any(String),
      );
    });

    it('registra endOperation com failure quando arquivo não existe', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);

      const fullpageResult: FullpageScreenshotResult = {
        captureId: 'test-capture-id',
        merkleRoot: 'root',
        fullpagePath: '/tmp/fullpage.png',
        mhtmlPath: '/tmp/page.mhtml',
        fullpageHash: 'fullpage-hash',
        mhtmlHash: 'mhtml-hash',
        segments: [],
        domModifications: [],
        resolution: { width: 1920, height: 5000 },
        fileSizeBytes: 1024,
        totalPageHeight: 5000,
        captureTimeMs: 3000,
        thumbnailPath: '/tmp/nonexistent-thumbnail.png',
        thumbnailHash: 'some-hash',
        favicon: null,
        faviconPath: null,
        faviconHash: null,
        domOriginalHash: 'dom-hash',
        integrityVerified: true,
      };

      await uploader.uploadScreenshotThumbnail(fullpageResult);

      expect(config.observabilityLogger.endOperation).toHaveBeenCalledWith(
        expect.any(Object),
        'failure',
        expect.objectContaining({
          reason: 'file_not_found',
        }),
      );
    });
  });
});
