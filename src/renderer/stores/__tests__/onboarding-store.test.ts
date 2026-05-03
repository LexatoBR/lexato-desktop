/**
 * Testes unitários para o OnboardingStore (Zustand).
 *
 * Testa ciclo de verificação de onboarding, conclusão do fluxo,
 * comportamento fail-safe em erros IPC e ciclo de isLoading.
 *
 * @see Requisitos 15.1-15.6, 16.5, 16.6
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useOnboardingStore } from '../onboarding-store';
import type { IpcResult } from '../../../shared/types';

// ─── Tipos auxiliares ───────────────────────────────────────────

type OnboardingResult = IpcResult<{ needed: boolean; reason: 'first_run' | 'permissions_revoked' | null }>;

// ─── Mock do window.lexatoAPI.permissions ────────────────────────

const mockCheckOnboardingNeeded = vi.fn<() => Promise<OnboardingResult>>();
const mockSetOnboardingCompleted = vi.fn<() => Promise<IpcResult<void>>>();

beforeEach(() => {
  (globalThis as Record<string, unknown>).window = {
    lexatoAPI: {
      permissions: {
        check: vi.fn(),
        openSettings: vi.fn(),
        checkOnboardingNeeded: mockCheckOnboardingNeeded,
        setOnboardingCompleted: mockSetOnboardingCompleted,
      },
    },
  };
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

// ─── Testes ─────────────────────────────────────────────────────

describe('OnboardingStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset do store para estado inicial entre testes
    useOnboardingStore.setState({
      isOnboardingNeeded: false,
      onboardingReason: null,
      isLoading: false,
      error: null,
    });
  });

  // 13.4: checkOnboardingNeeded atualiza estado corretamente
  describe('checkOnboardingNeeded', () => {
    it('deve atualizar isOnboardingNeeded e onboardingReason com sucesso (first_run)', async () => {
      mockCheckOnboardingNeeded.mockResolvedValueOnce({
        success: true,
        data: { needed: true, reason: 'first_run' },
      });

      await useOnboardingStore.getState().checkOnboardingNeeded();

      const state = useOnboardingStore.getState();
      expect(state.isOnboardingNeeded).toBe(true);
      expect(state.onboardingReason).toBe('first_run');
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });

    it('deve atualizar com reason permissions_revoked', async () => {
      mockCheckOnboardingNeeded.mockResolvedValueOnce({
        success: true,
        data: { needed: true, reason: 'permissions_revoked' },
      });

      await useOnboardingStore.getState().checkOnboardingNeeded();

      const state = useOnboardingStore.getState();
      expect(state.isOnboardingNeeded).toBe(true);
      expect(state.onboardingReason).toBe('permissions_revoked');
    });

    it('deve definir isOnboardingNeeded como false quando não necessário', async () => {
      mockCheckOnboardingNeeded.mockResolvedValueOnce({
        success: true,
        data: { needed: false, reason: null },
      });

      await useOnboardingStore.getState().checkOnboardingNeeded();

      const state = useOnboardingStore.getState();
      expect(state.isOnboardingNeeded).toBe(false);
      expect(state.onboardingReason).toBeNull();
    });

    it('deve definir isLoading como true durante a chamada IPC', async () => {
      let resolveCheck!: (value: OnboardingResult) => void;
      const pendingPromise = new Promise<OnboardingResult>((resolve) => {
        resolveCheck = resolve;
      });
      mockCheckOnboardingNeeded.mockReturnValueOnce(pendingPromise);

      const checkPromise = useOnboardingStore.getState().checkOnboardingNeeded();

      // Estado intermediário
      expect(useOnboardingStore.getState().isLoading).toBe(true);

      resolveCheck({ success: true, data: { needed: false, reason: null } });
      await checkPromise;

      // Estado final
      expect(useOnboardingStore.getState().isLoading).toBe(false);
    });

    it('deve limpar erro anterior ao iniciar nova verificação', async () => {
      // Primeiro: erro
      useOnboardingStore.setState({ error: 'Erro anterior' });

      mockCheckOnboardingNeeded.mockResolvedValueOnce({
        success: true,
        data: { needed: false, reason: null },
      });

      await useOnboardingStore.getState().checkOnboardingNeeded();

      expect(useOnboardingStore.getState().error).toBeNull();
    });
  });

  // 13.4: completeOnboarding define isOnboardingNeeded = false
  describe('completeOnboarding', () => {
    it('deve definir isOnboardingNeeded como false após conclusão', async () => {
      useOnboardingStore.setState({ isOnboardingNeeded: true, onboardingReason: 'first_run' });
      mockSetOnboardingCompleted.mockResolvedValueOnce({ success: true });

      await useOnboardingStore.getState().completeOnboarding();

      const state = useOnboardingStore.getState();
      expect(state.isOnboardingNeeded).toBe(false);
      expect(state.onboardingReason).toBeNull();
    });

    it('deve invocar IPC setOnboardingCompleted', async () => {
      mockSetOnboardingCompleted.mockResolvedValueOnce({ success: true });

      await useOnboardingStore.getState().completeOnboarding();

      expect(mockSetOnboardingCompleted).toHaveBeenCalledOnce();
    });

    it('deve armazenar erro quando IPC falha', async () => {
      mockSetOnboardingCompleted.mockRejectedValueOnce(new Error('Falha ao persistir'));

      await useOnboardingStore.getState().completeOnboarding();

      expect(useOnboardingStore.getState().error).toBe('Falha ao persistir');
    });
  });

  // 13.5: Fail-safe — isOnboardingNeeded = true quando IPC falha
  describe('Fail-safe — IPC falha define isOnboardingNeeded = true', () => {
    it('deve definir isOnboardingNeeded como true quando IPC retorna success: false', async () => {
      mockCheckOnboardingNeeded.mockResolvedValueOnce({
        success: false,
        error: { code: 'PERMISSIONS_CHECK_FAILED', message: 'Erro no main process' },
      });

      await useOnboardingStore.getState().checkOnboardingNeeded();

      const state = useOnboardingStore.getState();
      expect(state.isOnboardingNeeded).toBe(true);
      expect(state.error).toBe('Erro no main process');
      expect(state.isLoading).toBe(false);
    });

    it('deve definir isOnboardingNeeded como true quando IPC lança exceção', async () => {
      mockCheckOnboardingNeeded.mockRejectedValueOnce(new Error('Conexão IPC perdida'));

      await useOnboardingStore.getState().checkOnboardingNeeded();

      const state = useOnboardingStore.getState();
      expect(state.isOnboardingNeeded).toBe(true);
      expect(state.error).toBe('Conexão IPC perdida');
      expect(state.isLoading).toBe(false);
    });

    it('deve definir isOnboardingNeeded como true quando IPC retorna success: false sem mensagem', async () => {
      mockCheckOnboardingNeeded.mockResolvedValueOnce({
        success: false,
      } as OnboardingResult);

      await useOnboardingStore.getState().checkOnboardingNeeded();

      const state = useOnboardingStore.getState();
      expect(state.isOnboardingNeeded).toBe(true);
      expect(state.error).toBe('Erro ao verificar onboarding');
    });

    it('deve tratar erro não-Error (string) no catch', async () => {
      mockCheckOnboardingNeeded.mockRejectedValueOnce('falha genérica');

      await useOnboardingStore.getState().checkOnboardingNeeded();

      const state = useOnboardingStore.getState();
      expect(state.isOnboardingNeeded).toBe(true);
      expect(state.error).toBe('Erro inesperado ao verificar onboarding');
    });
  });
});
