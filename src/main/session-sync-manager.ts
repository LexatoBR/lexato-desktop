/**
 * SessionSyncManager — Sincroniza sessão de autenticação entre cookies do BrowserWindow e keychain nativo.
 *
 * Responsabilidades:
 * - Monitorar cookies Supabase no BrowserWindow via session.cookies.on('changed')
 * - Extrair access_token e refresh_token dos cookies sb-*-auth-token (incluindo chunks)
 * - Armazenar no keychain nativo via keytar (formato compatível com AuthManager)
 * - Detectar logout (remoção de cookies) e limpar keychain
 * - Expor getSession() para outros módulos do main process
 *
 * Formato dos cookies Supabase SSR:
 * - Cookie único: sb-<project-ref>-auth-token (valor base64url do JSON da sessão)
 * - Cookies chunked: sb-<project-ref>-auth-token.0, .1, .2, ... (valor dividido em partes)
 *
 * @see design.md — Seção "SessionSyncManager"
 * Requisitos: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6
 */
import { session } from 'electron';
import * as keytar from './secure-store';
import { createObservabilityLogger } from './observability-logger';
import type { SessionToken } from '@lexato/types';

const logger = createObservabilityLogger('SESSION_SYNC');

/** Constantes do serviço de keychain — compatíveis com AuthManager */
const KEYCHAIN_SERVICE = 'com.lexato.desktop';
const KEYCHAIN_ACCOUNT = 'session-token';

/** Padrão regex para identificar cookies de autenticação Supabase */
const SUPABASE_AUTH_COOKIE_PATTERN = /^sb-[a-zA-Z0-9]+-auth-token/;

/** Debounce em ms para reagrupar cookies chunked antes de processar */
const COOKIE_DEBOUNCE_MS = 500;

/**
 * SessionSyncManager — Singleton que sincroniza cookies Supabase com o keychain nativo.
 */
export class SessionSyncManager {
  private static instance: SessionSyncManager | null = null;

  /** Token de sessão atual em memória (cache para acesso rápido) */
  private currentSession: SessionToken | null = null;

  /** Timer de debounce para agrupar mudanças de cookies */
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  /** Flag indicando se o monitoramento está ativo */
  private monitoring = false;

  /** Referência ao handler de cookies para remoção posterior */
  private cookieChangeHandler: ((event: Electron.Event, cookie: Electron.Cookie, cause: string, removed: boolean) => void) | null = null;

  private constructor() {}

  /** Retorna a instância singleton do SessionSyncManager */
  static getInstance(): SessionSyncManager {
    if (!SessionSyncManager.instance) {
      SessionSyncManager.instance = new SessionSyncManager();
    }
    return SessionSyncManager.instance;
  }

  // ─── Monitoramento de Cookies ─────────────────────────────────

  /**
   * Inicia o monitoramento de cookies de autenticação Supabase.
   * Deve ser chamado após app.whenReady() quando a session do Electron está disponível.
   */
  startMonitoring(): void {
    if (this.monitoring) return;

    // Requisito 7.1: log INFO de início de monitoramento
    logger.info(
      `Monitoramento de cookies iniciado`,
      JSON.stringify({
        intervaloDebounceMs: COOKIE_DEBOUNCE_MS,
        estadoInicial: this.currentSession ? 'sessao_ativa' : 'sem_sessao',
      }),
    );

    this.cookieChangeHandler = (_event, cookie, _cause, removed) => {
      if (!SUPABASE_AUTH_COOKIE_PATTERN.test(cookie.name)) return;

      // Requisito 7.2: log DEBUG para mudança de cookie
      logger.debug(
        `Mudanca de cookie detectada`,
        JSON.stringify({
          dominio: cookie.domain ?? 'desconhecido',
          acao: removed ? 'remove' : 'set',
          timestamp: new Date().toISOString(),
        }),
      );

      // Debounce: cookies chunked chegam em sequência rápida
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
      }

      if (removed) {
        // Cookie removido — possível logout
        this.debounceTimer = setTimeout(() => {
          void this.handleCookieRemoval();
        }, COOKIE_DEBOUNCE_MS);
      } else {
        // Cookie adicionado/atualizado — possível login ou refresh
        this.debounceTimer = setTimeout(() => {
          void this.handleCookieChange();
        }, COOKIE_DEBOUNCE_MS);
      }
    };

    session.defaultSession.cookies.on('changed', this.cookieChangeHandler);
    this.monitoring = true;
  }

  /**
   * Para o monitoramento de cookies.
   * Útil para cleanup durante shutdown do app.
   */
  stopMonitoring(): void {
    if (!this.monitoring || !this.cookieChangeHandler) return;

    session.defaultSession.cookies.removeListener('changed', this.cookieChangeHandler);
    this.cookieChangeHandler = null;
    this.monitoring = false;

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  // ─── Processamento de Cookies ─────────────────────────────────

  /**
   * Processa mudança de cookies de autenticação.
   * Lê todos os cookies sb-*-auth-token, reagrupa chunks e extrai tokens.
   */
  async handleCookieChange(): Promise<void> {
    try {
      const tokenData = await this.extractTokenFromCookies();
      if (!tokenData) {
        // Requisito 7.4: log ERROR para falha de extração
        logger.error(
          `Falha na extracao de token`,
          JSON.stringify({ motivo: 'Nenhum token valido encontrado nos cookies', estadoCookies: 'cookies presentes mas sem sessao valida' }),
        );
        return;
      }

      // Requisito 7.3: log INFO para extração de token bem-sucedida
      logger.info(
        `Token de sessao extraido`,
        JSON.stringify({
          resultado: 'sucesso',
          expiracao: tokenData.expiresAt,
          userId: tokenData.userId ? '[PRESENTE]' : '[AUSENTE]',
        }),
      );

      this.currentSession = tokenData;

      // Requisito 7.5: log INFO para armazenamento no keychain
      const keychainSpan = logger.startOperation('keychainStore');
      try {
        await this.storeInKeychain(tokenData);
        logger.endOperation(keychainSpan, 'success');
      } catch (keychainErr) {
        // Requisito 7.6: log ERROR para falha no keychain
        logger.endOperation(keychainSpan, 'failure', {
          error: keychainErr,
          recoverable: false,
        });
        throw keychainErr;
      }
    } catch (err) {
      logger.error(
        'Erro ao processar mudanca de cookies:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  /**
   * Processa remoção de cookies de autenticação (logout).
   * Verifica se ainda existem cookies de sessão; se não, limpa o keychain.
   */
  async handleCookieRemoval(): Promise<void> {
    try {
      const tokenData = await this.extractTokenFromCookies();

      if (!tokenData) {
        // Nenhum cookie de sessão restante — logout detectado
        logger.info(`Logout detectado — cookies de sessao removidos`);
        this.currentSession = null;

        const keychainSpan = logger.startOperation('keychainClear');
        try {
          await this.clearKeychain();
          logger.endOperation(keychainSpan, 'success');
        } catch (keychainErr) {
          // Requisito 7.6: log ERROR para falha no keychain
          logger.endOperation(keychainSpan, 'failure', {
            error: keychainErr,
            recoverable: false,
          });
        }
      }
    } catch (err) {
      logger.error(
        'Erro ao processar remocao de cookies:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // ─── Extração de Tokens dos Cookies ───────────────────────────

  /**
   * Lê todos os cookies de autenticação Supabase e extrai o SessionToken.
   * Suporta cookies únicos e chunked (sb-*-auth-token.0, .1, .2, ...).
   *
   * Retorna null se não houver cookies de sessão válidos.
   */
  async extractTokenFromCookies(): Promise<SessionToken | null> {
    const allCookies = await session.defaultSession.cookies.get({});

    // Filtra cookies de autenticação Supabase
    const authCookies = allCookies.filter((c) =>
      SUPABASE_AUTH_COOKIE_PATTERN.test(c.name),
    );

    if (authCookies.length === 0) {
      logger.debug(`Nenhum cookie de autenticação encontrado`);
      return null;
    }

    // Agrupa cookies por prefixo base (antes do .N do chunk)
    const cookieGroups = this.groupChunkedCookies(authCookies);

    // Tenta extrair sessão de cada grupo
    for (const cookieValue of cookieGroups.values()) {
      const token = this.parseSessionFromCookieValue(cookieValue);
      if (token) {
        // Requisito 7.3: log INFO com chunks processados e expiração
        logger.info(
          `Token extraido dos cookies`,
          JSON.stringify({
            resultado: 'sucesso',
            chunks: authCookies.length,
            expiracao: token.expiresAt,
          }),
        );
        return token;
      }
    }

    // Requisito 7.4: log ERROR para falha de extração
    logger.error(
      `Falha na extracao de token dos cookies`,
      JSON.stringify({
        motivo: 'parse invalido — nenhum grupo de cookies continha sessao valida',
        estadoCookies: `${authCookies.length} cookies de autenticação encontrados`,
      }),
    );

    return null;
  }

  /**
   * Agrupa cookies chunked pelo nome base.
   * Ex: sb-abc-auth-token.0, sb-abc-auth-token.1 → "sb-abc-auth-token" → valor concatenado
   *
   * Retorna Map<nomeBase, valorConcatenado>
   */
  groupChunkedCookies(cookies: Electron.Cookie[]): Map<string, string> {
    const groups = new Map<string, { index: number; value: string }[]>();

    for (const cookie of cookies) {
      // Verifica se é um chunk (termina com .N)
      const chunkMatch = cookie.name.match(/^(.+)\.(\d+)$/);

      if (chunkMatch) {
        const baseName = chunkMatch[1];
        const index = parseInt(chunkMatch[2], 10);
        const existing = groups.get(baseName) || [];
        existing.push({ index, value: cookie.value });
        groups.set(baseName, existing);
      } else {
        // Cookie não-chunked — valor completo
        groups.set(cookie.name, [{ index: 0, value: cookie.value }]);
      }
    }

    // Concatena chunks em ordem
    const result = new Map<string, string>();
    for (const [baseName, chunks] of groups) {
      chunks.sort((a, b) => a.index - b.index);
      result.set(baseName, chunks.map((c) => c.value).join(''));
    }

    return result;
  }

  /**
   * Decodifica o valor do cookie e extrai o SessionToken.
   *
   * O Supabase SSR armazena a sessão como base64url-encoded JSON.
   * O JSON contém: access_token, refresh_token, expires_at, user.id
   *
   * Suporta múltiplos formatos:
   * 1. base64url-encoded JSON (formato padrão Supabase SSR)
   * 2. base64-encoded JSON (fallback)
   * 3. JSON direto URL-encoded (formato mais recente do @supabase/ssr)
   * 4. JSON direto sem encoding (formato de desenvolvimento)
   *
   * Valida o formato antes de decodificar para evitar erros silenciosos.
   */
  parseSessionFromCookieValue(cookieValue: string): SessionToken | null {
    try {
      if (!cookieValue || cookieValue.length < 10) {
        logger.debug('Cookie vazio ou muito curto para conter sessão válida');
        return null;
      }

      // Supabase SSR cookies usam prefixo literal "base64-" antes do payload base64url
      let payload = cookieValue;
      if (payload.startsWith('base64-')) {
        payload = payload.slice(7);
      }

      // Estratégia de decodificação em cascata:
      // 1. Tenta base64url (formato padrão Supabase SSR)
      // 2. Tenta base64 padrão
      // 3. Tenta URL-decode + JSON parse (formato @supabase/ssr >= 0.5)
      // 4. Tenta JSON parse direto (formato de desenvolvimento)
      let decoded: string | null = null;

      // Tentativa 1: base64url
      try {
        const buf = Buffer.from(payload, 'base64url');
        const str = buf.toString('utf-8');
        // Valida se o resultado parece JSON
        if (str.startsWith('{') || str.startsWith('[')) {
          decoded = str;
        }
      } catch {
        // Continua para próxima tentativa
      }

      // Tentativa 2: base64 padrão
      if (!decoded) {
        try {
          const buf = Buffer.from(payload, 'base64');
          const str = buf.toString('utf-8');
          if (str.startsWith('{') || str.startsWith('[')) {
            decoded = str;
          }
        } catch {
          // Continua para próxima tentativa
        }
      }

      // Tentativa 3: URL-decode (formato @supabase/ssr >= 0.5 usa encodeURIComponent)
      if (!decoded) {
        try {
          const urlDecoded = decodeURIComponent(payload);
          if (urlDecoded.startsWith('{') || urlDecoded.startsWith('[')) {
            decoded = urlDecoded;
          }
        } catch {
          // Continua para próxima tentativa
        }
      }

      // Tentativa 4: JSON direto (sem encoding)
      if (!decoded) {
        if (payload.startsWith('{') || payload.startsWith('[')) {
          decoded = payload;
        }
      }

      if (!decoded) {
        logger.debug('Cookie não pôde ser decodificado em nenhum formato suportado');
        return null;
      }

      // Tenta parsear como JSON
      let sessionData: Record<string, unknown>;
      try {
        sessionData = JSON.parse(decoded);
      } catch {
        logger.debug('Cookie decodificado não é JSON válido');
        return null;
      }

      // Valida campos obrigatórios da sessão Supabase
      const accessToken = sessionData.access_token;
      const refreshToken = sessionData.refresh_token;
      const expiresAt = sessionData.expires_at;
      const userId = (sessionData.user as Record<string, unknown> | undefined)?.id;

      if (!accessToken || typeof accessToken !== 'string') {
        logger.debug('Sessão sem access_token válido');
        return null;
      }

      if (!refreshToken || typeof refreshToken !== 'string') {
        logger.debug('Sessão sem refresh_token válido');
        return null;
      }

      if (!userId || typeof userId !== 'string') {
        logger.debug('Sessão sem user.id válido');
        return null;
      }

      return {
        accessToken,
        refreshToken,
        expiresAt: typeof expiresAt === 'number'
          ? expiresAt
          : Math.floor(Date.now() / 1000) + 3600,
        userId,
      };
    } catch (err) {
      // Cookie não contém sessão válida — pode ser outro cookie sb-*
      logger.debug('Erro inesperado ao processar cookie de sessão', err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  // ─── Keychain (formato compatível com AuthManager) ────────────

  /**
   * Armazena token no keychain nativo.
   * Usa o mesmo serviço e conta que o AuthManager para compatibilidade.
   */
  private async storeInKeychain(token: SessionToken): Promise<void> {
    const serialized = JSON.stringify(token);
    await keytar.setPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, serialized);
  }

  /**
   * Remove token do keychain nativo (logout).
   */
  private async clearKeychain(): Promise<void> {
    await keytar.deletePassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
  }

  // ─── API Pública ──────────────────────────────────────────────

  /**
   * Retorna a sessão atual.
   * Primeiro verifica o cache em memória, depois o keychain.
   * Retorna null se não houver sessão ativa.
   */
  async getSession(): Promise<SessionToken | null> {
    // Cache em memória disponível
    if (this.currentSession) {
      return this.currentSession;
    }

    // Fallback: lê do keychain (pode ter sido salvo pelo AuthManager)
    const serialized = await keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
    if (!serialized) return null;

    try {
      const token = JSON.parse(serialized) as SessionToken;
      this.currentSession = token;
      return token;
    } catch {
      return null;
    }
  }

  /**
   * Verifica se há uma sessão ativa (check rápido via cache).
   */
  hasSession(): boolean {
    return this.currentSession !== null;
  }

  /**
   * Força sincronização imediata dos cookies para o keychain.
   * Útil antes de transições (ex: web → nativo).
   */
  async syncNow(): Promise<SessionToken | null> {
    const token = await this.extractTokenFromCookies();
    if (token) {
      this.currentSession = token;
      await this.storeInKeychain(token);
    }
    return token;
  }

  /**
   * Reseta o estado interno (útil para testes).
   */
  reset(): void {
    this.stopMonitoring();
    this.currentSession = null;
    SessionSyncManager.instance = null;
  }
}
