/**
 * DesktopNotificationManager — Gerencia notificações nativas do SO via Supabase Realtime.
 *
 * Responsabilidades:
 * - Conectar ao Supabase Realtime no main process usando token do AuthManager
 * - Escutar INSERT na tabela `notifications` filtrado por user_id
 * - Consultar preferências do usuário para verificar `desktop_enabled` por categoria
 * - Criar notificações nativas do Electron com título, body e ícone por categoria
 * - Navegar para action_url ao clicar na notificação (deep link via IPC)
 * - Reconectar automaticamente com exponential backoff
 * - Cache de preferências com TTL de 5 minutos
 *
 * @module desktop-notification-manager
 * @requirements RF-09, D8, D10
 */

import { Notification, BrowserWindow, nativeImage } from 'electron';
import { createClient, SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';
import * as path from 'path';
import { IPC_MAIN_TO_RENDERER } from '../shared/ipc-channels';
import { AuthManager } from './auth-manager';
import { createLogger } from './logger';

const logger = createLogger('DesktopNotification');

// =============================================================================
// TIPOS
// =============================================================================

/** Categorias de notificação conforme enum do banco */
type NotificationCategory =
  | 'authentication'
  | 'financial'
  | 'evidence'
  | 'team'
  | 'system'
  | 'support';

/** Registro de notificação recebido via Realtime (colunas da tabela notifications) */
interface NotificationRow {
  id: string;
  user_id: string;
  type: string;
  category: NotificationCategory | null;
  title: string;
  message: string;
  read: boolean;
  is_critical: boolean;
  action_url: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

/** Preferência do usuário por categoria (resposta da API) */
interface CategoryPreference {
  category: NotificationCategory;
  email_enabled: boolean;
  in_app_enabled: boolean;
  push_enabled: boolean;
  desktop_enabled: boolean;
  digest_enabled: boolean;
  digest_frequency: string;
}

/** Resposta da API GET /notifications/preferences */
interface PreferencesResponse {
  preferences: CategoryPreference[];
  quiet_hours: {
    enabled: boolean;
    start: string;
    end: string;
    timezone: string;
  };
}

/** Entrada no cache de preferências */
interface PreferencesCacheEntry {
  data: PreferencesResponse;
  fetchedAt: number;
}

// =============================================================================
// CONSTANTES
// =============================================================================

/** TTL do cache de preferências em milissegundos (5 minutos) */
const PREFERENCES_CACHE_TTL_MS = 5 * 60 * 1000;

/** Delay base para exponential backoff na reconexão (1 segundo) */
const RECONNECT_BASE_DELAY_MS = 1_000;

/** Delay máximo para exponential backoff na reconexão (2 minutos) */
const RECONNECT_MAX_DELAY_MS = 120_000;

/** Tipos de notificação críticos — sempre entregues, ignoram preferências */
const CRITICAL_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  'new_device_detected',
  'security_alert',
  'account_suspended',
  'certificate_ready',
  'evidence_failed',
  'credits_exhausted',
  'mfa_code',
]);

// =============================================================================
// MAPEAMENTO CATEGORIA -> ÍCONE E RÓTULO
// =============================================================================

/** Configuração visual por categoria de notificação */
interface CategoryDisplayConfig {
  /** Rótulo legível da categoria para o subtítulo da notificação */
  label: string;
  /** Nome do arquivo de ícone em assets/ (fallback para icon.png) */
  iconFile: string;
  /** Se deve usar som urgente (notificações críticas do SO) */
  urgentSound: boolean;
}

const CATEGORY_DISPLAY: Record<NotificationCategory, CategoryDisplayConfig> = {
  authentication: { label: 'Segurança', iconFile: 'icon.png', urgentSound: true },
  financial: { label: 'Financeiro', iconFile: 'icon.png', urgentSound: false },
  evidence: { label: 'Evidências', iconFile: 'icon.png', urgentSound: false },
  team: { label: 'Equipe', iconFile: 'icon.png', urgentSound: false },
  system: { label: 'Sistema', iconFile: 'icon.png', urgentSound: true },
  support: { label: 'Suporte', iconFile: 'icon.png', urgentSound: false },
};

// =============================================================================
// CLASSE PRINCIPAL
// =============================================================================

/**
 * Gerenciador de notificações nativas do desktop.
 * Singleton — use `DesktopNotificationManager.getInstance()`.
 *
 * Ciclo de vida:
 * 1. Login do usuário -> `start(userId)` — conecta ao Realtime
 * 2. Logout do usuário -> `stop()` — desconecta e limpa cache
 * 3. Reconexão automática com exponential backoff se a conexão cair
 */
export class DesktopNotificationManager {
  private static instance: DesktopNotificationManager | null = null;

  private supabase: SupabaseClient | null = null;
  private channel: RealtimeChannel | null = null;
  private userId: string | null = null;
  private preferencesCache: PreferencesCacheEntry | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private isRunning = false;

  private constructor() {
    // Construtor privado — singleton via getInstance()
  }

  /** Retorna a instância singleton do DesktopNotificationManager */
  static getInstance(): DesktopNotificationManager {
    if (!DesktopNotificationManager.instance) {
      DesktopNotificationManager.instance = new DesktopNotificationManager();
    }
    return DesktopNotificationManager.instance;
  }

  // ─── Ciclo de vida ─────────────────────────────────────────────

  /**
   * Inicia o listener de notificações para o usuário autenticado.
   * Cria um client Supabase dedicado com o token do usuário e
   * inscreve-se no canal Realtime da tabela `notifications`.
   *
   * @param userId - ID do usuário autenticado (UUID)
   * @throws Error se não conseguir obter o token de autenticação
   */
  async start(userId: string): Promise<void> {
    if (this.isRunning && this.userId === userId) {
      logger.debug('Listener já ativo para o mesmo usuário, ignorando start duplicado');
      return;
    }

    // Para listener anterior se houver (troca de usuário)
    if (this.isRunning) {
      await this.stop();
    }

    this.userId = userId;
    this.isRunning = true;
    this.reconnectAttempts = 0;

    logger.info('Iniciando listener de notificações para userId:', userId);

    await this.connect();
  }

  /**
   * Para o listener de notificações e limpa todos os recursos.
   * Chamado no logout do usuário.
   */
  async stop(): Promise<void> {
    logger.info('Parando listener de notificações');

    this.isRunning = false;
    this.userId = null;
    this.preferencesCache = null;
    this.reconnectAttempts = 0;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.channel && this.supabase) {
      try {
        await this.supabase.removeChannel(this.channel);
      } catch (err) {
        logger.warn('Erro ao remover canal Realtime:', err);
      }
      this.channel = null;
    }

    if (this.supabase) {
      this.supabase.realtime.disconnect();
      this.supabase = null;
    }
  }

  // ─── Conexão Realtime ──────────────────────────────────────────

  /**
   * Estabelece conexão com o Supabase Realtime.
   * Cria um client dedicado usando o access token atual do AuthManager
   * para autenticar a subscription com RLS.
   */
  private async connect(): Promise<void> {
    if (!this.userId || !this.isRunning) return;

    const authManager = AuthManager.getInstance();
    const token = await authManager.getToken();

    if (!token) {
      // Token ausente no momento da conexao nao e um erro fatal:
      // significa que o usuario esta deslogado ou o keychain ainda nao
      // propagou o token salvo. Logamos em nivel info e paramos o loop.
      // O AuthManager vai chamar start() novamente apos login bem-sucedido.
      logger.info('Token indisponivel para Realtime — listener em pausa ate novo login');
      this.isRunning = false;
      return;
    }

    const supabaseUrl = process.env.SUPABASE_URL ?? '';
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY ?? '';

    if (!supabaseUrl || !supabaseAnonKey) {
      logger.error('SUPABASE_URL ou SUPABASE_ANON_KEY não configurados');
      return;
    }

    // Client dedicado para Realtime — usa o access token do usuário
    // para que o RLS filtre apenas as notificações dele
    this.supabase = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: {
          Authorization: `Bearer ${token.accessToken}`,
        },
      },
      realtime: {
        params: {
          apikey: supabaseAnonKey,
        },
        headers: {
          Authorization: `Bearer ${token.accessToken}`,
        },
      },
    });

    this.subscribeToNotifications();
  }

  /**
   * Inscreve-se no canal Realtime para receber INSERT na tabela `notifications`.
   * Filtra por user_id do usuário autenticado.
   */
  private subscribeToNotifications(): void {
    if (!this.supabase || !this.userId) return;

    const channelName = `desktop-notifications:${this.userId}`;

    this.channel = this.supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${this.userId}`,
        },
        (payload) => {
          const row = payload.new as NotificationRow;
          this.handleNewNotification(row).catch((err) => {
            logger.error('Erro ao processar notificação recebida:', err);
          });
        },
      )
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') {
          logger.info('Conectado ao Realtime — escutando notificações');
          this.reconnectAttempts = 0;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          // Valida se err existe antes de acessar propriedades
          const errorMessage = err && typeof err === 'object' && 'message' in err
            ? String(err.message)
            : 'erro desconhecido';
          const errorCode = err && typeof err === 'object' && 'code' in err
            ? String(err.code)
            : undefined;

          logger.warn(
            `Erro no canal Realtime: ${status}`,
            JSON.stringify({ message: errorMessage, code: errorCode }),
          );
          this.scheduleReconnect();
        } else if (status === 'CLOSED') {
          logger.info('Canal Realtime fechado');
          // Reconecta apenas se o manager ainda estiver ativo (não foi stop() explícito)
          if (this.isRunning) {
            this.scheduleReconnect();
          }
        }
      });
  }

  // ─── Reconexão com exponential backoff ─────────────────────────

  /**
   * Agenda reconexão com exponential backoff.
   * Delay = min(base * 2^tentativas, máximo) + jitter aleatório.
   */
  private scheduleReconnect(): void {
    if (!this.isRunning || this.reconnectTimer) return;

    const delay = Math.min(
      RECONNECT_BASE_DELAY_MS * Math.pow(2, this.reconnectAttempts),
      RECONNECT_MAX_DELAY_MS,
    );

    // Jitter de até 20% para evitar thundering herd
    const jitter = delay * 0.2 * Math.random();
    const totalDelay = Math.round(delay + jitter);

    this.reconnectAttempts++;
    logger.info(
      `Reconexão agendada em ${totalDelay}ms (tentativa ${this.reconnectAttempts})`,
    );

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;

      // Limpa conexão anterior antes de reconectar
      if (this.channel && this.supabase) {
        try {
          await this.supabase.removeChannel(this.channel);
        } catch {
          // Ignora erro na limpeza — vamos criar nova conexão
        }
        this.channel = null;
      }

      if (this.supabase) {
        this.supabase.realtime.disconnect();
        this.supabase = null;
      }

      await this.connect();
    }, totalDelay);
  }

  // ─── Processamento de notificação ──────────────────────────────

  /**
   * Processa uma notificação recebida via Realtime.
   * Verifica preferências do usuário e, se desktop_enabled,
   * exibe notificação nativa do SO.
   *
   * @param row - Registro da notificação inserida na tabela
   */
  private async handleNewNotification(row: NotificationRow): Promise<void> {
    logger.debug('Notificação recebida:', row.type, row.title);

    const isCritical = row.is_critical || CRITICAL_NOTIFICATION_TYPES.has(row.type);
    const category = row.category ?? 'system';

    // Notificações críticas ignoram preferências — sempre exibidas
    if (!isCritical) {
      const desktopEnabled = await this.isDesktopEnabledForCategory(category);
      if (!desktopEnabled) {
        logger.debug(
          `Notificação ${row.type} ignorada — desktop desabilitado para categoria ${category}`,
        );
        return;
      }
    }

    this.showNativeNotification(row, category, isCritical);
  }

  /**
   * Verifica se notificações desktop estão habilitadas para uma categoria.
   * Consulta o cache primeiro; se expirado, busca da API.
   *
   * @param category - Categoria da notificação
   * @returns true se desktop_enabled para a categoria, true por padrão se sem preferências
   */
  private async isDesktopEnabledForCategory(
    category: NotificationCategory,
  ): Promise<boolean> {
    const preferences = await this.getPreferences();
    if (!preferences) {
      // Sem preferências configuradas — padrão é habilitado
      return true;
    }

    const categoryPref = preferences.preferences.find(
      (p) => p.category === category,
    );

    // Se o usuário não configurou a categoria, padrão é habilitado
    return categoryPref?.desktop_enabled ?? true;
  }

  /**
   * Busca preferências do usuário com cache de 5 minutos.
   * Usa a API REST do backend via fetch autenticado.
   *
   * @returns Preferências do usuário ou null se falhar
   */
  private async getPreferences(): Promise<PreferencesResponse | null> {
    // Verifica cache válido
    if (this.preferencesCache) {
      const age = Date.now() - this.preferencesCache.fetchedAt;
      if (age < PREFERENCES_CACHE_TTL_MS) {
        return this.preferencesCache.data;
      }
    }

    try {
      const authManager = AuthManager.getInstance();
      const token = await authManager.getToken();
      if (!token) return null;

      const apiUrl = process.env.LEXATO_API_URL ?? '';
      if (!apiUrl) {
        logger.warn('LEXATO_API_URL não configurada — usando preferências padrão');
        return null;
      }

      const response = await fetch(`${apiUrl}/notifications/preferences`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token.accessToken}`,
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        logger.warn(
          `Falha ao buscar preferências: HTTP ${response.status} ${response.statusText}`,
        );
        return null;
      }

      const data = (await response.json()) as PreferencesResponse;

      // Atualiza cache
      this.preferencesCache = {
        data,
        fetchedAt: Date.now(),
      };

      return data;
    } catch (err) {
      logger.error('Erro ao buscar preferências de notificação:', err);
      return null;
    }
  }

  /**
   * Invalida o cache de preferências.
   * Útil quando o usuário altera preferências na interface.
   */
  invalidatePreferencesCache(): void {
    this.preferencesCache = null;
    logger.debug('Cache de preferências invalidado');
  }

  // ─── Exibição de notificação nativa ────────────────────────────

  /**
   * Exibe uma notificação nativa do SO usando a Notification API do Electron.
   * Configura ícone por categoria, som urgente para críticas,
   * e handler de click para deep link.
   *
   * @param row - Registro da notificação
   * @param category - Categoria resolvida
   * @param isCritical - Se a notificação é crítica (som urgente)
   */
  private showNativeNotification(
    row: NotificationRow,
    category: NotificationCategory,
    isCritical: boolean,
  ): void {
    if (!Notification.isSupported()) {
      logger.warn('Notificações nativas não suportadas neste SO');
      return;
    }

    const displayConfig = CATEGORY_DISPLAY[category];
    // Caminho atualizado: migração tsc → esbuild mudou output de dist/main/main/ para dist/main/
    const iconPath = path.resolve(
      __dirname, '..', '..', 'assets', displayConfig.iconFile,
    );

    const notification = new Notification({
      title: row.title,
      body: row.message,
      icon: nativeImage.createFromPath(iconPath),
      // Som urgente para notificações críticas; som padrão do SO para as demais
      silent: false,
      urgency: isCritical || displayConfig.urgentSound ? 'critical' : 'normal',
      // Subtítulo com categoria legível (macOS)
      subtitle: `Lexato - ${displayConfig.label}`,
    });

    // Deep link: ao clicar, envia IPC para o renderer navegar para o action_url
    notification.on('click', () => {
      logger.debug('Notificação clicada:', row.id, row.action_url);
      this.handleNotificationClick(row.action_url, row.id);
    });

    notification.show();
    logger.info(`Notificação exibida: [${category}] ${row.type} — "${row.title}"`);
  }

  /**
   * Processa o click em uma notificação nativa.
   * Envia IPC para o renderer navegar para o action_url (deep link)
   * e foca a janela principal do app.
   *
   * @param actionUrl - URL interna para navegação (ex: /provas/ev-123)
   * @param notificationId - ID da notificação para marcar como lida
   */
  private handleNotificationClick(
    actionUrl: string | null,
    notificationId: string,
  ): void {
    const windows = BrowserWindow.getAllWindows();
    const mainWindow = windows[0];

    if (!mainWindow) {
      logger.warn('Nenhuma janela principal encontrada para deep link');
      return;
    }

    // Foca e restaura a janela se estiver minimizada
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();

    // Envia deep link para o renderer processar a navegação
    if (actionUrl) {
      mainWindow.webContents.send(
        IPC_MAIN_TO_RENDERER.NOTIFICATION_DEEP_LINK,
        { actionUrl, notificationId },
      );
      logger.debug('Deep link enviado ao renderer:', actionUrl);
    }
  }
}
