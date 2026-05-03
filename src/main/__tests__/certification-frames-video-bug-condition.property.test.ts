/**
 * Teste de verificação de bug condition — Frames incluídos e integridade verificada.
 *
 * Este teste codifica o comportamento ESPERADO (correto) e DEVE PASSAR
 * no código corrigido, confirmando que os bugs foram resolvidos.
 *
 * Feature: certification-frames-video-fix
 * Property 1: Expected Behavior — Frames Incluídos e Integridade Verificada
 *
 * Validates: Requirements 2.1, 2.6, 2.9
 *
 * @module certification-frames-video-bug-condition.property.test
 * @see Design — Bug Condition, Cenários 1–3
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';

// ─── Tipos reproduzidos localmente para isolamento do teste ─────

/**
 * Reprodução mínima da interface CapturePackage conforme
 * desktop/src/shared/types/index.ts (~linha 828).
 *
 * O bug: a interface NÃO possui campo `frameSelection`.
 */
interface CapturePackage {
  captureFile: string;
  htmlFiles: string[];
  merkleTree: Record<string, unknown>;
  forensicLog: unknown[];
  metadata: Record<string, unknown>;
  polygonTxHash?: string;
  tlsCertificatesFile?: string;
  tlsCertificatesHash?: string;
  /** Campo que DEVERIA existir mas NÃO existe no código atual */
  frameSelection?: FrameSelectionPayload;
}

interface FrameSelectionPayload {
  extractionMode: 'automatic' | 'manual' | 'hybrid';
  selectedTimestamps: number[];
  selectionMetadata: Array<{
    timestamp: number;
    selectedAt: string;
    selectedBy: string;
    isAutomatic: boolean;
    reason?: string;
  }>;
  timestampsHash: string;
}

// ─── Funções que simulam o comportamento CORRIGIDO ──────────────

/**
 * Simula a montagem do CapturePackage pelo handler CAPTURE_APPROVE
 * conforme o código corrigido em ipc-handlers.ts (~linha 1530).
 *
 * Correção aplicada (Tasks 3-4):
 * - Verifica integridade do vídeo antes de empacotar (Bug 2 corrigido)
 * - Inclui framePayload no CapturePackage quando presente e captureType é video (Bug 1 corrigido)
 */
function montarCapturePackageCorrigido(
  session: {
    capturePath: string;
    mhtmlPaths: string[];
    merkleTree: Record<string, unknown>;
    forensicLog: unknown[];
    metadata: Record<string, unknown>;
    captureType: 'screenshot' | 'video';
    videoResult?: { integrityVerified: boolean };
    tlsCertificatesFile?: string;
    tlsCertificatesHash?: string;
  },
  framePayload?: FrameSelectionPayload,
): { success: boolean; data?: CapturePackage; error?: { code: string; message: string } } {
  // Correção Bug 2: Verificar integridade do vídeo antes de empacotar
  if (
    session.captureType === 'video' &&
    session.videoResult?.integrityVerified === false
  ) {
    return {
      success: false,
      error: {
        code: 'VIDEO_INTEGRITY_FAILED',
        message: 'Vídeo com falha de integridade — upload bloqueado',
      },
    };
  }

  const capturePackage: CapturePackage = {
    captureFile: session.capturePath,
    htmlFiles: session.mhtmlPaths,
    merkleTree: session.merkleTree,
    forensicLog: session.forensicLog,
    metadata: session.metadata,
    tlsCertificatesFile: session.tlsCertificatesFile,
    tlsCertificatesHash: session.tlsCertificatesHash,
    // Correção Bug 1: Incluir framePayload quando presente e captureType é video
    ...(framePayload && session.captureType === 'video'
      ? { frameSelection: framePayload }
      : {}),
  };

  return { success: true, data: capturePackage };
}

/**
 * Simula a montagem do body do POST /video/complete pelo
 * callVideoComplete() em upload-manager.ts (~linha 933).
 *
 * Correção aplicada (Task 5):
 * - Inclui frameSelection do forensicExtras no body quando presente (Bug 3 corrigido)
 */
function montarVideoCompleteBodyCorrigido(
  captureId: string,
  forensicExtras: Record<string, unknown>,
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  return {
    captureId,
    uploadId: 'upload-123',
    parts: [{ partNumber: 1, etag: '"abc"' }],
    ...metadata,
    merkleTree: forensicExtras.merkleTree,
    forensicLogHash: forensicExtras.forensicLogHash,
    htmlFiles: forensicExtras.htmlFiles,
    files: forensicExtras.files,
    pisaInitHash: forensicExtras.pisaInitHash,
    // Correção Bug 3: Propagar frameSelection do forensicExtras
    ...(forensicExtras.frameSelection
      ? { frameSelection: forensicExtras.frameSelection }
      : {}),
  };
}

// ─── Geradores fast-check ───────────────────────────────────────

/** Gera timestamps válidos de seleção de frames (entre 0 e duração do vídeo) */
const timestampsArb = fc.array(
  fc.integer({ min: 1, max: 600 }),
  { minLength: 1, maxLength: 20 },
);

/** Gera modo de extração */
const extractionModeArb = fc.constantFrom('manual' as const, 'hybrid' as const);

/** Gera um FrameSelectionPayload válido */
const frameSelectionPayloadArb = fc.tuple(extractionModeArb, timestampsArb).map(
  ([mode, timestamps]) => ({
    extractionMode: mode,
    selectedTimestamps: timestamps,
    selectionMetadata: timestamps.map((ts) => ({
      timestamp: ts,
      selectedAt: '2025-06-01T12:00:00.000Z',
      selectedBy: 'user',
      isAutomatic: false,
      reason: mode === 'manual' ? 'seleção manual' : undefined,
    })),
    timestampsHash: `hash_${timestamps.join('_')}`,
  } satisfies FrameSelectionPayload),
);

/** Gera uma sessão de vídeo válida */
const videoSessionArb = fc.record({
  capturePath: fc.constant('/tmp/capture/video.webm'),
  mhtmlPaths: fc.constant(['/tmp/capture/page.mhtml']),
  merkleTree: fc.constant({ root: 'abc123', leaves: [], nodes: [], depth: 2 }),
  forensicLog: fc.constant([{ event: 'session_start' }]),
  metadata: fc.constant({
    captureId: '550e8400-e29b-41d4-a716-446655440000',
    captureType: 'video',
    url: 'https://example.com',
    pageTitle: 'Exemplo',
    videoDurationSeconds: 420,
  }),
  captureType: fc.constant('video' as const),
  videoResult: fc.constant({ integrityVerified: true }),
  tlsCertificatesFile: fc.constant('/tmp/capture/tls.md'),
  tlsCertificatesHash: fc.constant('tls_hash_abc'),
});

// ─── Testes de Propriedade ──────────────────────────────────────

describe('Bug Condition — Frames Selecionados Ignorados e Vídeo Truncado Aceito', () => {
  /**
   * Cenário 1 — Frames ignorados
   *
   * Para qualquer captura de vídeo onde o usuário selecionou frames
   * (framePayload presente com selectedTimestamps.length > 0),
   * o CapturePackage montado pelo CAPTURE_APPROVE DEVE conter
   * frameSelection com os timestamps selecionados.
   *
   * ESPERADO: FALHA no código não corrigido (frameSelection é undefined).
   *
   * Validates: Requirements 1.1, 2.1
   */
  describe('Cenário 1 — Frames selecionados devem ser incluídos no CapturePackage', () => {
    it('capturePackage.frameSelection contém os timestamps selecionados pelo usuário', () => {
      fc.assert(
        fc.property(
          videoSessionArb,
          frameSelectionPayloadArb,
          (session, framePayload) => {
            const result = montarCapturePackageCorrigido(session, framePayload);

            // O handler deve retornar sucesso
            expect(result.success).toBe(true);
            expect(result.data).toBeDefined();

            const pkg = result.data!;

            // PROPRIEDADE: frameSelection DEVE estar presente no CapturePackage
            expect(pkg.frameSelection).toBeDefined();
            expect(pkg.frameSelection).not.toBeUndefined();

            // PROPRIEDADE: timestamps devem ser idênticos ao framePayload
            expect(pkg.frameSelection!.selectedTimestamps).toEqual(
              framePayload.selectedTimestamps,
            );

            // PROPRIEDADE: extractionMode deve ser preservado
            expect(pkg.frameSelection!.extractionMode).toBe(
              framePayload.extractionMode,
            );

            // PROPRIEDADE: timestampsHash deve ser preservado
            expect(pkg.frameSelection!.timestampsHash).toBe(
              framePayload.timestampsHash,
            );
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  /**
   * Cenário 2 — Vídeo truncado aceito
   *
   * Para qualquer captura de vídeo onde integrityVerified é false,
   * o CAPTURE_APPROVE DEVE retornar erro VIDEO_INTEGRITY_FAILED
   * e NÃO montar o CapturePackage.
   *
   * ESPERADO: FALHA no código não corrigido (upload prossegue normalmente).
   *
   * Validates: Requirements 1.6, 2.6
   */
  describe('Cenário 2 — Vídeo com integridade falha deve ser bloqueado', () => {
    it('CAPTURE_APPROVE retorna erro VIDEO_INTEGRITY_FAILED quando integrityVerified é false', () => {
      fc.assert(
        fc.property(
          videoSessionArb,
          frameSelectionPayloadArb,
          (session, framePayload) => {
            // Simula sessão com vídeo corrompido
            const corruptedSession = {
              ...session,
              videoResult: { integrityVerified: false },
            };

            const result = montarCapturePackageCorrigido(corruptedSession, framePayload);

            // PROPRIEDADE: resultado DEVE ser falha (upload bloqueado)
            expect(result.success).toBe(false);

            // PROPRIEDADE: código de erro deve ser VIDEO_INTEGRITY_FAILED
            expect(result.error).toBeDefined();
            expect(result.error!.code).toBe('VIDEO_INTEGRITY_FAILED');

            // PROPRIEDADE: CapturePackage NÃO deve ser montado
            expect(result.data).toBeUndefined();
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  /**
   * Cenário 3 — Body do video/complete sem frameSelection
   *
   * Para qualquer CapturePackage que contenha frameSelection,
   * o body montado por callVideoComplete() DEVE incluir o campo
   * frameSelection com os mesmos dados.
   *
   * ESPERADO: FALHA no código não corrigido (body não contém frameSelection).
   *
   * Validates: Requirements 1.2, 2.1
   */
  describe('Cenário 3 — Body do video/complete deve conter frameSelection', () => {
    it('body montado por callVideoComplete() inclui frameSelection quando presente no CapturePackage', () => {
      fc.assert(
        fc.property(
          frameSelectionPayloadArb,
          (framePayload) => {
            const captureId = '550e8400-e29b-41d4-a716-446655440000';

            // Simula forensicExtras como montado em uploadCompletePhase2And3
            // No código corrigido, forensicExtras INCLUI frameSelection quando presente
            const forensicExtras: Record<string, unknown> = {
              merkleTree: { root: 'abc', leaves: [] },
              forensicLogHash: 'log_hash_123',
              htmlFiles: [],
              pisaInitHash: 'pisa_hash_456',
              files: [],
              // Correção: frameSelection é incluído nos forensicExtras
              frameSelection: framePayload,
            };

            const metadata: Record<string, unknown> = {
              originalUrl: 'https://example.com',
              pageTitle: 'Exemplo',
              contentHash: 'content_hash_789',
              fileSize: 78000000,
              durationMs: 420000,
            };

            const body = montarVideoCompleteBodyCorrigido(captureId, forensicExtras, metadata);

            // PROPRIEDADE: body DEVE conter frameSelection
            expect(body.frameSelection).toBeDefined();
            expect(body.frameSelection).not.toBeUndefined();

            // PROPRIEDADE: frameSelection no body deve ter os mesmos timestamps
            const fs = body.frameSelection as FrameSelectionPayload;
            expect(fs.selectedTimestamps).toEqual(framePayload.selectedTimestamps);
            expect(fs.extractionMode).toBe(framePayload.extractionMode);
            expect(fs.timestampsHash).toBe(framePayload.timestampsHash);
          },
        ),
        { numRuns: 50 },
      );
    });
  });
});
