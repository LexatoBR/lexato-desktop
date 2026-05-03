/** @vitest-environment jsdom */
/**
 * Testes unitários do ReviewGuideBanner.
 *
 * Verifica conteúdo textual, classes de cor primária Lexato e comportamento
 * de dispensa do banner orientativo na fase de revisão.
 *
 * Valida: Requisitos 3.2, 3.3, 3.4
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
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

/** Reseta todos os stores para estado limpo entre testes */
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

/** Renderiza a PreviewPage com status 'preview' e captureType fornecido */
function renderPreviewWithBanner(captureType: 'screenshot' | 'video' = 'screenshot') {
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

  return render(<PreviewPage />);
}

// ─── Testes Unitários ───────────────────────────────────────────

describe('ReviewGuideBanner — Testes unitários', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  /**
   * Requisito 3.2: O banner deve conter título descritivo e texto explicativo
   * informando sobre a fase de revisão, aprovação e rejeição.
   */
  describe('Conteúdo textual (Requisito 3.2)', () => {
    it('exibe o título "Revise sua captura antes de prosseguir"', () => {
      renderPreviewWithBanner();

      expect(screen.getByText('Revise sua captura antes de prosseguir')).toBeDefined();
    });

    it('exibe texto explicativo sobre aprovar e certificação', () => {
      renderPreviewWithBanner();

      // O texto contém referência a "certificação" conforme requisito
      const textoExplicativo = screen.getByText(/certificação/i);
      expect(textoExplicativo).toBeDefined();
    });

    it('exibe texto explicativo sobre rejeitar e refazer', () => {
      renderPreviewWithBanner();

      const textoRejeitar = screen.getByText(/rejeitar e refazer/i);
      expect(textoRejeitar).toBeDefined();
    });
  });

  /**
   * Requisito 3.4: O banner deve utilizar a cor primária Lexato como destaque visual.
   * Verifica classes CSS: border-primary/20, bg-card, text-primary.
   */
  describe('Classes de cor primária Lexato (Requisito 3.4)', () => {
    it('o container interno do banner usa border-primary/20 e bg-card', () => {
      renderPreviewWithBanner();

      const dialog = screen.getByRole('dialog');
      expect(dialog).toBeDefined();
      // O container interno (filho do overlay) contém as classes de estilo
      const containerInterno = dialog.querySelector('.border-primary\\/20');
      expect(containerInterno).not.toBeNull();
      expect(containerInterno!.className).toContain('bg-card');
    });

    it('o ícone informativo usa text-primary', () => {
      renderPreviewWithBanner();

      const dialog = screen.getByRole('dialog');
      // O primeiro SVG dentro do dialog é o InfoIcon com classe text-primary
      const icone = dialog.querySelector('svg');
      expect(icone).not.toBeNull();
      expect(icone!.getAttribute('class')).toContain('text-primary');
    });
  });

  /**
   * Requisito 3.3: O banner deve ser dispensável pelo botão "Entendi",
   * e a dispensa deve persistir durante a sessão (mesmo mount).
   */
  describe('Dispensa do banner (Requisito 3.3)', () => {
    it('clicar no botão "Entendi" oculta o banner', async () => {
      const user = userEvent.setup();
      renderPreviewWithBanner();

      // Banner visível antes do clique
      expect(screen.getByRole('dialog')).toBeDefined();
      expect(screen.getByText('Revise sua captura antes de prosseguir')).toBeDefined();

      // Clicar no botão "Entendi" para dispensar
      const botaoEntendi = screen.getByRole('button', { name: 'Entendi' });
      await user.click(botaoEntendi);

      // Banner não deve mais estar no DOM
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText('Revise sua captura antes de prosseguir')).toBeNull();
    });
  });

  /**
   * Acessibilidade: o banner tem role="dialog" com aria-modal e aria-label,
   * e o botão "Entendi" é focável e acessível.
   */
  describe('Acessibilidade', () => {
    it('o banner tem role="dialog" com aria-modal="true" e aria-label descritivo', () => {
      renderPreviewWithBanner();

      const dialog = screen.getByRole('dialog');
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      expect(dialog.getAttribute('aria-label')).toBe('Orientação de revisão');
    });

    it('o botão "Entendi" é acessível por role e nome', () => {
      renderPreviewWithBanner();

      const botao = screen.getByRole('button', { name: 'Entendi' });
      expect(botao).toBeDefined();
    });
  });
});
