/** @vitest-environment jsdom */
/**
 * Teste de propriedade: layout dos controles varia com fullscreen.
 *
 * Feature: approval-page-ux-polish, Property 1: Layout dos controles varia corretamente com o modo fullscreen
 *
 * Para qualquer estado do VideoPlayer, se isFullscreen é false, então
 * renderControls(false) produz um container sem posicionamento absoluto;
 * se isFullscreen é true, então renderControls(true) produz um container
 * com posicionamento absoluto e gradiente de fundo.
 *
 * Valida: Requisitos 1.1, 1.3
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { render, cleanup, act } from '@testing-library/react';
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

// Mock do protocolo lexato-capture:// — retorna blob URL vazio para o vídeo
vi.mock('../../shared/types', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual };
});

// Importar PreviewPage após os mocks
import PreviewPage from '../pages/PreviewPage';

// ─── Helpers ────────────────────────────────────────────────────

/** Reseta todos os stores para estado limpo entre iterações */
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


/**
 * Configura a PreviewPage com um vídeo para renderizar o VideoPlayer.
 * Retorna o container renderizado.
 */
function renderPreviewPageWithVideo() {
  useCaptureStore.setState({
    status: 'preview',
    captureType: 'video',
    targetUrl: 'https://example.com',
    captureResult: {
      captureId: 'test-cap-001',
      merkleRoot: 'merkle-root-hash',
      polygonTxHash: '0xabc',
      videoDurationSeconds: 60,
      navigationHistory: [],
    },
  });

  return render(<PreviewPage />);
}

/**
 * Encontra o container de controles do VideoPlayer no DOM.
 * Os controles contêm a barra de atalhos de teclado com texto "Space".
 * Retorna o elemento pai que é o container de renderControls.
 */
function findControlsContainer(container: HTMLElement): HTMLElement | null {
  // Os controles renderizados por renderControls contêm a barra de atalhos
  // com texto "Space" (atalho Play/Pause). O container pai é o div com as classes.
  const kbdElements = container.querySelectorAll('kbd');
  for (const kbd of kbdElements) {
    if (kbd.textContent === 'Space') {
      // O container de renderControls é o ancestral mais próximo que tem
      // as classes de layout (bg-card/80 ou absolute)
      let el = kbd.parentElement;
      while (el) {
        const classes = el.className || '';
        if (classes.includes('bg-card') || classes.includes('absolute')) {
          return el;
        }
        el = el.parentElement;
      }
    }
  }
  return null;
}

// ─── Testes de Propriedade ──────────────────────────────────────

describe('VideoPlayer — Propriedade 1: Layout dos controles varia com fullscreen', () => {
  let originalFullscreenElement: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
    // Salvar o descriptor original de fullscreenElement
    originalFullscreenElement = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
  });

  afterEach(() => {
    cleanup();
    // Restaurar fullscreenElement
    if (originalFullscreenElement) {
      Object.defineProperty(document, 'fullscreenElement', originalFullscreenElement);
    } else {
      // Restaurar para o comportamento padrão (null)
      Object.defineProperty(document, 'fullscreenElement', {
        get: () => null,
        configurable: true,
      });
    }
  });

  /**
   * Feature: approval-page-ux-polish, Property 1: Layout dos controles varia corretamente com o modo fullscreen
   *
   * Para qualquer booleano isFullscreen:
   * Controles do vídeo são sempre renderizados como overlay (absolute)
   * com auto-hide, tanto no modo normal quanto fullscreen.
   *
   * Validates: Requirements 1.1, 1.3
   */
  it('controles do vídeo usam layout overlay em qualquer estado de fullscreen', { timeout: 30_000 }, () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        (isFullscreen) => {
          // Arrange
          cleanup();
          resetStores();

          // Mockar fullscreenElement antes de renderizar
          Object.defineProperty(document, 'fullscreenElement', {
            get: () => isFullscreen ? document.body : null,
            configurable: true,
          });

          const { container } = renderPreviewPageWithVideo();

          // Simular evento fullscreenchange para que o VideoPlayer atualize seu estado
          if (isFullscreen) {
            act(() => {
              document.dispatchEvent(new Event('fullscreenchange'));
            });
          }

          // Localizar o container de controles
          const controlsContainer = findControlsContainer(container);

          if (!controlsContainer) {
            // Se não encontrou controles, o teste falha
            expect(controlsContainer).not.toBeNull();
            return;
          }

          const classes = controlsContainer.className;

          // Controles são sempre overlay (absolute) com gradiente
          expect(classes).toContain('absolute');
          expect(classes).toContain('bg-gradient-to-t');

          cleanup();
        },
      ),
      { numRuns: 100 },
    );
  });
});
