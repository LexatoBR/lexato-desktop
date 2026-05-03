/**
 * AuthManager — Gerencia autenticação OAuth2/PKCE com Supabase Auth (provedor Google).
 *
 * Responsabilidades:
 * - Fluxo OAuth2/PKCE via navegador externo do SO
 * - Recepção de callback via deep link (lexato://auth/callback)
 * - Fallback com servidor HTTP local temporário em 127.0.0.1
 * - Armazenamento seguro de token no keychain nativo via keytar
 * - Renovação automática de token via Supabase SDK
 * - Logout com remoção do token e limpeza de sessão
 */
import { app, shell } from 'electron';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as http from 'http';
import * as crypto from 'crypto';
import * as os from 'os';
import * as keytar from './secure-store';
import type { AuthResult, SessionToken, UserProfile, CreditsInfo } from '@lexato/types';
import { createLogger } from './logger';
import { createObservabilityLogger } from './observability-logger';

// Logger estruturado substitui console.error direto — níveis controlados por LEXATO_LOG_LEVEL
const logger = createLogger('AUTH');

// Logger de observabilidade dedicado para operações Supabase (Requisitos 5.1-5.5)
const supabaseLogger = createObservabilityLogger('SUPABASE');

/** Limiar em ms para considerar uma operação de banco lenta (Requisito 5.5) */
const SLOW_QUERY_THRESHOLD_MS = 3000;

/** Constantes do serviço de keychain */
const KEYCHAIN_SERVICE = 'com.lexato.desktop';
const KEYCHAIN_ACCOUNT = 'session-token';

/** Protocolo customizado para deep link */
const PROTOCOL_SCHEME = 'lexato';

/** Timeout para aguardar callback de autenticação (ms) */
const AUTH_CALLBACK_TIMEOUT = 120_000;

/**
 * Gera user-agent identificável para o Lexato Desktop.
 * Formato: LexatoDesktop/<version> (<OS> <arch>) Electron/<electronVersion>
 * Permite que o frontend identifique sessões do desktop corretamente.
 */
function buildDesktopUserAgent(): string {
  const appVersion = app.getVersion() || '1.0.0';
  const platform = os.platform();
  const arch = os.arch();
  const osRelease = os.release();

  // Mapeia platform para nome legível
  const osName =
    platform === 'darwin' ? 'macOS' :
    platform === 'win32' ? 'Windows' :
    platform === 'linux' ? 'Linux' :
    platform;

  const electronVersion = process.versions.electron || 'unknown';

  return `LexatoDesktop/${appVersion} (${osName} ${osRelease}; ${arch}) Electron/${electronVersion}`;
}

/**
 * Gera code_verifier e code_challenge para PKCE (RFC 7636).
 */
function generatePKCE(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  return { codeVerifier, codeChallenge };
}

/**
 * AuthManager — Singleton que gerencia todo o ciclo de autenticação no main process.
 */
export class AuthManager {
  private static instance: AuthManager | null = null;

  private supabase: SupabaseClient;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private localServer: http.Server | null = null;

  private constructor() {
    const supabaseUrl = process.env.SUPABASE_URL ?? '';
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY ?? '';

    // User-agent customizado para que o Supabase Auth registre a sessão
    // como "Lexato Desktop" em vez de "node" genérico
    const userAgent = buildDesktopUserAgent();

    this.supabase = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
        flowType: 'pkce',
      },
      global: {
        headers: {
          'User-Agent': userAgent,
          'X-Client-Info': userAgent,
        },
      },
    });
  }

  /** Retorna a instância singleton do AuthManager */
  static getInstance(): AuthManager {
    if (!AuthManager.instance) {
      AuthManager.instance = new AuthManager();
    }
    return AuthManager.instance;
  }

  /**
   * Registra o protocolo customizado `lexato://` para receber deep links.
   * Deve ser chamado antes de `app.whenReady()`.
   */
  registerProtocol(): void {
    app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
  }

  // ─── Fluxo OAuth2/PKCE ──────────────────────────────────────

  /**
   * Inicia o fluxo OAuth2/PKCE completo.
   * 1. Tenta receber callback via deep link
   * 2. Se falhar, usa servidor HTTP local como fallback
   */
  async startOAuthFlow(): Promise<AuthResult> {
    const { codeVerifier, codeChallenge } = generatePKCE();

    // Tenta primeiro via deep link
    try {
      return await this.startOAuthWithDeepLink(codeVerifier, codeChallenge);
    } catch {
      // Fallback: servidor HTTP local temporário
      return this.startOAuthWithLocalServer(codeVerifier, codeChallenge);
    }
  }

  /**
   * Fluxo OAuth via deep link (lexato://auth/callback).
   */
  private async startOAuthWithDeepLink(
    codeVerifier: string,
    codeChallenge: string,
  ): Promise<AuthResult> {
    const redirectUrl = `${PROTOCOL_SCHEME}://auth/callback`;

    const authUrl = this.buildAuthUrl(codeChallenge, redirectUrl);
    await shell.openExternal(authUrl);

    return new Promise<AuthResult>((resolve) => {
      const timeout = setTimeout(() => {
        app.removeAllListeners('open-url');
        resolve({ success: false, error: 'Tempo limite de autenticação excedido' });
      }, AUTH_CALLBACK_TIMEOUT);

      app.once('open-url', async (_event, deepLinkUrl) => {
        clearTimeout(timeout);
        try {
          const result = await this.handleCallback(deepLinkUrl, codeVerifier);
          resolve(result);
        } catch (err) {
          resolve({
            success: false,
            error: `Erro ao processar callback: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      });
    });
  }

  /**
   * Fallback: servidor HTTP local temporário em 127.0.0.1 com porta aleatória.
   */
  private async startOAuthWithLocalServer(
    codeVerifier: string,
    codeChallenge: string,
  ): Promise<AuthResult> {
    const { port, server } = await this.startLocalCallbackServer();
    const redirectUrl = `http://127.0.0.1:${port}/auth/callback`;

    const authUrl = this.buildAuthUrl(codeChallenge, redirectUrl);
    await shell.openExternal(authUrl);

    return new Promise<AuthResult>((resolve) => {
      const timeout = setTimeout(() => {
        this.stopLocalServer();
        resolve({ success: false, error: 'Tempo limite de autenticação excedido' });
      }, AUTH_CALLBACK_TIMEOUT);

      server.once('auth-callback', async (callbackUrl: string) => {
        clearTimeout(timeout);
        this.stopLocalServer();
        try {
          const result = await this.handleCallback(callbackUrl, codeVerifier);
          resolve(result);
        } catch (err) {
          resolve({
            success: false,
            error: `Erro ao processar callback: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      });
    });
  }

  /**
   * Constrói a URL de autorização OAuth2/PKCE do Supabase.
   */
  private buildAuthUrl(codeChallenge: string, redirectTo: string): string {
    const supabaseUrl = process.env.SUPABASE_URL || '';
    const params = new URLSearchParams({
      provider: 'google',
      redirect_to: redirectTo,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `${supabaseUrl}/auth/v1/authorize?${params.toString()}`;
  }

  // ─── Callback e troca de código ──────────────────────────────

  /**
   * Processa o callback de autenticação (deep link ou HTTP local).
   * Extrai o authorization code e troca por sessão via Supabase SDK.
   */
  async handleDeepLink(deepLinkUrl: string): Promise<void> {
    // Delega ao handler interno — usado quando o app já está aberto
    // e recebe um deep link via segundo-open-url
    const result = await this.handleCallback(deepLinkUrl, '');
    if (!result.success) {
      throw new Error(result.error || 'Falha na autenticação via deep link');
    }
  }

  /**
   * Processa callback extraindo code e trocando por sessão.
   */
  private async handleCallback(
    callbackUrl: string,
    _codeVerifier: string,
  ): Promise<AuthResult> {
    const parsed = new URL(callbackUrl);
    const code = parsed.searchParams.get('code');

    if (!code) {
      const error = parsed.searchParams.get('error_description')
        || parsed.searchParams.get('error')
        || 'Código de autorização não encontrado no callback';
      return { success: false, error };
    }

    const { data, error } = await this.supabase.auth.exchangeCodeForSession(code);

    if (error || !data.session) {
      return {
        success: false,
        error: error?.message || 'Falha ao trocar código por sessão',
      };
    }

    const token: SessionToken = {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
      userId: data.session.user.id,
    };

    await this.storeToken(token);
    this.scheduleTokenRefresh(token);

    return { success: true, token };
  }

  // ─── Servidor HTTP local (fallback) ──────────────────────────

  /**
   * Inicia servidor HTTP local temporário em 127.0.0.1 com porta aleatória.
   * Retorna a porta alocada e a referência ao servidor.
   */
  async startLocalCallbackServer(): Promise<{ port: number; server: http.Server & { once(event: 'auth-callback', listener: (url: string) => void): any } }> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.url?.startsWith('/auth/callback')) {
          const fullUrl = `http://127.0.0.1${req.url}`;

          // Responde ao navegador com página de sucesso
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <html>
              <body style="font-family: sans-serif; text-align: center; padding: 60px;">
                <h2>Autenticação concluída</h2>
                <p>Você pode fechar esta janela e voltar ao Lexato Desktop.</p>
              </body>
            </html>
          `);

          server.emit('auth-callback', fullUrl);
        } else {
          res.writeHead(404);
          res.end();
        }
      }) as http.Server & { once(event: 'auth-callback', listener: (url: string) => void): any };

      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address !== 'string') {
          this.localServer = server;
          resolve({ port: address.port, server });
        } else {
          reject(new Error('Falha ao obter porta do servidor local'));
        }
      });

      server.on('error', (err) => {
        reject(new Error(`Erro ao iniciar servidor local: ${err.message}`));
      });
    });
  }

  /** Encerra o servidor HTTP local se estiver ativo */
  private stopLocalServer(): void {
    if (this.localServer) {
      this.localServer.close();
      this.localServer = null;
    }
  }

  // ─── Armazenamento de token no keychain ──────────────────────

  /**
   * Armazena token de sessão no keychain nativo do SO.
   * Windows: Credential Manager | macOS: Keychain | Linux: libsecret
   */
  async storeToken(token: SessionToken): Promise<void> {
    const serialized = JSON.stringify(token);
    await keytar.setPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, serialized);
  }

  /**
   * Recupera token de sessão do keychain nativo.
   * Retorna null se não houver token armazenado.
   */
  async getToken(): Promise<SessionToken | null> {
    const serialized = await keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
    if (!serialized) return null;

    try {
      return JSON.parse(serialized) as SessionToken;
    } catch {
      // Token corrompido — remove do keychain
      await keytar.deletePassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
      return null;
    }
  }

  // ─── Renovação automática de token ───────────────────────────

  /**
   * Renova o token de sessão via Supabase SDK.
   * Atualiza o keychain com o novo token.
   */
  async refreshToken(): Promise<SessionToken> {
    const currentToken = await this.getToken();
    if (!currentToken) {
      throw new Error('Nenhum token encontrado para renovação');
    }

    // Define a sessão atual no Supabase para permitir refresh
    await this.supabase.auth.setSession({
      access_token: currentToken.accessToken,
      refresh_token: currentToken.refreshToken,
    });

    const { data, error } = await this.supabase.auth.refreshSession();

    if (error || !data.session) {
      // Remove token inválido do keychain
      await keytar.deletePassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
      throw new Error(error?.message || 'Falha ao renovar sessão');
    }

    const newToken: SessionToken = {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
      userId: data.session.user.id,
    };

    await this.storeToken(newToken);
    this.scheduleTokenRefresh(newToken);

    return newToken;
  }

  /**
   * Agenda renovação automática do token 5 minutos antes da expiração.
   */
  private scheduleTokenRefresh(token: SessionToken): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const refreshInMs = Math.max((token.expiresAt - nowSeconds - 300) * 1000, 0);

    this.refreshTimer = setTimeout(async () => {
      try {
        await this.refreshToken();
      } catch {
        // Falha na renovação — o renderer será notificado na próxima chamada
        // e redirecionará para a tela de login (Requisito 1.6)
      }
    }, refreshInMs);
  }

  // ─── Logout ──────────────────────────────────────────────────

  /**
   * Realiza logout completo:
   * - Remove token do keychain
   * - Cancela timer de renovação
   * - Encerra sessão no Supabase
   * - Limpa dados de sessão local
   */
  async logout(): Promise<void> {
    // Cancela renovação automática
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }

    // Remove token do keychain nativo
    await keytar.deletePassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);

    // Encerra sessão no Supabase
    await this.supabase.auth.signOut();

    // Encerra servidor local se ativo
    this.stopLocalServer();
  }

  // ─── Inicialização ───────────────────────────────────────────

  /**
   * Garante que existe um token válido antes de operações críticas (ex: captura).
   *
   * Verifica se o token está expirado ou prestes a expirar (margem de 60s).
   * Se estiver, tenta refresh silencioso. Se o refresh falhar, retorna null
   * para que o caller redirecione o usuário para login.
   *
   * @returns Token válido ou null se a sessão não pôde ser restaurada
   */
  async ensureValidToken(): Promise<SessionToken | null> {
    const token = await this.getToken();
    if (!token) return null;

    const nowSeconds = Math.floor(Date.now() / 1000);

    // Token ainda válido (margem de 60s) — retorna direto
    if (token.expiresAt > nowSeconds + 60) {
      return token;
    }

    // Token expirado ou prestes a expirar — tenta refresh silencioso
    try {
      return await this.refreshToken();
    } catch {
      // Refresh falhou (sessão revogada, refresh_token expirado, etc.)
      return null;
    }
  }

  /**
   * Tenta restaurar sessão existente a partir do token no keychain.
   * Renova automaticamente se o token estiver próximo da expiração.
   * Retorna null se não houver sessão válida.
   */
  async restoreSession(): Promise<SessionToken | null> {
    const token = await this.getToken();
    if (!token) return null;

    const nowSeconds = Math.floor(Date.now() / 1000);

    // Token expirado ou prestes a expirar — tenta renovar
    if (token.expiresAt <= nowSeconds + 60) {
      try {
        return await this.refreshToken();
      } catch {
        return null;
      }
    }

    // Token válido — agenda renovação automática
    this.scheduleTokenRefresh(token);
    return token;
  }

  // ─── Login com Email/Senha ───────────────────────────────────

  /**
   * Realiza login com email e senha via Supabase Auth.
   */
  async signInWithEmail(email: string, password: string): Promise<AuthResult> {
    try {
      const { data, error } = await this.supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error || !data.session) {
        return {
          success: false,
          error: error?.message || 'Falha na autenticação',
        };
      }

      const token: SessionToken = {
        accessToken: data.session.access_token,
        refreshToken: data.session.refresh_token,
        expiresAt: data.session.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
        userId: data.session.user.id,
      };

      await this.storeToken(token);
      this.scheduleTokenRefresh(token);

      return { success: true, token };
    } catch (err) {
      return {
        success: false,
        error: `Erro na autenticação: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // ─── Consultas ao Supabase ───────────────────────────────────

  /**
   * Busca o perfil do usuário na tabela profiles.
   */
  async getUserProfile(userId: string): Promise<UserProfile | null> {
    const span = supabaseLogger.startOperation('select', {
      module: 'SUPABASE',
    });

    try {
      const token = await this.getToken();
      if (!token) return null;

      // Resolve 'me' para o userId real do token armazenado
      const resolvedId = userId === 'me' ? token.userId : userId;

      // Define sessão para autenticar a query
      await this.supabase.auth.setSession({
        access_token: token.accessToken,
        refresh_token: token.refreshToken,
      });

      const { data, error } = await this.supabase
        .from('profiles')
        .select('id, email, full_name, avatar_url, role, onboarding_completed')
        .eq('id', resolvedId)
        .single();

      const durationMs = Date.now() - span.startTime;

      if (error || !data) {
        // Requisito 5.3: log ERROR para falhas de banco
        supabaseLogger.endOperation(span, 'failure', {
          table: 'profiles',
          operation: 'select',
          postgresCode: error?.code ?? null,
          errorMessage: error?.message ?? 'Nenhum dado retornado',
          recoverable: true,
        });

        logger.error('Erro ao buscar perfil:', error?.message);

        // Fallback: extrai dados básicos do token JWT do Supabase Auth
        // quando a tabela profiles não retorna dados (ex: perfil ainda não criado)
        try {
          const { data: authData } = await this.supabase.auth.getUser();
          if (authData?.user) {
            const meta = authData.user.user_metadata ?? {};
            return {
              id: authData.user.id,
              email: authData.user.email ?? '',
              fullName: meta.full_name ?? meta.name ?? null,
              avatarUrl: meta.avatar_url ?? null,
              role: 'user',
              onboardingCompleted: false,
            };
          }
        } catch (fallbackErr) {
          logger.error('Fallback auth.getUser também falhou:', fallbackErr);
        }

        return null;
      }

      // Requisito 5.4: log DEBUG para consultas com filtros e registros retornados
      supabaseLogger.debug(JSON.stringify({
        table: 'profiles',
        operation: 'select',
        filters: { id: resolvedId },
        recordsReturned: 1,
        durationMs,
      }));

      // Requisito 5.5: log WARN para operações que excedam 3 segundos
      if (durationMs > SLOW_QUERY_THRESHOLD_MS) {
        supabaseLogger.warn(JSON.stringify({
          table: 'profiles',
          operation: 'select',
          durationMs,
          message: `Query lenta detectada: ${durationMs}ms excede limiar de ${SLOW_QUERY_THRESHOLD_MS}ms`,
        }));
      }

      supabaseLogger.endOperation(span, 'success', {
        table: 'profiles',
        operation: 'select',
        recordsReturned: 1,
        durationMs,
      });

      return {
        id: data.id,
        email: data.email,
        fullName: data.full_name,
        avatarUrl: data.avatar_url,
        role: data.role as 'user' | 'admin' | 'staff',
        onboardingCompleted: data.onboarding_completed ?? false,
      };
    } catch (err) {
      // Requisito 5.3: log ERROR para falhas de banco
      supabaseLogger.endOperation(span, 'failure', {
        table: 'profiles',
        operation: 'select',
        errorMessage: err instanceof Error ? err.message : String(err),
        error: err,
        recoverable: true,
      });

      logger.error('Erro ao buscar perfil:', err);
      return null;
    }
  }

  /**
   * Busca o saldo de créditos do usuário.
   * Soma o campo `remaining` de todos os registros não expirados.
   */
  async getCreditsBalance(userId: string): Promise<CreditsInfo> {
    const span = supabaseLogger.startOperation('select', {
      module: 'SUPABASE',
    });

    try {
      const token = await this.getToken();
      if (!token) {
        supabaseLogger.endOperation(span, 'success', {
          table: 'credits',
          operation: 'select',
          message: 'Sem token disponivel, retornando saldo zero',
        });
        return { balance: 0, expiringCredits: 0, expiringAt: null };
      }

      // Define sessão para autenticar a query
      await this.supabase.auth.setSession({
        access_token: token.accessToken,
        refresh_token: token.refreshToken,
      });

      const now = new Date().toISOString();

      // Busca créditos válidos (não expirados ou sem data de expiração)
      const { data, error } = await this.supabase
        .from('credits')
        .select('remaining, expires_at')
        .eq('user_id', userId)
        .or(`expires_at.is.null,expires_at.gt.${now}`)
        .gt('remaining', 0);

      const durationMs = Date.now() - span.startTime;

      if (error) {
        // Requisito 5.3: log ERROR para falhas de banco
        supabaseLogger.endOperation(span, 'failure', {
          table: 'credits',
          operation: 'select',
          postgresCode: error.code ?? null,
          errorMessage: error.message,
          recoverable: true,
        });

        logger.error('Erro ao buscar créditos:', error.message);
        return { balance: 0, expiringCredits: 0, expiringAt: null };
      }

      const recordsReturned = data?.length ?? 0;

      // Requisito 5.4: log DEBUG para consultas com filtros e registros retornados
      supabaseLogger.debug(JSON.stringify({
        table: 'credits',
        operation: 'select',
        filters: { user_id: userId, remaining_gt: 0, expires_at: 'not_expired' },
        recordsReturned,
        durationMs,
      }));

      // Requisito 5.5: log WARN para operações que excedam 3 segundos
      if (durationMs > SLOW_QUERY_THRESHOLD_MS) {
        supabaseLogger.warn(JSON.stringify({
          table: 'credits',
          operation: 'select',
          durationMs,
          message: `Query lenta detectada: ${durationMs}ms excede limiar de ${SLOW_QUERY_THRESHOLD_MS}ms`,
        }));
      }

      if (!data || data.length === 0) {
        supabaseLogger.endOperation(span, 'success', {
          table: 'credits',
          operation: 'select',
          recordsReturned: 0,
          durationMs,
        });
        return { balance: 0, expiringCredits: 0, expiringAt: null };
      }

      // Soma total de créditos
      const balance = data.reduce((sum, row) => sum + (row.remaining || 0), 0);

      // Encontra créditos que vão expirar em breve (próximos 30 dias)
      const thirtyDaysFromNow = new Date();
      thirtyDaysFromNow.setDate(thirtyDaysFromNow.getDate() + 30);

      const expiringRows = data.filter(row => {
        if (!row.expires_at) return false;
        const expiresAt = new Date(row.expires_at);
        return expiresAt <= thirtyDaysFromNow;
      });

      const expiringCredits = expiringRows.reduce((sum, row) => sum + (row.remaining || 0), 0);
      
      // Pega a data de expiração mais próxima
      const expiringAt = expiringRows.length > 0
        ? expiringRows
            .map(r => r.expires_at)
            .filter(Boolean)
            .sort()[0] || null
        : null;

      supabaseLogger.endOperation(span, 'success', {
        table: 'credits',
        operation: 'select',
        recordsReturned,
        balance,
        durationMs,
      });

      return { balance, expiringCredits, expiringAt };
    } catch (err) {
      // Requisito 5.3: log ERROR para falhas de banco
      supabaseLogger.endOperation(span, 'failure', {
        table: 'credits',
        operation: 'select',
        errorMessage: err instanceof Error ? err.message : String(err),
        error: err,
        recoverable: true,
      });

      logger.error('Erro ao buscar créditos:', err);
      return { balance: 0, expiringCredits: 0, expiringAt: null };
    }
  }
}
