/**
 * AuthStore — Estado de autenticação no renderer process via Zustand.
 *
 * No modo híbrido, a autenticação é gerenciada pelo web app (your-app-domain.example.com)
 * e sincronizada com o keychain pelo SessionSyncManager no main process.
 * O renderer apenas consulta se há sessão ativa e carrega o perfil do usuário.
 *
 * Métodos de login foram removidos — login ocorre exclusivamente via web app.
 */
import { create } from 'zustand';
import { toast } from 'sonner';
import { translateError } from '../utils/error-messages';

/** Dados do usuário autenticado */
export interface User {
  userId: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
}

/** Estado e ações do AuthStore */
export interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  /** Restaura sessão do keychain (verificada pelo main process) */
  restoreSession: () => Promise<void>;
  /** Limpa sessão local e solicita limpeza do keychain */
  logout: () => Promise<void>;
  /** Atualiza perfil do usuário autenticado */
  fetchProfile: (userId: string) => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isAuthenticated: false,
  isLoading: false,
  error: null,

  restoreSession: async () => {
    set({ isLoading: true, error: null });

    try {
      const profile = await window.lexatoAPI.auth.getProfile('me');

      if (profile) {
        set({
          user: {
            userId: profile.id,
            email: profile.email,
            fullName: profile.fullName,
            avatarUrl: profile.avatarUrl,
          },
          isAuthenticated: true,
          isLoading: false,
          error: null,
        });
      } else {
        set({ user: null, isAuthenticated: false, isLoading: false, error: null });
      }
    } catch (err) {
      const msg = translateError(err instanceof Error ? err.message : undefined);
      set({ user: null, isAuthenticated: false, isLoading: false, error: msg });
    }
  },

  logout: async () => {
    set({ isLoading: true, error: null });

    try {
      await window.lexatoAPI.auth.logout();
      set({ user: null, isAuthenticated: false, isLoading: false, error: null });
      toast.info('Você saiu da sua conta.');
    } catch (err) {
      const msg = translateError(err instanceof Error ? err.message : undefined);
      set({ isLoading: false, error: msg });
      toast.error(msg);
    }
  },

  fetchProfile: async (userId: string) => {
    try {
      const profile = await window.lexatoAPI.auth.getProfile(userId);
      if (profile) {
        set((state) => ({
          user: state.user ? {
            ...state.user,
            email: profile.email,
            fullName: profile.fullName,
            avatarUrl: profile.avatarUrl,
          } : null,
        }));
      }
    } catch (err) {
      console.error('Erro ao buscar perfil:', err);
    }
  },
}));
