/**
 * CaptureViewManager — Gerencia o ciclo de vida do WebContentsView
 * para o navegador Chromium embutido na Página de Captura.
 *
 * Restrições de segurança:
 * - DevTools desabilitado
 * - Navegação para chrome:// e chrome-extension:// bloqueada
 * - Extensões bloqueadas
 * - Apenas navegação web permitida
 *
 * Valida: Requisitos 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 27.1, 27.2, 27.3, 27.4
 */

import { createObservabilityLogger } from './observability-logger';
import type { SpanHandle } from './observability-logger';

const logger = createObservabilityLogger('BROWSERVIEW');

/** Interface para BrowserWindow (facilita testes) */
export interface ICaptureViewWindow {
  contentView: {
    addChildView(view: ICaptureViewInstance): void;
    removeChildView(view: ICaptureViewInstance): void;
  };
  getBounds(): { width: number; height: number };
  getContentBounds(): { width: number; height: number };
  webContents: {
    send(channel: string, ...args: unknown[]): void;
  };
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
}

/** Interface para WebContentsView (facilita testes) */
export interface ICaptureViewInstance {
  webContents: {
    on(event: string, listener: (...args: unknown[]) => void): void;
    removeListener(event: string, listener: (...args: unknown[]) => void): void;
    loadURL(url: string): Promise<void>;
    goBack(): void;
    goForward(): void;
    reload(): void;
    canGoBack(): boolean;
    canGoForward(): boolean;
    getURL(): string;
    getTitle(): string;
    isDevToolsOpened(): boolean;
    closeDevTools(): void;
  };
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
}

/** Fábrica para criar WebContentsView (injetável para testes) */
export type CaptureViewFactory = (options: {
  webPreferences: {
    nodeIntegration: boolean;
    contextIsolation: boolean;
    sandbox: boolean;
    devTools: boolean;
  };
}) => ICaptureViewInstance;

/** Altura total das barras do renderer: segurança (40) + ação (56) */
const TOOLBAR_HEIGHT = 96;

/** URLs bloqueadas — prefixos proibidos no navegador embutido */
const BLOCKED_URL_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'chrome-devtools://',
  'devtools://',
  'about:',
];

/**
 * Verifica se uma URL é bloqueada (páginas internas do Chromium).
 */
export function isBlockedUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return BLOCKED_URL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export class CaptureViewManager {
  private view: ICaptureViewInstance | null = null;
  private parentWindow: ICaptureViewWindow | null = null;
  private viewFactory: CaptureViewFactory;
  private resizeHandler: (() => void) | null = null;

  /** Span para medir duração total da sessão do view */
  private sessionSpan: SpanHandle | null = null;

  /** Bounds anteriores para log de redimensionamento */
  private previousBounds: { width: number; height: number } | null = null;

  constructor(viewFactory: CaptureViewFactory) {
    this.viewFactory = viewFactory;
  }

  /**
   * Cria o WebContentsView embutido e carrega a URL inicial.
   * Configura todas as restrições de segurança.
   */
  create(parentWindow: ICaptureViewWindow, initialUrl: string): void {
    // Destrói view anterior se existir
    if (this.view) {
      this.destroy();
    }

    this.parentWindow = parentWindow;

    // Inicia span para medir duração da sessão do view
    this.sessionSpan = logger.startOperation('browserViewSession', { url: initialUrl });

    // Cria WebContentsView com segurança máxima
    this.view = this.viewFactory({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        devTools: false,
      },
    });

    // Adiciona como child view da janela principal
    parentWindow.contentView.addChildView(this.view);

    // Posiciona abaixo da barra de ferramentas
    this.updateBounds();

    // Listener de redimensionamento
    this.resizeHandler = () => this.updateBounds();
    parentWindow.on('resize', this.resizeHandler);

    // Bloqueia navegação para URLs internas do Chromium
    this.view.webContents.on('will-navigate', ((...args: unknown[]) => {
      this.handleWillNavigate(args[0], args[1] as string);
    }) as (...args: unknown[]) => void);

    // Bloqueia abertura de novas janelas (extensões, popups chrome://)
    this.view.webContents.on('did-navigate', ((...args: unknown[]) => {
      this.handleDidNavigate(args[0], args[1] as string | undefined);
    }) as (...args: unknown[]) => void);

    // Monitora mudanças de URL
    this.view.webContents.on('did-navigate', this.handleUrlChanged.bind(this));
    this.view.webContents.on('did-navigate-in-page', this.handleUrlChanged.bind(this));

    // Monitora mudanças de título
    this.view.webContents.on('page-title-updated', this.handleTitleChanged.bind(this));

    // Monitora falha de carregamento (Requisito 6.5)
    this.view.webContents.on('did-fail-load', ((...args: unknown[]) => {
      this.handleLoadFailed(args[1] as number, args[2] as string, args[3] as string);
    }) as (...args: unknown[]) => void);

    // Bloqueia DevTools caso alguém tente abrir
    this.view.webContents.on('devtools-opened', () => {
      if (this.view?.webContents.isDevToolsOpened()) {
        this.view.webContents.closeDevTools();
      }
    });

    const bounds = parentWindow.getContentBounds();
    // Requisito 6.1: log INFO de criação com URL, bounds e configurações de segurança
    logger.info(
      `WebContentsView criado`,
      JSON.stringify({
        url: initialUrl,
        bounds: { width: bounds.width, height: bounds.height },
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false },
      }),
    );

    // Carrega URL inicial
    if (!isBlockedUrl(initialUrl)) {
      this.view.webContents.loadURL(initialUrl);
    }
  }

  /**
   * Destrói o WebContentsView e limpa referências.
   */
  destroy(): void {
    // Requisito 6.2: log INFO de destruição com URL final e duração da sessão
    const finalUrl = this.view?.webContents.getURL() ?? '';

    if (this.sessionSpan) {
      logger.endOperation(this.sessionSpan, 'success', { finalUrl });
      this.sessionSpan = null;
    } else {
      logger.info(`WebContentsView destruido`, JSON.stringify({ finalUrl }));
    }

    if (this.view && this.parentWindow) {
      // Remove listener de redimensionamento
      if (this.resizeHandler) {
        this.parentWindow.removeListener('resize', this.resizeHandler);
        this.resizeHandler = null;
      }

      this.parentWindow.contentView.removeChildView(this.view);
    }

    this.view = null;
    this.parentWindow = null;
    this.previousBounds = null;
  }

  /**
   * Navega para uma URL no WebContentsView.
   * Bloqueia URLs internas do Chromium.
   */
  navigate(url: string): boolean {
    if (!this.view) {
      return false;
    }
    if (isBlockedUrl(url)) {
      // Requisito 6.3: log WARN para navegação bloqueada
      logger.warn(`Navegacao bloqueada`, JSON.stringify({ url, motivo: 'URL proibida (prefixo bloqueado)' }));
      return false;
    }
    const currentUrl = this.view.webContents.getURL();
    // Requisito 6.4: log DEBUG para navegação
    logger.debug(`Navegacao`, JSON.stringify({ origem: currentUrl, destino: url, metodo: 'navigate' }));
    this.view.webContents.loadURL(url);
    return true;
  }

  /** Volta no histórico de navegação */
  goBack(): void {
    if (this.view?.webContents.canGoBack()) {
      const currentUrl = this.view.webContents.getURL();
      logger.debug(`Navegacao`, JSON.stringify({ origem: currentUrl, destino: '(back)', metodo: 'goBack' }));
      this.view.webContents.goBack();
    }
  }

  /** Avança no histórico de navegação */
  goForward(): void {
    if (this.view?.webContents.canGoForward()) {
      const currentUrl = this.view.webContents.getURL();
      logger.debug(`Navegacao`, JSON.stringify({ origem: currentUrl, destino: '(forward)', metodo: 'goForward' }));
      this.view.webContents.goForward();
    }
  }

  /** Recarrega a página atual */
  reload(): void {
    this.view?.webContents.reload();
  }

  /** Retorna a URL atual */
  getCurrentUrl(): string {
    return this.view?.webContents.getURL() ?? '';
  }

  /** Retorna o título atual */
  getCurrentTitle(): string {
    return this.view?.webContents.getTitle() ?? '';
  }

  /** Verifica se o view está ativo */
  isActive(): boolean {
    return this.view !== null;
  }

  // ─── Handlers internos ──────────────────────────────────────

  /**
   * Bloqueia navegação para URLs internas do Chromium.
   */
  private handleWillNavigate(_event: unknown, url: string): void {
    if (isBlockedUrl(url)) {
      // Requisito 6.3: log WARN para navegação bloqueada
      logger.warn(`Navegacao bloqueada`, JSON.stringify({ url, motivo: 'URL proibida (will-navigate)' }));
      // Previne navegação — o evento é cancelável
      const event = _event as { preventDefault?: () => void };
      event.preventDefault?.();
    }
  }

  /**
   * Verifica URL após navegação concluída.
   */
  /** Flag para evitar loop de recovery no did-navigate */
  private isRecoveringFromBlockedUrl = false;

  /**
   * Verifica URL após navegação concluída.
   *
   * IMPORTANTE: não usar goBack() aqui. O did-navigate dispara após a navegação
   * já ter sido concluída — chamar goBack() pode criar um loop infinito quando:
   * - A página anterior redireciona de volta para a URL bloqueada
   * - Não há histórico e goBack() navega para about:blank (também bloqueado)
   *
   * A proteção primária é o will-navigate (cancelável via preventDefault).
   * O did-navigate serve como fallback para URLs que escaparam do will-navigate
   * (ex: redirecionamentos server-side 302, meta refresh).
   *
   * Quando detectada URL bloqueada, navega para data: URL vazia em vez de
   * goBack(). Um guard (isRecoveringFromBlockedUrl) impede loop caso a
   * data: URL também dispare did-navigate.
   *
   * @see https://www.electronjs.org/docs/latest/api/web-contents — Navigation Events
   * @see Crash report C6D5712A — stack overflow por recursão goBack/did-navigate
   */
  private handleDidNavigate(_event: unknown, url?: string): void {
    // Guard: se já estamos em recovery, reseta flag e ignora para evitar loop
    if (this.isRecoveringFromBlockedUrl) {
      this.isRecoveringFromBlockedUrl = false;
      return;
    }

    if (url && isBlockedUrl(url) && this.view) {
      logger.warn(`Navegacao para URL proibida detectada pos-navegacao (did-navigate)`, JSON.stringify({
        url,
        motivo: 'URL bloqueada atingiu did-navigate — will-navigate não interceptou (possivel redirect server-side)',
      }));
      this.isRecoveringFromBlockedUrl = true;
      this.view.webContents.loadURL('data:text/html,<html><body></body></html>').catch(() => {
        this.isRecoveringFromBlockedUrl = false;
      });
    }
  }

  /**
   * Notifica o renderer sobre mudança de URL.
   */
  private handleUrlChanged(): void {
    if (!this.view || !this.parentWindow) return;
    const url = this.view.webContents.getURL();
    this.parentWindow.webContents.send('capture-view:url-changed', url);
  }

  /**
   * Notifica o renderer sobre mudança de título.
   */
  private handleTitleChanged(): void {
    if (!this.view || !this.parentWindow) return;
    const title = this.view.webContents.getTitle();
    this.parentWindow.webContents.send('capture-view:title-changed', title);
  }

  /**
   * Atualiza os bounds do WebContentsView para ocupar
   * a área abaixo da barra de ferramentas.
   */
  private updateBounds(): void {
    if (!this.view || !this.parentWindow) return;
    const { width, height } = this.parentWindow.getContentBounds();
    const newBounds = { width, height: Math.max(0, height - TOOLBAR_HEIGHT) };

    // Requisito 6.6: log DEBUG para redimensionamento com dimensões anteriores e novas
    if (this.previousBounds) {
      logger.debug(
        `Redimensionamento`,
        JSON.stringify({
          anterior: this.previousBounds,
          novo: newBounds,
        }),
      );
    }
    this.previousBounds = { width: newBounds.width, height: newBounds.height };

    this.view.setBounds({
      x: 0,
      y: TOOLBAR_HEIGHT,
      ...newBounds,
    });
  }

  /**
   * Trata falha de carregamento de página no BrowserView.
   * Requisito 6.5: log ERROR com URL, código e descrição do erro.
   */
  private handleLoadFailed(errorCode: number, errorDescription: string, validatedURL: string): void {
    logger.error(
      `Falha de carregamento`,
      JSON.stringify({ url: validatedURL, errorCode, errorDescription, recoverable: true }),
    );
  }
}
