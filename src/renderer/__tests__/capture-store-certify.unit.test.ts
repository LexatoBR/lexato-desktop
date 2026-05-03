/**
 * Testes unitários do CaptureStore atualizado — fluxo de certificação.
 *
 * Verifica que approveCapture() e retryUpload() usam evidence.certify
 * em vez de credits.consume, e que os códigos HTTP 402, 409, 503
 * são tratados corretamente conforme Requisitos 9.4, 9.5, 9.6, 11.1.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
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

// ─── Fixtures ───────────────────────────────────────────────────

const fakeCaptureResult: CaptureResult = {
  captureId: 'test-capture-id-001',
  merkleRoot: 'abcdef1234567890',
  polygonTxHash: '0xdeadbeef',
};

const fakeCapturePackage: CapturePackage = {
  captureFile: '/tmp/capture.png',
  htmlFiles: ['/tmp/page.mhtml'],
  merkleTree: {
    root: 'abcdef1234567890',
    leaves: [{ type: 'capture', hash: 'abc123', label: 'screenshot' }],
    nodes: [],
    depth: 1,
  },
  forensicLog: [],
  metadata: {
    captureId: 'test-capture-id-001',
    sessionId: '550e8400-e29b-41d4-a716-446655440000',
    userId: '550e8400-e29b-41d4-a716-446655440001',
    captureType: 'screenshot',
    url: 'https://example.com',
    pageTitle: 'Example',
    timestamps: {
      startUTC: '2026-01-01T00:00:00.000Z',
      endUTC: '2026-01-01T00:01:00.000Z',
    },
    resolution: { width: 1920, height: 1080 },
    fileFormat: 'png',
    fileSizeBytes: 102400,
    sha256: 'a'.repeat(64),
    htmlFiles: [],
    environment: {
      os: 'macos',
      osVersion: '14.0',
      electronVersion: '28.0.0',
      appVersion: '1.0.0',
      arch: 'arm64',
      locale: 'pt-BR',
    } as any,
    pisaInitHash: 'b'.repeat(64),
    merkleRoot: 'abcdef1234567890',
    forensicLogHash: 'c'.repeat(64),
  },
};

// ─── Helpers ────────────────────────────────────────────────────

/** Configura o store no estado preview com captureResult pronto para aprovação */
function setupStoreForApproval(): void {
  useCaptureStore.setState({
    status: 'preview',
    captureType: 'screenshot',
    targetUrl: 'https://example.com',
    isLockdownActive: false,
    pisaResult: null,
    uploadProgress: null,
    recordingDuration: 0,
    captureResult: fakeCaptureResult,
    error: null,
    correlationId: 'test-correlation-id',
    capturePackage: null,
    retryCount: 0,
  });
}

/** Configura o store no estado upload_failed com capturePackage para retry */
function setupStoreForRetry(): void {
  useCaptureStore.setState({
    status: 'upload_failed',
    captureType: 'screenshot',
    targetUrl: 'https://example.com',
    isLockdownActive: false,
    pisaResult: null,
    uploadProgress: null,
    recordingDuration: 0,
    captureResult: fakeCaptureResult,
    error: 'Erro anterior',
    correlationId: 'test-correlation-id',
    capturePackage: fakeCapturePackage,
    retryCount: 1,
  });
}

/** Configura mocks de approve e upload para sucesso */
function mockApproveAndUploadSuccess(): void {
  mockApprove.mockResolvedValue({ success: true, data: fakeCapturePackage });
  mockUploadStart.mockResolvedValue({ success: true });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('CaptureStore — Testes unitários do fluxo de certificação', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
  });

  // ─── Req 11.1: approveCapture NÃO chama credits.consume ──────

  describe('approveCapture não chama credits.consume (Req 11.1)', () => {
    it('deve chamar evidence.certify em vez de credits.consume', async () => {
      setupStoreForApproval();
      mockApproveAndUploadSuccess();
      mockEvidenceCertify.mockResolvedValue({
        success: true,
        data: { status: 'processing' },
      });

      await useCaptureStore.getState().approveCapture();

      expect(mockEvidenceCertify).toHaveBeenCalledOnce();
      expect(mockEvidenceCertify).toHaveBeenCalledWith(
        fakeCaptureResult.captureId,
        'approve',
      );
      expect(mockCreditsConsume).not.toHaveBeenCalled();
    });

    it('deve executar a sequência APPROVE -> UPLOAD -> CERTIFY', async () => {
      setupStoreForApproval();
      const callOrder: string[] = [];

      mockApprove.mockImplementation(() => {
        callOrder.push('CAPTURE_APPROVE');
        return Promise.resolve({ success: true, data: fakeCapturePackage });
      });
      mockUploadStart.mockImplementation(() => {
        callOrder.push('UPLOAD_START');
        return Promise.resolve({ success: true });
      });
      mockEvidenceCertify.mockImplementation(() => {
        callOrder.push('EVIDENCE_CERTIFY');
        return Promise.resolve({ success: true, data: { status: 'processing' } });
      });

      await useCaptureStore.getState().approveCapture();

      expect(callOrder).toEqual(['CAPTURE_APPROVE', 'UPLOAD_START', 'EVIDENCE_CERTIFY']);
      expect(useCaptureStore.getState().status).toBe('completed');
    });
  });

  // ─── Req 9.4: HTTP 402 → upload_failed com mensagem ──────────

  describe('Tratamento de erro 402 → upload_failed (Req 9.4)', () => {
    it('approveCapture: 402 transiciona para upload_failed com mensagem de créditos', async () => {
      setupStoreForApproval();
      mockApproveAndUploadSuccess();
      mockEvidenceCertify.mockResolvedValue({
        success: false,
        error: {
          code: 'INSUFFICIENT_CREDITS',
          message: 'Créditos insuficientes',
        },
      });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('upload_failed');
      expect(state.error).toContain('Créditos insuficientes');
    });

    it('retryUpload: 402 transiciona para upload_failed com mensagem de créditos', async () => {
      setupStoreForRetry();
      mockUploadStart.mockResolvedValue({ success: true });
      mockEvidenceCertify.mockResolvedValue({
        success: false,
        error: {
          code: 'INSUFFICIENT_CREDITS',
          message: 'Créditos insuficientes',
        },
      });

      await useCaptureStore.getState().retryUpload();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('upload_failed');
      expect(state.error).toContain('Créditos insuficientes');
    });
  });

  // ─── Req 9.5: HTTP 409 → completed ───────────────────────────

  describe('Tratamento de erro 409 → completed (Req 9.5)', () => {
    it('approveCapture: 409 transiciona para completed (idempotente)', async () => {
      setupStoreForApproval();
      mockApproveAndUploadSuccess();
      mockEvidenceCertify.mockResolvedValue({
        success: false,
        error: {
          code: 'ALREADY_PROCESSED',
          message: 'Evidência já processada',
        },
      });

      await useCaptureStore.getState().approveCapture();

      expect(useCaptureStore.getState().status).toBe('completed');
      expect(useCaptureStore.getState().error).toBeNull();
    });

    it('retryUpload: 409 transiciona para completed (idempotente)', async () => {
      setupStoreForRetry();
      mockUploadStart.mockResolvedValue({ success: true });
      mockEvidenceCertify.mockResolvedValue({
        success: false,
        error: {
          code: 'ALREADY_PROCESSED',
          message: 'Evidência já processada',
        },
      });

      await useCaptureStore.getState().retryUpload();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('completed');
      expect(state.retryCount).toBe(0);
    });
  });

  // ─── Req 9.6: HTTP 503 → retry disponível ────────────────────

  describe('Tratamento de erro 503 → retry disponível (Req 9.6)', () => {
    it('approveCapture: 503 mantém status uploading para retry', async () => {
      setupStoreForApproval();
      mockApproveAndUploadSuccess();
      mockEvidenceCertify.mockResolvedValue({
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Serviço temporariamente indisponível',
        },
      });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      // 503 não transiciona para upload_failed — mantém estado para retry
      expect(state.status).not.toBe('upload_failed');
      expect(state.status).not.toBe('completed');
      // O capturePackage deve estar disponível para retry
      expect(state.capturePackage).not.toBeNull();
    });

    it('retryUpload: 503 não transiciona para upload_failed', async () => {
      setupStoreForRetry();
      mockUploadStart.mockResolvedValue({ success: true });
      mockEvidenceCertify.mockResolvedValue({
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Serviço temporariamente indisponível',
        },
      });

      await useCaptureStore.getState().retryUpload();

      const state = useCaptureStore.getState();
      expect(state.status).not.toBe('upload_failed');
      expect(state.status).not.toBe('completed');
      // capturePackage preservado para nova tentativa
      expect(state.capturePackage).not.toBeNull();
      expect(state.captureResult).not.toBeNull();
    });
  });

  // ─── retryUpload usa evidence.certify ─────────────────────────

  describe('retryUpload usa evidence.certify em vez de credits.consume', () => {
    it('deve chamar evidence.certify e não credits.consume no retry', async () => {
      setupStoreForRetry();
      mockUploadStart.mockResolvedValue({ success: true });
      mockEvidenceCertify.mockResolvedValue({
        success: true,
        data: { status: 'processing' },
      });

      await useCaptureStore.getState().retryUpload();

      expect(mockEvidenceCertify).toHaveBeenCalledOnce();
      expect(mockEvidenceCertify).toHaveBeenCalledWith(
        fakeCaptureResult.captureId,
        'approve',
      );
      expect(mockCreditsConsume).not.toHaveBeenCalled();
      expect(useCaptureStore.getState().status).toBe('completed');
    });
  });
});
