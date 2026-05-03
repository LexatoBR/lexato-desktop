/**
 * OnboardingStore — Estado do onboarding de permissões no renderer process via Zustand.
 *
 * Gerencia verificação de necessidade de onboarding (primeira execução ou
 * permissões revogadas) e conclusão do fluxo de onboarding.
 *
 * Reutiliza PermissionsStore para estado das permissões individuais,
 * evitando duplicação de dados.
 *
 * Comportamento fail-safe: em caso de erro IPC, define `isOnboardingNeeded = true`
 * para garantir que o usuário passe pelo fluxo de permissões.
 *
 * @see Design — Seção 8 (OnboardingStore)
 */
import { create } from 'zustand';

// ─── Tipos ──────────────────────────────────────────────────────

/** Estado e ações do OnboardingStore */
export interface OnboardingState {
  /** Indica se o onboarding de permissões é necessário */
  isOnboardingNeeded: boolean;
  /** Motivo do onboarding: primeira execução ou permissões revogadas */
  onboardingReason: 'first_run' | 'permissions_revoked' | null;
  /** Indica se a verificação de onboarding está em andamento */
  isLoading: boolean;
  /** Mensagem de erro da última operação IPC */
  error: string | null;

  /**
   * Verifica se o onboarding de permissões é necessário.
   * Define `isLoading = true` durante a chamada IPC.
   * Em caso de erro, define `isOnboardingNeeded = true` (fail-safe).
   */
  checkOnboardingNeeded: () => Promise<void>;

  /**
   * Marca o onboarding como concluído e define `isOnboardingNeeded = false`.
   * Persiste a flag via IPC no electron-store do main process.
   */
  completeOnboarding: () => Promise<void>;
}

// ─── Estado Inicial ─────────────────────────────────────────────

const initialState = {
  isOnboardingNeeded: false,
  onboardingReason: null as OnboardingState['onboardingReason'],
  isLoading: false,
  error: null as string | null,
};

// ─── Store Zustand ──────────────────────────────────────────────

export const useOnboardingStore = create<OnboardingState>((set) => ({
  ...initialState,

  checkOnboardingNeeded: async () => {
    set({ isLoading: true, error: null });

    try {
      const result = await window.lexatoAPI.permissions.checkOnboardingNeeded();

      if (result.success && result.data) {
        set({
          isOnboardingNeeded: result.data.needed,
          onboardingReason: result.data.reason,
          isLoading: false,
        });
      } else {
        // Fail-safe: se IPC retorna erro, assume que onboarding é necessário
        set({
          isOnboardingNeeded: true,
          onboardingReason: null,
          error: result.error?.message ?? 'Erro ao verificar onboarding',
          isLoading: false,
        });
      }
    } catch (err) {
      // Fail-safe: erro inesperado — assume onboarding necessário
      set({
        isOnboardingNeeded: true,
        onboardingReason: null,
        error: err instanceof Error ? err.message : 'Erro inesperado ao verificar onboarding',
        isLoading: false,
      });
    }
  },

  completeOnboarding: async () => {
    try {
      await window.lexatoAPI.permissions.setOnboardingCompleted();
      set({ isOnboardingNeeded: false, onboardingReason: null });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : 'Erro ao concluir onboarding',
      });
    }
  },
}));
