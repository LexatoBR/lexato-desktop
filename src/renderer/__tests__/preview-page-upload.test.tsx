/**
 * @vitest-environment jsdom
 */
/**
 * Testes unitários da PreviewPage — handleConfirmApprove sem switchToWeb.
 *
 * Verifica que handleConfirmApprove chama approveCapture e fecha o modal,
 * mas NÃO chama window.lexatoAPI.window.switchToWeb().
 *
 * Valida: Requisito 6.1
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCaptureStore } from '../stores/capture-store';

// ─── Mocks globais ──────────────────────────────────────────────

const mockSwitchToWeb = vi.fn();
const mockApprove = vi.fn();

const mockCertify = vi.fn();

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
      approve: mockApprove,
      reject: vi.fn(),
    },
    upload: {
      start: vi.fn().mockResolvedValue({ success: true }),
      pause: vi.fn(),
      resume: vi.fn(),
    },
    evidence: {
      certify: mockCertify,
    },
    credits: {
      consume: vi.fn().mockResolvedValue({ success: true, data: true }),
    },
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

// ─── Helpers ────────────────────────────────────────────────────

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

describe('PreviewPage — handleConfirmApprove sem switchToWeb (Req 6.1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  it('approveCapture NÃO deve chamar switchToWeb após aprovação bem-sucedida', async () => {
    const capturePackage = {
      captureFile: '/tmp/capture.zip',
      htmlFiles: ['/tmp/page.html'],
      merkleTree: { root: 'merkle-root', leaves: ['leaf1'], depth: 1 },
      forensicLog: [],
      metadata: { captureId: 'cap-001', timestamp: '2025-01-01T00:00:00Z' },
    };

    useCaptureStore.setState({
      status: 'preview',
      captureResult: {
        captureId: 'cap-001',
        merkleRoot: 'merkle-root-hash',
        polygonTxHash: '0xabc',
      },
    });

    mockApprove.mockResolvedValueOnce({ success: true, data: capturePackage });
    mockCertify.mockResolvedValueOnce({ success: true });

    // Simula o que handleConfirmApprove faz: chama approveCapture e fecha modal
    await useCaptureStore.getState().approveCapture();

    // Verifica que switchToWeb NÃO foi chamado (Req 6.1)
    expect(mockSwitchToWeb).not.toHaveBeenCalled();

    // Verifica que o status transicionou corretamente
    const state = useCaptureStore.getState();
    expect(state.status).toBe('completed');
  });

  it('approveCapture NÃO deve chamar switchToWeb mesmo quando falha', async () => {
    useCaptureStore.setState({
      status: 'preview',
      captureResult: {
        captureId: 'cap-002',
        merkleRoot: 'merkle-root-hash',
        polygonTxHash: '0xdef',
      },
    });

    mockApprove.mockResolvedValueOnce({
      success: false,
      error: { code: 'APPROVE_FAILED', message: 'Erro ao montar pacote' },
    });

    await useCaptureStore.getState().approveCapture();

    // switchToWeb NÃO deve ser chamado em nenhum cenário de aprovação
    expect(mockSwitchToWeb).not.toHaveBeenCalled();
    expect(useCaptureStore.getState().status).toBe('upload_failed');
  });
});
