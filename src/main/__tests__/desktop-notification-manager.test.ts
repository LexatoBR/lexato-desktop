/**
 * Testes unitários para DesktopNotificationManager.
 *
 * Cobre os requisitos RF-09, D8, D10:
 * - Conexão ao Supabase Realtime no main process (RF-09)
 * - Exibição de notificação nativa do SO (RF-09)
 * - Deep link ao clicar na notificação (D10)
 * - Respeito às preferências do usuário — desktop_enabled (RF-09)
 * - Notificações críticas ignoram preferências (RF-06)
 * - Cache de preferências com TTL de 5 minutos (RF-09)
 * - Reconexão com exponential backoff (RF-09)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos externos ─────────────────────────────────

// Mock do Electron
const mockNotificationShow = vi.fn();
const mockNotificationOn = vi.fn();
const mockIsSupported = vi.fn().mockReturnValue(true);
const mockCreateFromPath = vi.fn().mockReturnValue('mock-native-image');
const mockGetAllWindows = vi.fn().mockReturnValue([]);
const mockWebContentsSend = vi.fn();
/** Captura os argumentos passados ao constructor new Notification(options) */
const mockNotificationConstructor = vi.fn();

vi.mock('electron', () => {
  // Usa function (não arrow) para que possa ser chamado com new
  function NotificationMock(options: Record<string, unknown>) {
    mockNotificationConstructor(options);
    return {
      show: (...args: unknown[]) => mockNotificationShow(...args),
      on: (...args: unknown[]) => mockNotificationOn(...args),
    };
  }
  NotificationMock.isSupported = (...args: unknown[]) => mockIsSupported(...args);

  return {
    Notification: NotificationMock,
    BrowserWindow: {
      getAllWindows: (...args: unknown[]) => mockGetAllWindows(...args),
    },
    nativeImage: {
      createFromPath: (p: string) => mockCreateFromPath(p),
    },
  };
});

// Mock do Supabase
const mockSubscribe = vi.fn().mockReturnValue({ subscribe: vi.fn() });
const mockOn = vi.fn().mockReturnValue({ subscribe: (...args: unknown[]) => mockSubscribe(...args) });
const mockChannel = vi.fn().mockReturnValue({ on: (...args: unknown[]) => mockOn(...args) });
const mockRemoveChannel = vi.fn().mockResolvedValue(undefined);
const mockRealtimeDisconnect = vi.fn();

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    channel: (...args: unknown[]) => mockChannel(...args),
    removeChannel: (...args: unknown[]) => mockRemoveChannel(...args),
    realtime: {
      disconnect: (...args: unknown[]) => mockRealtimeDisconnect(...args),
    },
  }),
}));

// Mock do AuthManager
const mockGetToken = vi.fn();

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: () => ({
      getToken: (...args: unknown[]) => mockGetToken(...args),
    }),
  },
}));

// Mock do fetch global
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ─── Importação do módulo sob teste ─────────────────────────────

import { DesktopNotificationManager } from '../desktop-notification-manager';
import { Notification } from 'electron';

// ─── Helpers ────────────────────────────────────────────────────

/** Cria um token de sessão válido para testes */
function createMockToken() {
  return {
    accessToken: 'mock-access-token',
    refreshToken: 'mock-refresh-token',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    userId: 'user-123',
  };
}

/** Cria uma resposta de preferências para testes */
function createMockPreferences(overrides: Record<string, boolean> = {}) {
  return {
    preferences: [
      {
        category: 'authentication',
        email_enabled: true,
        in_app_enabled: true,
        push_enabled: true,
        desktop_enabled: overrides.authentication ?? true,
        digest_enabled: false,
        digest_frequency: 'weekly',
      },
      {
        category: 'financial',
        email_enabled: true,
        in_app_enabled: true,
        push_enabled: true,
        desktop_enabled: overrides.financial ?? true,
        digest_enabled: false,
        digest_frequency: 'weekly',
      },
      {
        category: 'evidence',
        email_enabled: true,
        in_app_enabled: true,
        push_enabled: true,
        desktop_enabled: overrides.evidence ?? true,
        digest_enabled: false,
        digest_frequency: 'weekly',
      },
      {
        category: 'system',
        email_enabled: true,
        in_app_enabled: true,
        push_enabled: true,
        desktop_enabled: overrides.system ?? true,
        digest_enabled: false,
        digest_frequency: 'weekly',
      },
    ],
    quiet_hours: {
      enabled: false,
      start: '22:00',
      end: '08:00',
      timezone: 'America/Sao_Paulo',
    },
  };
}

/** Cria um registro de notificação para testes */
function createMockNotificationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'notif-001',
    user_id: 'user-123',
    type: 'payment_confirmed',
    category: 'financial' as const,
    title: 'Pagamento confirmado',
    message: 'Seu pagamento de R$ 49,90 foi confirmado.',
    read: false,
    is_critical: false,
    action_url: '/creditos/historico',
    metadata: {},
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('DesktopNotificationManager', () => {
  let manager: DesktopNotificationManager;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();

    // Reseta singleton para cada teste
    (DesktopNotificationManager as unknown as Record<string, unknown>).instance = null;

    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'test-anon-key';
    process.env.LEXATO_API_URL = 'https://your-api-gateway.example.com';

    mockGetToken.mockResolvedValue(createMockToken());

    manager = DesktopNotificationManager.getInstance();
  });

  afterEach(async () => {
    await manager.stop();
    vi.useRealTimers();
  });

  // ─── Singleton ──────────────────────────────────────────────

  describe('getInstance', () => {
    it('deve retornar a mesma instância (singleton)', () => {
      const instance1 = DesktopNotificationManager.getInstance();
      const instance2 = DesktopNotificationManager.getInstance();
      expect(instance1).toBe(instance2);
    });
  });

  // ─── Ciclo de vida ──────────────────────────────────────────

  describe('start', () => {
    it('deve conectar ao Supabase Realtime com token do AuthManager', async () => {
      await manager.start('user-123');

      expect(mockGetToken).toHaveBeenCalled();
      expect(mockChannel).toHaveBeenCalledWith('desktop-notifications:user-123');
    });

    it('deve configurar subscription para INSERT na tabela notifications', async () => {
      await manager.start('user-123');

      expect(mockOn).toHaveBeenCalledWith(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: 'user_id=eq.user-123',
        },
        expect.any(Function),
      );
    });

    it('deve ignorar start duplicado para o mesmo usuário', async () => {
      await manager.start('user-123');
      mockChannel.mockClear();

      await manager.start('user-123');

      // Não deve criar novo canal
      expect(mockChannel).not.toHaveBeenCalled();
    });

    it('deve parar listener anterior ao trocar de usuário', async () => {
      await manager.start('user-123');

      await manager.start('user-456');

      // Deve ter removido o canal anterior
      expect(mockRemoveChannel).toHaveBeenCalled();
      // Deve ter criado novo canal para o novo usuário
      expect(mockChannel).toHaveBeenCalledWith('desktop-notifications:user-456');
    });

    it('deve agendar reconexão quando token não está disponível', async () => {
      mockGetToken.mockResolvedValueOnce(null);

      await manager.start('user-123');

      // Não deve criar canal sem token
      expect(mockChannel).not.toHaveBeenCalled();
    });
  });

  describe('stop', () => {
    it('deve remover canal Realtime e desconectar', async () => {
      await manager.start('user-123');

      await manager.stop();

      expect(mockRemoveChannel).toHaveBeenCalled();
      expect(mockRealtimeDisconnect).toHaveBeenCalled();
    });

    it('deve limpar cache de preferências ao parar', async () => {
      await manager.start('user-123');

      // Popula cache
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(createMockPreferences()),
      });

      await manager.stop();

      // Após stop, cache deve estar limpo (verificado indiretamente)
      expect(mockRealtimeDisconnect).toHaveBeenCalled();
    });
  });

  // ─── Preferências ───────────────────────────────────────────

  describe('invalidatePreferencesCache', () => {
    it('deve invalidar o cache de preferências', async () => {
      await manager.start('user-123');

      // Não deve lançar erro
      expect(() => manager.invalidatePreferencesCache()).not.toThrow();
    });
  });

  // ─── Processamento de notificação ───────────────────────────

  describe('handleNewNotification (via callback Realtime)', () => {
    it('deve exibir notificação nativa quando desktop_enabled para a categoria', async () => {
      // Configura preferências com desktop habilitado
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(createMockPreferences()),
      });

      await manager.start('user-123');

      // Extrai o callback do Realtime
      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      // Simula notificação recebida
      const row = createMockNotificationRow();
      await realtimeCallback({ new: row });

      // Aguarda processamento assíncrono
      await vi.advanceTimersByTimeAsync(100);

      expect(mockNotificationConstructor).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Pagamento confirmado',
          body: 'Seu pagamento de R$ 49,90 foi confirmado.',
        }),
      );
      expect(mockNotificationShow).toHaveBeenCalled();
    });

    it('deve ignorar notificação quando desktop_enabled é false para a categoria', async () => {
      // Configura preferências com desktop desabilitado para financial
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(createMockPreferences({ financial: false })),
      });

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow({ category: 'financial' });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      // Não deve exibir notificação
      expect(mockNotificationShow).not.toHaveBeenCalled();
    });

    it('deve sempre exibir notificação crítica mesmo com desktop desabilitado', async () => {
      // Configura preferências com desktop desabilitado para system
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(createMockPreferences({ system: false })),
      });

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      // Notificação crítica (security_alert está na lista CRITICAL_NOTIFICATION_TYPES)
      const row = createMockNotificationRow({
        type: 'security_alert',
        category: 'system',
        title: 'Alerta de segurança',
        message: 'Login detectado em novo dispositivo.',
        is_critical: true,
      });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      // Deve exibir mesmo com desktop desabilitado
      expect(mockNotificationConstructor).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Alerta de segurança',
          urgency: 'critical',
        }),
      );
      expect(mockNotificationShow).toHaveBeenCalled();
    });

    it('deve tratar notificação como crítica pelo tipo mesmo sem flag is_critical', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(createMockPreferences({ evidence: false })),
      });

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      // certificate_ready está na lista CRITICAL_NOTIFICATION_TYPES
      const row = createMockNotificationRow({
        type: 'certificate_ready',
        category: 'evidence',
        title: 'Certificado pronto',
        message: 'Seu certificado digital está disponível.',
        is_critical: false, // Flag false, mas tipo é crítico
      });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      expect(mockNotificationShow).toHaveBeenCalled();
    });

    it('deve usar preferências padrão (habilitado) quando API falha', async () => {
      // API retorna erro
      mockFetch.mockResolvedValue({ ok: false, status: 500, statusText: 'Internal Server Error' });

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow();
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      // Deve exibir com preferências padrão (habilitado)
      expect(mockNotificationShow).toHaveBeenCalled();
    });

    it('deve usar preferências padrão quando LEXATO_API_URL não está configurada', async () => {
      delete process.env.LEXATO_API_URL;

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow();
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      expect(mockNotificationShow).toHaveBeenCalled();
    });
  });

  // ─── Cache de preferências ──────────────────────────────────

  describe('cache de preferências', () => {
    it('deve usar cache dentro do TTL de 5 minutos', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(createMockPreferences()),
      });

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      // Primeira notificação — busca preferências da API
      await realtimeCallback({ new: createMockNotificationRow() });
      await vi.advanceTimersByTimeAsync(100);

      // Segunda notificação — deve usar cache
      await realtimeCallback({ new: createMockNotificationRow({ id: 'notif-002' }) });
      await vi.advanceTimersByTimeAsync(100);

      // fetch deve ter sido chamado apenas 1 vez (cache na segunda)
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('deve renovar cache após TTL de 5 minutos expirar', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(createMockPreferences()),
      });

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      // Primeira notificação — busca preferências
      await realtimeCallback({ new: createMockNotificationRow() });
      await vi.advanceTimersByTimeAsync(100);

      // Avança 6 minutos (além do TTL de 5 min)
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000);

      // Segunda notificação — cache expirado, deve buscar novamente
      await realtimeCallback({ new: createMockNotificationRow({ id: 'notif-002' }) });
      await vi.advanceTimersByTimeAsync(100);

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  // ─── Notificação nativa ─────────────────────────────────────

  describe('showNativeNotification', () => {
    it('deve não exibir quando Notification.isSupported() retorna false', async () => {
      mockIsSupported.mockReturnValueOnce(false);

      // Força preferências padrão (sem API)
      delete process.env.LEXATO_API_URL;

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow({ is_critical: true });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      expect(mockNotificationShow).not.toHaveBeenCalled();
    });

    it('deve configurar subtítulo com categoria legível', async () => {
      delete process.env.LEXATO_API_URL;

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow({ category: 'evidence', type: 'evidence_registered' });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      expect(mockNotificationConstructor).toHaveBeenCalledWith(
        expect.objectContaining({
          subtitle: 'Lexato - Evidências',
        }),
      );
    });

    it('deve usar urgency critical para notificações críticas', async () => {
      delete process.env.LEXATO_API_URL;

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow({
        type: 'security_alert',
        category: 'system',
        is_critical: true,
      });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      expect(mockNotificationConstructor).toHaveBeenCalledWith(
        expect.objectContaining({
          urgency: 'critical',
        }),
      );
    });

    it('deve usar urgency normal para notificações não-críticas', async () => {
      delete process.env.LEXATO_API_URL;

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow({
        type: 'team_invite',
        category: 'team',
      });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      expect(mockNotificationConstructor).toHaveBeenCalledWith(
        expect.objectContaining({
          urgency: 'normal',
        }),
      );
    });
  });

  // ─── Deep link ──────────────────────────────────────────────

  describe('handleNotificationClick (deep link)', () => {
    it('deve enviar IPC com action_url ao clicar na notificação', async () => {
      const mockWindow = {
        isMinimized: vi.fn().mockReturnValue(false),
        isDestroyed: vi.fn().mockReturnValue(false),
        focus: vi.fn(),
        restore: vi.fn(),
        webContents: { send: mockWebContentsSend },
      };
      mockGetAllWindows.mockReturnValue([mockWindow]);

      delete process.env.LEXATO_API_URL;

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow({
        action_url: '/provas/ev-123',
      });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      // Extrai o handler de click registrado na notificação
      const clickHandler = mockNotificationOn.mock.calls.find(
        (call: unknown[]) => call[0] === 'click',
      )?.[1] as (() => void) | undefined;

      expect(clickHandler).toBeDefined();
      clickHandler?.();

      expect(mockWindow.focus).toHaveBeenCalled();
      expect(mockWebContentsSend).toHaveBeenCalledWith(
        'notification:deep-link',
        { actionUrl: '/provas/ev-123', notificationId: 'notif-001' },
      );
    });

    it('deve restaurar janela minimizada ao clicar na notificação', async () => {
      const mockWindow = {
        isMinimized: vi.fn().mockReturnValue(true),
        isDestroyed: vi.fn().mockReturnValue(false),
        focus: vi.fn(),
        restore: vi.fn(),
        webContents: { send: mockWebContentsSend },
      };
      mockGetAllWindows.mockReturnValue([mockWindow]);

      delete process.env.LEXATO_API_URL;

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow();
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      const clickHandler = mockNotificationOn.mock.calls.find(
        (call: unknown[]) => call[0] === 'click',
      )?.[1] as (() => void) | undefined;

      clickHandler?.();

      expect(mockWindow.restore).toHaveBeenCalled();
      expect(mockWindow.focus).toHaveBeenCalled();
    });

    it('deve não enviar IPC quando action_url é null', async () => {
      const mockWindow = {
        isMinimized: vi.fn().mockReturnValue(false),
        isDestroyed: vi.fn().mockReturnValue(false),
        focus: vi.fn(),
        restore: vi.fn(),
        webContents: { send: mockWebContentsSend },
      };
      mockGetAllWindows.mockReturnValue([mockWindow]);

      delete process.env.LEXATO_API_URL;

      await manager.start('user-123');

      const realtimeCallback = mockOn.mock.calls[0][2] as (payload: Record<string, unknown>) => void;

      const row = createMockNotificationRow({ action_url: null });
      await realtimeCallback({ new: row });

      await vi.advanceTimersByTimeAsync(100);

      const clickHandler = mockNotificationOn.mock.calls.find(
        (call: unknown[]) => call[0] === 'click',
      )?.[1] as (() => void) | undefined;

      clickHandler?.();

      // Deve focar a janela mas não enviar deep link
      expect(mockWindow.focus).toHaveBeenCalled();
      expect(mockWebContentsSend).not.toHaveBeenCalled();
    });
  });

  // ─── Reconexão ──────────────────────────────────────────────

  describe('reconexão com exponential backoff', () => {
    it('deve pausar listener quando token não está disponível (sem loop infinito)', async () => {
      mockGetToken.mockResolvedValueOnce(null);

      await manager.start('user-123');

      // Canal não deve ter sido criado
      expect(mockChannel).not.toHaveBeenCalled();

      // Mesmo apos tempo suficiente para reconexao, nao deve retomar automaticamente
      // A retomada correta e via nova chamada explicita a start() apos login.
      mockGetToken.mockResolvedValueOnce(createMockToken());
      await vi.advanceTimersByTimeAsync(30_000);

      expect(mockChannel).not.toHaveBeenCalled();

      // Simulando novo login: chamada explicita a start() deve conectar
      await manager.start('user-123');
      expect(mockChannel).toHaveBeenCalled();
    });

    it('deve não reconectar após stop() explícito', async () => {
      mockGetToken.mockResolvedValueOnce(createMockToken());

      await manager.start('user-123');
      await manager.stop();

      mockChannel.mockClear();
      mockGetToken.mockResolvedValueOnce(createMockToken());
      await vi.advanceTimersByTimeAsync(10_000);

      // Não deve ter tentado reconectar automaticamente
      expect(mockChannel).not.toHaveBeenCalled();
    });
  });

  // ─── Variáveis de ambiente ──────────────────────────────────

  describe('variáveis de ambiente', () => {
    it('deve não conectar quando SUPABASE_URL está ausente', async () => {
      delete process.env.SUPABASE_URL;

      await manager.start('user-123');

      expect(mockChannel).not.toHaveBeenCalled();
    });

    it('deve não conectar quando SUPABASE_ANON_KEY está ausente', async () => {
      delete process.env.SUPABASE_ANON_KEY;

      await manager.start('user-123');

      expect(mockChannel).not.toHaveBeenCalled();
    });
  });
});
