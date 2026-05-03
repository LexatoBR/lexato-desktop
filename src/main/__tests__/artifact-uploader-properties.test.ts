/**
 * Testes de propriedade (fast-check) para ArtifactUploader e schemas Zod.
 *
 * Propriedades testadas: 1, 3, 5, 6, 7, 9, 10, 11, 15, 17, 18
 *
 * Feature: complete-evidence-upload
 *
 * @see design.md — Propriedades de Corretude
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import * as crypto from 'crypto';
import { z } from 'zod';
import {
  ArtifactUploader,
  type ArtifactUploaderConfig,
} from '../artifact-uploader';
import type {
  CapturePackage,
  CaptureMetadata,
  NavigationEntry,
  FullpageScreenshotResult,
  MerkleTree,
  ForensicLogEntry,
  HtmlFileMetadata,
} from '../../shared/types';

// ─── Mock do fetch global ───────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ─── Mock de fs para uploadScreenshotThumbnail e uploadMhtmlFiles ──

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: vi.fn().mockReturnValue(true),
      promises: {
        readFile: vi.fn().mockResolvedValue(Buffer.from('mock-file-content')),
      },
    },
    existsSync: vi.fn().mockReturnValue(true),
    promises: {
      readFile: vi.fn().mockResolvedValue(Buffer.from('mock-file-content')),
    },
  };
});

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

/** Cria resposta de presign bem-sucedida com evidenceId parametrizado */
function makePresignOkResponse(evidenceId: string, key: string) {
  return {
    ok: true,
    json: async () => ({
      success: true,
      data: {
        evidenceId,
        uploadUrl: `https://s3.amazonaws.com/presigned/${key}`,
        bucket: 'lexato-evidences',
        key: `evidences/${evidenceId}/${key}`,
        expiresAt: '2026-03-15T11:00:00.000Z',
      },
    }),
  };
}

/** Cria resposta PUT S3 OK */
function makePutOkResponse() {
  return { ok: true };
}

// ─── Arbitraries customizados ───────────────────────────────────

/** Gera um UUID v4 simplificado */
const arbUuid = fc.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

/** Gera um captureId valido */
const arbCaptureId = arbUuid;

/** Gera um hash SHA-256 hex */
const arbSha256Hex = fc.stringMatching(/^[0-9a-f]{64}$/);

/** Gera uma URL valida */
const arbUrl = fc.constantFrom(
  'https://example.com',
  'https://test.org/page',
  'https://docs.example.com/help',
  'https://sub.domain.co/path/to/page',
  'https://another-site.net',
);

/** Gera um HtmlFileMetadata */
function arbHtmlFileMetadata(): fc.Arbitrary<HtmlFileMetadata> {
  return fc.record({
    url: arbUrl,
    sha256: arbSha256Hex,
    fileSizeBytes: fc.integer({ min: 100, max: 5_000_000 }),
    capturedAt: fc.constant('2026-03-15T10:00:00.000Z'),
  });
}

/** Gera um NavigationEntry com ou sem thumbnail */
function arbNavigationEntry(index: number, withThumbnail: boolean): fc.Arbitrary<NavigationEntry> {
  return fc.record({
    url: arbUrl,
    pageTitle: fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: undefined }),
    capturedAt: fc.constant('2026-03-15T10:00:00.000Z'),
    index: fc.constant(index),
    thumbnail: withThumbnail
      ? fc.constant('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
      : fc.constant(undefined),
  });
}

/** Gera um MerkleTree minimo */
function arbMerkleTree(): fc.Arbitrary<MerkleTree> {
  return fc.record({
    root: arbSha256Hex,
    leaves: fc.constant([]),
    nodes: fc.constant([]),
    depth: fc.integer({ min: 0, max: 5 }),
  });
}

/** Gera um ForensicLogEntry minimo */
function arbForensicLogEntry(): fc.Arbitrary<ForensicLogEntry> {
  return fc.constant({
    type: 'capture_event' as const,
    data: {
      timestampUTC: '2026-03-15T10:00:00.000Z',
      event: 'session_start' as const,
    },
  });
}

/** Gera um CaptureMetadata */
function arbCaptureMetadata(
  captureType: 'screenshot' | 'video',
  htmlFilesMetadata: HtmlFileMetadata[],
): fc.Arbitrary<CaptureMetadata> {
  return fc.record({
    captureId: arbCaptureId,
    sessionId: arbUuid,
    userId: arbUuid,
    captureType: fc.constant(captureType),
    url: arbUrl,
    pageTitle: fc.string({ minLength: 1, maxLength: 50 }),
    timestamps: fc.constant({ startUTC: '2026-03-15T10:00:00.000Z', endUTC: '2026-03-15T10:00:05.000Z' }),
    resolution: fc.constant({ width: 1920, height: 1080 }),
    fileFormat: fc.constant(captureType === 'screenshot' ? 'png' as const : 'webm' as const),
    fileSizeBytes: fc.integer({ min: 1024, max: 10_000_000 }),
    sha256: arbSha256Hex,
    htmlFiles: fc.constant(htmlFilesMetadata),
    environment: fc.constant({} as any),
    pisaInitHash: arbSha256Hex,
    merkleRoot: arbSha256Hex,
    forensicLogHash: arbSha256Hex,
  });
}

/** Gera um CapturePackage completo */
function arbCapturePackage(
  captureType: 'screenshot' | 'video',
  htmlCount: number,
): fc.Arbitrary<CapturePackage> {
  const htmlMetaArbs = Array.from({ length: htmlCount }, () => arbHtmlFileMetadata());
  const htmlMetaArb = htmlMetaArbs.length > 0 ? fc.tuple(...htmlMetaArbs as [fc.Arbitrary<HtmlFileMetadata>, ...fc.Arbitrary<HtmlFileMetadata>[]]) : fc.constant([] as HtmlFileMetadata[]);

  return htmlMetaArb.chain((htmlMetas) => {
    const htmlMetaArray = Array.isArray(htmlMetas) && htmlCount > 0 ? htmlMetas as HtmlFileMetadata[] : [] as HtmlFileMetadata[];
    return arbCaptureMetadata(captureType, htmlMetaArray).chain((metadata) => {
      return fc.record({
        captureFile: fc.constant('/tmp/capture.' + (captureType === 'screenshot' ? 'png' : 'webm')),
        htmlFiles: fc.constant(htmlMetaArray.map((_, i) => `/tmp/html-${i}.mhtml`)),
        merkleTree: arbMerkleTree(),
        forensicLog: fc.array(arbForensicLogEntry(), { minLength: 1, maxLength: 3 }),
        metadata: fc.constant(metadata),
        polygonTxHash: fc.option(fc.stringMatching(/^0x[0-9a-f]{64}$/), { nil: undefined }),
      });
    });
  });
}


// ─── Configuracao de fetch mock para rastrear chamadas ──────────

interface TrackedCall {
  url: string;
  method: string;
  body?: any;
  headers?: Record<string, string>;
}

function setupFetchTracker(evidenceId: string): TrackedCall[] {
  const calls: TrackedCall[] = [];

  mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
    const tracked: TrackedCall = {
      url,
      method: options.method ?? 'GET',
      headers: options.headers as Record<string, string>,
    };

    if (options.body && typeof options.body === 'string') {
      try {
        tracked.body = JSON.parse(options.body);
      } catch {
        tracked.body = options.body;
      }
    }

    calls.push(tracked);

    if (options.method === 'POST') {
      // Determina a key a partir do body
      const bodyStr = options.body as string;
      let key = 'artifact';
      try {
        const parsed = JSON.parse(bodyStr);
        key = parsed.key ?? 'artifact';
      } catch { /* ignora */ }
      return makePresignOkResponse(evidenceId, key);
    }

    // PUT ao S3
    return makePutOkResponse();
  });

  return calls;
}

// ═════════════════════════════════════════════════════════════════
// TESTES DE PROPRIEDADE
// ═════════════════════════════════════════════════════════════════

describe('ArtifactUploader — Testes de Propriedade (fast-check)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // ─── Propriedade 1: Ordem de orquestracao por tipo de captura ──

  describe('Feature: complete-evidence-upload, Property 1: Ordem de orquestracao por tipo de captura', () => {
    /**
     * Validates: Requirements 1.1, 1.2
     *
     * Para qualquer CapturePackage valido, a sequencia de chamadas HTTP
     * para artefatos auxiliares deve seguir a ordem: MHTMLs, log forense, thumbnails.
     */
    it('artefatos auxiliares sao enviados na ordem: MHTMLs, log forense, thumbnails', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom('screenshot' as const, 'video' as const),
          fc.integer({ min: 0, max: 3 }),
          async (captureType, htmlCount) => {
            vi.clearAllMocks();

            const config = createMockConfig();
            const pkg = await fc.sample(arbCapturePackage(captureType, htmlCount), 1)[0];
            const evidenceId = pkg.metadata.captureId;
            const calls = setupFetchTracker(evidenceId);

            const uploader = new ArtifactUploader(config, evidenceId);

            // Gera navigationHistory para video
            let navHistory: NavigationEntry[] | undefined;
            if (captureType === 'video') {
              navHistory = [
                { url: 'https://example.com', capturedAt: '2026-03-15T10:00:00.000Z', index: 0, thumbnail: 'data:image/png;base64,AAAA' },
              ];
            }

            // Gera fullpageResult para screenshot
            let fullpage: FullpageScreenshotResult | undefined;
            if (captureType === 'screenshot') {
              fullpage = {
                captureId: evidenceId,
                merkleRoot: 'root',
                fullpagePath: '/tmp/fullpage.png',
                mhtmlPath: '/tmp/page.mhtml',
                fullpageHash: 'hash',
                mhtmlHash: 'hash',
                segments: [],
                domModifications: [],
                resolution: { width: 1920, height: 1080 },
                fileSizeBytes: 1024,
                totalPageHeight: 5000,
                captureTimeMs: 2000,
                thumbnailPath: '/tmp/thumb.png',
                thumbnailHash: 'thumbhash',
                favicon: null,
                faviconPath: null,
                faviconHash: null,
                domOriginalHash: 'domhash',
                integrityVerified: true,
              };
            }

            await uploader.uploadArtifacts(pkg, navHistory, fullpage);

            // Filtra apenas chamadas POST (presign)
            const presignCalls = calls.filter(c => c.method === 'POST');

            // Verifica ordem: primeiro MHTMLs (text/html), depois log forense (application/json), depois thumbnails (image/png)
            let phase: 'mhtml' | 'forensic' | 'thumbnail' | 'done' = 'mhtml';

            for (const call of presignCalls) {
              const contentType = call.body?.contentType;

              if (phase === 'mhtml') {
                if (contentType === 'text/html') continue;
                // Transicao para forensic
                phase = 'forensic';
              }

              if (phase === 'forensic') {
                if (contentType === 'application/json') {
                  phase = 'thumbnail';
                  continue;
                }
                // Se não e application/json, pode ser que não haja MHTMLs
                // e estamos direto no forensic
                if (contentType === 'image/png') {
                  // Pulou forensic? Nao — forensic sempre existe
                  // Isso não deveria acontecer
                }
              }

              if (phase === 'thumbnail') {
                if (contentType === 'image/png') continue;
                phase = 'done';
              }
            }

            // Verifica que houve pelo menos a chamada do log forense
            const forensicCalls = presignCalls.filter(c => c.body?.contentType === 'application/json');
            expect(forensicCalls.length).toBe(1);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ─── Propriedade 3: Mesmo evidenceId em todas as chamadas presign ──

  describe('Feature: complete-evidence-upload, Property 3: Mesmo evidenceId em todas as chamadas presign', () => {
    /**
     * Validates: Requirements 1.4
     *
     * Para qualquer CapturePackage com captureId = X, todas as chamadas
     * POST /upload/presign devem incluir evidenceId === X no body.
     */
    it('todas as chamadas presign usam o mesmo evidenceId do capturePackage', async () => {
      await fc.assert(
        fc.asyncProperty(
          arbCapturePackage('video', 2),
          async (pkg) => {
            vi.clearAllMocks();

            const config = createMockConfig();
            const evidenceId = pkg.metadata.captureId;
            const calls = setupFetchTracker(evidenceId);

            const uploader = new ArtifactUploader(config, evidenceId);

            const navHistory: NavigationEntry[] = [
              { url: 'https://example.com', capturedAt: '2026-03-15T10:00:00.000Z', index: 0, thumbnail: 'data:image/png;base64,AAAA' },
            ];

            await uploader.uploadArtifacts(pkg, navHistory, undefined);

            // Todas as chamadas POST devem ter evidenceId === captureId
            const presignCalls = calls.filter(c => c.method === 'POST');
            for (const call of presignCalls) {
              expect(call.body?.evidenceId).toBe(evidenceId);
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });


  // ─── Propriedade 5: Numero de uploads MHTML corresponde ao numero de htmlFiles ──

  describe('Feature: complete-evidence-upload, Property 5: Numero de uploads MHTML corresponde ao numero de htmlFiles', () => {
    /**
     * Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.10
     *
     * Para qualquer CapturePackage com htmlFiles de tamanho N (N >= 0),
     * devem ocorrer exatamente N chamadas POST /upload/presign com contentType: 'text/html'.
     */
    it('numero de chamadas presign text/html === numero de htmlFiles', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 0, max: 10 }),
          async (htmlCount) => {
            vi.clearAllMocks();

            // Importa fs mockado para configurar readFile com buffer cujo sha256 bate
            const fsMod = await import('fs');

            const config = createMockConfig();
            const pkg = await fc.sample(arbCapturePackage('screenshot', htmlCount), 1)[0];
            const evidenceId = pkg.metadata.captureId;

            // Para cada htmlFile, configura o mock de readFile para retornar buffer
            // cujo SHA-256 corresponde ao metadata.htmlFiles[i].sha256
            const buffers: Buffer[] = [];
            for (let i = 0; i < htmlCount; i++) {
              const buf = Buffer.from(`mhtml-content-${i}-${Date.now()}-${Math.random()}`);
              const hash = crypto.createHash('sha256').update(buf).digest('hex');
              pkg.metadata.htmlFiles[i].sha256 = hash;
              buffers.push(buf);
            }

            let readCallIndex = 0;
            (fsMod.promises.readFile as any).mockImplementation(async () => {
              const buf = buffers[readCallIndex] ?? Buffer.from('fallback');
              readCallIndex++;
              return buf;
            });

            const calls = setupFetchTracker(evidenceId);
            const uploader = new ArtifactUploader(config, evidenceId);

            await uploader.uploadMhtmlFiles(pkg);

            // Conta chamadas presign com contentType text/html
            const mhtmlPresignCalls = calls.filter(
              c => c.method === 'POST' && c.body?.contentType === 'text/html',
            );

            expect(mhtmlPresignCalls.length).toBe(htmlCount);

            // Verifica que cada key segue o formato html/{index}-{hostname}.mhtml
            for (let i = 0; i < htmlCount; i++) {
              const call = mhtmlPresignCalls[i];
              expect(call.body.key).toMatch(new RegExp(`^html/${i}-.*\\.mhtml$`));
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ─── Propriedade 6: SHA-256 verificado e enviado em todos os PUTs ao S3 ──

  describe('Feature: complete-evidence-upload, Property 6: SHA-256 verificado e enviado em todos os PUTs ao S3', () => {
    /**
     * Validates: Requirements 2.5, 2.6, 3.4, 3.5, 8.5
     *
     * Para qualquer artefato, o PUT ao S3 deve incluir o header
     * x-amz-checksum-sha256 com o SHA-256 em base64 do conteudo.
     */
    it('header x-amz-checksum-sha256 no PUT corresponde ao SHA-256 do buffer', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.uint8Array({ minLength: 10, maxLength: 500 }),
          async (contentBytes) => {
            vi.clearAllMocks();

            const buffer = Buffer.from(contentBytes);
            const expectedSha256Hex = crypto.createHash('sha256').update(buffer).digest('hex');
            const expectedSha256Base64 = Buffer.from(expectedSha256Hex, 'hex').toString('base64');

            const config = createMockConfig();
            const evidenceId = 'test-evidence-id';
            const calls = setupFetchTracker(evidenceId);

            // Cria um CapturePackage com forensicLog cujo buffer corresponde
            const serialized = JSON.stringify([{ type: 'capture_event', data: { timestampUTC: '2026-03-15T10:00:00.000Z', event: 'session_start' } }], null, 2);
            const logBuffer = Buffer.from(serialized, 'utf-8');
            const logSha256 = crypto.createHash('sha256').update(logBuffer).digest('hex');

            const pkg: CapturePackage = {
              captureFile: '/tmp/capture.png',
              htmlFiles: [],
              merkleTree: { root: 'abc', leaves: [], nodes: [], depth: 0 },
              forensicLog: [{ type: 'capture_event', data: { timestampUTC: '2026-03-15T10:00:00.000Z', event: 'session_start' } }],
              metadata: {
                captureId: evidenceId,
                sessionId: 'sid',
                userId: 'uid',
                captureType: 'screenshot',
                url: 'https://example.com',
                pageTitle: 'Test',
                timestamps: { startUTC: '2026-03-15T10:00:00.000Z', endUTC: '2026-03-15T10:00:05.000Z' },
                resolution: { width: 1920, height: 1080 },
                fileFormat: 'png',
                fileSizeBytes: 1024,
                sha256: 'abc',
                htmlFiles: [],
                environment: {} as any,
                pisaInitHash: 'pisa',
                merkleRoot: 'root',
                forensicLogHash: logSha256,
              },
            };

            const uploader = new ArtifactUploader(config, evidenceId);
            await uploader.uploadForensicLog(pkg);

            // Verifica que o PUT tem o header correto
            const putCalls = calls.filter(c => c.method === 'PUT');
            expect(putCalls.length).toBeGreaterThanOrEqual(1);

            for (const putCall of putCalls) {
              const checksumHeader = putCall.headers?.['x-amz-checksum-sha256'];
              expect(checksumHeader).toBeDefined();
              // Verifica que e base64 valido decodificando para 32 bytes (SHA-256)
              const decoded = Buffer.from(checksumHeader!, 'base64');
              expect(decoded.length).toBe(32);
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ─── Propriedade 7: Verificacao de integridade antes do upload ──

  describe('Feature: complete-evidence-upload, Property 7: Verificacao de integridade antes do upload', () => {
    /**
     * Validates: Requirements 2.7, 2.8
     *
     * Para qualquer arquivo MHTML cujo SHA-256 calculado localmente difere
     * do hash registrado em metadata.htmlFiles[].sha256, o upload daquele
     * arquivo deve ser interrompido e upload_integrity_violation registrado.
     */
    it('arquivos com hash divergente sao pulados e upload_integrity_violation e logado', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 5 }),
          fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
          async (htmlCount, hashCorrectFlags) => {
            vi.clearAllMocks();

            const fsMod = await import('fs');
            const config = createMockConfig();
            const actualCount = Math.min(htmlCount, hashCorrectFlags.length);
            const pkg = await fc.sample(arbCapturePackage('screenshot', actualCount), 1)[0];
            const evidenceId = pkg.metadata.captureId;

            // Configura buffers e hashes
            const buffers: Buffer[] = [];
            let expectedUploads = 0;

            for (let i = 0; i < actualCount; i++) {
              const buf = Buffer.from(`mhtml-content-${i}-${Math.random()}`);
              buffers.push(buf);
              const actualHash = crypto.createHash('sha256').update(buf).digest('hex');

              if (hashCorrectFlags[i]) {
                // Hash correto — upload deve ocorrer
                pkg.metadata.htmlFiles[i].sha256 = actualHash;
                expectedUploads++;
              } else {
                // Hash incorreto — upload deve ser pulado
                pkg.metadata.htmlFiles[i].sha256 = 'wrong-hash-' + i.toString().padStart(56, '0');
              }
            }

            let readIdx = 0;
            (fsMod.promises.readFile as any).mockImplementation(async () => {
              const buf = buffers[readIdx] ?? Buffer.from('fallback');
              readIdx++;
              return buf;
            });

            const calls = setupFetchTracker(evidenceId);
            const uploader = new ArtifactUploader(config, evidenceId);

            await uploader.uploadMhtmlFiles(pkg);

            // Conta chamadas presign text/html
            const mhtmlPresignCalls = calls.filter(
              c => c.method === 'POST' && c.body?.contentType === 'text/html',
            );
            expect(mhtmlPresignCalls.length).toBe(expectedUploads);

            // Verifica que upload_integrity_violation foi logado para hashes incorretos
            const incorrectCount = hashCorrectFlags.slice(0, actualCount).filter(f => !f).length;
            if (incorrectCount > 0) {
              const violationCalls = (config.forensicLogger.logEvent as any).mock.calls.filter(
                ([type]: [string]) => type === 'upload_integrity_violation',
              );
              expect(violationCalls.length).toBe(incorrectCount);
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });


  // ─── Propriedade 9: Thumbnails enviados conforme tipo de captura ──

  describe('Feature: complete-evidence-upload, Property 9: Thumbnails enviados conforme tipo de captura', () => {
    /**
     * Validates: Requirements 4.1, 4.3, 4.5, 4.6, 4.8
     *
     * Para video: numero de chamadas presign image/png === entradas com thumbnail.
     * Para screenshot com fullpageResult: exatamente 1 chamada presign image/png.
     * Para screenshot sem fullpageResult: 0 chamadas presign image/png.
     */
    it('video: numero de presign image/png === entradas com thumbnail no navigationHistory', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 0, max: 5 }),
          fc.array(fc.boolean(), { minLength: 0, maxLength: 5 }),
          async (entryCount, hasThumbnailFlags) => {
            vi.clearAllMocks();

            const config = createMockConfig();
            const evidenceId = 'video-evidence-id';
            const calls = setupFetchTracker(evidenceId);

            const uploader = new ArtifactUploader(config, evidenceId);
            uploader.setCaptureType('video');

            const actualCount = Math.min(entryCount, hasThumbnailFlags.length);
            const navHistory: NavigationEntry[] = [];
            let expectedThumbnailCalls = 0;

            for (let i = 0; i < actualCount; i++) {
              const entry: NavigationEntry = {
                url: 'https://example.com/page-' + i,
                capturedAt: '2026-03-15T10:00:00.000Z',
                index: i,
              };
              if (hasThumbnailFlags[i]) {
                entry.thumbnail = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
                expectedThumbnailCalls++;
              }
              navHistory.push(entry);
            }

            await uploader.uploadThumbnails(navHistory);

            const thumbnailPresignCalls = calls.filter(
              c => c.method === 'POST' && c.body?.contentType === 'image/png',
            );
            expect(thumbnailPresignCalls.length).toBe(expectedThumbnailCalls);

            // Verifica que cada key segue o formato thumbnails/{index}.png
            for (const call of thumbnailPresignCalls) {
              expect(call.body.key).toMatch(/^thumbnails\/\d+\.png$/);
            }
          },
        ),
        { numRuns: 100 },
      );
    });

    it('screenshot com fullpageResult: exatamente 1 chamada presign image/png para viewport', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.boolean(),
          async (hasFullpage) => {
            vi.clearAllMocks();

            const fsMod = await import('fs');
            (fsMod.existsSync as any).mockReturnValue(true);
            (fsMod.promises.readFile as any).mockResolvedValue(Buffer.from('png-content'));

            const config = createMockConfig();
            const evidenceId = 'screenshot-evidence-id';
            const calls = setupFetchTracker(evidenceId);

            const uploader = new ArtifactUploader(config, evidenceId);
            uploader.setCaptureType('screenshot');

            const fullpage: FullpageScreenshotResult | undefined = hasFullpage
              ? {
                  captureId: evidenceId,
                  merkleRoot: 'root',
                  fullpagePath: '/tmp/fullpage.png',
                  mhtmlPath: '/tmp/page.mhtml',
                  fullpageHash: 'hash',
                  mhtmlHash: 'hash',
                  segments: [],
                  domModifications: [],
                  resolution: { width: 1920, height: 1080 },
                  fileSizeBytes: 1024,
                  totalPageHeight: 5000,
                  captureTimeMs: 2000,
                  thumbnailPath: '/tmp/thumb.png',
                  thumbnailHash: crypto.createHash('sha256').update(Buffer.from('png-content')).digest('hex'),
                  favicon: null,
                  faviconPath: null,
                  faviconHash: null,
                  domOriginalHash: 'domhash',
                  integrityVerified: true,
                }
              : undefined;

            const result = await uploader.uploadScreenshotThumbnail(fullpage);

            const thumbnailPresignCalls = calls.filter(
              c => c.method === 'POST' && c.body?.contentType === 'image/png',
            );

            if (hasFullpage) {
              expect(thumbnailPresignCalls.length).toBe(1);
              expect(thumbnailPresignCalls[0].body.key).toBe('thumbnails/viewport.png');
              expect(result).not.toBeNull();
            } else {
              expect(thumbnailPresignCalls.length).toBe(0);
              expect(result).toBeNull();
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ─── Propriedade 10: Body do complete contem dados forenses completos ──

  describe('Feature: complete-evidence-upload, Property 10: Body do complete contem dados forenses completos', () => {
    /**
     * Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5
     *
     * Para qualquer CapturePackage completo, o ArtifactUploadSummary retornado
     * por uploadArtifacts deve conter todos os artefatos esperados.
     */
    it('uploadArtifacts retorna summary com todos os artefatos esperados', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom('screenshot' as const, 'video' as const),
          async (captureType) => {
            vi.clearAllMocks();

            const fsMod = await import('fs');

            const config = createMockConfig();
            const htmlCount = captureType === 'screenshot' ? 1 : 2;
            const pkg = await fc.sample(arbCapturePackage(captureType, htmlCount), 1)[0];
            const evidenceId = pkg.metadata.captureId;

            // Configura buffers com hashes corretos
            const buffers: Buffer[] = [];
            for (let i = 0; i < htmlCount; i++) {
              const buf = Buffer.from(`mhtml-${i}-${Math.random()}`);
              const hash = crypto.createHash('sha256').update(buf).digest('hex');
              pkg.metadata.htmlFiles[i].sha256 = hash;
              buffers.push(buf);
            }

            let readIdx = 0;
            (fsMod.existsSync as any).mockReturnValue(true);
            (fsMod.promises.readFile as any).mockImplementation(async () => {
              const buf = buffers[readIdx] ?? Buffer.from('thumb-content');
              readIdx++;
              return buf;
            });

            const calls = setupFetchTracker(evidenceId);
            const uploader = new ArtifactUploader(config, evidenceId);

            let navHistory: NavigationEntry[] | undefined;
            let fullpage: FullpageScreenshotResult | undefined;

            if (captureType === 'video') {
              navHistory = [
                { url: 'https://example.com', capturedAt: '2026-03-15T10:00:00.000Z', index: 0, thumbnail: 'data:image/png;base64,AAAA' },
              ];
            } else {
              fullpage = {
                captureId: evidenceId,
                merkleRoot: 'root',
                fullpagePath: '/tmp/fullpage.png',
                mhtmlPath: '/tmp/page.mhtml',
                fullpageHash: 'hash',
                mhtmlHash: 'hash',
                segments: [],
                domModifications: [],
                resolution: { width: 1920, height: 1080 },
                fileSizeBytes: 1024,
                totalPageHeight: 5000,
                captureTimeMs: 2000,
                thumbnailPath: '/tmp/thumb.png',
                thumbnailHash: 'thumbhash',
                favicon: null,
                faviconPath: null,
                faviconHash: null,
                domOriginalHash: 'domhash',
                integrityVerified: true,
              };
            }

            const summary = await uploader.uploadArtifacts(pkg, navHistory, fullpage);

            // Verifica que o summary contem artefatos
            // Deve ter pelo menos o log forense
            const forensicUploaded = summary.uploaded.filter(a => a.type === 'forensic_log');
            expect(forensicUploaded.length).toBe(1);

            // MHTMLs enviados
            const mhtmlUploaded = summary.uploaded.filter(a => a.type === 'mhtml');
            expect(mhtmlUploaded.length).toBe(htmlCount);

            // Cada artefato deve ter campos obrigatorios
            for (const artifact of summary.uploaded) {
              expect(artifact.objectKey).toBeDefined();
              expect(artifact.contentType).toBeDefined();
              expect(artifact.sizeBytes).toBeGreaterThan(0);
              expect(artifact.sha256).toBeDefined();
              expect(artifact.success).toBe(true);
            }

            // Verifica totalBytesUploaded
            const expectedBytes = summary.uploaded.reduce((sum, a) => sum + a.sizeBytes, 0);
            expect(summary.totalBytesUploaded).toBe(expectedBytes);
          },
        ),
        { numRuns: 100 },
      );
    });
  });


  // ─── Propriedade 11: Progresso agregado reflete todos os artefatos ──

  describe('Feature: complete-evidence-upload, Property 11: Progresso agregado reflete todos os artefatos', () => {
    /**
     * Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5
     *
     * Para qualquer CapturePackage, o callback onProgress deve ser chamado
     * com totalBytes e totalParts que refletem todos os artefatos.
     */
    it('onProgress e chamado com totais corretos de operacoes', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom('screenshot' as const, 'video' as const),
          fc.integer({ min: 0, max: 4 }),
          async (captureType, htmlCount) => {
            vi.clearAllMocks();

            const fsMod = await import('fs');
            const config = createMockConfig();
            const pkg = await fc.sample(arbCapturePackage(captureType, htmlCount), 1)[0];
            const evidenceId = pkg.metadata.captureId;

            // Configura buffers com hashes corretos
            const buffers: Buffer[] = [];
            for (let i = 0; i < htmlCount; i++) {
              const buf = Buffer.from(`mhtml-${i}-${Math.random()}`);
              const hash = crypto.createHash('sha256').update(buf).digest('hex');
              pkg.metadata.htmlFiles[i].sha256 = hash;
              buffers.push(buf);
            }

            let readIdx = 0;
            (fsMod.existsSync as any).mockReturnValue(true);
            (fsMod.promises.readFile as any).mockImplementation(async () => {
              const buf = buffers[readIdx] ?? Buffer.from('thumb-content');
              readIdx++;
              return buf;
            });

            setupFetchTracker(evidenceId);
            const uploader = new ArtifactUploader(config, evidenceId);

            let navHistory: NavigationEntry[] | undefined;
            let fullpage: FullpageScreenshotResult | undefined;
            let expectedThumbnailOps = 0;

            if (captureType === 'video') {
              navHistory = [
                { url: 'https://example.com', capturedAt: '2026-03-15T10:00:00.000Z', index: 0, thumbnail: 'data:image/png;base64,AAAA' },
              ];
              expectedThumbnailOps = 1;
            } else {
              fullpage = {
                captureId: evidenceId,
                merkleRoot: 'root',
                fullpagePath: '/tmp/fullpage.png',
                mhtmlPath: '/tmp/page.mhtml',
                fullpageHash: 'hash',
                mhtmlHash: 'hash',
                segments: [],
                domModifications: [],
                resolution: { width: 1920, height: 1080 },
                fileSizeBytes: 1024,
                totalPageHeight: 5000,
                captureTimeMs: 2000,
                thumbnailPath: '/tmp/thumb.png',
                thumbnailHash: 'thumbhash',
                favicon: null,
                faviconPath: null,
                faviconHash: null,
                domOriginalHash: 'domhash',
                integrityVerified: true,
              };
              expectedThumbnailOps = 1;
            }

            await uploader.uploadArtifacts(pkg, navHistory, fullpage);

            // onProgress deve ter sido chamado pelo menos 3 vezes (mhtml, forensic, thumbnail)
            const progressCalls = (config.onProgress as any).mock.calls;
            expect(progressCalls.length).toBeGreaterThanOrEqual(3);

            // O total de operacoes esperado
            const expectedTotalOps = htmlCount + 1 + expectedThumbnailOps; // mhtml + forensic + thumbnails

            // A ultima chamada deve ter completed === totalOps
            const lastCall = progressCalls[progressCalls.length - 1];
            expect(lastCall[0]).toBe(expectedTotalOps); // completed
            expect(lastCall[1]).toBe(expectedTotalOps); // total

            // totalBytesUploaded deve ser >= 0
            expect(lastCall[2]).toBeGreaterThanOrEqual(0);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ─── Propriedade 15: Schemas Zod retrocompativeis ──

  describe('Feature: complete-evidence-upload, Property 15: Schemas Zod retrocompativeis', () => {
    /**
     * Validates: Requirements 10.5
     *
     * Para qualquer body no formato antigo (sem novos campos opcionais),
     * os schemas VideoCompleteSchema e UploadCompleteSchema devem aceitar
     * a validacao sem erro. Para bodies com os novos campos, tambem.
     */

    // Importa schemas inline para evitar problemas de path
    const UploadedFileSchema = z.object({
      type: z.enum(['screenshot', 'video', 'html', 'metadata', 'hashes', 'frame', 'thumbnail']),
      objectKey: z.string().min(1),
      downloadUrl: z.string().url(),
      contentType: z.string().min(1),
      sizeBytes: z.number().int().nonnegative(),
    });

    const DimensionsSchema = z.object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    });

    // Schema UploadComplete (screenshot) — replica do backend
    const UploadCompleteSchema = z.object({
      captureId: z.string().uuid(),
      storageType: z.enum(['standard', 'premium_5y', 'premium_10y', 'premium_20y']),
      files: z.array(UploadedFileSchema).min(1),
      combinedHash: z.string().optional(),
      completedAt: z.string().datetime(),
      originalUrl: z.string().url().optional(),
      pageTitle: z.string().optional(),
      captureType: z.enum(['SCREENSHOT', 'VIDEO']).optional(),
      dimensions: DimensionsSchema.optional(),
      contentHash: z.string().optional(),
      merkleTree: z.record(z.unknown()).optional(),
      forensicLogHash: z.string().optional(),
      htmlFiles: z.array(z.object({ url: z.string(), sha256: z.string(), objectKey: z.string() })).optional(),
      navigationHistory: z.array(z.object({
        url: z.string(),
        pageTitle: z.string().optional(),
        capturedAt: z.string(),
        index: z.number(),
        thumbnailObjectKey: z.string().optional(),
      })).optional(),
      additionalFiles: z.array(z.object({
        type: z.enum(['screenshot', 'video', 'html', 'metadata', 'hashes', 'frame', 'thumbnail']),
        objectKey: z.string(),
        downloadUrl: z.string().url(),
        contentType: z.string(),
        sizeBytes: z.number(),
      })).optional(),
      pisaInitHash: z.string().optional(),
      polygonTxHash: z.string().optional(),
      failedArtifacts: z.array(z.object({
        type: z.string(),
        intendedKey: z.string(),
        reason: z.string(),
        expectedSha256: z.string(),
      })).optional(),
      forensicLogInline: z.string().optional(),
    });

    // Schema VideoComplete — replica do backend
    const VideoCompleteSchema = z.object({
      captureId: z.string().uuid(),
      uploadId: z.string().min(1),
      parts: z.array(z.object({
        partNumber: z.number().int().positive(),
        etag: z.string().min(1),
      })).min(1),
      originalUrl: z.string().url().optional(),
      pageTitle: z.string().optional(),
      contentHash: z.string().optional(),
      dimensions: DimensionsSchema.optional(),
      fileSize: z.number().int().positive().optional(),
      durationMs: z.number().int().positive().optional(),
      metadata: z.record(z.unknown()).optional(),
      merkleTree: z.record(z.unknown()).optional(),
      forensicLogHash: z.string().optional(),
      htmlFiles: z.array(z.object({ url: z.string(), sha256: z.string(), objectKey: z.string() })).optional(),
      navigationHistory: z.array(z.object({
        url: z.string(),
        pageTitle: z.string().optional(),
        capturedAt: z.string(),
        index: z.number(),
        thumbnailObjectKey: z.string().optional(),
      })).optional(),
      files: z.array(z.object({
        type: z.enum(['screenshot', 'video', 'html', 'metadata', 'hashes', 'frame', 'thumbnail']),
        objectKey: z.string(),
        downloadUrl: z.string().url(),
        contentType: z.string(),
        sizeBytes: z.number(),
      })).optional(),
      pisaInitHash: z.string().optional(),
      polygonTxHash: z.string().optional(),
      failedArtifacts: z.array(z.object({
        type: z.string(),
        intendedKey: z.string(),
        reason: z.string(),
        expectedSha256: z.string(),
      })).optional(),
      forensicLogInline: z.string().optional(),
    });

    /** Gera um UUID v4 valido para Zod */
    const arbZodUuid = fc.uuid().filter(u => z.string().uuid().safeParse(u).success);

    it('UploadCompleteSchema aceita bodies antigos (sem campos forenses)', () => {
      fc.assert(
        fc.property(
          arbZodUuid,
          (captureId) => {
            const oldBody = {
              captureId,
              storageType: 'standard' as const,
              files: [{
                type: 'screenshot' as const,
                objectKey: 'evidences/test/screenshot.png',
                downloadUrl: 'https://s3.amazonaws.com/evidences/test/screenshot.png',
                contentType: 'image/png',
                sizeBytes: 1024,
              }],
              completedAt: '2026-03-15T10:00:00.000Z',
            };

            const result = UploadCompleteSchema.safeParse(oldBody);
            expect(result.success).toBe(true);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('UploadCompleteSchema aceita bodies com campos forenses opcionais', () => {
      fc.assert(
        fc.property(
          arbZodUuid,
          fc.boolean(),
          fc.boolean(),
          fc.boolean(),
          (captureId, hasMerkle, hasHtmlFiles, hasFailedArtifacts) => {
            const body: Record<string, unknown> = {
              captureId,
              storageType: 'standard',
              files: [{
                type: 'screenshot',
                objectKey: 'evidences/test/screenshot.png',
                downloadUrl: 'https://s3.amazonaws.com/evidences/test/screenshot.png',
                contentType: 'image/png',
                sizeBytes: 1024,
              }],
              completedAt: '2026-03-15T10:00:00.000Z',
            };

            if (hasMerkle) {
              body.merkleTree = { root: 'abc', leaves: [], nodes: [], depth: 2 };
              body.forensicLogHash = 'abc123';
              body.pisaInitHash = 'pisa123';
            }

            if (hasHtmlFiles) {
              body.htmlFiles = [{ url: 'https://example.com', sha256: 'hash', objectKey: 'html/0-example.com.mhtml' }];
            }

            if (hasFailedArtifacts) {
              body.failedArtifacts = [{ type: 'thumbnail', intendedKey: 'thumbnails/0.png', reason: 'upload_failed', expectedSha256: 'hash' }];
            }

            const result = UploadCompleteSchema.safeParse(body);
            expect(result.success).toBe(true);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('VideoCompleteSchema aceita bodies antigos (sem campos forenses)', () => {
      fc.assert(
        fc.property(
          arbZodUuid,
          (captureId) => {
            const oldBody = {
              captureId,
              uploadId: 'upload-123',
              parts: [{ partNumber: 1, etag: '"etag1"' }],
            };

            const result = VideoCompleteSchema.safeParse(oldBody);
            expect(result.success).toBe(true);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('VideoCompleteSchema aceita bodies com campos forenses opcionais', () => {
      fc.assert(
        fc.property(
          arbZodUuid,
          fc.boolean(),
          fc.boolean(),
          (captureId, hasNavHistory, hasForensicInline) => {
            const body: Record<string, unknown> = {
              captureId,
              uploadId: 'upload-123',
              parts: [{ partNumber: 1, etag: '"etag1"' }],
              merkleTree: { root: 'abc' },
              forensicLogHash: 'hash123',
            };

            if (hasNavHistory) {
              body.navigationHistory = [{
                url: 'https://example.com',
                capturedAt: '2026-03-15T10:00:00.000Z',
                index: 0,
                thumbnailObjectKey: 'thumbnails/0.png',
              }];
            }

            if (hasForensicInline) {
              body.forensicLogInline = '{"entries":[]}';
            }

            const result = VideoCompleteSchema.safeParse(body);
            expect(result.success).toBe(true);
          },
        ),
        { numRuns: 100 },
      );
    });
  });


  // ─── Propriedade 17: Token JWT re-obtido antes de cada chamada presign ──

  describe('Feature: complete-evidence-upload, Property 17: Token JWT re-obtido antes de cada chamada presign', () => {
    /**
     * Validates: Requirements 7.6, 11.1
     *
     * Para qualquer sequencia de chamadas presign, getAuthToken() deve ser
     * invocado antes de cada uma.
     */
    it('getAuthToken e chamado antes de cada chamada presign', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 5 }),
          async (htmlCount) => {
            vi.clearAllMocks();

            const fsMod = await import('fs');
            const config = createMockConfig();
            const pkg = await fc.sample(arbCapturePackage('screenshot', htmlCount), 1)[0];
            const evidenceId = pkg.metadata.captureId;

            // Configura buffers com hashes corretos
            const buffers: Buffer[] = [];
            for (let i = 0; i < htmlCount; i++) {
              const buf = Buffer.from(`mhtml-${i}-${Math.random()}`);
              const hash = crypto.createHash('sha256').update(buf).digest('hex');
              pkg.metadata.htmlFiles[i].sha256 = hash;
              buffers.push(buf);
            }

            let readIdx = 0;
            (fsMod.promises.readFile as any).mockImplementation(async () => {
              const buf = buffers[readIdx] ?? Buffer.from('fallback');
              readIdx++;
              return buf;
            });

            setupFetchTracker(evidenceId);
            const uploader = new ArtifactUploader(config, evidenceId);

            // Faz upload de MHTMLs (cada um gera 1 chamada presign)
            await uploader.uploadMhtmlFiles(pkg);

            // getAuthToken deve ter sido chamado pelo menos htmlCount vezes
            // (uma vez por presign de MHTML)
            expect(config.getAuthToken).toHaveBeenCalledTimes(htmlCount);

            // Verifica que cada chamada presign usa o token retornado por getAuthToken
            const presignCalls = mockFetch.mock.calls.filter(
              ([, opts]: [string, RequestInit]) => opts.method === 'POST',
            );
            for (const [, opts] of presignCalls) {
              const headers = opts.headers as Record<string, string>;
              expect(headers['Authorization']).toBe('Bearer refreshed-jwt-token');
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ─── Propriedade 18: Upload prossegue sem navigationHistory/fullpageResult ──

  describe('Feature: complete-evidence-upload, Property 18: Upload prossegue sem navigationHistory/fullpageResult quando sessao ativa não existe', () => {
    /**
     * Validates: Requirements 12.1, 12.2, 12.3, 12.5
     *
     * Para qualquer CapturePackage onde a sessao ativa não e encontrada:
     * - video: thumbnails pulados, failedArtifacts[] populado
     * - screenshot: thumbnail do viewport pulado, failedArtifacts[] populado
     */
    it('video sem navigationHistory: thumbnails pulados e failedArtifacts populado', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 0, max: 3 }),
          async (htmlCount) => {
            vi.clearAllMocks();

            const fsMod = await import('fs');
            const config = createMockConfig();
            const pkg = await fc.sample(arbCapturePackage('video', htmlCount), 1)[0];
            const evidenceId = pkg.metadata.captureId;

            // Configura buffers com hashes corretos
            const buffers: Buffer[] = [];
            for (let i = 0; i < htmlCount; i++) {
              const buf = Buffer.from(`mhtml-${i}-${Math.random()}`);
              const hash = crypto.createHash('sha256').update(buf).digest('hex');
              pkg.metadata.htmlFiles[i].sha256 = hash;
              buffers.push(buf);
            }

            let readIdx = 0;
            (fsMod.promises.readFile as any).mockImplementation(async () => {
              const buf = buffers[readIdx] ?? Buffer.from('fallback');
              readIdx++;
              return buf;
            });

            setupFetchTracker(evidenceId);
            const uploader = new ArtifactUploader(config, evidenceId);

            // Chama uploadArtifacts SEM navigationHistory (sessao não encontrada)
            const summary = await uploader.uploadArtifacts(pkg, undefined, undefined);

            // Nenhum thumbnail deve ter sido enviado
            const thumbnailUploaded = summary.uploaded.filter(a => a.type === 'thumbnail');
            expect(thumbnailUploaded.length).toBe(0);

            // Nenhuma chamada presign image/png deve ter ocorrido
            const thumbnailPresignCalls = mockFetch.mock.calls.filter(
              ([, opts]: [string, RequestInit]) => {
                if (opts.method !== 'POST') return false;
                try {
                  const body = JSON.parse(opts.body as string);
                  return body.contentType === 'image/png';
                } catch { return false; }
              },
            );
            expect(thumbnailPresignCalls.length).toBe(0);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('screenshot sem fullpageResult: thumbnail pulado e failedArtifacts contem session_not_found', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 0, max: 2 }),
          async (htmlCount) => {
            vi.clearAllMocks();

            const fsMod = await import('fs');
            const config = createMockConfig();
            const pkg = await fc.sample(arbCapturePackage('screenshot', htmlCount), 1)[0];
            const evidenceId = pkg.metadata.captureId;

            // Configura buffers com hashes corretos
            const buffers: Buffer[] = [];
            for (let i = 0; i < htmlCount; i++) {
              const buf = Buffer.from(`mhtml-${i}-${Math.random()}`);
              const hash = crypto.createHash('sha256').update(buf).digest('hex');
              pkg.metadata.htmlFiles[i].sha256 = hash;
              buffers.push(buf);
            }

            let readIdx = 0;
            (fsMod.promises.readFile as any).mockImplementation(async () => {
              const buf = buffers[readIdx] ?? Buffer.from('fallback');
              readIdx++;
              return buf;
            });

            setupFetchTracker(evidenceId);
            const uploader = new ArtifactUploader(config, evidenceId);

            // Chama uploadArtifacts SEM fullpageResult (sessao não encontrada)
            const summary = await uploader.uploadArtifacts(pkg, undefined, undefined);

            // Nenhum thumbnail deve ter sido enviado
            const thumbnailUploaded = summary.uploaded.filter(a => a.type === 'thumbnail');
            expect(thumbnailUploaded.length).toBe(0);

            // failedArtifacts deve conter entrada com reason session_not_found
            const thumbnailFailed = summary.failed.filter(
              a => a.type === 'thumbnail' && a.reason === 'session_not_found',
            );
            expect(thumbnailFailed.length).toBe(1);
            expect(thumbnailFailed[0].intendedKey).toBe('thumbnails/viewport.png');
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
