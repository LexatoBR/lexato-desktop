/**
 * Testes unitários para CreditsStore (Zustand).
 *
 * Valida: Requisitos 2.4, 2.5, 2.7, 13.1, 13.2, 13.6
 * - Busca de saldo via IPC (2.7, 13.6)
 * - Verificação de saldo antes de captura (2.4, 13.1)
 * - Modal quando saldo = 0 (2.5, 13.2)
 * - Consumo de crédito (13.2)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCreditsStore } from '../stores/credits-store';
import { useAuthStore } from '../stores/auth-store';

// ─── Mock da API exposta pelo preload ───────────────────────────

const mockCheck = vi.fn<() => Promise<{ balance: number; expiringCredits: number; expiringAt: string | null }>>();
const mockConsume = vi.fn<() => Promise<boolean>>();

vi.stubGlobal('window', {
  lexatoAPI: {
    credits: {
      check: (..._args: unknown[]) => mockCheck(),
      consume: () => mockConsume(),
    },
  },
});

// ─── Helpers ────────────────────────────────────────────────────

function resetStore(): void {
  useCreditsStore.setState({
    balance: 0,
    isLoading: false,
    error: null,
  });
  // Configura um usuário autenticado para que fetchBalance funcione
  useAuthStore.setState({
    user: { userId: 'user-test', email: 'test@test.com', fullName: null, avatarUrl: null },
    isAuthenticated: true,
    isLoading: false,
    error: null,
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('CreditsStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  // ─── Estado inicial ─────────────────────────────────────────

  describe('estado inicial', () => {
    it('deve iniciar com saldo 0 e sem carregamento', () => {
      const state = useCreditsStore.getState();

      expect(state.balance).toBe(0);
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });
  });

  // ─── fetchBalance (Req 2.7, 13.1, 13.6) ────────────────────

  describe('fetchBalance', () => {
    it('deve buscar saldo via IPC e atualizar estado', async () => {
      mockCheck.mockResolvedValueOnce({ balance: 15, expiringCredits: 0, expiringAt: null });

      await useCreditsStore.getState().fetchBalance();

      const state = useCreditsStore.getState();
      expect(state.balance).toBe(15);
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });

    it('deve definir isLoading como true durante a busca', async () => {
      let loadingDuringCall = false;

      mockCheck.mockImplementationOnce(() => {
        loadingDuringCall = useCreditsStore.getState().isLoading;
        return Promise.resolve({ balance: 5, expiringCredits: 0, expiringAt: null });
      });

      await useCreditsStore.getState().fetchBalance();

      expect(loadingDuringCall).toBe(true);
      expect(useCreditsStore.getState().isLoading).toBe(false);
    });

    it('deve retornar saldo 0 quando API retorna 0', async () => {
      mockCheck.mockResolvedValueOnce({ balance: 0, expiringCredits: 0, expiringAt: null });

      await useCreditsStore.getState().fetchBalance();

      expect(useCreditsStore.getState().balance).toBe(0);
    });

    it('deve tratar exceção na busca de saldo', async () => {
      mockCheck.mockRejectedValueOnce(new Error('Falha na conexão'));

      await useCreditsStore.getState().fetchBalance();

      const state = useCreditsStore.getState();
      expect(state.isLoading).toBe(false);
      expect(state.error).toBe('Falha na conexão');
    });

    it('deve usar mensagem padrão para erro não-Error', async () => {
      mockCheck.mockRejectedValueOnce('erro genérico');

      await useCreditsStore.getState().fetchBalance();

      expect(useCreditsStore.getState().error).toBe('Erro ao consultar saldo de créditos');
    });

    it('deve limpar erro anterior ao buscar novamente', async () => {
      mockCheck.mockRejectedValueOnce(new Error('Erro'));
      await useCreditsStore.getState().fetchBalance();
      expect(useCreditsStore.getState().error).toBe('Erro');

      mockCheck.mockResolvedValueOnce({ balance: 10, expiringCredits: 0, expiringAt: null });
      await useCreditsStore.getState().fetchBalance();

      expect(useCreditsStore.getState().error).toBeNull();
      expect(useCreditsStore.getState().balance).toBe(10);
    });
  });

  // ─── consumeCredit (Req 13.2) ──────────────────────────────

  describe('consumeCredit', () => {
    it('deve consumir crédito com sucesso e decrementar saldo', async () => {
      useCreditsStore.setState({ balance: 5 });
      mockConsume.mockResolvedValueOnce(true);

      const result = await useCreditsStore.getState().consumeCredit();

      expect(result).toBe(true);
      expect(useCreditsStore.getState().balance).toBe(4);
    });

    it('deve retornar false quando API recusa consumo', async () => {
      useCreditsStore.setState({ balance: 0 });
      mockConsume.mockResolvedValueOnce(false);

      const result = await useCreditsStore.getState().consumeCredit();

      expect(result).toBe(false);
      expect(useCreditsStore.getState().balance).toBe(0);
    });

    it('não deve permitir saldo negativo', async () => {
      useCreditsStore.setState({ balance: 0 });
      mockConsume.mockResolvedValueOnce(true);

      await useCreditsStore.getState().consumeCredit();

      expect(useCreditsStore.getState().balance).toBe(0);
    });

    it('deve tratar exceção no consumo de crédito', async () => {
      useCreditsStore.setState({ balance: 3 });
      mockConsume.mockRejectedValueOnce(new Error('Timeout'));

      const result = await useCreditsStore.getState().consumeCredit();

      expect(result).toBe(false);
      expect(useCreditsStore.getState().error).toBe('Timeout');
      // Saldo não deve mudar em caso de erro
      expect(useCreditsStore.getState().balance).toBe(3);
    });
  });
});
