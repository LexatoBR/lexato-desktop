/**
 * Testes unitários para WindowModeManager.
 *
 * Cobre os requisitos:
 * - 1.1: Carregamento do web app no BrowserWindow
 * - 1.2: Exibição do dashboard após autenticação
 * - 1.5: Fallback quando web está inacessível
 * - 1.6: Manutenção de configurações de segurança
 * - 1.7: CSP adequada para conteúdo remoto
 * - 4.4: Transição para modo nativo com rota
 * - 4.5: Loading intermediário durante transição
 * - 4.6: Retorno ao web app após captura
 * - 4.7: Navegação para dashboard ao retornar
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ──────────────────────────────────────────────────────

/** Mock de webRequest.onHeadersReceived para verificar CSP */
const mockOnHeadersReceived = vi.fn();

/** Mock de webContents.session */
const mockSession = {
  webRequest: {
    onHeadersReceived: mockOnHeadersReceived,
  },
};

/** Mock de webContents */
const mockWebContents = {
  session: mockSession,
};

/** Controle de estado do mock BrowserWindow */
let mockIsDestroyed = false;
let mockIsVisible = false;
let mockBounds = { x: 100, y: 100, width: 1280, height: 800 };
let readyToShowCallback: (() => void) | null = null;
let closedCallback: (() => void) | null = null;

/** Mock de loadURL — pode ser configurado para falhar */
const mockLoadURL = vi.fn().mockResolvedValue(undefined);
const mockLoadFile = vi.fn().mockResolvedValue(undefined);
const mockDestroy = vi.fn(() => { mockIsDestroyed = true; });
const mockShow = vi.fn(() => { mockIsVisible = true; });

/** Armazena args do construtor para inspeção nos testes */
let constructorArgs: Record<string, unknown> = {};

vi.mock('electron', () => {
  // Usa function expression (não arrow) para suportar `new BrowserWindow()`
  function MockBrowserWindow(this: Record<string, unknown>, opts: Record<string, unknown>) {
    constructorArgs = opts;
    mockIsDestroyed = false;
    mockIsVisible = false;
    readyToShowCallback = null;
    closedCallback = null;

    this.loadURL = mockLoadURL;
    this.loadFile = mockLoadFile;
    this.destroy = mockDestroy;
    this.show = mockShow;
    this.isDestroyed = () => mockIsDestroyed;
    this.isVisible = () => mockIsVisible;
    this.getBounds = () => mockBounds;
    this.webContents = mockWebContents;
    this.on = vi.fn((event: string, cb: () => void) => {
      if (event === 'closed') closedCallback = cb;
    });
    this.once = vi.fn((event: string, cb: () => void) => {
      if (event === 'ready-to-show') {
        readyToShowCallback = cb;
        // Dispara ready-to-show de forma assíncrona para simular comportamento real
        Promise.resolve().then(() => cb());
      }
    });
  }

  return {
    app: {
      isPackaged: false,
      getVersion: () => '1.0.0-test',
      getPath: (name: string) => `/mock/${name}`,
      on: vi.fn(),
      once: vi.fn(),
    },
    BrowserWindow: MockBrowserWindow,
    session: {
      defaultSession: mockSession,
    },
  };
});

/** Mock do logger para evitar efeitos colaterais nos testes */
vi.mock('../logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// ─── Testes ─────────────────────────────────────────────────────

describe('WindowModeManager', () => {
  let WindowModeManager: typeof import('../window-mode-manager').WindowModeManager;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockIsDestroyed = false;
    mockBounds = { x: 100, y: 100, width: 1280, height: 800 };
    constructorArgs = {};
    mockLoadURL.mockResolvedValue(undefined);
    mockLoadFile.mockResolvedValue(undefined);

    // Re-importa o módulo para resetar o singleton
    vi.resetModules();
    const mod = await import('../window-mode-manager');
    WindowModeManager = mod.WindowModeManager;
  });

  // ─── Estado inicial ───────────────────────────────────────────

  describe('Estado inicial', () => {
    it('deve iniciar no modo web', () => {
      const manager = WindowModeManager.getInstance();
      expect(manager.getCurrentMode()).toBe('web');
      manager.reset();
    });

    it('deve iniciar sem janela principal', () => {
      const manager = WindowModeManager.getInstance();
      expect(manager.getMainWindow()).toBeNull();
      manager.reset();
    });

    it('deve iniciar sem transição em andamento', () => {
      const manager = WindowModeManager.getInstance();
      expect(manager.isTransitioning()).toBe(false);
      manager.reset();
    });

    it('getInstance deve retornar a mesma instância', () => {
      const a = WindowModeManager.getInstance();
      const b = WindowModeManager.getInstance();
      expect(a).toBe(b);
      a.reset();
    });
  });

  // ─── switchToWeb (Requisitos 1.1, 1.2, 1.5) ──────────────────

  describe('switchToWeb()', () => {
    it('deve criar BrowserWindow e carregar URL do web app', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      expect(manager.getMainWindow()).not.toBeNull();
      // Primeiro loadURL é o loading intermediário (data:text/html)
      // Segundo loadURL é o web app
      expect(mockLoadURL).toHaveBeenCalledTimes(2);
      expect(mockLoadURL).toHaveBeenLastCalledWith('https://your-app-domain.example.com/');

      manager.reset();
    });

    it('deve definir modo como web após carregamento', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      expect(manager.getCurrentMode()).toBe('web');

      manager.reset();
    });

    it('deve aceitar caminho customizado no web app', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb('/dashboard');

      expect(mockLoadURL).toHaveBeenLastCalledWith('https://your-app-domain.example.com/dashboard');

      manager.reset();
    });

    it('deve exibir loading intermediário antes do conteúdo web (Requisito 4.5)', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      // Primeira chamada deve ser o loading (data URL)
      const firstCall = mockLoadURL.mock.calls[0][0] as string;
      expect(firstCall).toContain('data:text/html');
      expect(firstCall).toContain('Carregando');

      manager.reset();
    });

    it('deve exibir página de erro quando web app está inacessível (Requisito 1.5)', async () => {
      mockLoadURL
        .mockResolvedValueOnce(undefined) // loading intermediário OK
        .mockRejectedValueOnce(new Error('ERR_CONNECTION_REFUSED')); // web app falha

      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      // Terceira chamada deve ser a página de erro
      expect(mockLoadURL).toHaveBeenCalledTimes(3);
      const errorCall = mockLoadURL.mock.calls[2][0] as string;
      expect(errorCall).toContain('data:text/html');
      expect(errorCall).toContain('Sem%20conex');

      // Modo deve ser web mesmo com erro (para permitir retry)
      expect(manager.getCurrentMode()).toBe('web');

      manager.reset();
    });

    it('deve configurar CSP para conteúdo remoto (Requisito 1.7)', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      expect(mockOnHeadersReceived).toHaveBeenCalledWith(expect.any(Function));

      manager.reset();
    });

    it('não deve permitir transição concorrente', async () => {
      const manager = WindowModeManager.getInstance();

      // Simula loadURL lento — resolve loading rápido, trava no web app
      let resolveWebApp: () => void;
      const webAppPromise = new Promise<void>((r) => { resolveWebApp = r; });
      mockLoadURL
        .mockResolvedValueOnce(undefined) // loading intermediário resolve rápido
        .mockReturnValueOnce(webAppPromise); // web app trava

      const p1 = manager.switchToWeb();

      // Segunda chamada deve ser ignorada (transitioning = true)
      const p2 = manager.switchToWeb('/other');

      resolveWebApp!();
      await p1;
      await p2;

      // loadURL chamado 2x: loading + web app (da primeira transição apenas)
      expect(mockLoadURL).toHaveBeenCalledTimes(2);

      manager.reset();
    });

    it('deve preservar posição e tamanho da janela anterior', async () => {
      const manager = WindowModeManager.getInstance();

      // Primeira transição cria janela
      await manager.switchToWeb();

      // Configura bounds da janela atual
      mockBounds = { x: 200, y: 300, width: 1400, height: 900 };

      // Segunda transição deve preservar bounds
      await manager.switchToWeb('/dashboard');

      expect(constructorArgs.x).toBe(200);
      expect(constructorArgs.y).toBe(300);
      expect(constructorArgs.width).toBe(1400);
      expect(constructorArgs.height).toBe(900);

      manager.reset();
    });
  });

  // ─── switchToNative (Requisito 4.4) ───────────────────────────

  describe('switchToNative()', () => {
    it('deve criar BrowserWindow e carregar renderer local com rota', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToNative('pre-capture');

      expect(manager.getMainWindow()).not.toBeNull();
      expect(mockLoadFile).toHaveBeenCalledTimes(1);
      expect(mockLoadFile).toHaveBeenCalledWith(
        expect.stringContaining('index.html'),
        { hash: 'pre-capture' },
      );

      manager.reset();
    });

    it('deve definir modo como native após carregamento', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToNative('capture');

      expect(manager.getCurrentMode()).toBe('native');

      manager.reset();
    });

    it('deve exibir loading intermediário antes do conteúdo nativo', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToNative('preview');

      // loadURL é chamado para o loading intermediário
      expect(mockLoadURL).toHaveBeenCalledTimes(1);
      const loadingCall = mockLoadURL.mock.calls[0][0] as string;
      expect(loadingCall).toContain('data:text/html');

      manager.reset();
    });

    it('não deve permitir transição concorrente', async () => {
      const manager = WindowModeManager.getInstance();

      // Simula loadFile lento — resolve loading rápido, trava no loadFile
      let resolveNative: () => void;
      const nativePromise = new Promise<void>((r) => { resolveNative = r; });
      mockLoadURL.mockResolvedValueOnce(undefined); // loading intermediário
      mockLoadFile.mockReturnValueOnce(nativePromise); // loadFile trava

      const p1 = manager.switchToNative('pre-capture');
      const p2 = manager.switchToNative('capture');

      resolveNative!();
      await p1;
      await p2;

      expect(mockLoadFile).toHaveBeenCalledTimes(1);

      manager.reset();
    });
  });

  // ─── Transição web → nativo → web (Requisitos 4.4, 4.6, 4.7) ─

  describe('Transição completa web → nativo → web', () => {
    it('deve alternar entre modos corretamente', async () => {
      const manager = WindowModeManager.getInstance();

      // Inicia em modo web
      await manager.switchToWeb();
      expect(manager.getCurrentMode()).toBe('web');

      // Transita para nativo
      await manager.switchToNative('pre-capture');
      expect(manager.getCurrentMode()).toBe('native');

      // Retorna ao web (dashboard)
      await manager.switchToWeb('/');
      expect(manager.getCurrentMode()).toBe('web');

      manager.reset();
    });

    it('deve destruir janela anterior ao trocar de modo', async () => {
      const manager = WindowModeManager.getInstance();

      await manager.switchToWeb();
      // A primeira chamada não tem janela anterior para destruir
      // (mockDestroy pode ter sido chamado 0 vezes ou não, dependendo do estado inicial)
      const destroyCountAfterWeb = mockDestroy.mock.calls.length;

      // Ao trocar para nativo, deve destruir a janela web
      await manager.switchToNative('capture');
      expect(mockDestroy.mock.calls.length).toBeGreaterThan(destroyCountAfterWeb);

      manager.reset();
    });
  });

  // ─── Validação de origem (Requisitos 1.6, 4.4) ───────────────

  describe('validateOrigin()', () => {
    it('deve aceitar URLs do domínio your-app-domain.example.com', () => {
      const manager = WindowModeManager.getInstance();

      expect(manager.validateOrigin('https://your-app-domain.example.com/')).toBe(true);
      expect(manager.validateOrigin('https://your-app-domain.example.com/dashboard')).toBe(true);
      expect(manager.validateOrigin('https://your-app-domain.example.com/login?redirect=/')).toBe(true);

      manager.reset();
    });

    it('deve rejeitar URLs de domínios não autorizados', () => {
      const manager = WindowModeManager.getInstance();

      expect(manager.validateOrigin('https://evil.com/')).toBe(false);
      expect(manager.validateOrigin('https://your-app-domain.example.com.evil.com/')).toBe(false);
      expect(manager.validateOrigin('https://lexato.com.br/')).toBe(false);
      expect(manager.validateOrigin('https://sub.your-app-domain.example.com/')).toBe(false);

      manager.reset();
    });

    it('deve rejeitar URLs inválidas', () => {
      const manager = WindowModeManager.getInstance();

      expect(manager.validateOrigin('')).toBe(false);
      expect(manager.validateOrigin('not-a-url')).toBe(false);
      expect(manager.validateOrigin('javascript:alert(1)')).toBe(false);

      manager.reset();
    });

    it('deve aceitar domínio customizado quando configurado', async () => {
      vi.resetModules();
      const mod = await import('../window-mode-manager');

      const manager = mod.WindowModeManager.getInstance({
        allowedOrigin: 'staging.example.com',
      });

      expect(manager.validateOrigin('https://staging.example.com/test')).toBe(true);
      expect(manager.validateOrigin('https://your-app-domain.example.com/')).toBe(false);

      manager.reset();
    });
  });

  // ─── CSP para conteúdo remoto (Requisito 1.7) ────────────────

  describe('CSP para conteúdo remoto', () => {
    it('deve injetar CSP em respostas do domínio permitido (mainFrame)', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      // Obtém o handler registrado em onHeadersReceived
      const handler = mockOnHeadersReceived.mock.calls[0][0];
      expect(handler).toBeDefined();

      // Simula resposta do domínio permitido (mainFrame)
      const callback = vi.fn();
      handler(
        {
          url: 'https://your-app-domain.example.com/dashboard',
          resourceType: 'mainFrame',
          responseHeaders: { 'X-Existing': ['value'] },
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith(
        expect.objectContaining({
          responseHeaders: expect.objectContaining({
            'Content-Security-Policy': expect.arrayContaining([
              expect.stringContaining("default-src 'self' https://your-app-domain.example.com"),
            ]),
            'X-Existing': ['value'],
          }),
        }),
      );

      manager.reset();
    });

    it('não deve injetar CSP em sub-recursos', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      const handler = mockOnHeadersReceived.mock.calls[0][0];
      const callback = vi.fn();

      handler(
        {
          url: 'https://your-app-domain.example.com/api/data',
          resourceType: 'xhr',
          responseHeaders: { 'X-Existing': ['value'] },
        },
        callback,
      );

      // Deve passar headers sem modificação
      expect(callback).toHaveBeenCalledWith({
        responseHeaders: { 'X-Existing': ['value'] },
      });

      manager.reset();
    });

    it('não deve injetar CSP em domínios não permitidos', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      const handler = mockOnHeadersReceived.mock.calls[0][0];
      const callback = vi.fn();

      handler(
        {
          url: 'https://other-domain.com/',
          resourceType: 'mainFrame',
          responseHeaders: {},
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith({ responseHeaders: {} });

      manager.reset();
    });
  });

  // ─── onWindowCreated callback ─────────────────────────────────

  describe('onWindowCreated()', () => {
    it('deve invocar callbacks registrados quando a janela é recriada', async () => {
      const manager = WindowModeManager.getInstance();
      const callback = vi.fn();
      manager.onWindowCreated(callback);

      await manager.switchToWeb();

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith(expect.objectContaining({
        loadURL: expect.any(Function),
      }));

      manager.reset();
    });

    it('deve invocar callback a cada recriação de janela', async () => {
      const manager = WindowModeManager.getInstance();
      const callback = vi.fn();
      manager.onWindowCreated(callback);

      await manager.switchToWeb();
      await manager.switchToNative('capture');
      await manager.switchToWeb('/');

      expect(callback).toHaveBeenCalledTimes(3);

      manager.reset();
    });

    it('não deve propagar erro de callback para a transição', async () => {
      const manager = WindowModeManager.getInstance();
      manager.onWindowCreated(() => { throw new Error('callback error'); });

      // Não deve lançar exceção
      await expect(manager.switchToWeb()).resolves.not.toThrow();

      manager.reset();
    });
  });

  // ─── BrowserWindow webPreferences ─────────────────────────────

  describe('webPreferences por modo', () => {
    it('modo web deve usar sandbox: true', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      const prefs = (constructorArgs.webPreferences as Record<string, unknown>);
      expect(prefs?.sandbox).toBe(true);
      expect(prefs?.nodeIntegration).toBe(false);
      expect(prefs?.contextIsolation).toBe(true);

      manager.reset();
    });

    it('modo nativo deve usar sandbox: false', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToNative('pre-capture');

      const prefs = (constructorArgs.webPreferences as Record<string, unknown>);
      expect(prefs?.sandbox).toBe(false);
      expect(prefs?.nodeIntegration).toBe(false);
      expect(prefs?.contextIsolation).toBe(true);

      manager.reset();
    });

    it('modo web deve usar preload-web.js', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      const prefs = (constructorArgs.webPreferences as Record<string, unknown>);
      expect(prefs?.preload).toContain('preload-web.js');

      manager.reset();
    });

    it('modo nativo deve usar preload.js', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToNative('capture');

      const prefs = (constructorArgs.webPreferences as Record<string, unknown>);
      expect(prefs?.preload).toContain('preload.js');
      expect(prefs?.preload).not.toContain('preload-web.js');

      manager.reset();
    });
  });

  // ─── reset() ──────────────────────────────────────────────────

  describe('reset()', () => {
    it('deve destruir janela e limpar estado', async () => {
      const manager = WindowModeManager.getInstance();
      await manager.switchToWeb();

      manager.reset();

      const newManager = WindowModeManager.getInstance();
      expect(newManager.getCurrentMode()).toBe('web');
      expect(newManager.getMainWindow()).toBeNull();
      expect(newManager.isTransitioning()).toBe(false);

      newManager.reset();
    });
  });
});
