/** @vitest-environment jsdom */
/**
 * Testes unitários da FrameList — comportamento do botão de remoção.
 *
 * Verifica:
 * - Clique no botão de lixeira não dispara onSeek (stopPropagation)
 * - Classes CSS do botão: text-white/25 padrão, sem opacity-0
 * - Ícone renderizado é Trash2 (SVG presente no botão)
 *
 * Valida: Requisitos 2.3, 2.4
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCaptureStore } from '../stores/capture-store';
import { useFrameStore } from '../stores/frame-store';
import { useCreditsStore } from '../stores/credits-store';
import { useAuthStore } from '../stores/auth-store';
import { useConnectivityStore } from '../stores/connectivity-store';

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

// Importar PreviewPage após os mocks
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

/** Frames de teste fixos para testes unitários */
const testFrames = [
  {
    id: 'frame-001',
    timestamp: 5.5,
    selectedAt: new Date().toISOString(),
    selectedBy: 'desktop-user',
    isAutomatic: false,
  },
  {
    id: 'frame-002',
    timestamp: 30.0,
    selectedAt: new Date().toISOString(),
    selectedBy: 'desktop-user',
    isAutomatic: true,
  },
  {
    id: 'frame-003',
    timestamp: 120.75,
    selectedAt: new Date().toISOString(),
    selectedBy: 'desktop-user',
    isAutomatic: false,
  },
];

/** Configura stores para renderizar PreviewPage com vídeo em modo preview */
function setupPreviewWithFrames(): void {
  useCaptureStore.setState({
    status: 'preview',
    captureType: 'video',
    targetUrl: 'https://example.com',
    captureResult: {
      captureId: 'test-cap-001',
      merkleRoot: 'merkle-root-hash',
      polygonTxHash: '0xabc',
      videoDurationSeconds: 300,
      navigationHistory: [],
    },
  });

  useFrameStore.setState({
    mode: 'manual',
    frames: testFrames,
    limits: { maxFrames: 100, minIntervalSeconds: 0.5 },
  });
}

// ─── Testes Unitários ───────────────────────────────────────────

describe('FrameList — Testes unitários do botão de remoção', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  /**
   * Requisito 2.3: Clique no botão de lixeira não dispara seek do vídeo.
   * O stopPropagation impede que o clique na lixeira propague para a linha,
   * que normalmente dispara onSeek(frame.timestamp).
   */
  it('clique no botão de lixeira não dispara seek do vídeo (stopPropagation)', async () => {
    setupPreviewWithFrames();
    const user = userEvent.setup();
    const { container } = render(<PreviewPage />);

    // Localizar o primeiro botão de remoção
    const removeButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remover frame em 00:00:05"]',
    );
    expect(removeButton).not.toBeNull();

    // Capturar o estado do vídeo antes do clique
    const videoElement = container.querySelector<HTMLVideoElement>('video');

    // O frame-001 tem timestamp 5.5 — se o seek fosse disparado,
    // o vídeo teria currentTime alterado. Verificamos que o frame é removido
    // mas o vídeo não sofre seek.
    const initialTime = videoElement?.currentTime ?? 0;

    await user.click(removeButton!);

    // O frame deve ter sido removido do store
    const framesAfter = useFrameStore.getState().frames;
    expect(framesAfter.find((f) => f.id === 'frame-001')).toBeUndefined();

    // O vídeo não deve ter sofrido seek (currentTime inalterado)
    expect(videoElement?.currentTime ?? 0).toBe(initialTime);
  });

  /**
   * Requisito 2.4: Classes CSS do botão de remoção.
   * O botão deve ter text-white/25 no estado padrão e não deve ter opacity-0.
   */
  it('botão de remoção tem classes CSS corretas: text-white/25 e sem opacity-0', () => {
    setupPreviewWithFrames();
    const { container } = render(<PreviewPage />);

    const removeButtons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Remover frame em"]',
    );

    expect(removeButtons.length).toBe(testFrames.length);

    removeButtons.forEach((button) => {
      // Deve conter text-white/25 (estilo sutil padrão)
      expect(button.className).toContain('text-white/25');

      // Não deve conter opacity-0 (sempre visível)
      expect(button.className).not.toContain('opacity-0');
    });
  });

  /**
   * Requisito 2.1/2.4: O ícone renderizado é Trash2 (SVG), não X.
   * Lucide React renderiza ícones como SVGs dentro do botão.
   */
  it('botão de remoção contém ícone SVG (Trash2)', () => {
    setupPreviewWithFrames();
    const { container } = render(<PreviewPage />);

    const removeButtons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Remover frame em"]',
    );

    expect(removeButtons.length).toBe(testFrames.length);

    removeButtons.forEach((button) => {
      const svg = button.querySelector('svg');
      expect(svg).not.toBeNull();

      // O SVG deve ter as classes de tamanho h-3 w-3 (conforme design)
      expect(svg?.classList.contains('h-3')).toBe(true);
      expect(svg?.classList.contains('w-3')).toBe(true);
    });
  });
});
