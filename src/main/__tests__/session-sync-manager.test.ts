/**
 * Testes unitários para SessionSyncManager.
 *
 * Cobre os requisitos 2.1 e 2.5:
 * - Detecção de cookies de login (2.1)
 * - Extração de tokens de cookies únicos e chunked (2.2)
 * - Sincronização com keychain nativo (2.3)
 * - Detecção de logout e limpeza do keychain (2.5)
 * - getSession() com cache e fallback para keychain
 * - syncNow() para sincronização imediata
 * - Debounce de mudanças rápidas de cookies
 * - stopMonitoring() e cleanup
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────

/** Listeners registrados no mock de session.cookies */
const cookieListeners = new Map<string, Function[]>();

const mockCookiesGet = vi.fn().mockResolvedValue([]);
const mockCookiesOn = vi.fn((event: string, handler: Function) => {
  const existing = cookieListeners.get(event) || [];
  existing.push(handler);
  cookieListeners.set(event, existing);
});
const mockCookiesRemoveListener = vi.fn((event: string, handler: Function) => {
  const existing = cookieListeners.get(event) || [];
  cookieListeners.set(event, existing.filter((h: Function) => h !== handler));
});

vi.mock('electron', () => ({
  session: {
    defaultSession: {
      cookies: {
        get: (filter: unknown) => mockCookiesGet(filter),
        on: (event: string, handler: Function) => mockCookiesOn(event, handler),
        removeListener: (event: string, handler: Function) => mockCookiesRemoveListener(event, handler),
      },
    },
  },
}));

const mockSetPassword = vi.fn().mockResolvedValue(undefined);
const mockGetPassword = vi.fn().mockResolvedValue(null);
const mockDeletePassword = vi.fn().mockResolvedValue(true);

vi.mock('../secure-store', () => ({
  setPassword: (service: string, account: string, password: string) => mockSetPassword(service, account, password),
  getPassword: (service: string, account: string) => mockGetPassword(service, account),
  deletePassword: (service: string, account: string) => mockDeletePassword(service, account),
}));

// ─── Helpers ────────────────────────────────────────────────────

/** Dados de sessão Supabase válidos para testes */
const VALID_SESSION = {
  access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test-access',
  refresh_token: 'test-refresh-token-abc123',
  expires_at: 1700000000,
  user: { id: 'user-uuid-123' },
};

/** Codifica dados de sessão em base64url (formato Supabase SSR) */
function encodeSession(data: object): string {
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}

/** Simula emissão de evento 'changed' nos cookies */
function emitCookieChange(
  cookie: Partial<Electron.Cookie>,
  removed = false,
  cause = 'explicit',
) {
  const listeners = cookieListeners.get('changed') || [];
  const fullCookie = {
    name: '',
    value: '',
    domain: 'your-app-domain.example.com',
    path: '/',
    ...cookie,
  };
  for (const listener of listeners) {
    listener({}, fullCookie, cause, removed);
  }
}

// ─── Testes ─────────────────────────────────────────────────────

describe('SessionSyncManager', () => {
  let SessionSyncManager: typeof import('../session-sync-manager').SessionSyncManager;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    cookieListeners.clear();
    mockCookiesGet.mockResolvedValue([]);
    mockGetPassword.mockResolvedValue(null);

    // Re-importa o módulo para resetar o singleton
    vi.resetModules();
    const mod = await import('../session-sync-manager');
    SessionSyncManager = mod.SessionSyncManager;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── Detecção de cookies de login (Requisito 2.1) ─────────────

  describe('Detecção de cookies de login', () => {
    it('startMonitoring deve registrar listener em session.cookies', () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      expect(mockCookiesOn).toHaveBeenCalledWith('changed', expect.any(Function));

      manager.reset();
    });

    it('deve ignorar cookies que não são sb-*-auth-token', () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      emitCookieChange({ name: 'some-other-cookie', value: 'abc' });

      // Nenhum timer de debounce deve ser criado para cookies irrelevantes
      vi.advanceTimersByTime(600);
      expect(mockCookiesGet).not.toHaveBeenCalled();

      manager.reset();
    });

    it('deve processar cookies sb-*-auth-token', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-abc-auth-token', value: encoded },
      ]);

      emitCookieChange({ name: 'sb-abc-auth-token', value: encoded });

      // Avança o debounce
      await vi.advanceTimersByTimeAsync(600);

      expect(mockCookiesGet).toHaveBeenCalled();
      expect(mockSetPassword).toHaveBeenCalled();

      manager.reset();
    });

    it('não deve registrar listener duplicado se startMonitoring for chamado duas vezes', () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();
      manager.startMonitoring();

      expect(mockCookiesOn).toHaveBeenCalledTimes(1);

      manager.reset();
    });
  });

  // ─── Extração de tokens de cookie único ───────────────────────

  describe('Extração de tokens de cookie único', () => {
    it('deve extrair access_token, refresh_token, expiresAt e userId', async () => {
      const manager = SessionSyncManager.getInstance();
      const encoded = encodeSession(VALID_SESSION);

      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      const token = await manager.extractTokenFromCookies();

      expect(token).not.toBeNull();
      expect(token!.accessToken).toBe(VALID_SESSION.access_token);
      expect(token!.refreshToken).toBe(VALID_SESSION.refresh_token);
      expect(token!.expiresAt).toBe(VALID_SESSION.expires_at);
      expect(token!.userId).toBe(VALID_SESSION.user.id);

      manager.reset();
    });

    it('deve retornar null quando não há cookies de autenticação', async () => {
      const manager = SessionSyncManager.getInstance();
      mockCookiesGet.mockResolvedValue([]);

      const token = await manager.extractTokenFromCookies();

      expect(token).toBeNull();

      manager.reset();
    });

    it('deve retornar null para cookie com JSON inválido', async () => {
      const manager = SessionSyncManager.getInstance();
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: 'not-valid-base64-json!!!' },
      ]);

      const token = await manager.extractTokenFromCookies();

      expect(token).toBeNull();

      manager.reset();
    });

    it('deve retornar null quando sessão não tem access_token', async () => {
      const manager = SessionSyncManager.getInstance();
      const incomplete = { refresh_token: 'rt', user: { id: 'uid' } };
      const encoded = encodeSession(incomplete);

      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      const token = await manager.extractTokenFromCookies();

      expect(token).toBeNull();

      manager.reset();
    });
  });

  // ─── Extração de tokens de cookies chunked ────────────────────

  describe('Extração de tokens de cookies chunked', () => {
    it('deve reagrupar cookies .0, .1, .2 e extrair sessão', async () => {
      const manager = SessionSyncManager.getInstance();
      const fullEncoded = encodeSession(VALID_SESSION);

      // Divide o valor em 3 partes
      const chunkSize = Math.ceil(fullEncoded.length / 3);
      const chunk0 = fullEncoded.slice(0, chunkSize);
      const chunk1 = fullEncoded.slice(chunkSize, chunkSize * 2);
      const chunk2 = fullEncoded.slice(chunkSize * 2);

      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token.0', value: chunk0 },
        { name: 'sb-proj-auth-token.1', value: chunk1 },
        { name: 'sb-proj-auth-token.2', value: chunk2 },
      ]);

      const token = await manager.extractTokenFromCookies();

      expect(token).not.toBeNull();
      expect(token!.accessToken).toBe(VALID_SESSION.access_token);
      expect(token!.userId).toBe(VALID_SESSION.user.id);

      manager.reset();
    });

    it('deve ordenar chunks corretamente mesmo se chegarem fora de ordem', () => {
      const manager = SessionSyncManager.getInstance();

      const cookies = [
        { name: 'sb-proj-auth-token.2', value: 'CCC' },
        { name: 'sb-proj-auth-token.0', value: 'AAA' },
        { name: 'sb-proj-auth-token.1', value: 'BBB' },
      ] as Electron.Cookie[];

      const groups = manager.groupChunkedCookies(cookies);

      expect(groups.get('sb-proj-auth-token')).toBe('AAABBBCCC');

      manager.reset();
    });

    it('deve tratar cookie sem sufixo numérico como valor completo', () => {
      const manager = SessionSyncManager.getInstance();

      const cookies = [
        { name: 'sb-proj-auth-token', value: 'FULL_VALUE' },
      ] as Electron.Cookie[];

      const groups = manager.groupChunkedCookies(cookies);

      expect(groups.get('sb-proj-auth-token')).toBe('FULL_VALUE');

      manager.reset();
    });
  });

  // ─── Sincronização com keychain (Requisito 2.3) ───────────────

  describe('Sincronização com keychain', () => {
    it('storeInKeychain deve salvar com serviço com.lexato.desktop e conta session-token', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      emitCookieChange({ name: 'sb-proj-auth-token', value: encoded });
      await vi.advanceTimersByTimeAsync(600);

      expect(mockSetPassword).toHaveBeenCalledWith(
        'com.lexato.desktop',
        'session-token',
        expect.any(String),
      );

      // Verifica que o JSON armazenado contém os campos corretos
      const storedJson = mockSetPassword.mock.calls[0][2];
      const stored = JSON.parse(storedJson);
      expect(stored.accessToken).toBe(VALID_SESSION.access_token);
      expect(stored.refreshToken).toBe(VALID_SESSION.refresh_token);
      expect(stored.expiresAt).toBe(VALID_SESSION.expires_at);
      expect(stored.userId).toBe(VALID_SESSION.user.id);

      manager.reset();
    });
  });

  // ─── Detecção de logout (Requisito 2.5) ───────────────────────

  describe('Detecção de logout', () => {
    it('deve limpar keychain quando cookies de sessão são removidos', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      // Simula remoção de cookie — nenhum cookie restante
      mockCookiesGet.mockResolvedValue([]);

      emitCookieChange(
        { name: 'sb-proj-auth-token', value: '' },
        true, // removed
      );

      await vi.advanceTimersByTimeAsync(600);

      expect(mockDeletePassword).toHaveBeenCalledWith(
        'com.lexato.desktop',
        'session-token',
      );

      manager.reset();
    });

    it('não deve limpar keychain se ainda existem cookies de sessão válidos', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      // Simula remoção de um chunk, mas outros ainda existem
      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      emitCookieChange(
        { name: 'sb-proj-auth-token.old', value: '' },
        true,
      );

      await vi.advanceTimersByTimeAsync(600);

      expect(mockDeletePassword).not.toHaveBeenCalled();

      manager.reset();
    });

    it('deve limpar currentSession em memória ao detectar logout', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      // Primeiro, simula login
      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);
      emitCookieChange({ name: 'sb-proj-auth-token', value: encoded });
      await vi.advanceTimersByTimeAsync(600);

      expect(manager.hasSession()).toBe(true);

      // Agora simula logout
      mockCookiesGet.mockResolvedValue([]);
      emitCookieChange({ name: 'sb-proj-auth-token', value: '' }, true);
      await vi.advanceTimersByTimeAsync(600);

      expect(manager.hasSession()).toBe(false);

      manager.reset();
    });
  });

  // ─── getSession() ─────────────────────────────────────────────

  describe('getSession()', () => {
    it('deve retornar sessão do cache em memória quando disponível', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      // Popula cache via cookie change
      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);
      emitCookieChange({ name: 'sb-proj-auth-token', value: encoded });
      await vi.advanceTimersByTimeAsync(600);

      // getSession deve retornar do cache sem consultar keychain
      mockGetPassword.mockClear();
      const session = await manager.getSession();

      expect(session).not.toBeNull();
      expect(session!.accessToken).toBe(VALID_SESSION.access_token);
      expect(mockGetPassword).not.toHaveBeenCalled();

      manager.reset();
    });

    it('deve fazer fallback para keychain quando cache está vazio', async () => {
      const manager = SessionSyncManager.getInstance();

      const keychainToken = {
        accessToken: 'from-keychain',
        refreshToken: 'rt-keychain',
        expiresAt: 9999999999,
        userId: 'uid-keychain',
      };
      mockGetPassword.mockResolvedValue(JSON.stringify(keychainToken));

      const session = await manager.getSession();

      expect(session).not.toBeNull();
      expect(session!.accessToken).toBe('from-keychain');
      expect(mockGetPassword).toHaveBeenCalledWith(
        'com.lexato.desktop',
        'session-token',
      );

      manager.reset();
    });

    it('deve retornar null quando cache e keychain estão vazios', async () => {
      const manager = SessionSyncManager.getInstance();
      mockGetPassword.mockResolvedValue(null);

      const session = await manager.getSession();

      expect(session).toBeNull();

      manager.reset();
    });

    it('deve retornar null quando keychain contém JSON inválido', async () => {
      const manager = SessionSyncManager.getInstance();
      mockGetPassword.mockResolvedValue('not-valid-json{{{');

      const session = await manager.getSession();

      expect(session).toBeNull();

      manager.reset();
    });
  });

  // ─── syncNow() ────────────────────────────────────────────────

  describe('syncNow()', () => {
    it('deve forçar extração de cookies e armazenamento no keychain', async () => {
      const manager = SessionSyncManager.getInstance();

      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      const token = await manager.syncNow();

      expect(token).not.toBeNull();
      expect(token!.accessToken).toBe(VALID_SESSION.access_token);
      expect(mockSetPassword).toHaveBeenCalled();

      manager.reset();
    });

    it('deve retornar null quando não há cookies de sessão', async () => {
      const manager = SessionSyncManager.getInstance();
      mockCookiesGet.mockResolvedValue([]);

      const token = await manager.syncNow();

      expect(token).toBeNull();
      expect(mockSetPassword).not.toHaveBeenCalled();

      manager.reset();
    });

    it('deve atualizar o cache em memória após syncNow', async () => {
      const manager = SessionSyncManager.getInstance();

      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      await manager.syncNow();

      expect(manager.hasSession()).toBe(true);

      manager.reset();
    });
  });

  // ─── Debounce ─────────────────────────────────────────────────

  describe('Debounce de mudanças rápidas de cookies', () => {
    it('deve agrupar múltiplas mudanças rápidas em uma única chamada', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      // Simula 5 mudanças rápidas (chunks chegando em sequência)
      emitCookieChange({ name: 'sb-proj-auth-token.0', value: 'a' });
      emitCookieChange({ name: 'sb-proj-auth-token.1', value: 'b' });
      emitCookieChange({ name: 'sb-proj-auth-token.2', value: 'c' });
      emitCookieChange({ name: 'sb-proj-auth-token.3', value: 'd' });
      emitCookieChange({ name: 'sb-proj-auth-token.4', value: 'e' });

      // Antes do debounce, nenhuma chamada
      expect(mockCookiesGet).not.toHaveBeenCalled();

      // Após o debounce (500ms), apenas uma chamada
      await vi.advanceTimersByTimeAsync(600);

      expect(mockCookiesGet).toHaveBeenCalledTimes(1);

      manager.reset();
    });

    it('deve resetar o timer de debounce a cada nova mudança', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      emitCookieChange({ name: 'sb-proj-auth-token.0', value: 'a' });

      // Avança 400ms (antes do debounce de 500ms)
      await vi.advanceTimersByTimeAsync(400);
      expect(mockCookiesGet).not.toHaveBeenCalled();

      // Nova mudança reseta o timer
      emitCookieChange({ name: 'sb-proj-auth-token.1', value: 'b' });

      // Avança mais 400ms (800ms total, mas apenas 400ms desde o último reset)
      await vi.advanceTimersByTimeAsync(400);
      expect(mockCookiesGet).not.toHaveBeenCalled();

      // Avança mais 200ms (600ms desde o último reset — debounce dispara)
      await vi.advanceTimersByTimeAsync(200);
      expect(mockCookiesGet).toHaveBeenCalledTimes(1);

      manager.reset();
    });
  });

  // ─── stopMonitoring() ─────────────────────────────────────────

  describe('stopMonitoring()', () => {
    it('deve remover listener de session.cookies', () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();
      manager.stopMonitoring();

      expect(mockCookiesRemoveListener).toHaveBeenCalledWith(
        'changed',
        expect.any(Function),
      );

      manager.reset();
    });

    it('deve limpar timer de debounce pendente', async () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();

      emitCookieChange({ name: 'sb-proj-auth-token', value: 'x' });

      // Para o monitoramento antes do debounce disparar
      manager.stopMonitoring();

      await vi.advanceTimersByTimeAsync(600);

      // Não deve ter processado o cookie
      expect(mockCookiesGet).not.toHaveBeenCalled();

      manager.reset();
    });

    it('não deve falhar se chamado sem startMonitoring prévio', () => {
      const manager = SessionSyncManager.getInstance();

      expect(() => manager.stopMonitoring()).not.toThrow();

      manager.reset();
    });
  });

  // ─── hasSession() ─────────────────────────────────────────────

  describe('hasSession()', () => {
    it('deve retornar false quando não há sessão', () => {
      const manager = SessionSyncManager.getInstance();
      expect(manager.hasSession()).toBe(false);
      manager.reset();
    });

    it('deve retornar true após sincronização bem-sucedida', async () => {
      const manager = SessionSyncManager.getInstance();

      const encoded = encodeSession(VALID_SESSION);
      mockCookiesGet.mockResolvedValue([
        { name: 'sb-proj-auth-token', value: encoded },
      ]);

      await manager.syncNow();

      expect(manager.hasSession()).toBe(true);

      manager.reset();
    });
  });

  // ─── reset() ──────────────────────────────────────────────────

  describe('reset()', () => {
    it('deve limpar sessão em memória e parar monitoramento', () => {
      const manager = SessionSyncManager.getInstance();
      manager.startMonitoring();
      manager.reset();

      // Após reset, getInstance retorna nova instância
      const newManager = SessionSyncManager.getInstance();
      expect(newManager.hasSession()).toBe(false);

      newManager.reset();
    });
  });
});
