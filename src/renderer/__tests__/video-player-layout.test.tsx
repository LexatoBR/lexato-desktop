/** @vitest-environment jsdom */
/**
 * Testes unitários do layout flex do VideoPlayer.
 *
 * Verifica que o container do vídeo no modo normal usa classes flex corretas
 * e que o elemento <video> não contém max-h-[calc hardcoded.
 *
 * Valida: Requisitos 1.2, 1.4
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { useCaptureStore } from '../stores/capture-store';
import { useFrameStore } from '../stores/frame-store';
import { useCreditsStore } from '../stores/credits-store';
import { useAuthStore } from '../stores/auth-store';
import { useConnectivityStore } from '../stores/connectivity-store';

// ─── Mocks globais (mesmo padrão do teste de propriedade) ───────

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
    credits: {
      consume: vi.fn(),
      check: vi.fn().mockResolvedValue({ balance: 10, expiringCredits: 0, expiringAt: null }),
    },
    auth: {
      getProfile: vi.fn().mockResolvedValue(null),
    },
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

vi.mock('../../shared/types', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual };
});

import PreviewPage from '../pages/PreviewPage';

// ─── Helpers ────────────────────────────────────────────────────

/** Reseta todos os stores para estado limpo */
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
  useFrameStore.getState().reset();
  useCreditsStore.setState({
    balance: 10,
    expiringCredits: 0,
    expiringAt: null,
    isLoading: false,
    error: null,
  });
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    error: null,
  });
  useConnectivityStore.setState({
    status: 'online',
    ultimoOnlineEm: new Date().toISOString(),
    capturaOffline: [],
    recuperacaoVideosPendente: undefined,
    erro: null,
  });
}

/** Renderiza a PreviewPage com status 'preview' e captureType 'video' */
function renderPreviewPageWithVideo() {
  useCaptureStore.setState({
    status: 'preview',
    captureType: 'video',
    targetUrl: 'https://example.com',
    captureResult: {
      captureId: 'test-cap-layout',
      merkleRoot: 'merkle-root-hash',
      polygonTxHash: '0xabc',
      videoDurationSeconds: 60,
      navigationHistory: [],
    },
  });

  return render(<PreviewPage />);
}

// ─── Testes ─────────────────────────────────────────────────────

describe('VideoPlayer — Layout flex do container de vídeo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  /**
   * Validates: Requirement 1.2
   * O container do vídeo no modo normal deve usar flex-1 e min-h-0
   * para acomodar a Controls_Bar sem overflow.
   */
  it('container do vídeo usa classes flex-1 e min-h-0 no modo normal', () => {
    const { container } = renderPreviewPageWithVideo();

    const video = container.querySelector('video[data-testid="preview-video"]');
    expect(video).not.toBeNull();

    // O container pai imediato do vídeo deve ter flex-1 e min-h-0
    const videoParent = video!.closest('.flex-1.min-h-0');
    expect(videoParent).not.toBeNull();
    expect(videoParent!.className).toContain('flex-1');
    expect(videoParent!.className).toContain('min-h-0');
  });

  /**
   * Validates: Requirement 1.4
   * O elemento <video> não deve conter max-h-[calc hardcoded,
   * pois o layout flex cuida do dimensionamento.
   */
  it('elemento <video> não contém max-h-[calc hardcoded', () => {
    const { container } = renderPreviewPageWithVideo();

    const video = container.querySelector('video[data-testid="preview-video"]');
    expect(video).not.toBeNull();

    const classes = video!.className;
    expect(classes).not.toMatch(/max-h-\[calc/);
  });

  /**
   * Validates: Requirements 1.2, 1.4
   * O wrapper do VideoPlayer na PreviewPage deve usar flex flex-col
   * para layout vertical correto.
   */
  it('wrapper do VideoPlayer usa flex flex-col para layout vertical', () => {
    const { container } = renderPreviewPageWithVideo();

    const video = container.querySelector('video[data-testid="preview-video"]');
    expect(video).not.toBeNull();

    // Subir na árvore até encontrar o wrapper com anim-scale-in (wrapper do VideoPlayer)
    let wrapper: HTMLElement | null = video as HTMLElement;
    while (wrapper && !wrapper.className?.includes('anim-scale-in')) {
      wrapper = wrapper.parentElement;
    }

    expect(wrapper).not.toBeNull();
    expect(wrapper!.className).toContain('flex');
    expect(wrapper!.className).toContain('flex-col');
    expect(wrapper!.className).toContain('flex-1');
    expect(wrapper!.className).toContain('min-h-0');
  });
});
