/** @vitest-environment jsdom */
/**
 * Testes de propriedade da ProcessingPage — Exibição de progresso e captureId.
 *
 * Usa fast-check para verificar que a ProcessingPage exibe corretamente
 * qualquer UploadProgress válido e qualquer captureId na tela de sucesso.
 *
 * Feature: post-approval-upload-flow
 * Valida: Requisitos 2.2, 2.3, 2.4, 4.4
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';
import { render, screen, cleanup } from '@testing-library/react';
import { useCaptureStore } from '../stores/capture-store';
import { useNavigationStore } from '../stores/navigation-store';

// ─── Mocks globais ──────────────────────────────────────────────

vi.stubGlobal('window', {
  ...globalThis.window,
  lexatoAPI: {
    capture: {
      startPisa: vi.fn(),
      screenshot: vi.fn(),
      startRecording: vi.fn(),
      stopRecording: vi.fn(),
      pauseRecording: vi.fn(),
      resumeRecording: vi.fn(),
      approve: vi.fn(),
      reject: vi.fn(),
    },
    upload: {
      start: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    },
    credits: { consume: vi.fn() },
    on: {
      lockdownStatus: () => vi.fn(),
      captureProgress: () => vi.fn(),
      recordingDuration: () => vi.fn(),
    },
    window: {
      switchToWeb: vi.fn(),
    },
  },
});

// Importar ProcessingPage após os mocks estarem configurados
import ProcessingPage from '../pages/ProcessingPage';

// ─── Arbitrários ────────────────────────────────────────────────

/**
 * Gera UploadProgress válido onde bytesUploaded <= totalBytes
 * e completedParts <= totalParts.
 */
const uploadProgressArb = fc.record({
  totalBytes: fc.integer({ min: 1024, max: 1_073_741_824 }),
  totalParts: fc.integer({ min: 1, max: 100 }),
}).chain(({ totalBytes, totalParts }) =>
  fc.record({
    percentage: fc.integer({ min: 0, max: 100 }),
    bytesUploaded: fc.integer({ min: 0, max: totalBytes }),
    totalBytes: fc.constant(totalBytes),
    completedParts: fc.integer({ min: 0, max: totalParts }),
    totalParts: fc.constant(totalParts),
    failedParts: fc.constant(0),
  }),
);

const captureIdArb = fc.string({ minLength: 1, maxLength: 50 }).filter(s => s.trim().length > 0);

// ─── Helpers ────────────────────────────────────────────────────

/** Converte bytes para MB com 1 casa decimal (espelha bytesToMB da ProcessingPage) */
function bytesToMB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/** Reseta stores para estado limpo entre cada iteração */
function resetStores(): void {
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
  useNavigationStore.setState({ currentRoute: 'processing' });
}

// ─── Testes de Propriedade ──────────────────────────────────────

describe('ProcessingPage — Testes de Propriedade (fast-check)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  /**
   * Feature: post-approval-upload-flow, Property 4
   * Exibição de progresso reflete UploadProgress.
   *
   * Para qualquer UploadProgress válido (percentage 0-100,
   * bytesUploaded <= totalBytes, completedParts <= totalParts),
   * a ProcessingPage exibe percentage, volume formatado e partes corretamente.
   *
   * Validates: Requirements 2.2, 2.3, 2.4
   */
  describe('Property 4: Exibição de progresso', () => {
    it('para qualquer UploadProgress válido, a ProcessingPage exibe percentage, volume formatado e partes corretamente', () => {
      fc.assert(
        fc.property(
          uploadProgressArb,
          (progress) => {
            // Arrange
            cleanup();
            resetStores();
            useCaptureStore.setState({
              status: 'uploading',
              uploadProgress: progress,
            });

            // Act
            render(<ProcessingPage />);

            // Assert — percentage
            const percentageEl = screen.getByTestId('upload-percentage');
            expect(percentageEl.textContent).toBe(`${Math.round(progress.percentage)}%`);

            // Assert — volume "X MB de Y MB"
            const volumeEl = screen.getByTestId('upload-volume');
            const expectedUploaded = bytesToMB(progress.bytesUploaded);
            const expectedTotal = bytesToMB(progress.totalBytes);
            expect(volumeEl.textContent).toContain(`${expectedUploaded} MB`);
            expect(volumeEl.textContent).toContain(`${expectedTotal} MB`);

            // Assert — partes "Parte X de Y"
            const partsEl = screen.getByTestId('upload-parts');
            expect(partsEl.textContent).toBe(`Parte ${progress.completedParts} de ${progress.totalParts}`);

            // Cleanup para próxima iteração
            cleanup();
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  /**
   * Feature: post-approval-upload-flow, Property 5
   * CaptureId exibido na tela de sucesso.
   *
   * Para qualquer captureId, quando status=completed,
   * o captureId é exibido no DOM.
   *
   * Validates: Requirement 4.4
   */
  describe('Property 5: CaptureId na tela de sucesso', () => {
    it('para qualquer captureId, quando status=completed, o captureId é exibido no DOM', () => {
      fc.assert(
        fc.property(
          captureIdArb,
          (captureId) => {
            // Arrange
            cleanup();
            resetStores();
            useCaptureStore.setState({
              status: 'completed',
              captureResult: {
                captureId,
                merkleRoot: 'root-hash',
                polygonTxHash: '0xabc',
              },
            });

            // Act
            render(<ProcessingPage />);

            // Assert — captureId exibido no DOM
            const captureIdEl = screen.getByTestId('capture-id');
            expect(captureIdEl.textContent).toBe(captureId);

            // Assert — tela de sucesso visível
            expect(screen.getByTestId('success-state')).toBeDefined();

            // Cleanup para próxima iteração
            cleanup();
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
