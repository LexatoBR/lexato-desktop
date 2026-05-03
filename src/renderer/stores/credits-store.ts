/**
 * CreditsStore — Estado de créditos no renderer process via Zustand.
 *
 * Comunica com o main process via IPC (window.lexatoAPI.credits).
 * Carrega saldo de forma assíncrona sem bloquear navegação.
 */
import { create } from 'zustand';
import { toast } from 'sonner';
import { useAuthStore } from './auth-store';

/** Estado e ações do CreditsStore */
export interface CreditsState {
  balance: number;
  expiringCredits: number;
  expiringAt: string | null;
  isLoading: boolean;
  error: string | null;
  fetchBalance: () => Promise<void>;
  consumeCredit: () => Promise<boolean>;
}

export const useCreditsStore = create<CreditsState>((set) => ({
  balance: 0,
  expiringCredits: 0,
  expiringAt: null,
  isLoading: false,
  error: null,

  fetchBalance: async () => {
    const userId = useAuthStore.getState().user?.userId;
    if (!userId) {
      set({ balance: 0, expiringCredits: 0, expiringAt: null, isLoading: false });
      return;
    }

    set({ isLoading: true, error: null });

    try {
      const creditsInfo = await window.lexatoAPI.credits.check(userId);
      set({
        balance: creditsInfo.balance,
        expiringCredits: creditsInfo.expiringCredits,
        expiringAt: creditsInfo.expiringAt,
        isLoading: false,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Erro ao consultar saldo de créditos';
      set({
        isLoading: false,
        error: errorMessage,
      });
      toast.error(errorMessage);
    }
  },

  consumeCredit: async () => {
    try {
      const success = await window.lexatoAPI.credits.consume();
      if (success) {
        set((state) => ({ balance: Math.max(0, state.balance - 1) }));
      } else {
        toast.warning('Saldo de créditos insuficiente');
      }
      return success;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Erro ao consumir crédito';
      set({
        error: errorMessage,
      });
      toast.error(errorMessage);
      return false;
    }
  },
}));
