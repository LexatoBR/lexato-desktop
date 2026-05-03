/**
 * Testes de propriedade do CaptureStore — Orquestração approveCapture sem CREDITS_CONSUME.
 *
 * Usa fast-check para verificar que approveCapture() executa exatamente
 * CAPTURE_APPROVE -> UPLOAD_START -> EVIDENCE_CERTIFY (nessa ordem),
 * sem chamar CREDITS_CONSUME, finalizando com status `completed`.
 *
 * Feature: forensic-log-enrichment, Property 4: Orquestração approveCapture sem CREDITS_CONSUME
 * Valida: Requisitos 9.1, 9.3, 11.1
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';
import { useCaptureStore } from '../stores/capture-store';
import type { CapturePackage, CaptureResult } from '../../shared/types';

// ─── Mocks da API exposta pelo preload ──────────────────────────

const mockApprove = vi.fn();
const mockUploadStart = vi.fn();
const mockCreditsConsume = vi.fn();
const mockEvidenceCertify = vi.fn();

vi.stubGlobal('window', {
  lexatoAPI: {
    capture: {
      startPisa: vi.fn(),
      screenshot: vi.fn(),
      startRecording: vi.fn(),
      stopRecording: vi.fn(),
      pauseRecording: vi.fn(),
      resumeRecording: vi.fn(),
      approve: mockApprove,
      reject: vi.fn(),
    },
    upload: {
      start: mockUploadStart,
      pause: vi.fn(),
      resume: vi.fn(),
    },
    credits: {
      consume: mockCreditsConsume,
    },
    evidence: {
      certify: mockEvidenceCertify,
    },
    on: {
      lockdownStatus: () => vi.fn(),
      captureProgress: () => vi.fn(),
      recordingDuration: () => vi.fn(),
    },
  },
});

// ─── Arbitrários ────────────────────────────────────────────────

const captureIdArb = fc.string({ minLength: 1, maxLength: 50 }).filter((s) => s.trim().length > 0);

/** Gera string hexadecimal com comprimento entre min e max */
const hexArb = (min: number, max: number) =>
  fc.stringMatching(new RegExp(`^[0-9a-f]{${min},${max}}$`));

const captureResultArb: fc.Arbitrary<CaptureResult> = fc.record({
  captureId: captureIdArb,
  merkleRoot: hexArb(8, 64),
  polygonTxHash: hexArb(8, 66).map((h) => '0x' + h),
});

const capturePackageArb: fc.Arbitrary<CapturePackage> = captureIdArb.chain((captureId) =>
  fc.record({
    captureFile: fc.string({ minLength: 1, maxLength: 100 }).filter((s) => s.trim().length > 0),
    htmlFiles: fc.array(
      fc.string({ minLength: 1, maxLength: 50 }).filter((s) => s.trim().length > 0),
      { minLength: 1, maxLength: 3 },
    ),
    merkleTree: fc.record({
      root: hexArb(8, 64),
      leaves: fc.array(
        fc.record({
          type: fc.constantFrom(
            'capture' as const,
            'html' as const,
            'metadata' as const,
            'forensic_log' as const,
          ),
          hash: hexArb(8, 64),
          label: fc.string({ minLength: 1, maxLength: 30 }),
        }),
        { minLength: 1, maxLength: 3 },
      ),
      nodes: fc.array(
        fc.record({
          hash: hexArb(8, 64),
          level: fc.nat({ max: 10 }),
        }),
        { minLength: 0, maxLength: 3 },
      ),
      depth: fc.nat({ max: 20 }),
    }),
    forensicLog: fc.constant([]),
    metadata: fc.record({
      captureId: fc.constant(captureId),
      sessionId: fc.uuid(),
      userId: fc.uuid(),
      captureType: fc.constantFrom('screenshot' as const, 'video' as const),
      url: fc.webUrl(),
      pageTitle: fc.string({ minLength: 1, maxLength: 50 }),
      timestamps: fc.record({
        startUTC: fc.integer({ min: 1577836800000, max: 1924905600000 }).map((ms) => new Date(ms).toISOString()),
        endUTC: fc.integer({ min: 1577836800000, max: 1924905600000 }).map((ms) => new Date(ms).toISOString()),
      }),
      resolution: fc.record({
        width: fc.integer({ min: 320, max: 3840 }),
        height: fc.integer({ min: 240, max: 2160 }),
      }),
      fileFormat: fc.constantFrom('png' as const, 'webm' as const),
      fileSizeBytes: fc.integer({ min: 1024, max: 100_000_000 }),
      sha256: hexArb(64, 64),
      htmlFiles: fc.constant([]),
      environment: fc.constant({
        os: 'macos',
        osVersion: '14.0',
        electronVersion: '28.0.0',
        appVersion: '1.0.0',
        arch: 'arm64',
        locale: 'pt-BR',
      }) as fc.Arbitrary<any>,
      pisaInitHash: hexArb(64, 64),
      merkleRoot: hexArb(8, 64),
      forensicLogHash: hexArb(64, 64),
    }),
  }),
);

const captureTypeArb = fc.constantFrom('screenshot' as const, 'video' as const);

// ─── Helpers ────────────────────────────────────────────────────

/** Reseta o store para estado limpo entre cada iteração */
function resetStore(): void {
  useCaptureStore.setState({
    status: 'idle',
    captureType: null,
    targetUrl: '',
    isLockdownActive: false,
    pisaResult: null,
    uploadProgress: null,
    recordingDuration: 0,
    captureResult: null,
    error: null,
    correlationId: null,
    capturePackage: null,
    retryCount: 0,
  });
}

// ─── Testes de Propriedade ──────────────────────────────────────

describe('CaptureStore — Orquestração approveCapture sem CREDITS_CONSUME (PBT)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  /**
   * Feature: forensic-log-enrichment, Property 4: Orquestração approveCapture sem CREDITS_CONSUME
   *
   * Para qualquer estado válido do CaptureStore com captureResult presente
   * e respostas de sucesso dos handlers IPC, approveCapture() deve executar
   * exatamente a sequência CAPTURE_APPROVE, UPLOAD_START, EVIDENCE_CERTIFY
   * (nessa ordem), sem chamar CREDITS_CONSUME, e finalizar com status completed.
   *
   * Validates: Requirements 9.1, 9.3, 11.1
   */
  it('approveCapture executa CAPTURE_APPROVE -> UPLOAD_START -> EVIDENCE_CERTIFY sem CREDITS_CONSUME e finaliza em completed', async () => {
    await fc.assert(
      fc.asyncProperty(
        captureResultArb,
        capturePackageArb,
        captureTypeArb,
        async (result, pkg, captureType) => {
          // Arrange
          vi.clearAllMocks();
          resetStore();
          useCaptureStore.setState({
            status: 'preview',
            captureResult: result,
            captureType,
            targetUrl: 'https://example.com',
            correlationId: crypto.randomUUID(),
          });

          const callOrder: string[] = [];

          mockApprove.mockImplementation(() => {
            callOrder.push('CAPTURE_APPROVE');
            return Promise.resolve({ success: true, data: pkg });
          });

          mockUploadStart.mockImplementation(() => {
            callOrder.push('UPLOAD_START');
            return Promise.resolve({ success: true });
          });

          mockEvidenceCertify.mockImplementation(() => {
            callOrder.push('EVIDENCE_CERTIFY');
            return Promise.resolve({ success: true, data: { status: 'processing' } });
          });

          mockCreditsConsume.mockImplementation(() => {
            callOrder.push('CREDITS_CONSUME');
            return Promise.resolve({ success: true, data: true });
          });

          // Act
          await useCaptureStore.getState().approveCapture();

          // Assert — sequência exata: CAPTURE_APPROVE -> UPLOAD_START -> EVIDENCE_CERTIFY
          expect(callOrder).toEqual(['CAPTURE_APPROVE', 'UPLOAD_START', 'EVIDENCE_CERTIFY']);

          // Assert — CREDITS_CONSUME nunca chamado
          expect(mockCreditsConsume).not.toHaveBeenCalled();
          expect(callOrder).not.toContain('CREDITS_CONSUME');

          // Assert — status final é completed
          expect(useCaptureStore.getState().status).toBe('completed');
        },
      ),
      { numRuns: 50 },
    );
  });
});
