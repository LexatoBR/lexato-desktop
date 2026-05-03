/**
 * @vitest-environment jsdom
 */
/**
 * Testes unitários da ProcessingPage — estados visuais e interações.
 *
 * Cobre renderização dos 4 estados visuais (preparando, progresso, erro, sucesso)
 * e interações dos botões (pause, resume, retry, nova captura, ver dashboard).
 *
 * Valida: Requisitos 2.2–2.8, 3.1, 3.4, 4.1–4.4
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useCaptureStore } from '../stores/capture-store';
import { useNavigationStore } from '../stores/navigation-store';

// ─── Mocks globais ──────────────────────────────────────────────

const mockSwitchToWeb = vi.fn();
const mockUploadPause = vi.fn();
const mockUploadResume = vi.fn();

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
      pause: mockUploadPause,
      resume: mockUploadResume,
    },
    credits: { consume: vi.fn() },
    on: {
      lockdownStatus: () => vi.fn(),
      captureProgress: () => vi.fn(),
      recordingDuration: () => vi.fn(),
    },
    window: {
      switchToWeb: mockSwitchToWeb,
    },
  },
});

// Importar ProcessingPage após os mocks estarem configurados
import ProcessingPage from '../pages/ProcessingPage';

// ─── Helpers ────────────────────────────────────────────────────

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

// ─── Testes ─────────────────────────────────────────────────────

describe('ProcessingPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  // ─── 5.5: Renderização dos 4 estados visuais ──────────────────

  describe('estados visuais (Req 2.2–2.6, 3.1, 3.4, 4.1–4.4)', () => {
    it('deve exibir estado "Preparando upload..." quando status=uploading e uploadProgress=null', () => {
      useCaptureStore.setState({ status: 'uploading', uploadProgress: null });

      render(<ProcessingPage />);

      expect(screen.getByTestId('preparing-state')).toBeDefined();
      expect(screen.getByText('Processando evidência...')).toBeDefined();
    });

    it('deve exibir barra de progresso quando status=uploading e uploadProgress preenchido', () => {
      useCaptureStore.setState({
        status: 'uploading',
        uploadProgress: {
          percentage: 45,
          bytesUploaded: 10_485_760,
          totalBytes: 23_068_672,
          completedParts: 3,
          totalParts: 7,
          failedParts: 0,
        },
      });

      render(<ProcessingPage />);

      expect(screen.getByTestId('uploading-state')).toBeDefined();
      expect(screen.getByTestId('upload-percentage').textContent).toBe('45%');
      expect(screen.getByTestId('upload-volume').textContent).toContain('10.0 MB');
      expect(screen.getByTestId('upload-parts').textContent).toBe('Parte 3 de 7');
    });

    it('deve exibir estado de erro quando status=upload_failed e retryCount < 3', () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        error: 'Timeout na conexão',
        retryCount: 1,
      });

      render(<ProcessingPage />);

      expect(screen.getByTestId('error-state')).toBeDefined();
      expect(screen.getByTestId('error-message').textContent).toBe('Timeout na conexão');
      expect(screen.getByTestId('retry-upload-button')).toBeDefined();
    });

    it('deve exibir estado de falha persistente quando retryCount >= 3', () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        error: 'Sem conexão',
        retryCount: 3,
      });

      render(<ProcessingPage />);

      expect(screen.getByTestId('persistent-failure-state')).toBeDefined();
      expect(screen.getByTestId('try-later-button')).toBeDefined();
    });

    it('deve exibir tela de sucesso com captureId quando status=completed', () => {
      useCaptureStore.setState({
        status: 'completed',
        captureResult: {
          captureId: 'cap-test-123',
          merkleRoot: 'root',
          polygonTxHash: '0x123',
        },
      });

      render(<ProcessingPage />);

      expect(screen.getByTestId('success-state')).toBeDefined();
      expect(screen.getByTestId('capture-id').textContent).toBe('cap-test-123');
      expect(screen.getByText('Evidência Enviada')).toBeDefined();
    });
  });

  // ─── 5.6: Interações dos botões ──────────────────────────────

  describe('interações dos botões (Req 2.7, 2.8, 3.1, 4.2, 4.3)', () => {
    it('botão "Pausar Upload" deve chamar pauseUpload do store', () => {
      useCaptureStore.setState({
        status: 'uploading',
        uploadProgress: {
          percentage: 30,
          bytesUploaded: 5_000_000,
          totalBytes: 15_000_000,
          completedParts: 2,
          totalParts: 5,
          failedParts: 0,
        },
      });

      render(<ProcessingPage />);

      fireEvent.click(screen.getByTestId('pause-upload-button'));

      expect(mockUploadPause).toHaveBeenCalledOnce();
    });

    it('botão "Retomar Upload" deve chamar resumeUpload do store', () => {
      useCaptureStore.setState({
        status: 'uploading',
        uploadProgress: {
          percentage: 30,
          bytesUploaded: 5_000_000,
          totalBytes: 15_000_000,
          completedParts: 2,
          totalParts: 5,
          failedParts: 0,
        },
      });

      render(<ProcessingPage />);

      // Primeiro pausa para exibir o botão de retomar
      fireEvent.click(screen.getByTestId('pause-upload-button'));
      fireEvent.click(screen.getByTestId('resume-upload-button'));

      expect(mockUploadResume).toHaveBeenCalledOnce();
    });

    it('botão "Tentar Novamente" deve chamar retryUpload do store', () => {
      const retryUploadSpy = vi.fn().mockResolvedValue(undefined);
      useCaptureStore.setState({
        status: 'upload_failed',
        error: 'Erro de rede',
        retryCount: 1,
        retryUpload: retryUploadSpy,
      } as any);

      render(<ProcessingPage />);

      fireEvent.click(screen.getByTestId('retry-upload-button'));

      expect(retryUploadSpy).toHaveBeenCalledOnce();
    });

    it('botão "Nova Captura" deve resetar store e navegar para pre-capture', () => {
      const resetSpy = vi.fn();
      useCaptureStore.setState({
        status: 'completed',
        captureResult: { captureId: 'cap-001', merkleRoot: 'root', polygonTxHash: '0x1' },
        reset: resetSpy,
      } as any);

      render(<ProcessingPage />);

      fireEvent.click(screen.getByTestId('new-capture-button'));

      expect(resetSpy).toHaveBeenCalledOnce();
      expect(useNavigationStore.getState().currentRoute).toBe('pre-capture');
    });

    it('botão "Ver no Dashboard" deve chamar switchToWeb', () => {
      useCaptureStore.setState({
        status: 'completed',
        captureResult: { captureId: 'cap-001', merkleRoot: 'root', polygonTxHash: '0x1' },
      });

      render(<ProcessingPage />);

      fireEvent.click(screen.getByTestId('view-dashboard-button'));

      expect(mockSwitchToWeb).toHaveBeenCalledOnce();
    });
  });
});
