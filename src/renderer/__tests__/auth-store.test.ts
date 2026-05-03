/**
 * Testes unitários para AuthStore (Zustand) — modo híbrido.
 *
 * Valida: Requisitos 5.5
 * - Restauração de sessão do keychain (restoreSession)
 * - Logout com limpeza de estado
 * - Gerenciamento de estados isLoading, isAuthenticated, error
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useAuthStore } from '../stores/auth-store';
import type { UserProfile } from '@lexato/types';

// ─── Mock da API exposta pelo preload ───────────────────────────

const mockGetProfile = vi.fn<(userId: string) => Promise<UserProfile | null>>();
const mockLogout = vi.fn<() => Promise<void>>();

vi.stubGlobal('window', {
  lexatoAPI: {
    auth: {
      getProfile: (userId: string) => mockGetProfile(userId),
      logout: () => mockLogout(),
    },
  },
});

// ─── Helpers ────────────────────────────────────────────────────

/** Reseta o store para estado inicial entre testes */
function resetStore(): void {
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    error: null,
  });
}

const mockProfile: UserProfile = {
  id: 'user-abc',
  email: 'test@example.com',
  fullName: 'Usuário Teste',
  avatarUrl: 'https://example.com/avatar.png',
  role: 'user',
  onboardingCompleted: true,
};

// ─── Testes ─────────────────────────────────────────────────────

describe('AuthStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  // ─── Estado inicial ─────────────────────────────────────────

  describe('estado inicial', () => {
    it('deve iniciar com usuário null e não autenticado', () => {
      const state = useAuthStore.getState();

      expect(state.user).toBeNull();
      expect(state.isAuthenticated).toBe(false);
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });
  });

  // ─── restoreSession (Req 5.5) ──────────────────────────────

  describe('restoreSession', () => {
    it('deve restaurar sessão com sucesso quando perfil existe no keychain', async () => {
      mockGetProfile.mockResolvedValueOnce(mockProfile);

      await useAuthStore.getState().restoreSession();

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(true);
      expect(state.user).toEqual({
        userId: 'user-abc',
        email: 'test@example.com',
        fullName: 'Usuário Teste',
        avatarUrl: 'https://example.com/avatar.png',
      });
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
      expect(mockGetProfile).toHaveBeenCalledWith('me');
    });

    it('deve definir isLoading como true durante a restauração', async () => {
      let loadingDuringCall = false;

      mockGetProfile.mockImplementationOnce(() => {
        loadingDuringCall = useAuthStore.getState().isLoading;
        return Promise.resolve(mockProfile);
      });

      await useAuthStore.getState().restoreSession();

      expect(loadingDuringCall).toBe(true);
      expect(useAuthStore.getState().isLoading).toBe(false);
    });

    it('deve manter não autenticado quando não há sessão no keychain', async () => {
      mockGetProfile.mockResolvedValueOnce(null);

      await useAuthStore.getState().restoreSession();

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });

    it('deve tratar erro na restauração de sessão', async () => {
      mockGetProfile.mockRejectedValueOnce(new Error('Keychain inacessível'));

      await useAuthStore.getState().restoreSession();

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeTruthy();
    });
  });

  // ─── Logout ─────────────────────────────────────────────────

  describe('logout', () => {
    it('deve limpar estado do usuário após logout', async () => {
      useAuthStore.setState({
        user: { userId: 'user-abc', email: 'test@test.com', fullName: 'Test User', avatarUrl: '' },
        isAuthenticated: true,
      });

      mockLogout.mockResolvedValueOnce(undefined);

      await useAuthStore.getState().logout();

      const state = useAuthStore.getState();
      expect(state.user).toBeNull();
      expect(state.isAuthenticated).toBe(false);
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });

    it('deve chamar window.lexatoAPI.auth.logout via IPC', async () => {
      mockLogout.mockResolvedValueOnce(undefined);

      await useAuthStore.getState().logout();

      expect(mockLogout).toHaveBeenCalledOnce();
    });

    it('deve manter erro no estado se logout falhar', async () => {
      useAuthStore.setState({
        user: { userId: 'user-abc', email: 'test@test.com', fullName: 'Test User', avatarUrl: '' },
        isAuthenticated: true,
      });

      mockLogout.mockRejectedValueOnce(new Error('Falha ao remover token'));

      await useAuthStore.getState().logout();

      const state = useAuthStore.getState();
      expect(state.isLoading).toBe(false);
      expect(state.error).toBe('Erro: Falha ao remover token');
    });

    it('deve definir isLoading como true durante o logout', async () => {
      let loadingDuringCall = false;

      mockLogout.mockImplementationOnce(() => {
        loadingDuringCall = useAuthStore.getState().isLoading;
        return Promise.resolve();
      });

      await useAuthStore.getState().logout();

      expect(loadingDuringCall).toBe(true);
      expect(useAuthStore.getState().isLoading).toBe(false);
    });
  });
});
