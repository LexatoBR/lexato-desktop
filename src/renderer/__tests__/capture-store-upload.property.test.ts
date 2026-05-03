/**
 * Testes de propriedade do CaptureStore — Fluxo de upload pós-aprovação.
 *
 * Usa fast-check para verificar propriedades universais da orquestração
 * de aprovação, tratamento de falhas e retry com pacote armazenado.
 *
 * Feature: post-approval-upload-flow
 * Valida: Requisitos 1.1–1.8, 3.2, 3.3
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';
import { useCaptureStore } from '../stores/capture-store';
import type { CapturePackage, CaptureResult } from '../../shared/types';

// ─── Mocks da API exposta pelo preload ──────────────────────────

const mockApprove = vi.fn();
const mockUploadStart = vi.fn();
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
      approve: (...args: unknown[]) => mockApprove(...args),
      reject: vi.fn(),
    },
    upload: {
      start: mockUploadStart,
      pause: vi.fn(),
      resume: vi.fn(),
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

const captureIdArb = fc.string({ minLength: 1, maxLength: 50 }).filter(s => s.trim().length > 0);

/** Gera string hexadecimal com comprimento entre min e max */
const hexArb = (min: number, max: number) =>
  fc.stringMatching(new RegExp(`^[0-9a-f]{${min},${max}}$`));

const captureResultArb: fc.Arbitrary<CaptureResult> = fc.record({
  captureId: captureIdArb,
  merkleRoot: hexArb(8, 64),
  polygonTxHash: hexArb(8, 66).map(h => '0x' + h),
});

const capturePackageArb: fc.Arbitrary<CapturePackage> = captureIdArb.chain(captureId =>
  fc.record({
    captureFile: fc.string({ minLength: 1, maxLength: 100 }).filter(s => s.trim().length > 0),
    htmlFiles: fc.array(
      fc.string({ minLength: 1, maxLength: 50 }).filter(s => s.trim().length > 0),
      { minLength: 1, maxLength: 5 },
    ),
    merkleTree: fc.record({
      root: hexArb(8, 64),
      leaves: fc.array(
        fc.record({
          type: fc.constantFrom('capture' as const, 'html' as const, 'metadata' as const, 'forensic_log' as const),
          hash: hexArb(8, 64),
          label: fc.string({ minLength: 1, maxLength: 30 }),
        }),
        { minLength: 1, maxLength: 5 },
      ),
      nodes: fc.array(
        fc.record({
          hash: hexArb(8, 64),
          level: fc.nat({ max: 10 }),
        }),
        { minLength: 0, maxLength: 5 },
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
        startUTC: fc.integer({ min: 1577836800000, max: 1924905600000 }).map(ts => new Date(ts).toISOString()),
        endUTC: fc.integer({ min: 1577836800000, max: 1924905600000 }).map(ts => new Date(ts).toISOString()),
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

const failurePointArb = fc.constantFrom('approve', 'upload', 'credits') as fc.Arbitrary<'approve' | 'upload' | 'credits'>;
const errorMessageArb = fc.string({ minLength: 1, maxLength: 200 }).filter(s => s.trim().length > 0);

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

describe('CaptureStore — Testes de Propriedade (fast-check)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  /**
   * Feature: post-approval-upload-flow, Property 1
   * Sequência de orquestração do approveCapture.
   *
   * Para qualquer estado válido do CaptureStore com captureResult presente,
   * approveCapture deve executar CAPTURE_APPROVE -> UPLOAD_START -> EVIDENCE_CERTIFY
   * nessa ordem exata, passando o CapturePackage retornado por CAPTURE_APPROVE
   * para UPLOAD_START e o captureId correto para EVIDENCE_CERTIFY,
   * finalizando com status completed.
   *
   * Validates: Requirements 1.1, 1.2, 1.3, 1.8
   */
  describe('Property 1: Sequência de orquestração', () => {
    it('approveCapture executa CAPTURE_APPROVE -> UPLOAD_START -> EVIDENCE_CERTIFY na ordem correta e finaliza em completed', async () => {
      await fc.assert(
        fc.asyncProperty(
          captureResultArb,
          capturePackageArb,
          async (result, pkg) => {
            // Arrange
            vi.clearAllMocks();
            resetStore();
            useCaptureStore.setState({ status: 'preview', captureResult: result });

            const callOrder: string[] = [];
            let capturedUploadArg: unknown = null;
            let capturedCertifyArgs: unknown[] = [];

            mockApprove.mockImplementation(() => {
              callOrder.push('approve');
              return Promise.resolve({ success: true, data: pkg });
            });
            mockUploadStart.mockImplementation((arg: unknown) => {
              callOrder.push('upload');
              capturedUploadArg = arg;
              return Promise.resolve({ success: true });
            });
            mockEvidenceCertify.mockImplementation((...args: unknown[]) => {
              callOrder.push('certify');
              capturedCertifyArgs = args;
              return Promise.resolve({ success: true });
            });

            // Act
            await useCaptureStore.getState().approveCapture();

            // Assert — ordem exata
            expect(callOrder).toEqual(['approve', 'upload', 'certify']);

            // Assert — UPLOAD_START recebe o CapturePackage retornado por CAPTURE_APPROVE
            expect(capturedUploadArg).toEqual(pkg);

            // Assert — EVIDENCE_CERTIFY recebe o captureId e ação 'approve'
            expect(capturedCertifyArgs[0]).toBe(result.captureId);
            expect(capturedCertifyArgs[1]).toBe('approve');

            // Assert — status final é completed
            expect(useCaptureStore.getState().status).toBe('completed');
          },
        ),
        { numRuns: 100 },
      );
    });
  });


  /**
   * Feature: post-approval-upload-flow, Property 2
   * Tratamento de falhas preserva invariantes.
   *
   * Para qualquer ponto de falha na sequência de orquestração:
   * (a) se CAPTURE_APPROVE falha, status=upload_failed e UPLOAD_START/EVIDENCE_CERTIFY não chamados;
   * (b) se UPLOAD_START falha, status=upload_failed e EVIDENCE_CERTIFY não chamado;
   * (c) se EVIDENCE_CERTIFY falha após upload bem-sucedido, status=upload_failed.
   *
   * Validates: Requirements 1.4, 1.5, 1.6
   */
  describe('Property 2: Tratamento de falhas', () => {
    it('para qualquer ponto de falha, o estado final e efeitos colaterais são corretos', async () => {
      await fc.assert(
        fc.asyncProperty(
          captureResultArb,
          capturePackageArb,
          failurePointArb,
          errorMessageArb,
          async (result, pkg, failurePoint, errMsg) => {
            // Arrange
            vi.clearAllMocks();
            resetStore();
            useCaptureStore.setState({ status: 'preview', captureResult: result });

            if (failurePoint === 'approve') {
              mockApprove.mockResolvedValue({
                success: false,
                error: { code: 'APPROVE_FAILED', message: errMsg },
              });
            } else {
              mockApprove.mockResolvedValue({ success: true, data: pkg });
            }

            if (failurePoint === 'upload') {
              mockUploadStart.mockResolvedValue({
                success: false,
                error: { code: 'UPLOAD_FAILED', message: errMsg },
              });
            } else {
              mockUploadStart.mockResolvedValue({ success: true });
            }

            if (failurePoint === 'credits') {
              mockEvidenceCertify.mockResolvedValue({
                success: false,
                error: { code: 'CERTIFY_FAILED', message: errMsg },
              });
            } else {
              mockEvidenceCertify.mockResolvedValue({ success: true });
            }

            // Act
            await useCaptureStore.getState().approveCapture();

            const state = useCaptureStore.getState();

            // Assert
            if (failurePoint === 'approve') {
              expect(state.status).toBe('upload_failed');
              expect(state.error).toBe(errMsg);
              expect(mockUploadStart).not.toHaveBeenCalled();
              expect(mockEvidenceCertify).not.toHaveBeenCalled();
            } else if (failurePoint === 'upload') {
              expect(state.status).toBe('upload_failed');
              expect(state.error).toBe(errMsg);
              expect(mockEvidenceCertify).not.toHaveBeenCalled();
            } else {
              // certify falhou — status deve ser upload_failed
              expect(state.status).toBe('upload_failed');
              expect(state.error).toBe(errMsg);
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  /**
   * Feature: post-approval-upload-flow, Property 3
   * Retry reutiliza CapturePackage armazenado.
   *
   * Para qualquer CapturePackage, após falha e retry,
   * UPLOAD_START recebe exatamente o mesmo pacote original
   * e EVIDENCE_CERTIFY é acionado com o captureId correto.
   *
   * Validates: Requirements 3.2, 3.3
   */
  describe('Property 3: Retry com pacote armazenado', () => {
    it('após falha e retry, UPLOAD_START recebe o mesmo pacote original', async () => {
      await fc.assert(
        fc.asyncProperty(
          captureResultArb,
          capturePackageArb,
          async (result, pkg) => {
            // Arrange
            vi.clearAllMocks();
            resetStore();

            // Simula estado pós-falha com capturePackage armazenado
            useCaptureStore.setState({
              status: 'upload_failed',
              captureResult: result,
              capturePackage: pkg,
              retryCount: 0,
              error: 'Falha anterior',
            });

            let capturedUploadArg: unknown = null;
            mockUploadStart.mockImplementation((arg: unknown) => {
              capturedUploadArg = arg;
              return Promise.resolve({ success: true });
            });
            mockEvidenceCertify.mockResolvedValue({ success: true });

            // Act
            await useCaptureStore.getState().retryUpload();

            // Assert — UPLOAD_START recebe exatamente o mesmo pacote
            expect(capturedUploadArg).toEqual(pkg);

            // Assert — EVIDENCE_CERTIFY recebe captureId e ação 'approve'
            expect(mockEvidenceCertify).toHaveBeenCalledWith(result.captureId, 'approve');

            // Assert — status final é completed
            expect(useCaptureStore.getState().status).toBe('completed');
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
