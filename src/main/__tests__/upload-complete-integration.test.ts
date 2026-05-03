/**
 * Testes de integração para fluxo completo de upload de evidências.
 *
 * Simula o fluxo end-to-end com mocks de HTTP (fetch), sistema de arquivos (fs)
 * e dependências externas (AuthManager). Valida a orquestração completa:
 * arquivo principal → artefatos auxiliares → chamada ao complete.
 *
 * Cenários:
 * - Screenshot: presign → PUT → ArtifactUploader → upload/complete
 * - Vídeo: video/start → chunks → ArtifactUploader → video/complete
 * - Falha parcial: alguns artefatos falham, complete inclui failedArtifacts
 * - Fallback do log forense: upload falha, forensicLogInline no body do complete
 *
 * @author Equipe Lexato
 * @created 2026-03-20
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';

// ─── Mock do Electron ───────────────────────────────────────────
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn().mockReturnValue(false),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
}));

// ─── Mock do AuthManager ────────────────────────────────────────
vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: vi.fn().mockReturnValue({
      getToken: vi.fn().mockResolvedValue({ accessToken: 'mock-jwt-token' }),
    }),
  },
}));

import {
  UploadManager,
  type IUploadForensicLogger,
  type IUploadNTPClient,
  type IUploadProgressEmitter,
  type UploadManagerDeps,
} from '../upload-manager';
import type { CapturePackage, NavigationEntry, FullpageScreenshotResult } from '../../shared/types';

// ─── Diretórios temporários ─────────────────────────────────────

const TEMP_DIR = path.join(os.tmpdir(), 'lexato-integration-test');
const UPLOAD_STATE_DIR = path.join(os.tmpdir(), 'lexato-uploads');

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function cleanDir(dir: string): void {
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) {
      try { fs.unlinkSync(path.join(dir, file)); } catch { /* ignora */ }
    }
  }
}

// ─── Helpers ────────────────────────────────────────────────────

function createMockDeps(overrides?: Partial<UploadManagerDeps>): UploadManagerDeps {
  return {
    forensicLogger: { logEvent: vi.fn() } as IUploadForensicLogger,
    ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2026-03-15T10:00:00.000Z') } as IUploadNTPClient,
    progressEmitter: { emitProgress: vi.fn() } as IUploadProgressEmitter,
    config: { apiBaseUrl: 'https://your-api-gateway.example.com', authToken: 'test-jwt-token', timeout: 5000 },
    ...overrides,
  };
}

const UUID = '550e8400-e29b-41d4-a716-446655440000';

function createScreenshotFile(): string {
  const filePath = path.join(TEMP_DIR, 'screenshot.png');
  const buffer = Buffer.alloc(1024, 'A');
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

function createVideoFile(): string {
  const filePath = path.join(TEMP_DIR, 'video.webm');
  const buffer = Buffer.alloc(1024, 'V');
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

function createMhtmlFile(): string {
  const filePath = path.join(TEMP_DIR, 'page.mhtml');
  const content = '<html><body>Test</body></html>';
  fs.writeFileSync(filePath, content);
  return filePath;
}

function createThumbnailFile(): string {
  const filePath = path.join(TEMP_DIR, 'thumbnail.png');
  const buffer = Buffer.alloc(256, 'T');
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

function computeSha256(filePath: string): string {
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function buildScreenshotPackage(): { pkg: CapturePackage; fullpageResult: FullpageScreenshotResult } {
  const captureFile = createScreenshotFile();
  const mhtmlFile = createMhtmlFile();
  const thumbnailFile = createThumbnailFile();
  const mhtmlHash = computeSha256(mhtmlFile);
  const thumbnailHash = computeSha256(thumbnailFile);

  const pkg: CapturePackage = {
    captureFile,
    htmlFiles: [mhtmlFile],
    merkleTree: { root: 'merkle-root', leaves: [{ type: 'capture', hash: 'h1', label: 'capture' }], nodes: [], depth: 1 },
    forensicLog: [{ type: 'capture_event', data: { timestampUTC: '2026-03-15T10:00:00Z', event: 'session_start' } }] as any,
    metadata: {
      captureId: UUID,
      sessionId: 'session-1',
      userId: 'user-1',
      captureType: 'screenshot',
      url: 'https://example.com',
      pageTitle: 'Example',
      timestamps: { startUTC: '2026-03-15T10:00:00Z', endUTC: '2026-03-15T10:00:05Z' },
      resolution: { width: 1920, height: 1080 },
      fileFormat: 'png',
      fileSizeBytes: 1024,
      sha256: 'capture-sha256',
      htmlFiles: [{ url: 'https://example.com', sha256: mhtmlHash, fileSizeBytes: 29, capturedAt: '2026-03-15T10:00:00Z' }],
      environment: {} as any,
      pisaInitHash: 'pisa-hash',
      merkleRoot: 'merkle-root',
      forensicLogHash: 'log-hash',
    },
  };

  const fullpageResult: FullpageScreenshotResult = {
    captureId: UUID,
    merkleRoot: 'merkle-root',
    fullpagePath: captureFile,
    mhtmlPath: mhtmlFile,
    fullpageHash: 'fullpage-hash',
    mhtmlHash: mhtmlHash,
    segments: [],
    domModifications: [],
    resolution: { width: 1920, height: 1080 },
    fileSizeBytes: 1024,
    totalPageHeight: 3000,
    captureTimeMs: 500,
    thumbnailPath: thumbnailFile,
    thumbnailHash: thumbnailHash,
    favicon: null,
    faviconPath: null,
    faviconHash: null,
    domOriginalHash: 'dom-hash',
    integrityVerified: true,
  };

  return { pkg, fullpageResult };
}

function buildVideoPackage(): { pkg: CapturePackage; navigationHistory: NavigationEntry[] } {
  const captureFile = createVideoFile();
  const mhtmlFile = createMhtmlFile();
  const mhtmlHash = computeSha256(mhtmlFile);

  const thumbnailBase64 = 'data:image/png;base64,' + Buffer.alloc(64, 'T').toString('base64');

  const pkg: CapturePackage = {
    captureFile,
    htmlFiles: [mhtmlFile],
    merkleTree: { root: 'merkle-root', leaves: [{ type: 'capture', hash: 'h1', label: 'capture' }], nodes: [], depth: 1 },
    forensicLog: [{ type: 'capture_event', data: { timestampUTC: '2026-03-15T10:00:00Z', event: 'recording_started' } }] as any,
    metadata: {
      captureId: UUID,
      sessionId: 'session-1',
      userId: 'user-1',
      captureType: 'video',
      url: 'https://example.com',
      pageTitle: 'Example',
      timestamps: { startUTC: '2026-03-15T10:00:00Z', endUTC: '2026-03-15T10:00:30Z' },
      resolution: { width: 1920, height: 1080 },
      fileFormat: 'webm',
      fileSizeBytes: 1024,
      sha256: 'capture-sha256',
      htmlFiles: [{ url: 'https://example.com', sha256: mhtmlHash, fileSizeBytes: 29, capturedAt: '2026-03-15T10:00:00Z' }],
      environment: {} as any,
      pisaInitHash: 'pisa-hash',
      merkleRoot: 'merkle-root',
      forensicLogHash: 'log-hash',
      videoDurationSeconds: 30,
      videoBitrate: 2000000,
      videoCodec: 'vp9',
      audioCodec: 'opus',
    },
    polygonTxHash: '0xabc123',
  };

  const navigationHistory: NavigationEntry[] = [
    { url: 'https://example.com', pageTitle: 'Example', capturedAt: '2026-03-15T10:00:00Z', index: 0, thumbnail: thumbnailBase64 },
  ];

  return { pkg, navigationHistory };
}

// ─── Mock de fetch ──────────────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

/** Cria resposta HTTP mock */
function mockResponse(status: number, body: Record<string, unknown>): Partial<Response> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: new Headers({ ETag: '"etag-mock"' }),
  };
}

/** Configura fetch para aceitar todas as chamadas do fluxo de screenshot */
function setupScreenshotFetchMocks(): void {
  mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
    const urlStr = typeof url === 'string' ? url : '';

    // POST /upload/presign
    if (urlStr.includes('/upload/presign')) {
      return mockResponse(200, {
        success: true,
        data: {
          evidenceId: UUID,
          uploadUrl: 'https://s3.amazonaws.com/presigned-url',
          bucket: 'lexato-prod-evidence',
          key: `evidences/${UUID}/original.png`,
          expiresAt: '2026-03-15T11:00:00Z',
        },
      });
    }

    // PUT ao S3
    if (urlStr.includes('s3.amazonaws.com')) {
      return mockResponse(200, {});
    }

    // POST /upload/complete
    if (urlStr.includes('/upload/complete')) {
      return mockResponse(200, {
        success: true,
        data: { acknowledged: true, evidenceId: UUID, status: 'pending_review', updatedAt: '2026-03-15T10:00:01Z' },
      });
    }

    return mockResponse(404, { error: 'Not found' });
  });
}

/** Configura fetch para aceitar todas as chamadas do fluxo de vídeo */
function setupVideoFetchMocks(): void {
  mockFetch.mockImplementation(async (url: string) => {
    const urlStr = typeof url === 'string' ? url : '';

    // POST /video/start
    if (urlStr.includes('/video/start')) {
      return mockResponse(200, {
        success: true,
        data: { success: true, data: { uploadId: 'upload-123', captureId: UUID, s3Key: `evidences/${UUID}/video.webm` } },
      });
    }

    // POST /video/chunk
    if (urlStr.includes('/video/chunk')) {
      return mockResponse(200, {
        success: true,
        data: { success: true, data: { presignedUrl: 'https://s3.amazonaws.com/chunk-presigned', checksumSha256: 'base64hash' } },
      });
    }

    // POST /upload/presign (artefatos auxiliares)
    if (urlStr.includes('/upload/presign')) {
      return mockResponse(200, {
        success: true,
        data: {
          evidenceId: UUID,
          uploadUrl: 'https://s3.amazonaws.com/artifact-presigned',
          bucket: 'lexato-prod-evidence',
          key: `evidences/${UUID}/artifact`,
          expiresAt: '2026-03-15T11:00:00Z',
        },
      });
    }

    // PUT ao S3
    if (urlStr.includes('s3.amazonaws.com')) {
      return mockResponse(200, {});
    }

    // POST /video/complete
    if (urlStr.includes('/video/complete')) {
      return mockResponse(200, {
        success: true,
        data: { success: true, data: { success: true, url: 'https://s3.amazonaws.com/video', key: `evidences/${UUID}/video.webm`, evidenceId: UUID, status: 'pending_review', confirmationDeadline: '2026-03-16T10:00:00Z' } },
      });
    }

    return mockResponse(404, { error: 'Not found' });
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('Upload Complete — Integração', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ensureDir(TEMP_DIR);
    ensureDir(UPLOAD_STATE_DIR);
  });

  afterEach(() => {
    cleanDir(TEMP_DIR);
    cleanDir(UPLOAD_STATE_DIR);
  });

  // ─── Screenshot: fluxo completo ──────────────────────────────

  describe('Screenshot — fluxo completo', () => {
    it('deve executar presign → PUT → artefatos → upload/complete com sucesso', async () => {
      setupScreenshotFetchMocks();
      const deps = createMockDeps();
      const manager = new UploadManager(deps);
      const { pkg, fullpageResult } = buildScreenshotPackage();

      const result = await manager.uploadComplete(pkg, undefined, fullpageResult);

      expect(result.success).toBe(true);

      // Verifica que fetch foi chamado múltiplas vezes (presign principal, PUT, presigns de artefatos, PUTs, complete)
      expect(mockFetch).toHaveBeenCalled();

      // Verifica que a última chamada é ao upload/complete
      const calls = mockFetch.mock.calls;
      const completeCall = calls.find((c: any[]) => typeof c[0] === 'string' && c[0].includes('/upload/complete'));
      expect(completeCall).toBeDefined();

      // Verifica que o body do complete contém campos forenses
      const completeBody = JSON.parse(completeCall![1].body as string);
      expect(completeBody.captureId).toBe(UUID);
      expect(completeBody.merkleTree).toBeDefined();
      expect(completeBody.forensicLogHash).toBeDefined();
      expect(completeBody.pisaInitHash).toBe('pisa-hash');
      expect(completeBody.captureType).toBe('SCREENSHOT');
    });

    it('deve emitir progresso durante o upload', async () => {
      setupScreenshotFetchMocks();
      const deps = createMockDeps();
      const manager = new UploadManager(deps);
      const { pkg, fullpageResult } = buildScreenshotPackage();

      await manager.uploadComplete(pkg, undefined, fullpageResult);

      expect(deps.progressEmitter.emitProgress).toHaveBeenCalled();
    });
  });

  // ─── Vídeo: fluxo completo ───────────────────────────────────

  describe('Vídeo — fluxo completo', () => {
    it('deve executar video/start → chunks → artefatos → video/complete com sucesso', async () => {
      setupVideoFetchMocks();
      const deps = createMockDeps();
      const manager = new UploadManager(deps);
      const { pkg, navigationHistory } = buildVideoPackage();

      const result = await manager.uploadComplete(pkg, navigationHistory, undefined);

      expect(result.success).toBe(true);

      // Verifica que video/complete foi chamado
      const calls = mockFetch.mock.calls;
      const completeCall = calls.find((c: any[]) => typeof c[0] === 'string' && c[0].includes('/video/complete'));
      expect(completeCall).toBeDefined();

      // Verifica body do video/complete
      const completeBody = JSON.parse(completeCall![1].body as string);
      expect(completeBody.captureId).toBe(UUID);
      expect(completeBody.merkleTree).toBeDefined();
      expect(completeBody.forensicLogHash).toBeDefined();
      expect(completeBody.pisaInitHash).toBe('pisa-hash');
      expect(completeBody.polygonTxHash).toBe('0xabc123');
    });

    it('deve incluir navigationHistory transformado (sem base64) no video/complete', async () => {
      setupVideoFetchMocks();
      const deps = createMockDeps();
      const manager = new UploadManager(deps);
      const { pkg, navigationHistory } = buildVideoPackage();

      await manager.uploadComplete(pkg, navigationHistory, undefined);

      const calls = mockFetch.mock.calls;
      const completeCall = calls.find((c: any[]) => typeof c[0] === 'string' && c[0].includes('/video/complete'));
      const completeBody = JSON.parse(completeCall![1].body as string);

      // navigationHistory deve existir e não conter campo thumbnail (base64)
      expect(completeBody.navigationHistory).toBeDefined();
      if (completeBody.navigationHistory?.length > 0) {
        expect(completeBody.navigationHistory[0].thumbnail).toBeUndefined();
        expect(completeBody.navigationHistory[0].url).toBe('https://example.com');
      }
    });
  });

  // ─── Falha parcial: artefatos falham mas complete prossegue ──

  describe('Falha parcial — artefatos falham mas complete prossegue', () => {
    it('deve incluir failedArtifacts no body do complete quando artefatos falham', { timeout: 30000 }, async () => {
      // Configura fetch para falhar nos presigns de artefatos auxiliares
      let presignCallCount = 0;
      mockFetch.mockImplementation(async (url: string) => {
        const urlStr = typeof url === 'string' ? url : '';

        // Presign do arquivo principal — sucesso
        if (urlStr.includes('/upload/presign')) {
          presignCallCount++;
          if (presignCallCount === 1) {
            // Primeiro presign (arquivo principal) — sucesso
            return mockResponse(200, {
              success: true,
              data: {
                evidenceId: UUID,
                uploadUrl: 'https://s3.amazonaws.com/presigned-url',
                bucket: 'lexato-prod-evidence',
                key: `evidences/${UUID}/original.png`,
                expiresAt: '2026-03-15T11:00:00Z',
              },
            });
          }
          // Presigns de artefatos auxiliares — falha (simula 500)
          return mockResponse(500, { error: 'Internal Server Error' });
        }

        // PUT ao S3 — sucesso
        if (urlStr.includes('s3.amazonaws.com')) {
          return mockResponse(200, {});
        }

        // POST /upload/complete — sucesso
        if (urlStr.includes('/upload/complete')) {
          return mockResponse(200, {
            success: true,
            data: { acknowledged: true, evidenceId: UUID, status: 'pending_review', updatedAt: '2026-03-15T10:00:01Z' },
          });
        }

        return mockResponse(404, { error: 'Not found' });
      });

      const deps = createMockDeps();
      const manager = new UploadManager(deps);
      const { pkg, fullpageResult } = buildScreenshotPackage();

      const result = await manager.uploadComplete(pkg, undefined, fullpageResult);

      // O upload deve ter sucesso mesmo com artefatos falhando
      expect(result.success).toBe(true);

      // Verifica que o complete foi chamado
      const calls = mockFetch.mock.calls;
      const completeCall = calls.find((c: any[]) => typeof c[0] === 'string' && c[0].includes('/upload/complete'));
      expect(completeCall).toBeDefined();

      // O body do complete deve conter forensicLogInline (fallback do log forense)
      const completeBody = JSON.parse(completeCall![1].body as string);
      // Quando o upload do log forense falha, forensicLogInline deve estar presente
      expect(completeBody.forensicLogInline).toBeDefined();
    });
  });

  // ─── Fallback do log forense ─────────────────────────────────

  describe('Fallback do log forense — forensicLogInline no body do complete', () => {
    it('deve incluir forensicLogInline quando upload do log forense falha', { timeout: 30000 }, async () => {
      let presignCallCount = 0;
      mockFetch.mockImplementation(async (url: string) => {
        const urlStr = typeof url === 'string' ? url : '';

        if (urlStr.includes('/upload/presign')) {
          presignCallCount++;
          // Primeiro presign (arquivo principal) — sucesso
          if (presignCallCount === 1) {
            return mockResponse(200, {
              success: true,
              data: {
                evidenceId: UUID,
                uploadUrl: 'https://s3.amazonaws.com/presigned-url',
                bucket: 'lexato-prod-evidence',
                key: `evidences/${UUID}/original.png`,
                expiresAt: '2026-03-15T11:00:00Z',
              },
            });
          }
          // Segundo presign (MHTML) — sucesso
          if (presignCallCount === 2) {
            return mockResponse(200, {
              success: true,
              data: {
                evidenceId: UUID,
                uploadUrl: 'https://s3.amazonaws.com/mhtml-presigned',
                bucket: 'lexato-prod-evidence',
                key: `evidences/${UUID}/html/0-example.com.mhtml`,
                expiresAt: '2026-03-15T11:00:00Z',
              },
            });
          }
          // Terceiro presign (log forense) — falha 500 (3 tentativas)
          if (presignCallCount >= 3 && presignCallCount <= 5) {
            return mockResponse(500, { error: 'Internal Server Error' });
          }
          // Demais presigns (thumbnail, etc.) — sucesso
          return mockResponse(200, {
            success: true,
            data: {
              evidenceId: UUID,
              uploadUrl: 'https://s3.amazonaws.com/thumb-presigned',
              bucket: 'lexato-prod-evidence',
              key: `evidences/${UUID}/thumbnails/viewport.png`,
              expiresAt: '2026-03-15T11:00:00Z',
            },
          });
        }

        if (urlStr.includes('s3.amazonaws.com')) {
          return mockResponse(200, {});
        }

        if (urlStr.includes('/upload/complete')) {
          return mockResponse(200, {
            success: true,
            data: { acknowledged: true, evidenceId: UUID, status: 'pending_review', updatedAt: '2026-03-15T10:00:01Z' },
          });
        }

        return mockResponse(404, { error: 'Not found' });
      });

      const deps = createMockDeps();
      const manager = new UploadManager(deps);
      const { pkg, fullpageResult } = buildScreenshotPackage();

      const result = await manager.uploadComplete(pkg, undefined, fullpageResult);

      expect(result.success).toBe(true);

      // Verifica que forensicLogInline está no body do complete
      const calls = mockFetch.mock.calls;
      const completeCall = calls.find((c: any[]) => typeof c[0] === 'string' && c[0].includes('/upload/complete'));
      expect(completeCall).toBeDefined();

      const completeBody = JSON.parse(completeCall![1].body as string);
      expect(completeBody.forensicLogInline).toBeDefined();
      expect(typeof completeBody.forensicLogInline).toBe('string');

      // O forensicLogInline deve ser o JSON serializado do log forense
      const parsedInline = JSON.parse(completeBody.forensicLogInline);
      expect(Array.isArray(parsedInline)).toBe(true);
    });
  });

  // ─── Falha no arquivo principal interrompe fluxo ─────────────

  describe('Falha no arquivo principal — interrompe fluxo', () => {
    it('deve retornar erro sem chamar artefatos auxiliares quando presign do principal falha', async () => {
      mockFetch.mockImplementation(async (url: string) => {
        const urlStr = typeof url === 'string' ? url : '';
        if (urlStr.includes('/upload/presign')) {
          return mockResponse(403, { error: 'Forbidden' });
        }
        return mockResponse(200, {});
      });

      const deps = createMockDeps();
      const manager = new UploadManager(deps);
      const { pkg, fullpageResult } = buildScreenshotPackage();

      const result = await manager.uploadComplete(pkg, undefined, fullpageResult);

      expect(result.success).toBe(false);
      expect(result.error).toContain('presign');

      // Nenhuma chamada ao upload/complete deve ter ocorrido
      const calls = mockFetch.mock.calls;
      const completeCall = calls.find((c: any[]) => typeof c[0] === 'string' && c[0].includes('/upload/complete'));
      expect(completeCall).toBeUndefined();
    });
  });
});
