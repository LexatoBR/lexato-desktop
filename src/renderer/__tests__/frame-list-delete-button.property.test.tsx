/** @vitest-environment jsdom */
/**
 * Teste de propriedade: botão de remoção de frame é sempre visível e acessível.
 *
 * Feature: approval-page-ux-polish, Property 2: Botão de remoção de frame é sempre visível e acessível
 *
 * Para qualquer lista de frames não vazia e qualquer frame nessa lista,
 * a linha renderizada na Frame_List deve conter um botão com ícone Trash2
 * que não possui classe de opacidade zero, e esse botão deve ter um atributo
 * aria-label contendo o timestamp formatado do frame.
 *
 * Valida: Requisitos 2.1, 2.5
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { render, cleanup } from '@testing-library/react';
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

/**
 * Formata segundos para HH:MM:SS — réplica da função formatTime do PreviewPage.
 * Necessária para verificar o aria-label dos botões de remoção.
 */
function formatTime(secs: number): string {
  if (secs < 0) return '00:00:00';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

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
 * Arbitrary para gerar um frame válido com campos obrigatórios.
 * Timestamp entre 0 e 3600 (1 hora), arredondado para 2 casas decimais.
 */
const frameArbitrary = fc.record({
  id: fc.uuid(),
  timestamp: fc.double({ min: 0, max: 3600, noNaN: true }).map((t) => Math.round(t * 100) / 100),
  selectedAt: fc.constant(new Date().toISOString()),
  selectedBy: fc.constant('desktop-user'),
  isAutomatic: fc.boolean(),
});

/**
 * Arbitrary para gerar listas não vazias de frames com IDs e timestamps únicos.
 * Limita a 20 frames para manter os testes rápidos.
 */
const framesArbitrary = fc
  .array(frameArbitrary, { minLength: 1, maxLength: 20 })
  .map((frames) => {
    // Garantir IDs únicos
    const seen = new Set<string>();
    return frames.filter((f) => {
      if (seen.has(f.id)) return false;
      seen.add(f.id);
      return true;
    });
  })
  .filter((frames) => frames.length > 0);

// ─── Testes de Propriedade ──────────────────────────────────────

describe('FrameList — Propriedade 2: Botão de remoção de frame é sempre visível e acessível', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  /**
   * Feature: approval-page-ux-polish, Property 2: Botão de remoção de frame é sempre visível e acessível
   *
   * Para qualquer lista de frames não vazia, cada linha renderizada na FrameList
   * deve conter um botão de remoção que:
   * 1. Não possui classe opacity-0 (sempre visível)
   * 2. Possui aria-label contendo o timestamp formatado do frame
   *
   * Validates: Requirements 2.1, 2.5
   */
  it('cada frame possui botão de remoção visível com aria-label contendo timestamp', { timeout: 30_000 }, () => {
    fc.assert(
      fc.property(
        framesArbitrary,
        (frames) => {
          // Arrange
          cleanup();
          resetStores();

          // Configurar stores para renderizar a PreviewPage com vídeo e frames
          useCaptureStore.setState({
            status: 'preview',
            captureType: 'video',
            targetUrl: 'https://example.com',
            captureResult: {
              captureId: 'test-cap-001',
              merkleRoot: 'merkle-root-hash',
              polygonTxHash: '0xabc',
              videoDurationSeconds: 3600,
              navigationHistory: [],
            },
          });

          // Popular o frame store com os frames gerados
          useFrameStore.setState({
            mode: 'manual',
            frames,
            limits: { maxFrames: 100, minIntervalSeconds: 0.5 },
          });

          const { container } = render(<PreviewPage />);

          // Localizar todos os botões de remoção de frame pelo aria-label
          const removeButtons = container.querySelectorAll<HTMLButtonElement>(
            'button[aria-label^="Remover frame em"]',
          );

          // Deve haver exatamente um botão por frame
          expect(removeButtons.length).toBe(frames.length);

          // Verificar cada botão
          frames.forEach((frame) => {
            const expectedLabel = `Remover frame em ${formatTime(frame.timestamp)}`;
            const button = container.querySelector<HTMLButtonElement>(
              `button[aria-label="${expectedLabel}"]`,
            );

            // O botão deve existir
            expect(button).not.toBeNull();

            if (button) {
              // O botão NÃO deve ter classe opacity-0 (deve ser sempre visível)
              expect(button.className).not.toContain('opacity-0');

              // O botão deve conter um ícone SVG (Trash2)
              const svg = button.querySelector('svg');
              expect(svg).not.toBeNull();
            }
          });

          cleanup();
        },
      ),
      { numRuns: 100 },
    );
  });
});
