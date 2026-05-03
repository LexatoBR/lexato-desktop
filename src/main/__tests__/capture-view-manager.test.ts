/**
 * Testes unitários para CaptureViewManager.
 *
 * Testa o ciclo de vida do WebContentsView, bloqueio de URLs internas
 * do Chromium, bloqueio de DevTools e notificações de URL/título.
 *
 * Valida: Requisitos 6.1, 6.2, 6.3, 6.4, 27.1, 27.2, 27.3, 27.4
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  CaptureViewManager,
  isBlockedUrl,
  type ICaptureViewWindow,
  type ICaptureViewInstance,
  type CaptureViewFactory,
} from '../capture-view-manager';

// ─── Helpers para criar mocks ───────────────────────────────────

function createMockWebContents() {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  return {
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(listener);
    }),
    removeListener: vi.fn(),
    loadURL: vi.fn().mockResolvedValue(undefined),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    canGoBack: vi.fn().mockReturnValue(true),
    canGoForward: vi.fn().mockReturnValue(true),
    getURL: vi.fn().mockReturnValue('https://exemplo.com.br'),
    getTitle: vi.fn().mockReturnValue('Exemplo'),
    isDevToolsOpened: vi.fn().mockReturnValue(true),
    closeDevTools: vi.fn(),
    _listeners: listeners,
    _emit(event: string, ...args: unknown[]) {
      const handlers = listeners.get(event) ?? [];
      handlers.forEach((h) => h(...args));
    },
  };
}

function createMockView(webContents: ReturnType<typeof createMockWebContents>): ICaptureViewInstance {
  return {
    webContents,
    setBounds: vi.fn(),
  };
}

function createMockWindow(): ICaptureViewWindow & { _emit: (event: string) => void } {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  return {
    contentView: {
      addChildView: vi.fn(),
      removeChildView: vi.fn(),
    },
    getBounds: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
    getContentBounds: vi.fn().mockReturnValue({ width: 1280, height: 772 }),
    webContents: {
      send: vi.fn(),
    },
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(listener);
    }),
    removeListener: vi.fn(),
    _emit(event: string) {
      const handlers = listeners.get(event) ?? [];
      handlers.forEach((h) => h());
    },
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('isBlockedUrl', () => {
  it('deve bloquear chrome://', () => {
    expect(isBlockedUrl('chrome://settings')).toBe(true);
  });

  it('deve bloquear chrome://extensions', () => {
    expect(isBlockedUrl('chrome://extensions')).toBe(true);
  });

  it('deve bloquear chrome-extension://', () => {
    expect(isBlockedUrl('chrome-extension://abc123/popup.html')).toBe(true);
  });

  it('deve bloquear chrome-devtools://', () => {
    expect(isBlockedUrl('chrome-devtools://devtools/bundled/inspector.html')).toBe(true);
  });

  it('deve bloquear devtools://', () => {
    expect(isBlockedUrl('devtools://devtools/bundled/inspector.html')).toBe(true);
  });

  it('deve bloquear about:', () => {
    expect(isBlockedUrl('about:blank')).toBe(true);
  });

  it('deve permitir https://', () => {
    expect(isBlockedUrl('https://exemplo.com.br')).toBe(false);
  });

  it('deve permitir http://', () => {
    expect(isBlockedUrl('http://exemplo.com.br')).toBe(false);
  });

  it('deve ser case-insensitive', () => {
    expect(isBlockedUrl('CHROME://settings')).toBe(true);
    expect(isBlockedUrl('Chrome-Extension://abc')).toBe(true);
  });
});

describe('CaptureViewManager', () => {
  let manager: CaptureViewManager;
  let mockWindow: ReturnType<typeof createMockWindow>;
  let mockWebContents: ReturnType<typeof createMockWebContents>;
  let mockView: ICaptureViewInstance;
  let factory: CaptureViewFactory;

  beforeEach(() => {
    mockWebContents = createMockWebContents();
    mockView = createMockView(mockWebContents);
    mockWindow = createMockWindow();
    factory = vi.fn().mockReturnValue(mockView);
    manager = new CaptureViewManager(factory);
  });

  describe('create', () => {
    it('deve criar WebContentsView com configurações de segurança', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(factory).toHaveBeenCalledWith({
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          devTools: false,
        },
      });
    });

    it('deve adicionar view como child da janela principal', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(mockWindow.contentView.addChildView).toHaveBeenCalledWith(mockView);
    });

    it('deve carregar a URL inicial automaticamente', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(mockWebContents.loadURL).toHaveBeenCalledWith('https://exemplo.com.br');
    });

    it('não deve carregar URL bloqueada como URL inicial', () => {
      manager.create(mockWindow, 'chrome://settings');

      expect(mockWebContents.loadURL).not.toHaveBeenCalled();
    });

    it('deve posicionar view abaixo da barra de ferramentas (96px)', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(mockView.setBounds).toHaveBeenCalledWith({
        x: 0,
        y: 96,
        width: 1280,
        height: 676, // 772 (contentBounds) - 96
      });
    });

    it('deve registrar listener de redimensionamento', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(mockWindow.on).toHaveBeenCalledWith('resize', expect.any(Function));
    });

    it('deve destruir view anterior ao criar nova', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.create(mockWindow, 'https://outro.com.br');

      expect(mockWindow.contentView.removeChildView).toHaveBeenCalledTimes(1);
    });
  });

  describe('destroy', () => {
    it('deve remover view da janela principal', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.destroy();

      expect(mockWindow.contentView.removeChildView).toHaveBeenCalledWith(mockView);
    });

    it('deve remover listener de redimensionamento', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.destroy();

      expect(mockWindow.removeListener).toHaveBeenCalledWith('resize', expect.any(Function));
    });

    it('deve marcar view como inativa após destruição', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.destroy();

      expect(manager.isActive()).toBe(false);
    });
  });

  describe('navigate', () => {
    it('deve navegar para URL válida', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      const result = manager.navigate('https://outro.com.br');

      expect(result).toBe(true);
      expect(mockWebContents.loadURL).toHaveBeenCalledWith('https://outro.com.br');
    });

    it('deve bloquear navegação para chrome://', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      const result = manager.navigate('chrome://settings');

      expect(result).toBe(false);
    });

    it('deve bloquear navegação para chrome-extension://', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      const result = manager.navigate('chrome-extension://abc/popup.html');

      expect(result).toBe(false);
    });

    it('deve retornar false se view não estiver ativa', () => {
      const result = manager.navigate('https://exemplo.com.br');

      expect(result).toBe(false);
    });
  });

  describe('goBack / goForward / reload', () => {
    it('deve chamar goBack no webContents', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.goBack();

      expect(mockWebContents.goBack).toHaveBeenCalled();
    });

    it('não deve chamar goBack se não pode voltar', () => {
      mockWebContents.canGoBack.mockReturnValue(false);
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.goBack();

      expect(mockWebContents.goBack).not.toHaveBeenCalled();
    });

    it('deve chamar goForward no webContents', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.goForward();

      expect(mockWebContents.goForward).toHaveBeenCalled();
    });

    it('não deve chamar goForward se não pode avançar', () => {
      mockWebContents.canGoForward.mockReturnValue(false);
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.goForward();

      expect(mockWebContents.goForward).not.toHaveBeenCalled();
    });

    it('deve chamar reload no webContents', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');
      manager.reload();

      expect(mockWebContents.reload).toHaveBeenCalled();
    });
  });

  describe('bloqueio de DevTools', () => {
    it('deve registrar listener para devtools-opened', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(mockWebContents.on).toHaveBeenCalledWith('devtools-opened', expect.any(Function));
    });

    it('deve fechar DevTools quando aberto', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      // Simula abertura de DevTools
      mockWebContents._emit('devtools-opened');

      expect(mockWebContents.closeDevTools).toHaveBeenCalled();
    });
  });

  describe('notificações de URL e título', () => {
    it('deve notificar renderer quando URL muda via did-navigate', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      // Simula navegação
      mockWebContents._emit('did-navigate');

      expect(mockWindow.webContents.send).toHaveBeenCalledWith(
        'capture-view:url-changed',
        'https://exemplo.com.br',
      );
    });

    it('deve notificar renderer quando título muda', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      // Simula mudança de título
      mockWebContents._emit('page-title-updated');

      expect(mockWindow.webContents.send).toHaveBeenCalledWith(
        'capture-view:title-changed',
        'Exemplo',
      );
    });
  });

  describe('bloqueio de navegação via will-navigate', () => {
    it('deve chamar preventDefault para URLs bloqueadas', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      const preventDefault = vi.fn();
      // Simula will-navigate para chrome://
      mockWebContents._emit('will-navigate', { preventDefault }, 'chrome://settings');

      expect(preventDefault).toHaveBeenCalled();
    });

    it('não deve chamar preventDefault para URLs válidas', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      const preventDefault = vi.fn();
      mockWebContents._emit('will-navigate', { preventDefault }, 'https://outro.com.br');

      expect(preventDefault).not.toHaveBeenCalled();
    });
  });

  describe('getCurrentUrl / getCurrentTitle / isActive', () => {
    it('deve retornar URL atual', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(manager.getCurrentUrl()).toBe('https://exemplo.com.br');
    });

    it('deve retornar título atual', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(manager.getCurrentTitle()).toBe('Exemplo');
    });

    it('deve retornar string vazia se view não estiver ativa', () => {
      expect(manager.getCurrentUrl()).toBe('');
      expect(manager.getCurrentTitle()).toBe('');
    });

    it('deve retornar true quando view está ativa', () => {
      manager.create(mockWindow, 'https://exemplo.com.br');

      expect(manager.isActive()).toBe(true);
    });

    it('deve retornar false quando view não está ativa', () => {
      expect(manager.isActive()).toBe(false);
    });
  });
});
