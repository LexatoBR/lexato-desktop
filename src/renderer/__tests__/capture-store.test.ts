/**
 * Testes unitários para CaptureStore (Zustand).
 *
 * Valida: Requisitos 7.1, 8.1, 10.1
 * - Captura de screenshot com hash e Merkle Tree (7.1)
 * - Gravação de vídeo VP9 com controles (8.1)
 * - Prévia e aprovação/rejeição da captura (10.1)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCaptureStore } from '../stores/capture-store';
import type { CaptureResult, UploadProgress } from '@lexato/types';
import type { PISAResult } from '../../shared/types';

// ─── Mock da API exposta pelo preload ───────────────────────────

const mockStartPisa = vi.fn<(config: { url: string; captureType: 'screenshot' | 'video' }) => Promise<PISAResult>>();
const mockScreenshot = vi.fn<() => Promise<CaptureResult>>();
const mockStartRecording = vi.fn<() => Promise<void>>();
const mockStopRecording = vi.fn<() => Promise<CaptureResult>>();
const mockPauseRecording = vi.fn<() => Promise<void>>();
const mockResumeRecording = vi.fn<() => Promise<void>>();
const mockApprove = vi.fn();
const mockReject = vi.fn();
const mockUploadStart = vi.fn();
const mockEvidenceCertify = vi.fn();

// Callbacks registrados pelos listeners IPC
let lockdownCallback: ((active: boolean) => void) | null = null;
let progressCallback: ((progress: UploadProgress) => void) | null = null;
let durationCallback: ((seconds: number) => void) | null = null;

const mockUnsubLockdown = vi.fn();
const mockUnsubProgress = vi.fn();
const mockUnsubDuration = vi.fn();

vi.stubGlobal('window', {
  lexatoAPI: {
    capture: {
      startPisa: (config: { url: string; captureType: 'screenshot' | 'video' }) => mockStartPisa(config),
      screenshot: () => mockScreenshot(),
      startRecording: () => mockStartRecording(),
      stopRecording: () => mockStopRecording(),
      pauseRecording: () => mockPauseRecording(),
      resumeRecording: () => mockResumeRecording(),
      approve: (...args: unknown[]) => mockApprove(...args),
      reject: (...args: unknown[]) => mockReject(...args),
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
      lockdownStatus: (cb: (active: boolean) => void) => {
        lockdownCallback = cb;
        return mockUnsubLockdown;
      },
      captureProgress: (cb: (progress: UploadProgress) => void) => {
        progressCallback = cb;
        return mockUnsubProgress;
      },
      recordingDuration: (cb: (seconds: number) => void) => {
        durationCallback = cb;
        return mockUnsubDuration;
      },
    },
  },
});

// ─── Helpers ────────────────────────────────────────────────────

/** Resultado PISA de sucesso para reutilização nos testes */
const pisaOk: PISAResult = {
  status: 'PISA_OK',
  initHash: 'abc123',
  metadata: {
    os: 'darwin',
    osVersion: '14.0',
    arch: 'arm64',
    screenResolution: '1920x1080',
    timezone: 'America/Sao_Paulo',
    locale: 'pt-BR',
    lexatoVersion: '1.0.0',
    electronVersion: '40.0.0',
    chromiumVersion: '144.0.0',
    nodeVersion: '22.0.0',
    v8Version: '12.0.0',
    timestampUTC: '2025-01-01T00:00:00Z',
  },
  ntpOffset: 50,
  stepHashes: { connectivity: 'h1', executable: 'h2' },
};

/** Resultado PISA de falha */
const pisaFail: PISAResult = {
  status: 'PISA_FALHA',
  errorCode: 'PISA_CONNECTIVITY',
  errorMessage: 'Sem conexão com a API Lexato',
  initHash: '',
  metadata: pisaOk.metadata,
  ntpOffset: 0,
  stepHashes: {},
};

/** Resultado de captura para reutilização */
const captureResult: CaptureResult = {
  captureId: 'cap-001',
  merkleRoot: 'merkle-root-hash',
  polygonTxHash: '0xabc',
};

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
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('CaptureStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
    lockdownCallback = null;
    progressCallback = null;
    durationCallback = null;
  });

  // ─── Estado inicial ─────────────────────────────────────────

  describe('estado inicial', () => {
    it('deve iniciar com status idle e campos vazios', () => {
      const state = useCaptureStore.getState();

      expect(state.status).toBe('idle');
      expect(state.captureType).toBeNull();
      expect(state.targetUrl).toBe('');
      expect(state.isLockdownActive).toBe(false);
      expect(state.pisaResult).toBeNull();
      expect(state.uploadProgress).toBeNull();
      expect(state.recordingDuration).toBe(0);
      expect(state.captureResult).toBeNull();
      expect(state.error).toBeNull();
    });
  });

  // ─── startCapture ───────────────────────────────────────────

  describe('startCapture', () => {
    it('deve executar PISA e transicionar para capturing (screenshot)', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaOk);

      await useCaptureStore.getState().startCapture({ url: 'https://example.com', captureType: 'screenshot' });

      const state = useCaptureStore.getState();
      expect(state.status).toBe('capturing');
      expect(state.captureType).toBe('screenshot');
      expect(state.targetUrl).toBe('https://example.com');
      expect(state.pisaResult).toEqual(pisaOk);
      expect(state.error).toBeNull();
    });

    it('deve executar PISA e transicionar para recording (vídeo)', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaOk);

      await useCaptureStore.getState().startCapture({ url: 'https://example.com', captureType: 'video' });

      const state = useCaptureStore.getState();
      expect(state.status).toBe('recording');
      expect(state.captureType).toBe('video');
    });

    it('deve definir status pisa_running durante execução do PISA', async () => {
      let statusDuringPisa: string | null = null;

      mockStartPisa.mockImplementationOnce(() => {
        statusDuringPisa = useCaptureStore.getState().status;
        return Promise.resolve(pisaOk);
      });

      await useCaptureStore.getState().startCapture({ url: 'https://example.com', captureType: 'screenshot' });

      expect(statusDuringPisa).toBe('pisa_running');
    });

    it('deve transicionar para pisa_failed quando PISA retorna PISA_FALHA', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaFail);

      await useCaptureStore.getState().startCapture({ url: 'https://example.com', captureType: 'screenshot' });

      const state = useCaptureStore.getState();
      expect(state.status).toBe('pisa_failed');
      expect(state.pisaResult).toEqual(pisaFail);
      expect(state.error).toBe('Sem conexão com a API Lexato');
    });

    it('deve tratar exceção no PISA', async () => {
      mockStartPisa.mockRejectedValueOnce(new Error('IPC desconectado'));

      await useCaptureStore.getState().startCapture({ url: 'https://example.com', captureType: 'screenshot' });

      const state = useCaptureStore.getState();
      expect(state.status).toBe('pisa_failed');
      expect(state.error).toBe('IPC desconectado');
    });

    it('deve limpar estado anterior ao iniciar nova captura', async () => {
      useCaptureStore.setState({
        error: 'Erro anterior',
        captureResult: captureResult,
        uploadProgress: { totalParts: 10, completedParts: 5, failedParts: 0, bytesUploaded: 500, totalBytes: 1000, percentage: 50 },
        recordingDuration: 120,
      });

      mockStartPisa.mockResolvedValueOnce(pisaOk);
      await useCaptureStore.getState().startCapture({ url: 'https://new.com', captureType: 'screenshot' });

      const state = useCaptureStore.getState();
      expect(state.error).toBeNull();
      expect(state.captureResult).toBeNull();
      expect(state.uploadProgress).toBeNull();
      expect(state.recordingDuration).toBe(0);
    });
  });

  // ─── takeScreenshot (Req 7.1) ─────────────────────────────────

  describe('takeScreenshot', () => {
    it('deve capturar screenshot e transicionar para preview', async () => {
      mockScreenshot.mockResolvedValueOnce(captureResult);

      await useCaptureStore.getState().takeScreenshot();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('preview');
      expect(state.captureResult).toEqual(captureResult);
    });

    it('deve definir status processing_hash durante captura', async () => {
      let statusDuringCapture: string | null = null;

      mockScreenshot.mockImplementationOnce(() => {
        statusDuringCapture = useCaptureStore.getState().status;
        return Promise.resolve(captureResult);
      });

      await useCaptureStore.getState().takeScreenshot();

      expect(statusDuringCapture).toBe('processing_hash');
    });

    it('deve tratar exceção na captura de screenshot', async () => {
      mockScreenshot.mockRejectedValueOnce(new Error('Falha ao capturar viewport'));

      await useCaptureStore.getState().takeScreenshot();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('capturing');
      expect(state.error).toBe('Falha ao capturar viewport');
    });
  });

  // ─── Gravação de vídeo (Req 8.1) ─────────────────────────────

  describe('startRecording', () => {
    it('deve iniciar gravação e definir status recording', async () => {
      mockStartRecording.mockResolvedValueOnce(undefined);

      await useCaptureStore.getState().startRecording();

      expect(useCaptureStore.getState().status).toBe('recording');
      expect(useCaptureStore.getState().recordingDuration).toBe(0);
    });

    it('deve tratar exceção ao iniciar gravação', async () => {
      mockStartRecording.mockRejectedValueOnce(new Error('MediaRecorder indisponível'));

      await useCaptureStore.getState().startRecording();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('capturing');
      expect(state.error).toBe('MediaRecorder indisponível');
    });
  });

  describe('stopRecording', () => {
    it('deve parar gravação e transicionar para preview', async () => {
      useCaptureStore.setState({ status: 'recording' });
      mockStopRecording.mockResolvedValueOnce(captureResult);

      await useCaptureStore.getState().stopRecording();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('preview');
      expect(state.captureResult).toEqual(captureResult);
    });

    it('deve tratar exceção ao parar gravação', async () => {
      useCaptureStore.setState({ status: 'recording' });
      mockStopRecording.mockRejectedValueOnce(new Error('Erro ao finalizar WebM'));

      await useCaptureStore.getState().stopRecording();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('recording');
      expect(state.error).toBe('Erro ao finalizar WebM');
    });
  });

  describe('pauseRecording', () => {
    it('deve pausar gravação e definir status recording_paused', async () => {
      useCaptureStore.setState({ status: 'recording' });
      mockPauseRecording.mockResolvedValueOnce(undefined);

      await useCaptureStore.getState().pauseRecording();

      expect(useCaptureStore.getState().status).toBe('recording_paused');
    });

    it('deve tratar exceção ao pausar gravação', async () => {
      mockPauseRecording.mockRejectedValueOnce(new Error('Não é possível pausar'));

      await useCaptureStore.getState().pauseRecording();

      expect(useCaptureStore.getState().error).toBe('Não é possível pausar');
    });
  });

  describe('resumeRecording', () => {
    it('deve retomar gravação e definir status recording', async () => {
      useCaptureStore.setState({ status: 'recording_paused' });
      mockResumeRecording.mockResolvedValueOnce(undefined);

      await useCaptureStore.getState().resumeRecording();

      expect(useCaptureStore.getState().status).toBe('recording');
    });

    it('deve tratar exceção ao retomar gravação', async () => {
      mockResumeRecording.mockRejectedValueOnce(new Error('Gravação corrompida'));

      await useCaptureStore.getState().resumeRecording();

      expect(useCaptureStore.getState().error).toBe('Gravação corrompida');
    });
  });

  // ─── approveCapture (Req 10.1) ────────────────────────────────

  describe('approveCapture', () => {
    it('deve aprovar captura e transicionar para completed', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });
      mockApprove.mockResolvedValueOnce({ success: true, data: { captureFile: '/tmp/cap.png' } });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('completed');
      expect(mockApprove).toHaveBeenCalledWith('cap-001', undefined);
    });

    it('deve definir erro quando não há captura para aprovar', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult: null });

      await useCaptureStore.getState().approveCapture();

      expect(useCaptureStore.getState().error).toBe('Nenhuma captura para aprovar');
      expect(mockApprove).not.toHaveBeenCalled();
    });

    it('deve transicionar para upload_failed em caso de erro', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });
      mockApprove.mockResolvedValueOnce({
        success: false,
        error: { code: 'APPROVE_FAILED', message: 'Falha no upload' },
      });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('upload_failed');
      expect(state.error).toBe('Falha no upload');
    });

    it('deve definir status uploading durante aprovação', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });
      let statusDuringUpload: string | null = null;

      mockApprove.mockResolvedValueOnce({ success: true, data: { captureFile: '/tmp/cap.png' } });
      mockUploadStart.mockImplementationOnce(() => {
        statusDuringUpload = useCaptureStore.getState().status;
        return Promise.resolve({ success: true });
      });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      expect(statusDuringUpload).toBe('uploading');
    });
  });

  // ─── rejectCapture (Req 10.1) ─────────────────────────────────

  describe('rejectCapture', () => {
    it('deve rejeitar captura e transicionar para rejected', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });
      mockReject.mockResolvedValueOnce(undefined);

      await useCaptureStore.getState().rejectCapture();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('rejected');
      expect(mockReject).toHaveBeenCalledWith('cap-001', undefined, undefined);
    });

    it('deve limpar estado ao rejeitar (exceto status)', async () => {
      useCaptureStore.setState({
        status: 'preview',
        captureResult,
        captureType: 'screenshot',
        targetUrl: 'https://example.com',
        pisaResult: pisaOk,
      });
      mockReject.mockResolvedValueOnce(undefined);

      await useCaptureStore.getState().rejectCapture();

      const state = useCaptureStore.getState();
      expect(state.captureType).toBeNull();
      expect(state.targetUrl).toBe('');
      expect(state.pisaResult).toBeNull();
      expect(state.captureResult).toBeNull();
    });

    it('deve tratar exceção ao rejeitar captura', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });
      mockReject.mockRejectedValueOnce(new Error('Falha ao limpar arquivos'));

      await useCaptureStore.getState().rejectCapture();

      expect(useCaptureStore.getState().error).toBe('Falha ao limpar arquivos');
    });

    it('deve funcionar mesmo sem captureResult', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult: null });
      mockReject.mockResolvedValueOnce(undefined);

      await useCaptureStore.getState().rejectCapture();

      expect(useCaptureStore.getState().status).toBe('rejected');
      expect(mockReject).toHaveBeenCalledWith('', undefined, undefined);
    });
  });

  // ─── Listeners IPC (eventos do main process) ─────────────────

  describe('subscribeToMainEvents', () => {
    it('deve registrar listeners e retornar função de cleanup', () => {
      const unsubscribe = useCaptureStore.getState().subscribeToMainEvents();

      expect(lockdownCallback).toBeTypeOf('function');
      expect(progressCallback).toBeTypeOf('function');
      expect(durationCallback).toBeTypeOf('function');

      unsubscribe();

      expect(mockUnsubLockdown).toHaveBeenCalledOnce();
      expect(mockUnsubProgress).toHaveBeenCalledOnce();
      expect(mockUnsubDuration).toHaveBeenCalledOnce();
    });

    it('deve atualizar isLockdownActive via evento lockdown:status', () => {
      useCaptureStore.getState().subscribeToMainEvents();

      lockdownCallback!(true);
      expect(useCaptureStore.getState().isLockdownActive).toBe(true);

      lockdownCallback!(false);
      expect(useCaptureStore.getState().isLockdownActive).toBe(false);
    });

    it('deve atualizar uploadProgress via evento capture:progress', () => {
      useCaptureStore.getState().subscribeToMainEvents();

      const progress: UploadProgress = {
        totalParts: 10,
        completedParts: 3,
        failedParts: 0,
        bytesUploaded: 24_000_000,
        totalBytes: 80_000_000,
        percentage: 30,
      };

      progressCallback!(progress);

      expect(useCaptureStore.getState().uploadProgress).toEqual(progress);
    });

    it('deve atualizar recordingDuration via evento recording:duration', () => {
      useCaptureStore.getState().subscribeToMainEvents();

      durationCallback!(45);
      expect(useCaptureStore.getState().recordingDuration).toBe(45);

      durationCallback!(120);
      expect(useCaptureStore.getState().recordingDuration).toBe(120);
    });
  });

  // ─── reset ────────────────────────────────────────────────────

  describe('reset', () => {
    it('deve restaurar todos os campos para estado inicial', () => {
      useCaptureStore.setState({
        status: 'completed',
        captureType: 'screenshot',
        targetUrl: 'https://example.com',
        isLockdownActive: true,
        pisaResult: pisaOk,
        uploadProgress: { totalParts: 1, completedParts: 1, failedParts: 0, bytesUploaded: 100, totalBytes: 100, percentage: 100 },
        recordingDuration: 300,
        captureResult,
        error: 'Algum erro',
      });

      useCaptureStore.getState().reset();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('idle');
      expect(state.captureType).toBeNull();
      expect(state.targetUrl).toBe('');
      expect(state.isLockdownActive).toBe(false);
      expect(state.pisaResult).toBeNull();
      expect(state.uploadProgress).toBeNull();
      expect(state.recordingDuration).toBe(0);
      expect(state.captureResult).toBeNull();
      expect(state.error).toBeNull();
    });
  });
});
