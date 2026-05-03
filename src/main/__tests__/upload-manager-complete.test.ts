/**
 * Testes unitarios para UploadManager.uploadComplete() — orquestracao completa.
 *
 * Testa o fluxo de orquestracao que coordena:
 * 1. Upload do arquivo principal (screenshot ou video)
 * 2. Upload de artefatos auxiliares via ArtifactUploader
 * 3. Chamada ao endpoint de complete com body estendido
 *
 * Cenarios:
 * - Screenshot flow: main file upload -> artifact upload -> upload/complete
 * - Video flow: main file upload -> artifact upload -> video/complete
 * - Main file upload fails -> no artifact upload attempted
 * - ArtifactUploader retorna summary com failed artifacts -> failedArtifacts no complete body
 * - Resume flow: mainFileUploaded === true -> pula para fase 2
 * - Progress aggregation: totalParts inclui main file + artifacts
 *
 * Valida: Requisitos 1.1-1.8, 5.1-5.6, 6.1-6.6, 9.1-9.5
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
    encryptString: vi.fn().mockImplementation(() => {
      throw new Error('safeStorage indisponivel');
    }),
    decryptString: vi.fn().mockImplementation(() => {
      throw new Error('safeStorage indisponivel');
    }),
  },
}));

// ─── Mock do ArtifactUploader ───────────────────────────────────

const mockUploadArtifacts = vi.fn();
const mockSetCaptureType = vi.fn();

/** Armazena instancias e chamadas do constructor para assertions */
const artifactUploaderTracker = {
  instances: [] as Array<{ config: any; evidenceId: string }>,
  lastConfig: null as any,
  reset() {
    this.instances = [];
    this.lastConfig = null;
  },
};

vi.mock('../artifact-uploader', () => {
  return {
    ArtifactUploader: class ArtifactUploaderMock {
      config: any;
      evidenceId: string;
      constructor(config: any, evidenceId: string) {
        this.config = config;
        this.evidenceId = evidenceId;
        // Usa import.meta para evitar referencia a variavel hoisted
        // Armazena no objeto global para acesso nos testes
        (globalThis as any).__artifactUploaderTracker?.instances.push({ config, evidenceId });
        (globalThis as any).__artifactUploaderTracker.lastConfig = config;
      }
      uploadArtifacts(...args: any[]) {
        return (globalThis as any).__mockUploadArtifacts(...args);
      }
      setCaptureType(...args: any[]) {
        return (globalThis as any).__mockSetCaptureType(...args);
      }
    },
  };
});

// Registra os mocks no globalThis para acesso dentro do vi.mock factory
(globalThis as any).__mockUploadArtifacts = mockUploadArtifacts;
(globalThis as any).__mockSetCaptureType = mockSetCaptureType;
(globalThis as any).__artifactUploaderTracker = artifactUploaderTracker;

// ─── Mock do AuthManager ────────────────────────────────────────

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: vi.fn().mockReturnValue({
      getToken: vi.fn().mockResolvedValue({ accessToken: 'refreshed-token' }),
    }),
  },
}));

// ─── Mock do ObservabilityLogger ────────────────────────────────

vi.mock('../observability-logger', () => ({
  createObservabilityLogger: vi.fn().mockReturnValue({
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
  }),
}));

import {
  UploadManager,
  type IUploadForensicLogger,
  type IUploadNTPClient,
  type IUploadProgressEmitter,
  type UploadManagerDeps,
} from '../upload-manager';
import type {
  CapturePackage,
  CaptureMetadata,
  ArtifactUploadSummary,
  NavigationEntry,
  FullpageScreenshotResult,
  UploadProgress,
} from '../../shared/types';

// ─── Mock do fetch global ───────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ─── Diretorios temporarios ─────────────────────────────────────

const TEMP_DIR = path.join(os.tmpdir(), 'lexato-upload-complete-test');
const UPLOAD_STATE_DIR = path.join(os.tmpdir(), 'lexato-uploads');

// ─── Helpers ────────────────────────────────────────────────────

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function cleanDir(dir: string): void {
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) {
      try { fs.unlinkSync(path.join(dir, file)); } catch { /* ignora */ }
    }
  }
}

function createTestFile(filePath: string, sizeBytes: number): void {
  ensureDir(path.dirname(filePath));
  const buffer = Buffer.alloc(sizeBytes, 0x42);
  fs.writeFileSync(filePath, buffer);
}

function createDeps(overrides?: Partial<UploadManagerDeps>): UploadManagerDeps {
  return {
    forensicLogger: { logEvent: vi.fn() },
    ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2026-03-15T10:00:00.000Z') },
    progressEmitter: { emitProgress: vi.fn() },
    config: {
      apiBaseUrl: 'https://your-api-gateway.example.com',
      authToken: 'test-jwt-token',
      timeout: 30_000,
    },
    ...overrides,
  };
}


function createScreenshotPackage(captureId = 'test-screenshot-id'): CapturePackage {
  const filePath = path.join(TEMP_DIR, `${captureId}.png`);
  createTestFile(filePath, 2048);

  return {
    captureFile: filePath,
    htmlFiles: [path.join(TEMP_DIR, `${captureId}.mhtml`)],
    merkleTree: { root: 'merkle-root-hash', leaves: [], nodes: [], depth: 0 },
    forensicLog: [{ type: 'capture_event' as const, data: { timestampUTC: '2026-03-15T10:00:00.000Z', event: 'session_start' as const } }],
    metadata: {
      captureId,
      sessionId: 'session-1',
      userId: 'user-1',
      captureType: 'screenshot',
      url: 'https://example.com',
      pageTitle: 'Example Page',
      timestamps: { startUTC: '2026-03-15T10:00:00.000Z', endUTC: '2026-03-15T10:00:05.000Z' },
      resolution: { width: 1920, height: 1080 },
      fileFormat: 'png',
      fileSizeBytes: 2048,
      sha256: 'abc123',
      htmlFiles: [{ url: 'https://example.com', sha256: 'html-sha256', fileSizeBytes: 1024, capturedAt: '2026-03-15T10:00:00.000Z' }],
      environment: {} as any,
      pisaInitHash: 'pisa-init-hash',
      merkleRoot: 'merkle-root-hash',
      forensicLogHash: 'forensic-log-hash',
    },
    polygonTxHash: '0xabc123',
  };
}

function createVideoPackage(captureId = 'test-video-id'): CapturePackage {
  const filePath = path.join(TEMP_DIR, `${captureId}.webm`);
  createTestFile(filePath, 2048);

  return {
    captureFile: filePath,
    htmlFiles: [path.join(TEMP_DIR, `${captureId}-0.mhtml`), path.join(TEMP_DIR, `${captureId}-1.mhtml`)],
    merkleTree: { root: 'merkle-root-hash', leaves: [], nodes: [], depth: 0 },
    forensicLog: [{ type: 'capture_event' as const, data: { timestampUTC: '2026-03-15T10:00:00.000Z', event: 'recording_started' as const } }],
    metadata: {
      captureId,
      sessionId: 'session-2',
      userId: 'user-1',
      captureType: 'video',
      url: 'https://example.com',
      pageTitle: 'Example Page',
      timestamps: { startUTC: '2026-03-15T10:00:00.000Z', endUTC: '2026-03-15T10:05:00.000Z' },
      resolution: { width: 1920, height: 1080 },
      fileFormat: 'webm',
      fileSizeBytes: 2048,
      sha256: 'video-sha256',
      htmlFiles: [
        { url: 'https://example.com', sha256: 'html-sha256-0', fileSizeBytes: 1024, capturedAt: '2026-03-15T10:00:00.000Z' },
        { url: 'https://other.com', sha256: 'html-sha256-1', fileSizeBytes: 2048, capturedAt: '2026-03-15T10:01:00.000Z' },
      ],
      environment: {} as any,
      pisaInitHash: 'pisa-init-hash',
      merkleRoot: 'merkle-root-hash',
      forensicLogHash: 'forensic-log-hash',
      videoDurationSeconds: 300,
    },
  };
}

function createArtifactSummary(overrides?: Partial<ArtifactUploadSummary>): ArtifactUploadSummary {
  return {
    uploaded: [
      {
        type: 'mhtml',
        objectKey: 'evidences/test-id/html/0-example.com.mhtml',
        bucket: 'lexato-evidences',
        contentType: 'text/html',
        sizeBytes: 1024,
        sha256: 'mhtml-sha256',
        success: true,
      },
      {
        type: 'forensic_log',
        objectKey: 'evidences/test-id/forensic-log.json',
        bucket: 'lexato-evidences',
        contentType: 'application/json',
        sizeBytes: 512,
        sha256: 'log-sha256',
        success: true,
      },
    ],
    failed: [],
    totalBytesUploaded: 1536,
    ...overrides,
  };
}


function createNavigationHistory(): NavigationEntry[] {
  return [
    { url: 'https://example.com', pageTitle: 'Example', capturedAt: '2026-03-15T10:00:00.000Z', index: 0, thumbnail: 'data:image/png;base64,abc' },
    { url: 'https://other.com', pageTitle: 'Other', capturedAt: '2026-03-15T10:01:00.000Z', index: 1, thumbnail: 'data:image/png;base64,def' },
  ];
}

/** Resposta de presign para screenshot */
function makePresignOkResponse(captureId = 'test-screenshot-id') {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        evidenceId: captureId,
        uploadUrl: 'https://s3.amazonaws.com/presigned-url',
        bucket: 'lexato-evidences',
        key: `evidences/${captureId}/original.png`,
        expiresAt: '2026-03-15T11:00:00.000Z',
      },
    }),
  };
}

/** Resposta de video/start */
function makeVideoStartOkResponse(captureId = 'test-video-id') {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        success: true,
        data: {
          uploadId: 'multipart-upload-id',
          captureId,
          s3Key: `evidences/${captureId}/video.webm`,
        },
      },
    }),
  };
}

/** Resposta de video/chunk */
function makeVideoChunkOkResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        success: true,
        data: {
          presignedUrl: 'https://s3.amazonaws.com/chunk-presigned-url',
          checksumSha256: 'chunk-checksum',
        },
      },
    }),
  };
}

/** Resposta de PUT ao S3 */
function makePutOkResponse() {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => name === 'ETag' ? '"etag-value"' : null },
  };
}

/** Resposta de upload/complete */
function makeCompleteOkResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({ success: true, data: { acknowledged: true } }),
  };
}

/** Resposta de video/complete */
function makeVideoCompleteOkResponse(captureId = 'test-video-id') {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      data: {
        success: true,
        data: {
          success: true,
          url: `https://s3.amazonaws.com/evidences/${captureId}/video.webm`,
          key: `evidences/${captureId}/video.webm`,
          evidenceId: captureId,
          status: 'pending',
          confirmationDeadline: '2026-03-16T10:00:00.000Z',
        },
      },
    }),
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('UploadManager.uploadComplete()', () => {
  let deps: UploadManagerDeps;
  let manager: UploadManager;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    ensureDir(TEMP_DIR);
    cleanDir(TEMP_DIR);
    cleanDir(UPLOAD_STATE_DIR);

    deps = createDeps();
    manager = new UploadManager(deps);

    // Reset mock state
    artifactUploaderTracker.reset();

    // Default: ArtifactUploader retorna summary vazio com sucesso
    mockUploadArtifacts.mockResolvedValue(createArtifactSummary());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanDir(TEMP_DIR);
    cleanDir(UPLOAD_STATE_DIR);
  });


  // ─── Cenario 1: Screenshot flow ─────────────────────────────

  describe('Screenshot flow: main file -> artifacts -> upload/complete', () => {
    it('executa presign + PUT do arquivo principal, chama ArtifactUploader, e faz POST /upload/complete', async () => {
      const pkg = createScreenshotPackage();
      const captureId = pkg.metadata.captureId;

      // Mock fetch: presign -> PUT -> upload/complete
      mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
        const urlStr = String(url);
        if (options.method === 'POST' && urlStr.includes('/upload/presign')) {
          return makePresignOkResponse(captureId);
        }
        if (options.method === 'PUT') {
          return makePutOkResponse();
        }
        if (options.method === 'POST' && urlStr.includes('/upload/complete')) {
          return makeCompleteOkResponse();
        }
        return { ok: false, status: 404 };
      });

      const result = await manager.uploadComplete(pkg, undefined, undefined);

      expect(result.success).toBe(true);

      // Verifica que ArtifactUploader foi instanciado
      expect(artifactUploaderTracker.instances.length).toBe(1);

      // Verifica que uploadArtifacts foi chamado
      expect(mockUploadArtifacts).toHaveBeenCalledTimes(1);
      expect(mockUploadArtifacts).toHaveBeenCalledWith(pkg, undefined, undefined);

      // Verifica que upload/complete foi chamado (ultima chamada POST)
      const completeCalls = mockFetch.mock.calls.filter(
        ([u, opts]: [string, RequestInit]) => opts.method === 'POST' && String(u).includes('/upload/complete'),
      );
      expect(completeCalls.length).toBe(1);

      // Verifica body do complete contem campos estendidos
      const completeBody = JSON.parse(completeCalls[0][1].body as string);
      expect(completeBody.captureId).toBe(captureId);
      expect(completeBody.merkleTree).toBeDefined();
      expect(completeBody.forensicLogHash).toBeDefined();
      expect(completeBody.pisaInitHash).toBe('pisa-init-hash');
      expect(completeBody.captureType).toBe('SCREENSHOT');
    });
  });

  // ─── Cenario 2: Video flow ──────────────────────────────────

  describe('Video flow: main file -> artifacts -> video/complete', () => {
    it('executa video/start + chunks + ArtifactUploader + POST /video/complete', async () => {
      const pkg = createVideoPackage();
      const captureId = pkg.metadata.captureId;
      const navHistory = createNavigationHistory();

      // Mock fetch: video/start -> video/chunk -> PUT -> video/complete
      mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
        const urlStr = String(url);
        if (options.method === 'POST' && urlStr.includes('/video/start')) {
          return makeVideoStartOkResponse(captureId);
        }
        if (options.method === 'POST' && urlStr.includes('/video/chunk')) {
          return makeVideoChunkOkResponse();
        }
        if (options.method === 'PUT') {
          return makePutOkResponse();
        }
        if (options.method === 'POST' && urlStr.includes('/video/complete')) {
          return makeVideoCompleteOkResponse(captureId);
        }
        return { ok: false, status: 404 };
      });

      const result = await manager.uploadComplete(pkg, navHistory, undefined);

      expect(result.success).toBe(true);

      // Verifica que ArtifactUploader foi instanciado e chamado
      expect(artifactUploaderTracker.instances.length).toBe(1);
      expect(mockUploadArtifacts).toHaveBeenCalledTimes(1);
      expect(mockUploadArtifacts).toHaveBeenCalledWith(pkg, navHistory, undefined);

      // Verifica que video/complete foi chamado
      const completeCalls = mockFetch.mock.calls.filter(
        ([u, opts]: [string, RequestInit]) => opts.method === 'POST' && String(u).includes('/video/complete'),
      );
      expect(completeCalls.length).toBe(1);

      // Verifica body do video/complete contem campos estendidos
      const completeBody = JSON.parse(completeCalls[0][1].body as string);
      expect(completeBody.captureId).toBe(captureId);
      expect(completeBody.uploadId).toBe('multipart-upload-id');
      expect(completeBody.merkleTree).toBeDefined();
      expect(completeBody.forensicLogHash).toBeDefined();
      expect(completeBody.pisaInitHash).toBe('pisa-init-hash');
    });
  });


  // ─── Cenario 3: Main file upload fails ──────────────────────

  describe('Main file upload fails -> no artifact upload attempted', () => {
    it('retorna erro e não chama ArtifactUploader quando presign do screenshot falha', async () => {
      const pkg = createScreenshotPackage();

      // Presign retorna erro
      mockFetch.mockImplementation(async (_url: string, _options: RequestInit) => {
        return { ok: false, status: 500 };
      });

      const result = await manager.uploadComplete(pkg, undefined, undefined);

      expect(result.success).toBe(false);
      expect(result.error).toContain('presign');

      // ArtifactUploader NAO deve ter sido instanciado
      expect(artifactUploaderTracker.instances.length).toBe(0);
      expect(mockUploadArtifacts).not.toHaveBeenCalled();
    });

    it('retorna erro e não chama ArtifactUploader quando video/start falha', async () => {
      const pkg = createVideoPackage();

      mockFetch.mockImplementation(async (_url: string, _options: RequestInit) => {
        return { ok: false, status: 503 };
      });

      const result = await manager.uploadComplete(pkg, createNavigationHistory(), undefined);

      expect(result.success).toBe(false);
      expect(result.error).toContain('video/start');

      expect(artifactUploaderTracker.instances.length).toBe(0);
      expect(mockUploadArtifacts).not.toHaveBeenCalled();
    });
  });

  // ─── Cenario 4: Failed artifacts no complete body ───────────

  describe('ArtifactUploader retorna summary com failed artifacts', () => {
    it('inclui failedArtifacts no body do upload/complete quando ha artefatos falhos', async () => {
      const pkg = createScreenshotPackage();
      const captureId = pkg.metadata.captureId;

      const summaryWithFailures = createArtifactSummary({
        failed: [
          {
            type: 'mhtml',
            intendedKey: 'html/0-example.com.mhtml',
            reason: 'Falha no presign apos 3 tentativas: HTTP 500',
            expectedSha256: 'expected-sha256',
          },
        ],
      });
      mockUploadArtifacts.mockResolvedValue(summaryWithFailures);

      mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
        const urlStr = String(url);
        if (options.method === 'POST' && urlStr.includes('/upload/presign')) {
          return makePresignOkResponse(captureId);
        }
        if (options.method === 'PUT') {
          return makePutOkResponse();
        }
        if (options.method === 'POST' && urlStr.includes('/upload/complete')) {
          return makeCompleteOkResponse();
        }
        return { ok: false, status: 404 };
      });

      const result = await manager.uploadComplete(pkg, undefined, undefined);

      expect(result.success).toBe(true);

      // Verifica que failedArtifacts esta no body do complete
      const completeCalls = mockFetch.mock.calls.filter(
        ([u, opts]: [string, RequestInit]) => opts.method === 'POST' && String(u).includes('/upload/complete'),
      );
      expect(completeCalls.length).toBe(1);

      const completeBody = JSON.parse(completeCalls[0][1].body as string);
      expect(completeBody.failedArtifacts).toBeDefined();
      expect(completeBody.failedArtifacts).toHaveLength(1);
      expect(completeBody.failedArtifacts[0].type).toBe('mhtml');
      expect(completeBody.failedArtifacts[0].reason).toContain('HTTP 500');
    });
  });


  // ─── Cenario 5: Resume flow ─────────────────────────────────

  describe('Resume flow: mainFileUploaded === true -> pula para fase 2', () => {
    it('pula upload do arquivo principal quando estado persistido indica mainFileUploaded', async () => {
      const pkg = createScreenshotPackage('test-resume-id');
      const captureId = pkg.metadata.captureId;

      // Persiste estado com mainFileUploaded = true
      ensureDir(UPLOAD_STATE_DIR);
      const state = {
        captureId,
        uploadId: '',
        totalParts: 1,
        partSize: 2048,
        completedParts: [{ partNumber: 1, etag: '"etag"' }],
        pendingParts: [],
        failedParts: [],
        filePath: pkg.captureFile,
        createdAt: '2026-03-15T10:00:00.000Z',
        expiresAt: '2026-03-16T10:00:00.000Z',
        mainFileUploaded: true,
      };
      fs.writeFileSync(
        path.join(UPLOAD_STATE_DIR, `${captureId}.json`),
        JSON.stringify(state, null, 2),
        { encoding: 'utf-8', mode: 0o600 },
      );

      // Apenas upload/complete deve ser chamado (sem presign/PUT)
      mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
        const urlStr = String(url);
        if (options.method === 'POST' && urlStr.includes('/upload/complete')) {
          return makeCompleteOkResponse();
        }
        return { ok: false, status: 404 };
      });

      const result = await manager.uploadComplete(pkg, undefined, undefined);

      expect(result.success).toBe(true);

      // Verifica que ArtifactUploader FOI chamado (fase 2)
      expect(artifactUploaderTracker.instances.length).toBe(1);
      expect(mockUploadArtifacts).toHaveBeenCalledTimes(1);

      // Verifica que NAO houve chamada de presign (fase 1 pulada)
      const presignCalls = mockFetch.mock.calls.filter(
        ([u, opts]: [string, RequestInit]) => opts.method === 'POST' && String(u).includes('/upload/presign'),
      );
      expect(presignCalls.length).toBe(0);

      // Verifica que upload/complete FOI chamado (fase 3)
      const completeCalls = mockFetch.mock.calls.filter(
        ([u, opts]: [string, RequestInit]) => opts.method === 'POST' && String(u).includes('/upload/complete'),
      );
      expect(completeCalls.length).toBe(1);
    });
  });

  // ─── Cenario 6: Progress aggregation ────────────────────────

  describe('Progress aggregation: totalParts inclui main file + artifacts', () => {
    it('emite progresso agregado via onProgress do ArtifactUploader', async () => {
      const pkg = createScreenshotPackage();
      const captureId = pkg.metadata.captureId;
      const progressEmitter = deps.progressEmitter as { emitProgress: ReturnType<typeof vi.fn> };

      mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
        const urlStr = String(url);
        if (options.method === 'POST' && urlStr.includes('/upload/presign')) {
          return makePresignOkResponse(captureId);
        }
        if (options.method === 'PUT') {
          return makePutOkResponse();
        }
        if (options.method === 'POST' && urlStr.includes('/upload/complete')) {
          return makeCompleteOkResponse();
        }
        return { ok: false, status: 404 };
      });

      // Faz uploadArtifacts chamar onProgress (capturado do constructor) durante execucao
      mockUploadArtifacts.mockImplementation(async () => {
        // Acessa o onProgress passado ao constructor via tracker
        const lastConfig = artifactUploaderTracker.lastConfig;
        if (lastConfig?.onProgress) {
          // Simula progresso: 1 de 3 artefatos completados
          lastConfig.onProgress(1, 3, 1024);
        }
        return createArtifactSummary();
      });

      await manager.uploadComplete(pkg, undefined, undefined);

      // Verifica que emitProgress foi chamado com totalParts incluindo main file + artifacts
      const progressCalls = progressEmitter.emitProgress.mock.calls;
      expect(progressCalls.length).toBeGreaterThan(0);

      // Verifica que a chamada de progresso do onProgress inclui main file (1) + artifacts (3)
      const aggregatedCall = progressCalls.find(
        ([p]: [UploadProgress]) => p.totalParts > 1,
      );
      expect(aggregatedCall).toBeDefined();
      if (aggregatedCall) {
        const progress = aggregatedCall[0] as UploadProgress;
        // totalParts = mainFileParts (1 para screenshot) + total artifacts (3)
        expect(progress.totalParts).toBe(4);
        // completedParts = mainFileParts (1) + completed artifacts (1)
        expect(progress.completedParts).toBe(2);
      }
    });
  });
});
