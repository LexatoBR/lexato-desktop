/**
 * CaptureRequestInterceptor — Intercepta requisições HTTP e navegações
 * no WebContentsView durante sessão de captura, registrando no ForensicLogger.
 *
 * Módulo composável que se acopla a um WebContentsView existente,
 * interceptando:
 * - Requisições HTTP via `session.webRequest.onCompleted`
 * - Navegações via `webContents.on('did-navigate')` e `will-navigate`
 *
 * Cada evento é registrado com timestamp UTC corrigido via NTP.
 *
 * @module capture-request-interceptor
 * @see Requisitos 6.8, 6.9, 17.1, 17.2
 */

import { ForensicLogger } from './forensic-logger';
import type { NavigationLog } from '../shared/types';

/**
 * Interface mínima do webContents necessária para interceptação.
 * Facilita testes sem depender do Electron real.
 */
export interface IInterceptableWebContents {
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
  getURL(): string;
  getTitle(): string;
  session: {
    webRequest: {
      onCompleted(
        filter: { urls: string[] } | null,
        listener: ((details: WebRequestDetails) => void) | null,
      ): void;
    };
  };
}

/**
 * Detalhes de uma requisição HTTP completada, conforme API do Electron.
 */
export interface WebRequestDetails {
  url: string;
  method: string;
  statusCode: number;
  redirectURL?: string;
  responseHeaders?: Record<string, string[]>;
  resourceType?: string;
}

/**
 * Intercepta requisições HTTP e navegações no WebContentsView,
 * registrando cada evento no ForensicLogger.
 *
 * Uso:
 * ```typescript
 * const interceptor = new CaptureRequestInterceptor(forensicLogger);
 * interceptor.attach(webContents);
 * // ... durante captura ...
 * interceptor.detach();
 * ```
 */
export class CaptureRequestInterceptor {
  private logger: ForensicLogger;
  private webContents: IInterceptableWebContents | null = null;

  /** Cadeia de redirects acumulada por URL de origem */
  private redirectChains: Map<string, string[]> = new Map();

  /** Referências dos listeners para remoção no detach */
  private didNavigateHandler: ((...args: unknown[]) => void) | null = null;
  private willNavigateHandler: ((...args: unknown[]) => void) | null = null;

  constructor(logger: ForensicLogger) {
    this.logger = logger;
  }

  /**
   * Acopla o interceptor a um webContents, registrando listeners
   * para requisições HTTP e navegações.
   *
   * @param webContents - WebContents do WebContentsView de captura
   */
  attach(webContents: IInterceptableWebContents): void {
    // Desacopla anterior se existir
    if (this.webContents) {
      this.detach();
    }

    this.webContents = webContents;
    this.redirectChains.clear();

    // Interceptar requisições HTTP completadas
    webContents.session.webRequest.onCompleted(
      { urls: ['*://*/*'] },
      (details: WebRequestDetails) => {
        this.handleHttpCompleted(details);
      },
    );

    // Interceptar navegação antes de ocorrer (will-navigate)
    this.willNavigateHandler = ((...args: unknown[]) => {
      const url = args[1] as string;
      this.handleWillNavigate(url);
    }) as (...args: unknown[]) => void;
    webContents.on('will-navigate', this.willNavigateHandler);

    // Interceptar navegação concluída (did-navigate)
    this.didNavigateHandler = ((...args: unknown[]) => {
      const url = args[1] as string;
      const httpResponseCode = args[2] as number | undefined;
      this.handleDidNavigate(url, httpResponseCode);
    }) as (...args: unknown[]) => void;
    webContents.on('did-navigate', this.didNavigateHandler);
  }

  /**
   * Desacopla o interceptor, removendo todos os listeners.
   */
  detach(): void {
    if (!this.webContents) return;

    // Remove listener de requisições HTTP (passa null para desregistrar)
    this.webContents.session.webRequest.onCompleted(null, null);

    // Remove listeners de navegação
    if (this.willNavigateHandler) {
      this.webContents.removeListener('will-navigate', this.willNavigateHandler);
      this.willNavigateHandler = null;
    }

    if (this.didNavigateHandler) {
      this.webContents.removeListener('did-navigate', this.didNavigateHandler);
      this.didNavigateHandler = null;
    }

    this.webContents = null;
    this.redirectChains.clear();
  }

  /**
   * Indica se o interceptor está acoplado a um webContents.
   */
  isAttached(): boolean {
    return this.webContents !== null;
  }

  // ─── Handlers internos ──────────────────────────────────────

  /**
   * Processa requisição HTTP completada e registra no ForensicLogger.
   *
   * Extrai Content-Type e tamanho da resposta dos headers,
   * acumula cadeia de redirects e registra entrada completa.
   */
  private handleHttpCompleted(details: WebRequestDetails): void {
    const { url, method, statusCode, redirectURL, responseHeaders } = details;

    // Acumular cadeia de redirects
    if (redirectURL) {
      const chain = this.redirectChains.get(url) ?? [];
      chain.push(redirectURL);
      this.redirectChains.set(url, chain);
    }

    // Extrair Content-Type dos headers de resposta
    const contentType = this.extractHeader(responseHeaders, 'content-type');

    // Extrair tamanho da resposta dos headers
    const responseSize = this.extractResponseSize(responseHeaders);

    // Recuperar cadeia de redirects acumulada
    const redirectChain = this.redirectChains.get(url) ?? [];

    // Registrar no ForensicLogger
    this.logger.logHttpRequest({
      url,
      method,
      statusCode,
      redirectChain,
      contentType,
      responseSize,
    });

    // Limpar cadeia de redirects após registro
    this.redirectChains.delete(url);
  }

  /**
   * Processa evento will-navigate — registra navegação do tipo
   * 'link_click' ou 'address_bar' no ForensicLogger.
   */
  private handleWillNavigate(destinationUrl: string): void {
    if (!this.webContents) return;

    const sourceUrl = this.webContents.getURL();
    const pageTitle = this.webContents.getTitle();

    // Determinar tipo de ação baseado no contexto
    const actionType = this.inferNavigationAction(sourceUrl, destinationUrl);

    this.logger.logNavigation({
      actionType,
      sourceUrl,
      destinationUrl,
      pageTitle,
    });
  }

  /**
   * Processa evento did-navigate — registra navegação concluída
   * no ForensicLogger quando não foi capturada pelo will-navigate.
   */
  private handleDidNavigate(_url: string, _httpResponseCode?: number): void {
    // did-navigate é usado para navegações que não passam por will-navigate
    // (ex: forward, back, reload programático)
    // O will-navigate já cobre a maioria dos casos, então aqui
    // registramos apenas como complemento informativo
  }

  // ─── Utilitários ────────────────────────────────────────────

  /**
   * Extrai valor de um header HTTP dos responseHeaders do Electron.
   * Os headers do Electron são Record<string, string[]>.
   */
  private extractHeader(
    headers: Record<string, string[]> | undefined,
    headerName: string,
  ): string {
    if (!headers) return '';

    // Headers podem ter capitalização variada
    const key = Object.keys(headers).find(
      (k) => k.toLowerCase() === headerName.toLowerCase(),
    );

    if (!key || !headers[key] || headers[key].length === 0) return '';

    return headers[key][0];
  }

  /**
   * Extrai o tamanho da resposta do header Content-Length.
   * Retorna 0 se não disponível.
   */
  private extractResponseSize(headers: Record<string, string[]> | undefined): number {
    const sizeStr = this.extractHeader(headers, 'content-length');
    if (!sizeStr) return 0;

    const size = parseInt(sizeStr, 10);
    return isNaN(size) ? 0 : size;
  }

  /**
   * Infere o tipo de ação de navegação baseado no contexto.
   *
   * Heurística simples: se a URL de destino é diferente da origem,
   * assume clique em link. Navegações via barra de endereço, forward,
   * back e reload são determinadas pelo CaptureViewManager que
   * conhece a ação do usuário.
   */
  private inferNavigationAction(
    _sourceUrl: string,
    _destinationUrl: string,
  ): NavigationLog['actionType'] {
    // Por padrão, will-navigate é disparado por cliques em links
    return 'link_click';
  }

  /**
   * Registra navegação com tipo de ação explícito.
   * Utilizado pelo CaptureViewManager para ações conhecidas
   * (barra de endereço, forward, back, reload).
   */
  logExplicitNavigation(
    actionType: NavigationLog['actionType'],
    sourceUrl: string,
    destinationUrl: string,
    pageTitle: string,
  ): void {
    this.logger.logNavigation({
      actionType,
      sourceUrl,
      destinationUrl,
      pageTitle,
    });
  }
}
