/**
 * DeepLinkRouter — Roteador centralizado de deep links do protocolo `lexato://`.
 *
 * Responsabilidades:
 * - Validar formato da URL (apenas `lexato://<ação>`)
 * - Sanitizar caracteres não permitidos
 * - Rotear para o módulo responsável (AuthManager ou WindowModeManager)
 * - Registrar logs estruturados de cada URL recebida
 * - Registrar event listeners do Electron para recepção de deep links
 *
 * Segurança:
 * - Rejeita query parameters, fragments e caracteres especiais
 * - Nenhum dado sensível trafega na URL do protocolo
 * - Validação de sessão ocorre internamente antes de executar ações
 *
 * @module deep-link-router
 * @see design.md — Seção "DeepLinkRouter"
 * Requisitos: 1.1, 1.4, 2.1-2.6, 3.1-3.4, 4.1-4.4, 10.1-10.3
 */
import { app, BrowserWindow } from 'electron';
import { AuthManager } from './auth-manager';
import { WindowModeManager } from './window-mode-manager';
import { IPC_DESKTOP_BRIDGE } from '../shared/ipc-channels';
import { createLogger } from './logger';
import type { Logger } from './logger';

// ─── Interfaces exportadas ──────────────────────────────────────

/**
 * Resultado da validação de uma URL de deep link.
 */
export interface DeepLinkValidationResult {
  /** Se a URL é válida conforme o formato esperado */
  valid: boolean;
  /** Ação extraída da URL (presente apenas se válida) */
  action?: string;
  /** Motivo da rejeição (presente apenas se inválida) */
  reason?: string;
}

/**
 * Resultado do processamento de um deep link.
 */
export interface DeepLinkProcessResult {
  /** Se o deep link foi processado (independente do resultado) */
  handled: boolean;
  /** Ação identificada na URL */
  action: string;
  /** Resultado do processamento */
  outcome: 'success' | 'rejected' | 'unknown_action' | 'invalid_url' | 'no_session' | 'no_credits';
}

// ─── Constantes ─────────────────────────────────────────────────

/** Esquema do protocolo customizado */
const PROTOCOL_SCHEME = 'lexato';

/**
 * Regex para validar o caminho da ação no deep link.
 * Permite apenas: letras, números, hífens e barras.
 * Não permite: barras consecutivas, início/fim com barra, pontos.
 *
 * Exemplos válidos: "capture/start", "auth/callback", "status"
 * Exemplos inválidos: "../etc", "capture//start", "/start", "a?b=c"
 */
const VALID_ACTION_PATTERN = /^[a-zA-Z][a-zA-Z0-9-]*(\/[a-zA-Z][a-zA-Z0-9-]*)*$/;

// ─── Classe principal ───────────────────────────────────────────

/**
 * DeepLinkRouter — Roteador centralizado de deep links.
 *
 * Recebe, valida e roteia todas as URLs do protocolo `lexato://`
 * para os módulos responsáveis (AuthManager ou WindowModeManager).
 *
 * @example
 * const router = new DeepLinkRouter();
 * await router.handleUrl('lexato://capture/start');
 */
export class DeepLinkRouter {
  private readonly authManager: AuthManager;
  private readonly windowModeManager: WindowModeManager;
  private readonly logger: Logger;

  constructor() {
    this.authManager = AuthManager.getInstance();
    this.windowModeManager = WindowModeManager.getInstance();
    this.logger = createLogger('DEEP_LINK');
  }

  /**
   * Valida se a URL segue o formato permitido.
   *
   * Formato aceito: `lexato://<ação>` onde ação contém apenas `[a-zA-Z0-9\-/]`.
   * Rejeita: query parameters, fragments, caracteres especiais, path traversal.
   *
   * @param rawUrl - URL bruta recebida do sistema operacional
   * @returns Resultado da validação com ação extraída ou motivo da rejeição
   */
  validateUrl(rawUrl: string): DeepLinkValidationResult {
    if (!rawUrl || typeof rawUrl !== 'string') {
      return { valid: false, reason: 'URL vazia ou tipo inválido' };
    }

    // Verificar se começa com o esquema correto
    const prefix = `${PROTOCOL_SCHEME}://`;
    if (!rawUrl.startsWith(prefix)) {
      return { valid: false, reason: `URL não inicia com ${prefix}` };
    }

    // Extrair o caminho após o esquema
    const path = rawUrl.slice(prefix.length);

    if (!path || path.length === 0) {
      return { valid: false, reason: 'Ação ausente na URL' };
    }

    // Rejeitar query parameters
    if (rawUrl.includes('?')) {
      return { valid: false, reason: 'URL contém query parameters (proibido)' };
    }

    // Rejeitar fragments
    if (rawUrl.includes('#')) {
      return { valid: false, reason: 'URL contém fragment (proibido)' };
    }

    // Validar formato da ação com regex
    if (!VALID_ACTION_PATTERN.test(path)) {
      return { valid: false, reason: `Ação contém caracteres inválidos: "${path}"` };
    }

    return { valid: true, action: path };
  }

  /**
   * Sanitiza a URL removendo caracteres não permitidos.
   * Retorna apenas o caminho da ação limpo, contendo exclusivamente
   * caracteres do conjunto `[a-zA-Z0-9\-/]`.
   *
   * @param rawUrl - URL bruta recebida
   * @returns Caminho da ação sanitizado (pode ser string vazia se tudo for removido)
   */
  sanitizeUrl(rawUrl: string): string {
    if (!rawUrl || typeof rawUrl !== 'string') {
      return '';
    }

    const prefix = `${PROTOCOL_SCHEME}://`;

    // Extrair o caminho após o esquema (se presente)
    let path: string;
    if (rawUrl.startsWith(prefix)) {
      path = rawUrl.slice(prefix.length);
    } else {
      path = rawUrl;
    }

    // Remover tudo após ? ou # (query params e fragments)
    const queryIndex = path.indexOf('?');
    if (queryIndex !== -1) {
      path = path.slice(0, queryIndex);
    }
    const fragmentIndex = path.indexOf('#');
    if (fragmentIndex !== -1) {
      path = path.slice(0, fragmentIndex);
    }

    // Remover caracteres fora do conjunto permitido [a-zA-Z0-9-/]
    return path.replace(/[^a-zA-Z0-9-/]/g, '');
  }

  /**
   * Processa um deep link completo: valida, sanitiza e roteia.
   * Registra log estruturado com timestamp, URL original e resultado.
   *
   * @param rawUrl - URL bruta recebida do sistema operacional
   * @returns Resultado do processamento com ação e outcome
   */
  async handleUrl(rawUrl: string): Promise<DeepLinkProcessResult> {
    const timestamp = new Date().toISOString();

    // Validar URL
    const validation = this.validateUrl(rawUrl);

    if (!validation.valid) {
      const result: DeepLinkProcessResult = {
        handled: true,
        action: this.sanitizeUrl(rawUrl) || 'desconhecida',
        outcome: 'invalid_url',
      };

      this.logger.warn('Deep link rejeitado', JSON.stringify({
        timestamp,
        rawUrl,
        sanitizedAction: result.action,
        result: 'rejected',
        reason: validation.reason,
        platform: process.platform,
      }));

      return result;
    }

    const action = validation.action!;
    const firstSegment = action.split('/')[0];

    // Rotear por primeiro segmento
    let result: DeepLinkProcessResult;

    switch (firstSegment) {
      case 'auth':
        result = await this.handleAuthRoute(rawUrl, action);
        break;

      case 'capture':
        result = await this.handleCaptureRoute(action);
        break;

      default:
        result = {
          handled: true,
          action,
          outcome: 'unknown_action',
        };
        break;
    }

    // Log estruturado do processamento
    const logResult = result.outcome === 'success' ? 'accepted'
      : result.outcome === 'unknown_action' ? 'unknown_action'
      : 'rejected';

    this.logger.info('Deep link processado', JSON.stringify({
      timestamp,
      rawUrl,
      sanitizedAction: action,
      result: logResult,
      outcome: result.outcome,
      platform: process.platform,
    }));

    return result;
  }

  /**
   * Registra os event listeners do Electron para recepção de deep links.
   *
   * - macOS: `app.on('open-url')` — o SO envia a URL diretamente ao app
   * - Windows/Linux: `app.on('second-instance')` — a URL vem nos argumentos da segunda instância
   *
   * @param mainWindow - Referência à janela principal (pode ser null durante inicialização)
   */
  registerListeners(mainWindow: BrowserWindow | null): void {
    // macOS: deep links chegam via evento 'open-url'
    app.on('open-url', async (event, url) => {
      event.preventDefault();
      this.logger.debug('Deep link recebido via open-url (macOS):', url);

      // Trazer janela para o primeiro plano
      const currentWindow = mainWindow ?? this.windowModeManager.getMainWindow();
      this.focusWindow(currentWindow);

      await this.handleUrl(url);
    });

    // Windows/Linux: deep links chegam via evento 'second-instance'
    app.on('second-instance', async (_event, commandLine, _workingDirectory) => {
      this.logger.debug('Deep link recebido via second-instance (Windows/Linux)');

      // Trazer janela para o primeiro plano
      const currentWindow = mainWindow ?? this.windowModeManager.getMainWindow();
      this.focusWindow(currentWindow);

      // Extrair URL de deep link dos argumentos
      const deepLinkUrl = extractDeepLinkFromArgs(commandLine);
      if (deepLinkUrl) {
        await this.handleUrl(deepLinkUrl);
      } else {
        this.logger.debug('Nenhuma URL de deep link encontrada nos argumentos da segunda instância');
      }
    });

    this.logger.debug('Listeners de deep link registrados (open-url + second-instance)');
  }

  // ─── Rotas internas ─────────────────────────────────────────

  /**
   * Processa rotas do segmento `auth/*`.
   * Delega ao AuthManager para completar fluxos OAuth.
   */
  private async handleAuthRoute(rawUrl: string, action: string): Promise<DeepLinkProcessResult> {
    try {
      await this.authManager.handleDeepLink(rawUrl);
      return { handled: true, action, outcome: 'success' };
    } catch (err) {
      this.logger.error('Erro ao processar deep link de autenticação:', err);
      return { handled: true, action, outcome: 'rejected' };
    }
  }

  /**
   * Processa rotas do segmento `capture/*`.
   * Verifica sessão e créditos antes de delegar ao WindowModeManager.
   */
  private async handleCaptureRoute(action: string): Promise<DeepLinkProcessResult> {
    // Apenas a ação capture/start é suportada
    if (action !== 'capture/start') {
      return { handled: true, action, outcome: 'unknown_action' };
    }

    try {
      // Verificar sessão válida via AuthManager
      const session = await this.authManager.getToken();
      if (!session) {
        this.logger.info('Deep link capture/start — sessão inválida, redirecionando para login');

        // Redirecionar para tela de login (modo web)
        await this.windowModeManager.switchToWeb('/login');
        return { handled: true, action, outcome: 'no_session' };
      }

      // Verificar saldo de créditos
      const credits = await this.authManager.getCreditsBalance(session.userId);
      if (credits.balance <= 0) {
        this.logger.info('Deep link capture/start — créditos insuficientes');

        // Notificar renderer sobre créditos insuficientes
        const mainWindow = this.windowModeManager.getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC_DESKTOP_BRIDGE.INSUFFICIENT_CREDITS, {
            balance: credits.balance,
          });
        }

        return { handled: true, action, outcome: 'no_credits' };
      }

      // Sessão válida e créditos disponíveis — transitar para modo nativo
      this.logger.debug('Deep link capture/start — sessão válida, transitando para pré-captura');
      await this.windowModeManager.switchToNative('pre-capture');

      return { handled: true, action, outcome: 'success' };
    } catch (err) {
      this.logger.error('Erro ao processar deep link capture/start:', err);
      return { handled: true, action, outcome: 'rejected' };
    }
  }

  // ─── Utilitários ──────────────────────────────────────────────

  /**
   * Traz a janela principal para o primeiro plano.
   * Restaura se minimizada e foca.
   */
  private focusWindow(window: BrowserWindow | null): void {
    if (!window || window.isDestroyed()) return;

    if (window.isMinimized()) {
      window.restore();
    }
    window.focus();
  }
}

// ─── Funções exportadas ─────────────────────────────────────────

/**
 * Extrai a primeira URL com esquema `lexato://` de um array de argumentos
 * de linha de comando. Utilizada para processar deep links recebidos via
 * evento `second-instance` no Windows e Linux.
 *
 * @param argv - Array de argumentos da linha de comando
 * @returns A URL `lexato://` encontrada, ou null se nenhuma estiver presente
 *
 * @example
 * extractDeepLinkFromArgs(['app.exe', '--flag', 'lexato://capture/start'])
 * // => 'lexato://capture/start'
 *
 * extractDeepLinkFromArgs(['app.exe', '--flag'])
 * // => null
 */
export function extractDeepLinkFromArgs(argv: string[]): string | null {
  if (!argv || !Array.isArray(argv)) return null;

  const prefix = `${PROTOCOL_SCHEME}://`;

  for (const arg of argv) {
    if (typeof arg === 'string' && arg.startsWith(prefix)) {
      return arg;
    }
  }

  return null;
}
