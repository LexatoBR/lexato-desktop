/** @vitest-environment jsdom */
/**
 * Teste de propriedade: banner de revisão visível se e somente se status é "preview".
 *
 * Feature: approval-page-ux-polish, Property 4: Banner de revisão é visível se e somente se status é "preview"
 *
 * Para qualquer estado da PreviewPage, o ReviewGuideBanner deve estar presente
 * no DOM renderizado se e somente se status === 'preview'.
 *
 * Valida: Requisitos 3.1, 3.5
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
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


// ─── Tipos ──────────────────────────────────────────────────────

/** Status válidos para teste — 'idle' não renderiza a PreviewPage (redireciona) */
type TestableStatus = 'preview' | 'uploading' | 'completed' | 'rejected';

// ─── Helpers ────────────────────────────────────────────────────

/** Texto do banner que confirma sua presença no DOM */
const BANNER_TEXT = 'Revise sua captura antes de prosseguir';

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
 * Configura o store e renderiza a PreviewPage com o status fornecido.
 * Para status diferentes de 'preview', captureResult precisa estar preenchido
 * para que a página renderize conteúdo.
 */
function renderPreviewPageWithStatus(status: TestableStatus) {
  useCaptureStore.setState({
    status,
    captureType: 'screenshot',
    targetUrl: 'https://example.com',
    captureResult: {
      captureId: 'test-cap-001',
      merkleRoot: 'merkle-root-hash',
      polygonTxHash: '0xabc',
      videoDurationSeconds: 0,
      navigationHistory: [],
    },
  });

  return render(<PreviewPage />);
}

// ─── Testes de Propriedade ──────────────────────────────────────

describe('ReviewGuideBanner — Propriedade 4: Banner visível se e somente se status é "preview"', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  /**
   * Feature: approval-page-ux-polish, Property 4: Banner de revisão é visível se e somente se status é "preview"
   *
   * Para qualquer status testável (preview, uploading, completed, rejected):
   * - Se status === 'preview': o banner com texto orientativo DEVE estar presente no DOM
   * - Se status !== 'preview': o banner NÃO DEVE estar presente no DOM
   *
   * Validates: Requirements 3.1, 3.5
   */
  it('banner de revisão está presente no DOM se e somente se status é "preview"', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant('preview' as TestableStatus),
          fc.constant('uploading' as TestableStatus),
          fc.constant('completed' as TestableStatus),
          fc.constant('rejected' as TestableStatus),
        ),
        (status) => {
          // Arrange — limpar renderização anterior e resetar stores
          cleanup();
          resetStores();

          // Act — renderizar a PreviewPage com o status gerado
          renderPreviewPageWithStatus(status);

          // Assert — verificar presença/ausência do banner
          const bannerElement = screen.queryByText(BANNER_TEXT);

          if (status === 'preview') {
            // Requisito 3.1: banner DEVE estar visível quando status é "preview"
            expect(bannerElement).not.toBeNull();
            expect(bannerElement).toBeDefined();
          } else {
            // Requisito 3.5: banner DEVE estar oculto para outros status
            expect(bannerElement).toBeNull();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});


// ─── Propriedade 5 ──────────────────────────────────────────────

describe('ReviewGuideBanner — Propriedade 5: Dispensa do banner é idempotente na sessão', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  /**
   * Feature: approval-page-ux-polish, Property 5: Dispensa do banner é idempotente na sessão
   *
   * Após clicar no botão de fechar, re-renderizações subsequentes (sem desmontagem)
   * mantêm o banner oculto. O número de re-renderizações é gerado aleatoriamente (1-5).
   *
   * Validates: Requirements 3.3
   */
  it('após dispensa, re-renderizações sem desmontagem mantêm o banner oculto', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        (rerenderCount) => {
          // Arrange — limpar renderização anterior e resetar stores
          cleanup();
          resetStores();

          // Configurar status 'preview' para que o banner apareça
          useCaptureStore.setState({
            status: 'preview',
            captureType: 'screenshot',
            targetUrl: 'https://example.com',
            captureResult: {
              captureId: 'test-cap-001',
              merkleRoot: 'merkle-root-hash',
              polygonTxHash: '0xabc',
              videoDurationSeconds: 0,
              navigationHistory: [],
            },
          });

          // Act — renderizar a PreviewPage
          const { rerender } = render(<PreviewPage />);

          // Verificar que o banner está visível antes da dispensa
          const bannerAntes = screen.queryByText(BANNER_TEXT);
          expect(bannerAntes).not.toBeNull();

          // Dispensar o banner clicando no botão "Entendi"
          const botaoEntendi = screen.getByRole('button', { name: 'Entendi' });
          fireEvent.click(botaoEntendi);

          // Verificar que o banner desapareceu após o clique
          expect(screen.queryByText(BANNER_TEXT)).toBeNull();

          // Re-renderizar N vezes sem desmontar — o banner deve permanecer oculto
          for (let i = 0; i < rerenderCount; i++) {
            rerender(<PreviewPage />);
            expect(screen.queryByText(BANNER_TEXT)).toBeNull();
          }
        },
      ),
      // numRuns reduzido: cada iteração renderiza a PreviewPage completa (pesada).
      // 20 execuções cobrem bem o espaço de 1-5 re-renderizações.
      { numRuns: 20 },
    );
  }, 30_000);
});


// ─── Propriedade 6 ──────────────────────────────────────────────

describe('ReviewGuideBanner — Propriedade 6: Banner inclui orientação de frames para capturas de vídeo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  // Feature: approval-page-ux-polish, Property 6: Banner inclui orientação de frames para capturas de vídeo
  /**
   * Para qualquer captureType gerado aleatoriamente ('screenshot' ou 'video'),
   * quando o status é 'preview':
   * - Se captureType === 'video': o banner DEVE conter texto sobre frames marcados
   * - Se captureType === 'screenshot': o banner NÃO DEVE conter esse texto
   *
   * **Validates: Requirements 3.6**
   */
  it('banner contém orientação de frames se e somente se captureType é "video"', () => {
    const FRAMES_TEXT = 'Você também pode revisar e ajustar os frames marcados na timeline antes de aprovar.';

    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant('screenshot' as const),
          fc.constant('video' as const),
        ),
        (captureType) => {
          // Arrange — limpar renderização anterior e resetar stores
          cleanup();
          resetStores();

          // Configurar status 'preview' com o captureType gerado
          useCaptureStore.setState({
            status: 'preview',
            captureType,
            targetUrl: 'https://example.com',
            captureResult: {
              captureId: 'test-cap-001',
              merkleRoot: 'merkle-root-hash',
              polygonTxHash: '0xabc',
              videoDurationSeconds: captureType === 'video' ? 30 : 0,
              navigationHistory: [],
            },
          });

          // Act — renderizar a PreviewPage
          render(<PreviewPage />);

          // Assert — verificar presença condicional do texto sobre frames
          const framesElement = screen.queryByText(FRAMES_TEXT, { exact: false });

          if (captureType === 'video') {
            // Requisito 3.6: banner DEVE incluir orientação sobre frames para vídeo
            expect(framesElement).not.toBeNull();
          } else {
            // Para screenshot, o texto sobre frames NÃO deve estar presente
            expect(framesElement).toBeNull();
          }
        },
      ),
      { numRuns: 100 },
    );
  }, 30_000);
});
