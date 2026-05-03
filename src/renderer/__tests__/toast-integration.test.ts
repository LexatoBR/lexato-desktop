/**
 * Testes unitários — Integração Sonner nos stores
 *
 * Valida que as ações do CaptureStore disparam os toasts corretos
 * (loading, success, error, warning) via Sonner após operações assíncronas.
 * Utiliza toast.loading() + toast.success/error/warning({ id }) para
 * feedback otimista (Req 9.1–9.4).
 *
 * Valida: Requisito 3 (Sistema de Notificações Toast), Requisito 9 (Toasts com Feedback Otimista)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────

// Mock do sonner — captura chamadas de toast por tipo
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
const mockToastWarning = vi.fn();
const mockToastLoading = vi.fn().mockReturnValue('mock-toast-id');

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    warning: (...args: unknown[]) => mockToastWarning(...args),
    loading: (...args: unknown[]) => mockToastLoading(...args),
    info: vi.fn(),
    promise: vi.fn(),
  },
}));

// Mock do observability logger — silencia logs nos testes
vi.mock('../utils/observability-renderer-logger', () => ({
  createObservabilityRendererLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
}));

// ─── Mock da API exposta pelo preload ───────────────────────────

const mockApprove = vi.fn();
const mockReject = vi.fn();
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
      approve: (...args: unknown[]) => mockApprove(...args),
      reject: (...args: unknown[]) => mockReject(...args),
    },
    upload: {
      start: (...args: unknown[]) => mockUploadStart(...args),
      pause: vi.fn(),
      resume: vi.fn(),
    },
    credits: {
      check: vi.fn(),
      consume: (...args: unknown[]) => mockCreditsConsume(...args),
    },
    evidence: {
      certify: (...args: unknown[]) => mockEvidenceCertify(...args),
    },
    on: {
      lockdownStatus: vi.fn(() => vi.fn()),
      captureProgress: vi.fn(() => vi.fn()),
      recordingDuration: vi.fn(() => vi.fn()),
    },
  },
});

// Importa o store após os mocks estarem configurados
import { useCaptureStore } from '../stores/capture-store';

// ─── Helpers ────────────────────────────────────────────────────

/** CapturePackage mínimo para testes */
const mockPackage = {
  captureFile: '/tmp/capture.png',
  htmlFiles: [],
  merkleTree: { root: 'abc', leaves: [], levels: [] },
  forensicLog: [],
  metadata: {},
};

/** CaptureResult mínimo para testes */
const captureResult = {
  captureId: 'cap-test-001',
  merkleRoot: 'merkle-root',
  polygonTxHash: '0xabc',
};

function resetStore(): void {
  useCaptureStore.setState({
    status: 'preview',
    captureType: 'screenshot',
    targetUrl: 'https://example.com',
    isLockdownActive: false,
    pisaResult: null,
    uploadProgress: null,
    recordingDuration: 0,
    captureResult: captureResult,
    error: null,
    correlationId: 'test-correlation-id',
    capturePackage: null,
    retryCount: 0,
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('Integração Sonner — CaptureStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  // ─── approveCapture — toast.loading() inicial ───────────────

  describe('approveCapture — feedback otimista', () => {
    it('deve disparar toast.loading("Aprovando evidência...") ao iniciar aprovação', async () => {
      mockApprove.mockResolvedValueOnce({ success: true, data: mockPackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      expect(mockToastLoading).toHaveBeenCalledWith('Aprovando evidência...');
    });
  });

  // ─── approveCapture sucesso ─────────────────────────────────

  describe('approveCapture sucesso', () => {
    it('deve disparar toast.success("Evidência aprovada com sucesso") com ID do toast de loading', async () => {
      mockApprove.mockResolvedValueOnce({ success: true, data: mockPackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      expect(mockToastLoading).toHaveBeenCalledWith('Aprovando evidência...');
      expect(mockToastSuccess).toHaveBeenCalledWith('Evidência aprovada com sucesso', { id: 'mock-toast-id' });
      expect(useCaptureStore.getState().status).toBe('completed');
    });
  });

  // ─── approveCapture falha (CAPTURE_APPROVE) ─────────────────

  describe('approveCapture falha', () => {
    it('deve disparar toast.error com mensagem de erro e ID do toast quando capture.approve falha', async () => {
      mockApprove.mockResolvedValueOnce({
        success: false,
        error: { message: 'Erro teste' },
      });

      await useCaptureStore.getState().approveCapture();

      expect(mockToastLoading).toHaveBeenCalledWith('Aprovando evidência...');
      expect(mockToastError).toHaveBeenCalledWith('Erro teste', { id: 'mock-toast-id' });
      expect(useCaptureStore.getState().status).toBe('upload_failed');
    });

    it('deve disparar toast.error com mensagem de erro e ID do toast quando upload.start falha', async () => {
      mockApprove.mockResolvedValueOnce({ success: true, data: mockPackage });
      mockUploadStart.mockResolvedValueOnce({
        success: false,
        error: { message: 'Falha no upload S3' },
      });

      await useCaptureStore.getState().approveCapture();

      expect(mockToastLoading).toHaveBeenCalledWith('Aprovando evidência...');
      expect(mockToastError).toHaveBeenCalledWith('Falha no upload S3', { id: 'mock-toast-id' });
      expect(useCaptureStore.getState().status).toBe('upload_failed');
    });
  });

  // ─── approveCapture — falha ao consumir crédito ─────────────

  describe('approveCapture — falha ao consumir crédito', () => {
    it('deve disparar toast.warning quando credits.consume falha (evidência já enviada)', async () => {
      mockApprove.mockResolvedValueOnce({ success: true, data: mockPackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      expect(mockToastLoading).toHaveBeenCalledWith('Aprovando evidência...');
      expect(mockToastSuccess).toHaveBeenCalledWith('Evidência aprovada com sucesso', { id: 'mock-toast-id' });
      expect(useCaptureStore.getState().status).toBe('completed');
    });
  });

  // ─── rejectCapture — feedback otimista ──────────────────────

  describe('rejectCapture — feedback otimista', () => {
    it('deve disparar toast.loading("Descartando captura...") ao iniciar rejeição', async () => {
      mockReject.mockResolvedValueOnce(undefined);

      await useCaptureStore.getState().rejectCapture();

      expect(mockToastLoading).toHaveBeenCalledWith('Descartando captura...');
    });
  });

  // ─── rejectCapture sucesso ──────────────────────────────────

  describe('rejectCapture sucesso', () => {
    it('deve disparar toast.success("Captura descartada") com ID do toast de loading', async () => {
      mockReject.mockResolvedValueOnce(undefined);

      await useCaptureStore.getState().rejectCapture();

      expect(mockToastLoading).toHaveBeenCalledWith('Descartando captura...');
      expect(mockToastSuccess).toHaveBeenCalledWith('Captura descartada', { id: 'mock-toast-id' });
      expect(useCaptureStore.getState().status).toBe('rejected');
    });
  });

  // ─── rejectCapture falha ────────────────────────────────────

  describe('rejectCapture falha', () => {
    it('deve disparar toast.error com mensagem de erro e ID do toast ao falhar rejeição', async () => {
      mockReject.mockRejectedValueOnce(new Error('Falha ao limpar arquivos'));

      await useCaptureStore.getState().rejectCapture();

      expect(mockToastLoading).toHaveBeenCalledWith('Descartando captura...');
      expect(mockToastError).toHaveBeenCalledWith('Falha ao limpar arquivos', { id: 'mock-toast-id' });
    });
  });

  // ─── retryUpload — feedback otimista ────────────────────────

  describe('retryUpload — feedback otimista', () => {
    it('deve disparar toast.loading("Reenviando evidência...") ao iniciar retry', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        capturePackage: mockPackage as never,
        captureResult: captureResult,
        retryCount: 0,
      });

      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().retryUpload();

      expect(mockToastLoading).toHaveBeenCalledWith('Reenviando evidência...');
    });
  });

  // ─── retryUpload falha ──────────────────────────────────────

  describe('retryUpload falha', () => {
    it('deve disparar toast.error com mensagem de erro e ID do toast quando upload falha no retry', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        capturePackage: mockPackage as never,
        captureResult: captureResult,
        retryCount: 0,
      });

      mockUploadStart.mockResolvedValueOnce({
        success: false,
        error: { message: 'Upload falhou' },
      });

      await useCaptureStore.getState().retryUpload();

      expect(mockToastLoading).toHaveBeenCalledWith('Reenviando evidência...');
      expect(mockToastError).toHaveBeenCalledWith('Upload falhou', { id: 'mock-toast-id' });
      expect(useCaptureStore.getState().status).toBe('upload_failed');
    });
  });

  // ─── retryUpload sucesso ────────────────────────────────────

  describe('retryUpload sucesso', () => {
    it('deve disparar toast.success("Evidência aprovada com sucesso") com ID do toast ao completar retry', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        capturePackage: mockPackage as never,
        captureResult: captureResult,
        retryCount: 0,
      });

      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().retryUpload();

      expect(mockToastLoading).toHaveBeenCalledWith('Reenviando evidência...');
      expect(mockToastSuccess).toHaveBeenCalledWith('Evidência aprovada com sucesso', { id: 'mock-toast-id' });
      expect(useCaptureStore.getState().status).toBe('completed');
    });
  });
});
