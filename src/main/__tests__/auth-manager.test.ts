/**
 * Testes unitários para AuthManager.
 *
 * Cobre os requisitos 1.1 a 1.7:
 * - Fluxo OAuth2/PKCE com Supabase (1.1)
 * - Callback via deep link (1.2)
 * - Fallback com servidor HTTP local (1.3)
 * - Armazenamento de token no keychain (1.4)
 * - Renovação automática de token (1.5)
 * - Redirecionamento ao falhar renovação (1.6)
 * - Logout com remoção de token e limpeza (1.7)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos externos ─────────────────────────────────

// Mock do Electron
const mockOpenExternal = vi.fn().mockResolvedValue(undefined);
const mockSetAsDefaultProtocolClient = vi.fn();
const mockOnce = vi.fn();
const mockRemoveAllListeners = vi.fn();
const mockGetVersion = vi.fn().mockReturnValue('1.0.0-test');

vi.mock('electron', () => ({
  app: {
    setAsDefaultProtocolClient: (...args: any[]) => mockSetAsDefaultProtocolClient(...args),
    once: (...args: any[]) => mockOnce(...args),
    removeAllListeners: (...args: any[]) => mockRemoveAllListeners(...args),
    getVersion: (...args: any[]) => mockGetVersion(...args),
  },
  shell: {
    openExternal: (...args: any[]) => mockOpenExternal(...args),
  },
}));

// Mock do logger — evita dependência de I/O nos testes
vi.mock('../logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// Mock do observability-logger — evita dependência de I/O nos testes
vi.mock('../observability-logger', () => ({
  createObservabilityLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue({ startTime: Date.now() }),
    endOperation: vi.fn(),
  }),
}));

// Mock do keytar
const mockSetPassword = vi.fn().mockResolvedValue(undefined);
const mockGetPassword = vi.fn().mockResolvedValue(null);
const mockDeletePassword = vi.fn().mockResolvedValue(true);

vi.mock('../secure-store', () => ({
  setPassword: (...args: any[]) => mockSetPassword(...args),
  getPassword: (...args: any[]) => mockGetPassword(...args),
  deletePassword: (...args: any[]) => mockDeletePassword(...args),
}));

// Mock do Supabase
const mockExchangeCodeForSession = vi.fn();
const mockRefreshSession = vi.fn();
const mockSetSession = vi.fn();
const mockSignOut = vi.fn().mockResolvedValue({ error: null });

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      exchangeCodeForSession: (...args: any[]) => mockExchangeCodeForSession(...args),
      refreshSession: (...args: any[]) => mockRefreshSession(...args),
      setSession: (...args: any[]) => mockSetSession(...args),
      signOut: (...args: any[]) => mockSignOut(...args),
    },
  }),
}));

// ─── Importação do módulo sob teste ─────────────────────────────

import { AuthManager } from '../auth-manager';

// ─── Helpers ────────────────────────────────────────────────────

/** Cria um token de sessão válido para testes */
function createMockToken(overrides: Partial<{
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
}> = {}) {
  return {
    accessToken: overrides.accessToken ?? 'mock-access-token',
    refreshToken: overrides.refreshToken ?? 'mock-refresh-token',
    expiresAt: overrides.expiresAt ?? Math.floor(Date.now() / 1000) + 3600,
    userId: overrides.userId ?? 'user-123',
  };
}

/** Cria resposta de sessão do Supabase para mocks */
function createSupabaseSession(token = createMockToken()) {
  return {
    data: {
      session: {
        access_token: token.accessToken,
        refresh_token: token.refreshToken,
        expires_at: token.expiresAt,
        user: { id: token.userId },
      },
    },
    error: null,
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('AuthManager', () => {
  let authManager: AuthManager;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();

    // Reseta singleton para cada teste
    (AuthManager as any).instance = null;

    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'test-anon-key';

    authManager = AuthManager.getInstance();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── Singleton ──────────────────────────────────────────────

  describe('getInstance', () => {
    it('deve retornar a mesma instância (singleton)', () => {
      const instance1 = AuthManager.getInstance();
      const instance2 = AuthManager.getInstance();
      expect(instance1).toBe(instance2);
    });
  });

  // ─── Registro de protocolo (Req 1.2) ───────────────────────

  describe('registerProtocol', () => {
    it('deve registrar o protocolo lexato:// como default', () => {
      authManager.registerProtocol();
      expect(mockSetAsDefaultProtocolClient).toHaveBeenCalledWith('lexato');
    });
  });

  // ─── Fluxo OAuth2/PKCE (Req 1.1, 1.2) ─────────────────────

  describe('startOAuthFlow', () => {
    it('deve abrir navegador externo com URL de autorização OAuth2/PKCE', async () => {
      // Simula deep link callback com sucesso
      mockOnce.mockImplementation((_event: string, callback: Function) => {
        const session = createSupabaseSession();
        mockExchangeCodeForSession.mockResolvedValueOnce(session);

        setTimeout(() => {
          callback({}, 'lexato://auth/callback?code=mock-auth-code');
        }, 10);
      });

      const promise = authManager.startOAuthFlow();
      await vi.advanceTimersByTimeAsync(50);
      const result = await promise;

      expect(mockOpenExternal).toHaveBeenCalled();
      const authUrl = mockOpenExternal.mock.calls[0][0] as string;
      expect(authUrl).toContain('supabase.co/auth/v1/authorize');
      expect(authUrl).toContain('provider=google');
      expect(authUrl).toContain('code_challenge=');
      expect(authUrl).toContain('code_challenge_method=S256');
      expect(authUrl).toContain('redirect_to=lexato%3A%2F%2Fauth%2Fcallback');
      expect(result.success).toBe(true);
      expect(result.token).toBeDefined();
    });

    it('deve retornar erro quando timeout de autenticação é excedido no deep link', async () => {
      // Não simula callback — deixa o timeout expirar
      mockOnce.mockImplementation(() => {
        // Não chama callback
      });

      const promise = authManager.startOAuthFlow();

      // Avança 120s (timeout de autenticação)
      await vi.advanceTimersByTimeAsync(120_000);

      const result = await promise;

      expect(result.success).toBe(false);
      expect(result.error).toContain('Tempo limite');
      expect(mockRemoveAllListeners).toHaveBeenCalledWith('open-url');
    });
  });

  // ─── Fallback servidor HTTP local (Req 1.3) ────────────────

  describe('startLocalCallbackServer', () => {
    it('deve iniciar servidor HTTP em 127.0.0.1 com porta aleatória', async () => {
      vi.useRealTimers();
      const { port, server } = await authManager.startLocalCallbackServer();

      expect(port).toBeGreaterThan(0);
      expect(server).toBeDefined();

      // Limpa o servidor
      server.close();
    });

    it('deve emitir evento auth-callback ao receber requisição no /auth/callback', async () => {
      vi.useRealTimers();
      const { port, server } = await authManager.startLocalCallbackServer();

      const callbackPromise = new Promise<string>((resolve) => {
        server.once('auth-callback', (callbackUrl: string) => {
          resolve(callbackUrl);
        });
      });

      // Faz requisição HTTP ao servidor local
      const response = await fetch(
        `http://127.0.0.1:${port}/auth/callback?code=test-code`,
      );

      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('Autenticação concluída');

      const callbackUrl = await callbackPromise;
      expect(callbackUrl).toContain('/auth/callback?code=test-code');

      server.close();
    });

    it('deve retornar 404 para rotas não reconhecidas', async () => {
      vi.useRealTimers();
      const { port, server } = await authManager.startLocalCallbackServer();

      const response = await fetch(`http://127.0.0.1:${port}/unknown`);
      expect(response.status).toBe(404);

      server.close();
    });
  });

  // ─── Armazenamento de token no keychain (Req 1.4) ──────────

  describe('storeToken', () => {
    it('deve armazenar token serializado no keychain nativo', async () => {
      const token = createMockToken();
      await authManager.storeToken(token);

      expect(mockSetPassword).toHaveBeenCalledWith(
        'com.lexato.desktop',
        'session-token',
        JSON.stringify(token),
      );
    });
  });

  describe('getToken', () => {
    it('deve recuperar e desserializar token do keychain', async () => {
      const token = createMockToken();
      mockGetPassword.mockResolvedValueOnce(JSON.stringify(token));

      const result = await authManager.getToken();

      expect(result).toEqual(token);
      expect(mockGetPassword).toHaveBeenCalledWith(
        'com.lexato.desktop',
        'session-token',
      );
    });

    it('deve retornar null quando não há token armazenado', async () => {
      mockGetPassword.mockResolvedValueOnce(null);

      const result = await authManager.getToken();
      expect(result).toBeNull();
    });

    it('deve remover token corrompido do keychain e retornar null', async () => {
      mockGetPassword.mockResolvedValueOnce('json-inválido{{{');

      const result = await authManager.getToken();

      expect(result).toBeNull();
      expect(mockDeletePassword).toHaveBeenCalledWith(
        'com.lexato.desktop',
        'session-token',
      );
    });
  });

  // ─── Renovação automática de token (Req 1.5, 1.6) ──────────

  describe('refreshToken', () => {
    it('deve renovar token via Supabase SDK e atualizar keychain', async () => {
      const currentToken = createMockToken();
      const newToken = createMockToken({
        accessToken: 'new-access-token',
        refreshToken: 'new-refresh-token',
        expiresAt: Math.floor(Date.now() / 1000) + 7200,
      });

      mockGetPassword.mockResolvedValueOnce(JSON.stringify(currentToken));
      mockSetSession.mockResolvedValueOnce({ data: {}, error: null });
      mockRefreshSession.mockResolvedValueOnce(createSupabaseSession(newToken));

      const result = await authManager.refreshToken();

      expect(result.accessToken).toBe('new-access-token');
      expect(result.refreshToken).toBe('new-refresh-token');
      expect(mockSetSession).toHaveBeenCalledWith({
        access_token: currentToken.accessToken,
        refresh_token: currentToken.refreshToken,
      });
      expect(mockSetPassword).toHaveBeenCalled();
    });

    it('deve lançar erro quando não há token para renovação', async () => {
      mockGetPassword.mockResolvedValueOnce(null);

      await expect(authManager.refreshToken()).rejects.toThrow(
        'Nenhum token encontrado para renovação',
      );
    });

    it('deve remover token inválido do keychain quando renovação falha', async () => {
      const currentToken = createMockToken();
      mockGetPassword.mockResolvedValueOnce(JSON.stringify(currentToken));
      mockSetSession.mockResolvedValueOnce({ data: {}, error: null });
      mockRefreshSession.mockResolvedValueOnce({
        data: { session: null },
        error: { message: 'Token expirado' },
      });

      await expect(authManager.refreshToken()).rejects.toThrow('Token expirado');
      expect(mockDeletePassword).toHaveBeenCalledWith(
        'com.lexato.desktop',
        'session-token',
      );
    });
  });

  // ─── Restauração de sessão ──────────────────────────────────

  describe('restoreSession', () => {
    it('deve retornar token válido do keychain sem renovar', async () => {
      const token = createMockToken({
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      });
      mockGetPassword.mockResolvedValueOnce(JSON.stringify(token));

      const result = await authManager.restoreSession();

      expect(result).toEqual(token);
      expect(mockRefreshSession).not.toHaveBeenCalled();
    });

    it('deve renovar token quando está próximo da expiração (< 60s)', async () => {
      const expiredToken = createMockToken({
        expiresAt: Math.floor(Date.now() / 1000) + 30,
      });
      const newToken = createMockToken({
        accessToken: 'refreshed-token',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      });

      mockGetPassword
        .mockResolvedValueOnce(JSON.stringify(expiredToken))  // getToken no restoreSession
        .mockResolvedValueOnce(JSON.stringify(expiredToken)); // getToken no refreshToken
      mockSetSession.mockResolvedValueOnce({ data: {}, error: null });
      mockRefreshSession.mockResolvedValueOnce(createSupabaseSession(newToken));

      const result = await authManager.restoreSession();

      expect(result?.accessToken).toBe('refreshed-token');
    });

    it('deve retornar null quando não há token armazenado', async () => {
      mockGetPassword.mockResolvedValueOnce(null);

      const result = await authManager.restoreSession();
      expect(result).toBeNull();
    });

    it('deve retornar null quando renovação de token expirado falha', async () => {
      const expiredToken = createMockToken({
        expiresAt: Math.floor(Date.now() / 1000) - 100,
      });

      mockGetPassword
        .mockResolvedValueOnce(JSON.stringify(expiredToken))
        .mockResolvedValueOnce(JSON.stringify(expiredToken));
      mockSetSession.mockResolvedValueOnce({ data: {}, error: null });
      mockRefreshSession.mockResolvedValueOnce({
        data: { session: null },
        error: { message: 'Sessão inválida' },
      });

      const result = await authManager.restoreSession();
      expect(result).toBeNull();
    });
  });

  // ─── Logout (Req 1.7) ──────────────────────────────────────

  describe('logout', () => {
    it('deve remover token do keychain e encerrar sessão no Supabase', async () => {
      await authManager.logout();

      expect(mockDeletePassword).toHaveBeenCalledWith(
        'com.lexato.desktop',
        'session-token',
      );
      expect(mockSignOut).toHaveBeenCalled();
    });

    it('deve cancelar timer de renovação automática ao fazer logout', async () => {
      // Simula que há um timer de renovação ativo
      const token = createMockToken({
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      });
      mockGetPassword.mockResolvedValueOnce(JSON.stringify(token));
      await authManager.restoreSession(); // Agenda renovação

      await authManager.logout();

      // Avança o tempo — o timer não deve disparar
      mockGetPassword.mockResolvedValueOnce(null);
      await vi.advanceTimersByTimeAsync(4_000_000);

      // refreshSession não deve ter sido chamado após logout
      expect(mockRefreshSession).not.toHaveBeenCalled();
    });
  });

  // ─── handleCallback (troca de código por sessão) ────────────

  describe('handleCallback (via handleDeepLink)', () => {
    it('deve trocar código de autorização por sessão via Supabase', async () => {
      const session = createSupabaseSession();
      mockExchangeCodeForSession.mockResolvedValueOnce(session);

      // handleDeepLink chama handleCallback internamente
      await authManager.handleDeepLink('lexato://auth/callback?code=valid-code');

      expect(mockExchangeCodeForSession).toHaveBeenCalledWith('valid-code');
      expect(mockSetPassword).toHaveBeenCalled();
    });

    it('deve lançar erro quando callback não contém código de autorização', async () => {
      await expect(
        authManager.handleDeepLink('lexato://auth/callback'),
      ).rejects.toThrow('Código de autorização não encontrado no callback');
    });

    it('deve lançar erro quando callback contém erro do provedor', async () => {
      await expect(
        authManager.handleDeepLink(
          'lexato://auth/callback?error=access_denied&error_description=Acesso+negado',
        ),
      ).rejects.toThrow('Acesso negado');
    });

    it('deve lançar erro quando troca de código falha no Supabase', async () => {
      mockExchangeCodeForSession.mockResolvedValueOnce({
        data: { session: null },
        error: { message: 'Código inválido' },
      });

      await expect(
        authManager.handleDeepLink('lexato://auth/callback?code=invalid-code'),
      ).rejects.toThrow('Código inválido');
    });
  });
});
