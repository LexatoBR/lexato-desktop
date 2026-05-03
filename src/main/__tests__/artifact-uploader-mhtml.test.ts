/**
 * Testes unitários para ArtifactUploader.uploadMhtmlFiles().
 *
 * Cenários: 0 MHTMLs, 1 MHTML, N MHTMLs, hash divergente,
 * extração de hostname, falha no presignAndUpload.
 *
 * Valida: Requisitos 2.1–2.10, Propriedades 5, 6, 7
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as crypto from 'crypto';
import type { CapturePackage, CaptureMetadata, HtmlFileMetadata } from '../../shared/types';
import {
  ArtifactUploader,
  type ArtifactUploaderConfig,
  type ArtifactUploadResult,
} from '../artifact-uploader';

// ─── Mock do fetch global ───────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ─── Mock do fs.promises.readFile ───────────────────────────────

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return {
    ...actual,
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


/** Cria um buffer de conteúdo MHTML fictício e retorna buffer + sha256 hex */
function createMhtmlContent(content: string): { buffer: Buffer; sha256: string } {
  const buffer = Buffer.from(content, 'utf-8');
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return { buffer, sha256 };
}

/** Cria metadados de HTML file para testes */
function createHtmlFileMetadata(
  url: string,
  sha256: string,
  fileSizeBytes: number,
): HtmlFileMetadata {
  return {
    url,
    sha256,
    fileSizeBytes,
    capturedAt: '2026-03-15T10:00:00.000Z',
  };
}

/** Cria um CapturePackage mínimo para testes de MHTML */
function createCapturePackage(
  htmlFiles: string[],
  htmlFileMetadata: HtmlFileMetadata[],
): CapturePackage {
  return {
    captureFile: '/tmp/capture.png',
    htmlFiles,
    merkleTree: { root: 'abc', leaves: [], nodes: [], depth: 0 },
    forensicLog: [],
    metadata: {
      captureId: 'test-capture-id',
      sessionId: 'test-session-id',
      userId: 'test-user-id',
      captureType: 'screenshot',
      url: 'https://example.com',
      pageTitle: 'Test Page',
      timestamps: {
        startUTC: '2026-03-15T10:00:00.000Z',
        endUTC: '2026-03-15T10:00:05.000Z',
      },
      resolution: { width: 1920, height: 1080 },
      fileFormat: 'png',
      fileSizeBytes: 1024,
      sha256: 'abc123',
      htmlFiles: htmlFileMetadata,
      environment: {} as any,
      pisaInitHash: 'pisa-hash',
      merkleRoot: 'merkle-root',
      forensicLogHash: 'log-hash',
    },
  };
}

/** Configura mock de fetch para simular presign + PUT com sucesso */
function setupSuccessfulFetchMock(): void {
  mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
    if (options.method === 'POST') {
      // Presign response
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: {
            evidenceId: 'test-capture-id',
            uploadUrl: 'https://s3.amazonaws.com/presigned-url',
            bucket: 'lexato-evidences',
            key: 'evidences/test-capture-id/html/0-example.com.mhtml',
            expiresAt: '2026-03-15T11:00:00.000Z',
          },
        }),
      };
    }
    // PUT response
    return { ok: true };
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('ArtifactUploader.uploadMhtmlFiles', () => {
  let config: ArtifactUploaderConfig;
  let uploader: ArtifactUploader;

  beforeEach(() => {
    vi.clearAllMocks();
    config = createMockConfig();
    uploader = new ArtifactUploader(config, 'test-capture-id');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── Sub-task 2.2.3: htmlFiles[] vazio ──────────────────────

  describe('Sub-task 2.2.3: htmlFiles[] vazio', () => {
    it('retorna array vazio quando htmlFiles é array vazio', async () => {
      const pkg = createCapturePackage([], []);
      const results = await uploader.uploadMhtmlFiles(pkg);

      expect(results).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('retorna array vazio sem registrar eventos forenses', async () => {
      const pkg = createCapturePackage([], []);
      await uploader.uploadMhtmlFiles(pkg);

      expect(config.forensicLogger.logEvent).not.toHaveBeenCalled();
    });
  });

  // ─── Sub-task 2.2.1: Extração de hostname ──────────────────

  describe('Sub-task 2.2.1: Extração de hostname da URL', () => {
    it('extrai hostname corretamente de URL HTTPS', async () => {
      const { buffer, sha256 } = createMhtmlContent('<html>test</html>');
      vi.mocked(fs.promises.readFile).mockResolvedValue(buffer);
      setupSuccessfulFetchMock();

      const pkg = createCapturePackage(
        ['/tmp/page.mhtml'],
        [createHtmlFileMetadata('https://www.example.com/page', sha256, buffer.length)],
      );

      await uploader.uploadMhtmlFiles(pkg);

      // Verifica que o presign foi chamado com key contendo hostname correto
      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const body = JSON.parse(presignCall[1].body as string);
      expect(body.key).toBe('html/0-www.example.com.mhtml');
    });

    it('extrai hostname de URL com porta', async () => {
      const { buffer, sha256 } = createMhtmlContent('<html>port test</html>');
      vi.mocked(fs.promises.readFile).mockResolvedValue(buffer);
      setupSuccessfulFetchMock();

      const pkg = createCapturePackage(
        ['/tmp/page.mhtml'],
        [createHtmlFileMetadata('https://example.com:8443/path', sha256, buffer.length)],
      );

      await uploader.uploadMhtmlFiles(pkg);

      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const body = JSON.parse(presignCall[1].body as string);
      expect(body.key).toBe('html/0-example.com.mhtml');
    });

    it('usa "unknown" como hostname para URL inválida', async () => {
      const { buffer, sha256 } = createMhtmlContent('<html>invalid url</html>');
      vi.mocked(fs.promises.readFile).mockResolvedValue(buffer);
      setupSuccessfulFetchMock();

      const pkg = createCapturePackage(
        ['/tmp/page.mhtml'],
        [createHtmlFileMetadata('not-a-valid-url', sha256, buffer.length)],
      );

      await uploader.uploadMhtmlFiles(pkg);

      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const body = JSON.parse(presignCall[1].body as string);
      expect(body.key).toBe('html/0-unknown.mhtml');
    });
  });

  // ─── Sub-task 2.2.2: SHA-256 divergente ─────────────────────

  describe('Sub-task 2.2.2: SHA-256 divergente', () => {
    it('registra upload_integrity_violation e pula arquivo quando SHA-256 diverge', async () => {
      const { buffer } = createMhtmlContent('<html>content</html>');
      vi.mocked(fs.promises.readFile).mockResolvedValue(buffer);

      const pkg = createCapturePackage(
        ['/tmp/page.mhtml'],
        [createHtmlFileMetadata('https://example.com', 'hash-incorreto-que-nao-corresponde', buffer.length)],
      );

      const results = await uploader.uploadMhtmlFiles(pkg);

      // Nenhum upload deve ter ocorrido
      expect(results).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();

      // Deve registrar upload_integrity_violation no ForensicLogger
      expect(config.forensicLogger.logEvent).toHaveBeenCalledWith(
        'upload_integrity_violation',
        expect.objectContaining({
          captureId: 'test-capture-id',
          artifactType: 'mhtml',
          expectedSha256: 'hash-incorreto-que-nao-corresponde',
          actualSha256: expect.any(String),
        }),
      );
    });

    it('continua com demais arquivos quando um tem SHA-256 divergente', async () => {
      const { buffer: buffer1 } = createMhtmlContent('<html>page 1</html>');
      const { buffer: buffer2, sha256: sha256_2 } = createMhtmlContent('<html>page 2</html>');

      vi.mocked(fs.promises.readFile)
        .mockResolvedValueOnce(buffer1)   // Primeiro arquivo — hash vai divergir
        .mockResolvedValueOnce(buffer2);  // Segundo arquivo — hash correto

      setupSuccessfulFetchMock();

      const pkg = createCapturePackage(
        ['/tmp/page1.mhtml', '/tmp/page2.mhtml'],
        [
          createHtmlFileMetadata('https://page1.com', 'hash-errado', buffer1.length),
          createHtmlFileMetadata('https://page2.com', sha256_2, buffer2.length),
        ],
      );

      const results = await uploader.uploadMhtmlFiles(pkg);

      // Apenas o segundo arquivo deve ter sido enviado
      expect(results).toHaveLength(1);
      expect(results[0].type).toBe('mhtml');

      // Verifica que upload_integrity_violation foi registrado para o primeiro
      expect(config.forensicLogger.logEvent).toHaveBeenCalledWith(
        'upload_integrity_violation',
        expect.objectContaining({
          artifactKey: 'html/0-page1.com.mhtml',
        }),
      );
    });
  });

  // ─── Upload com sucesso ─────────────────────────────────────

  describe('Upload com sucesso', () => {
    it('envia 1 MHTML com sucesso e retorna ArtifactUploadResult', async () => {
      const { buffer, sha256 } = createMhtmlContent('<html>single page</html>');
      vi.mocked(fs.promises.readFile).mockResolvedValue(buffer);
      setupSuccessfulFetchMock();

      const pkg = createCapturePackage(
        ['/tmp/page.mhtml'],
        [createHtmlFileMetadata('https://example.com', sha256, buffer.length)],
      );

      const results = await uploader.uploadMhtmlFiles(pkg);

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        type: 'mhtml',
        contentType: 'text/html',
        sha256,
        success: true,
      });
    });

    it('envia N MHTMLs com sucesso', async () => {
      const files = [
        createMhtmlContent('<html>page 0</html>'),
        createMhtmlContent('<html>page 1</html>'),
        createMhtmlContent('<html>page 2</html>'),
      ];

      const readFileMock = vi.mocked(fs.promises.readFile);
      files.forEach(({ buffer }) => readFileMock.mockResolvedValueOnce(buffer));
      setupSuccessfulFetchMock();

      const pkg = createCapturePackage(
        ['/tmp/p0.mhtml', '/tmp/p1.mhtml', '/tmp/p2.mhtml'],
        files.map(({ sha256, buffer }, i) =>
          createHtmlFileMetadata(`https://site${i}.com/page`, sha256, buffer.length),
        ),
      );

      const results = await uploader.uploadMhtmlFiles(pkg);

      expect(results).toHaveLength(3);
      // Verifica que 3 presign + 3 PUT = 6 chamadas fetch
      expect(mockFetch).toHaveBeenCalledTimes(6);
    });

    it('usa evidenceId correto em todas as chamadas presign', async () => {
      const { buffer, sha256 } = createMhtmlContent('<html>test</html>');
      vi.mocked(fs.promises.readFile).mockResolvedValue(buffer);
      setupSuccessfulFetchMock();

      const pkg = createCapturePackage(
        ['/tmp/page.mhtml'],
        [createHtmlFileMetadata('https://example.com', sha256, buffer.length)],
      );

      await uploader.uploadMhtmlFiles(pkg);

      const presignCall = mockFetch.mock.calls.find(
        ([, opts]: [string, RequestInit]) => opts.method === 'POST',
      );
      const body = JSON.parse(presignCall[1].body as string);
      expect(body.evidenceId).toBe('test-capture-id');
    });
  });

  // ─── Resiliência a falhas ───────────────────────────────────

  describe('Resiliência a falhas', () => {
    it('continua com próximo arquivo quando presignAndUpload falha', async () => {
      const { buffer: buffer1, sha256: sha256_1 } = createMhtmlContent('<html>page 1</html>');
      const { buffer: buffer2, sha256: sha256_2 } = createMhtmlContent('<html>page 2</html>');

      vi.mocked(fs.promises.readFile)
        .mockResolvedValueOnce(buffer1)
        .mockResolvedValueOnce(buffer2);

      // Primeiro presign falha (todas as tentativas), segundo sucede
      let presignCallCount = 0;
      mockFetch.mockImplementation(async (_url: string, options: RequestInit) => {
        if (options.method === 'POST') {
          presignCallCount++;
          // Primeiras 3 chamadas POST (retries do primeiro arquivo) falham
          if (presignCallCount <= 3) {
            return { ok: false, status: 500 };
          }
          // Quarta chamada POST (segundo arquivo) sucede
          return {
            ok: true,
            json: async () => ({
              success: true,
              data: {
                evidenceId: 'test-capture-id',
                uploadUrl: 'https://s3.amazonaws.com/presigned-url',
                bucket: 'lexato-evidences',
                key: 'evidences/test-capture-id/html/1-page2.com.mhtml',
                expiresAt: '2026-03-15T11:00:00.000Z',
              },
            }),
          };
        }
        return { ok: true };
      });

      const pkg = createCapturePackage(
        ['/tmp/page1.mhtml', '/tmp/page2.mhtml'],
        [
          createHtmlFileMetadata('https://page1.com', sha256_1, buffer1.length),
          createHtmlFileMetadata('https://page2.com', sha256_2, buffer2.length),
        ],
      );

      const results = await uploader.uploadMhtmlFiles(pkg);

      // Apenas o segundo arquivo deve ter sido enviado com sucesso
      expect(results).toHaveLength(1);
    });

    it('pula arquivo quando metadados não existem para o índice', async () => {
      const { buffer, sha256 } = createMhtmlContent('<html>page</html>');
      vi.mocked(fs.promises.readFile).mockResolvedValue(buffer);
      setupSuccessfulFetchMock();

      // 2 arquivos mas apenas 1 entrada de metadados
      const pkg = createCapturePackage(
        ['/tmp/page0.mhtml', '/tmp/page1.mhtml'],
        [createHtmlFileMetadata('https://example.com', sha256, buffer.length)],
      );

      const results = await uploader.uploadMhtmlFiles(pkg);

      // Apenas o primeiro arquivo (com metadados) deve ser processado
      expect(results).toHaveLength(1);
    });
  });
});
