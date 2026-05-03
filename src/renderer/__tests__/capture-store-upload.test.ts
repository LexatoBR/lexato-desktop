/**
 * Testes unitários do CaptureStore — Fluxo de upload pós-aprovação.
 *
 * Cobre a sequência de orquestração do approveCapture (APPROVE → UPLOAD → EVIDENCE_CERTIFY),
 * tratamento de falhas em cada etapa, retryUpload com pacote armazenado,
 * e ações pauseUpload/resumeUpload.
 *
 * Atualizado para refletir o CapturePackage completo com artefatos forenses
 * (htmlFiles, forensicLog, merkleTree, metadata com pisaInitHash/forensicLogHash).
 * A interface IPC (window.lexatoAPI.upload.start) permanece inalterada — a adaptação
 * (busca de navigationHistory e fullpageResult) ocorre no handler UPLOAD_START do main.
 *
 * O passo final do fluxo é EVIDENCE_CERTIFY (window.lexatoAPI.evidence.certify),
 * que substitui o antigo CREDITS_CONSUME. A certificação trata respostas 200, 402,
 * 409 e 503 com transições de estado específicas.
 *
 * Valida: Requisitos 1.1–1.8, 3.1–3.3, 9.1, 9.3–9.6, 11.1
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCaptureStore } from '../stores/capture-store';
import type { CaptureResult } from '@lexato/types';
import type { CapturePackage, MerkleTree, ForensicLogEntry } from '../../shared/types';

// ─── Mocks da API exposta pelo preload ──────────────────────────

const mockApprove = vi.fn();
const mockUploadStart = vi.fn();
const mockUploadPause = vi.fn();
const mockUploadResume = vi.fn();
const mockEvidenceCertify = vi.fn();
const mockReject = vi.fn();
const mockStartPisa = vi.fn();
const mockScreenshot = vi.fn();
const mockStartRecording = vi.fn();
const mockStopRecording = vi.fn();
const mockPauseRecording = vi.fn();
const mockResumeRecording = vi.fn();

const mockUnsubLockdown = vi.fn();
const mockUnsubProgress = vi.fn();
const mockUnsubDuration = vi.fn();

vi.stubGlobal('window', {
  lexatoAPI: {
    capture: {
      startPisa: mockStartPisa,
      screenshot: mockScreenshot,
      startRecording: mockStartRecording,
      stopRecording: mockStopRecording,
      pauseRecording: mockPauseRecording,
      resumeRecording: mockResumeRecording,
      approve: mockApprove,
      reject: mockReject,
    },
    upload: {
      start: mockUploadStart,
      pause: mockUploadPause,
      resume: mockUploadResume,
    },
    evidence: {
      certify: mockEvidenceCertify,
    },
    on: {
      lockdownStatus: () => mockUnsubLockdown,
      captureProgress: () => mockUnsubProgress,
      recordingDuration: () => mockUnsubDuration,
    },
  },
});

// ─── Fixtures ───────────────────────────────────────────────────

/** Merkle Tree completa para testes */
const mockMerkleTree: MerkleTree = {
  root: 'merkle-root-hash',
  leaves: [
    { type: 'capture', hash: 'capture-hash', label: 'original.png' },
    { type: 'html', hash: 'html-hash', label: 'page.mhtml' },
    { type: 'metadata', hash: 'meta-hash', label: 'metadata.json' },
    { type: 'forensic_log', hash: 'log-hash', label: 'forensic-log.json' },
  ],
  nodes: [{ hash: 'node-hash', left: 'capture-hash', right: 'html-hash', level: 1 }],
  depth: 2,
};

/** Log forense com entradas de exemplo */
const mockForensicLog: ForensicLogEntry[] = [
  { type: 'capture_event', data: { timestampUTC: '2026-03-15T10:00:00Z', event: 'session_start' } as any },
  { type: 'capture_event', data: { timestampUTC: '2026-03-15T10:00:05Z', event: 'screenshot_taken' } as any },
];

/** CapturePackage completo com todos os artefatos forenses */
const mockCapturePackage: CapturePackage = {
  captureFile: '/tmp/capture.png',
  htmlFiles: ['/tmp/page.mhtml'],
  merkleTree: mockMerkleTree,
  forensicLog: mockForensicLog,
  metadata: {
    captureId: 'cap-001',
    sessionId: 'session-001',
    userId: 'user-001',
    captureType: 'screenshot',
    url: 'https://example.com',
    pageTitle: 'Example Page',
    timestamps: { startUTC: '2026-03-15T10:00:00Z', endUTC: '2026-03-15T10:00:05Z' },
    resolution: { width: 1920, height: 1080 },
    fileFormat: 'png',
    fileSizeBytes: 102400,
    sha256: 'a'.repeat(64),
    htmlFiles: [{ url: 'https://example.com', sha256: 'b'.repeat(64), fileSizeBytes: 51200, capturedAt: '2026-03-15T10:00:00Z' }],
    environment: {} as any,
    pisaInitHash: 'pisa-init-hash',
    merkleRoot: 'merkle-root-hash',
    forensicLogHash: 'forensic-log-hash',
  } as CapturePackage['metadata'],
  polygonTxHash: '0xabc123',
};

/** CapturePackage para vídeo com artefatos adicionais */
const mockVideoCapturePackage: CapturePackage = {
  captureFile: '/tmp/video.webm',
  htmlFiles: ['/tmp/page1.mhtml', '/tmp/page2.mhtml'],
  merkleTree: mockMerkleTree,
  forensicLog: mockForensicLog,
  metadata: {
    captureId: 'cap-002',
    sessionId: 'session-002',
    userId: 'user-001',
    captureType: 'video',
    url: 'https://example.com',
    pageTitle: 'Example Video',
    timestamps: { startUTC: '2026-03-15T10:00:00Z', endUTC: '2026-03-15T10:00:30Z' },
    resolution: { width: 1920, height: 1080 },
    fileFormat: 'webm',
    fileSizeBytes: 10485760,
    sha256: 'c'.repeat(64),
    htmlFiles: [
      { url: 'https://example.com', sha256: 'd'.repeat(64), fileSizeBytes: 51200, capturedAt: '2026-03-15T10:00:00Z' },
      { url: 'https://other.com', sha256: 'e'.repeat(64), fileSizeBytes: 61440, capturedAt: '2026-03-15T10:00:15Z' },
    ],
    environment: {} as any,
    pisaInitHash: 'pisa-init-hash-video',
    merkleRoot: 'merkle-root-hash',
    forensicLogHash: 'forensic-log-hash-video',
    videoDurationSeconds: 30,
    videoBitrate: 2000000,
    videoCodec: 'vp9',
    audioCodec: 'opus',
  } as CapturePackage['metadata'],
  polygonTxHash: '0xdef456',
};

const captureResult: CaptureResult = {
  captureId: 'cap-001',
  merkleRoot: 'merkle-root-hash',
  polygonTxHash: '0xabc',
};

const videoCaptureResult: CaptureResult = {
  captureId: 'cap-002',
  merkleRoot: 'merkle-root-hash',
  polygonTxHash: '0xdef456',
};

/** Reseta o store para estado limpo entre testes */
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

// ─── Testes ─────────────────────────────────────────────────────

describe('CaptureStore — Fluxo de Upload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  // ─── 5.1: approveCapture happy path ──────────────────────────

  describe('approveCapture — happy path (Req 1.1, 1.2, 9.1, 9.3)', () => {
    it('deve executar sequência APPROVE → UPLOAD → EVIDENCE_CERTIFY → completed', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('completed');
      expect(state.error).toBeNull();
    });

    it('deve chamar CAPTURE_APPROVE com captureId e framePayload', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      const framePayload = { selectedFrames: [{ timestamp: 1.5 }] };
      await useCaptureStore.getState().approveCapture(framePayload as any);

      expect(mockApprove).toHaveBeenCalledWith('cap-001', framePayload);
    });

    it('deve chamar UPLOAD_START com o CapturePackage retornado', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      expect(mockUploadStart).toHaveBeenCalledWith(mockCapturePackage);
    });

    it('deve chamar EVIDENCE_CERTIFY com captureId e ação approve', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      expect(mockEvidenceCertify).toHaveBeenCalledWith('cap-001', 'approve');
    });

    it('deve armazenar capturePackage no state e zerar retryCount', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.capturePackage).toEqual(mockCapturePackage);
      expect(state.retryCount).toBe(0);
    });

    it('deve respeitar a ordem de chamadas IPC: approve → upload → certify', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      const callOrder: string[] = [];
      mockApprove.mockImplementation(() => {
        callOrder.push('approve');
        return Promise.resolve({ success: true, data: mockCapturePackage });
      });
      mockUploadStart.mockImplementation(() => {
        callOrder.push('upload');
        return Promise.resolve({ success: true });
      });
      mockEvidenceCertify.mockImplementation(() => {
        callOrder.push('certify');
        return Promise.resolve({ success: true });
      });

      await useCaptureStore.getState().approveCapture();

      expect(callOrder).toEqual(['approve', 'upload', 'certify']);
    });
  });

  // ─── 5.2: approveCapture com falhas ─────────────────────────

  describe('approveCapture — falhas (Req 1.4, 1.5, 9.4)', () => {
    it('deve transicionar para upload_failed quando CAPTURE_APPROVE falha', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({
        success: false,
        error: { code: 'APPROVE_FAILED', message: 'Sessão expirada' },
      });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('upload_failed');
      expect(state.error).toBe('Sessão expirada');
      expect(mockUploadStart).not.toHaveBeenCalled();
      expect(mockEvidenceCertify).not.toHaveBeenCalled();
    });

    it('deve transicionar para upload_failed quando UPLOAD_START falha, sem certificar', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({
        success: false,
        error: { code: 'UPLOAD_TIMEOUT', message: 'Timeout na conexão' },
      });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('upload_failed');
      expect(state.error).toBe('Timeout na conexão');
      expect(mockEvidenceCertify).not.toHaveBeenCalled();
    });

    it('deve transicionar para upload_failed quando EVIDENCE_CERTIFY retorna erro genérico', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({
        success: false,
        error: { code: 'UNKNOWN_ERROR', message: 'Erro inesperado na certificação' },
      });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('upload_failed');
      expect(state.error).toBe('Erro inesperado na certificação');
    });

    it('deve definir erro quando não há captureResult', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult: null });

      await useCaptureStore.getState().approveCapture();

      expect(useCaptureStore.getState().error).toBe('Nenhuma captura para aprovar');
      expect(mockApprove).not.toHaveBeenCalled();
    });
  });

  // ─── 5.3: retryUpload ────────────────────────────────────────

  describe('retryUpload — reutiliza capturePackage (Req 3.2, 3.3)', () => {
    it('deve chamar UPLOAD_START com o mesmo capturePackage armazenado', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        captureResult,
        capturePackage: mockCapturePackage,
        retryCount: 0,
      });

      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().retryUpload();

      expect(mockUploadStart).toHaveBeenCalledWith(mockCapturePackage);
    });

    it('deve incrementar retryCount a cada tentativa', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        captureResult,
        capturePackage: mockCapturePackage,
        retryCount: 1,
      });

      // Captura o retryCount durante a chamada de upload
      let retryCountDuringUpload: number | null = null;
      mockUploadStart.mockImplementation(() => {
        retryCountDuringUpload = useCaptureStore.getState().retryCount;
        return Promise.resolve({ success: true });
      });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().retryUpload();

      expect(retryCountDuringUpload).toBe(2);
    });

    it('deve transicionar para completed após retry bem-sucedido', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        captureResult,
        capturePackage: mockCapturePackage,
        retryCount: 2,
      });

      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().retryUpload();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('completed');
      expect(state.retryCount).toBe(0);
    });

    it('deve transicionar para upload_failed quando retry falha', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        captureResult,
        capturePackage: mockCapturePackage,
        retryCount: 1,
      });

      mockUploadStart.mockResolvedValueOnce({
        success: false,
        error: { code: 'NETWORK_ERROR', message: 'Sem conexão' },
      });

      await useCaptureStore.getState().retryUpload();

      const state = useCaptureStore.getState();
      expect(state.status).toBe('upload_failed');
      expect(state.error).toBe('Sem conexão');
    });

    it('deve definir erro quando não há capturePackage para retry', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        captureResult,
        capturePackage: null,
        retryCount: 0,
      });

      await useCaptureStore.getState().retryUpload();

      expect(useCaptureStore.getState().error).toBe('Nenhum pacote disponível para retry');
      expect(mockUploadStart).not.toHaveBeenCalled();
    });
  });

  // ─── 5.4: pauseUpload e resumeUpload ─────────────────────────

  describe('pauseUpload e resumeUpload (Req 2.7, 2.8)', () => {
    it('pauseUpload deve chamar window.lexatoAPI.upload.pause()', () => {
      useCaptureStore.setState({ status: 'uploading' });

      useCaptureStore.getState().pauseUpload();

      expect(mockUploadPause).toHaveBeenCalledOnce();
    });

    it('resumeUpload deve chamar window.lexatoAPI.upload.resume()', () => {
      useCaptureStore.setState({ status: 'uploading' });

      useCaptureStore.getState().resumeUpload();

      expect(mockUploadResume).toHaveBeenCalledOnce();
    });
  });

  // ─── 5.5: CapturePackage com artefatos forenses ──────────────

  describe('approveCapture — CapturePackage com artefatos forenses', () => {
    it('deve enviar CapturePackage completo com merkleTree, forensicLog e htmlFiles', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      // O CapturePackage enviado ao UPLOAD_START deve conter todos os artefatos
      const sentPackage = mockUploadStart.mock.calls[0][0] as CapturePackage;
      expect(sentPackage.merkleTree).toEqual(mockMerkleTree);
      expect(sentPackage.forensicLog).toEqual(mockForensicLog);
      expect(sentPackage.htmlFiles).toEqual(['/tmp/page.mhtml']);
      expect(sentPackage.metadata.pisaInitHash).toBe('pisa-init-hash');
      expect(sentPackage.metadata.forensicLogHash).toBe('forensic-log-hash');
      expect(sentPackage.polygonTxHash).toBe('0xabc123');
    });

    it('deve enviar CapturePackage de vídeo com múltiplos htmlFiles', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult: videoCaptureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockVideoCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      const sentPackage = mockUploadStart.mock.calls[0][0] as CapturePackage;
      expect(sentPackage.htmlFiles).toHaveLength(2);
      expect(sentPackage.metadata.captureType).toBe('video');
      expect(sentPackage.metadata.videoDurationSeconds).toBe(30);
      expect(sentPackage.metadata.htmlFiles).toHaveLength(2);
    });

    it('deve armazenar CapturePackage completo no state para retry', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });

      mockApprove.mockResolvedValueOnce({ success: true, data: mockCapturePackage });
      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().approveCapture();

      const state = useCaptureStore.getState();
      expect(state.capturePackage).toBeDefined();
      expect(state.capturePackage!.merkleTree.root).toBe('merkle-root-hash');
      expect(state.capturePackage!.forensicLog).toHaveLength(2);
      expect(state.capturePackage!.metadata.pisaInitHash).toBe('pisa-init-hash');
    });

    it('deve reutilizar CapturePackage completo no retryUpload', async () => {
      useCaptureStore.setState({
        status: 'upload_failed',
        captureResult,
        capturePackage: mockCapturePackage,
        retryCount: 0,
      });

      mockUploadStart.mockResolvedValueOnce({ success: true });
      mockEvidenceCertify.mockResolvedValueOnce({ success: true });

      await useCaptureStore.getState().retryUpload();

      const sentPackage = mockUploadStart.mock.calls[0][0] as CapturePackage;
      expect(sentPackage.merkleTree).toEqual(mockMerkleTree);
      expect(sentPackage.forensicLog).toEqual(mockForensicLog);
      expect(sentPackage.htmlFiles).toEqual(['/tmp/page.mhtml']);
      expect(sentPackage.polygonTxHash).toBe('0xabc123');
    });
  });
});
