/**
 * Testes unitários para CaptureRequestInterceptor.
 *
 * Cobre os requisitos 6.8, 6.9, 17.1, 17.2:
 * - Interceptação de requisições HTTP via session.webRequest.onCompleted (6.8, 17.1)
 * - Interceptação de navegações via did-navigate e will-navigate (6.9, 17.2)
 * - Registro de timestamp UTC, URL, método, status, redirects, Content-Type, tamanho (17.1)
 * - Registro de tipo de ação, URL origem/destino, título da página (17.2)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos externos ─────────────────────────────────

vi.mock('dgram', () => ({ createSocket: vi.fn() }));
vi.mock('dns', () => ({
  lookup: vi.fn((_h: string, _f: number, cb: (e: Error | null, a: string) => void) => cb(null, '127.0.0.1')),
}));

const mockGetAdjustedTimestamp = vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z');
const mockGetOffset = vi.fn().mockReturnValue(150);

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: () => ({
      getAdjustedTimestamp: mockGetAdjustedTimestamp,
      getOffset: mockGetOffset,
    }),
  },
}));

import {
  CaptureRequestInterceptor,
  type IInterceptableWebContents,
  type WebRequestDetails,
} from '../capture-request-interceptor';
import { ForensicLogger } from '../forensic-logger';

// ─── Helpers ────────────────────────────────────────────────────

/** Cria mock de webContents com session.webRequest */
function createMockWebContents(): IInterceptableWebContents & {
  _listeners: Map<string, ((...args: unknown[]) => void)[]>;
  _emit: (event: string, ...args: unknown[]) => void;
  _onCompletedCallback: ((details: WebRequestDetails) => void) | null;
} {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  let onCompletedCallback: ((details: WebRequestDetails) => void) | null = null;

  return {
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(listener);
    }),
    removeListener: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const handlers = listeners.get(event);
      if (handlers) {
        const idx = handlers.indexOf(listener);
        if (idx >= 0) handlers.splice(idx, 1);
      }
    }),
    getURL: vi.fn().mockReturnValue('https://exemplo.com.br'),
    getTitle: vi.fn().mockReturnValue('Página Exemplo'),
    session: {
      webRequest: {
        onCompleted: vi.fn((
          _filter: { urls: string[] } | null,
          listener: ((details: WebRequestDetails) => void) | null,
        ) => {
          onCompletedCallback = listener;
        }),
      },
    },
    _listeners: listeners,
    _emit(event: string, ...args: unknown[]) {
      const handlers = listeners.get(event) ?? [];
      handlers.forEach((h) => h(...args));
    },
    get _onCompletedCallback() {
      return onCompletedCallback;
    },
    set _onCompletedCallback(val) {
      onCompletedCallback = val;
    },
  };
}

/** Cria detalhes de requisição HTTP de exemplo */
function sampleRequestDetails(overrides?: Partial<WebRequestDetails>): WebRequestDetails {
  return {
    url: 'https://exemplo.com.br/api/dados',
    method: 'GET',
    statusCode: 200,
    responseHeaders: {
      'Content-Type': ['application/json'],
      'Content-Length': ['2048'],
    },
    ...overrides,
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('CaptureRequestInterceptor', () => {
  let interceptor: CaptureRequestInterceptor;
  let logger: ForensicLogger;
  let webContents: ReturnType<typeof createMockWebContents>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAdjustedTimestamp.mockReturnValue('2025-01-15T10:30:00.000Z');
    mockGetOffset.mockReturnValue(150);

    logger = new ForensicLogger();
    logger.startSession('session-test-001');
    interceptor = new CaptureRequestInterceptor(logger);
    webContents = createMockWebContents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── attach / detach / isAttached ───────────────────────────

  describe('attach', () => {
    it('deve registrar listener onCompleted na session.webRequest', () => {
      interceptor.attach(webContents);

      expect(webContents.session.webRequest.onCompleted).toHaveBeenCalledWith(
        { urls: ['*://*/*'] },
        expect.any(Function),
      );
    });

    it('deve registrar listener will-navigate no webContents', () => {
      interceptor.attach(webContents);

      expect(webContents.on).toHaveBeenCalledWith('will-navigate', expect.any(Function));
    });

    it('deve registrar listener did-navigate no webContents', () => {
      interceptor.attach(webContents);

      expect(webContents.on).toHaveBeenCalledWith('did-navigate', expect.any(Function));
    });

    it('deve marcar como acoplado após attach', () => {
      expect(interceptor.isAttached()).toBe(false);
      interceptor.attach(webContents);
      expect(interceptor.isAttached()).toBe(true);
    });

    it('deve desacoplar anterior ao acoplar novo webContents', () => {
      const webContents2 = createMockWebContents();
      interceptor.attach(webContents);
      interceptor.attach(webContents2);

      // Deve ter removido listeners do primeiro
      expect(webContents.removeListener).toHaveBeenCalledWith('will-navigate', expect.any(Function));
      expect(webContents.removeListener).toHaveBeenCalledWith('did-navigate', expect.any(Function));
    });
  });

  describe('detach', () => {
    it('deve remover listener onCompleted passando null', () => {
      interceptor.attach(webContents);
      interceptor.detach();

      expect(webContents.session.webRequest.onCompleted).toHaveBeenCalledWith(null, null);
    });

    it('deve remover listeners de navegação do webContents', () => {
      interceptor.attach(webContents);
      interceptor.detach();

      expect(webContents.removeListener).toHaveBeenCalledWith('will-navigate', expect.any(Function));
      expect(webContents.removeListener).toHaveBeenCalledWith('did-navigate', expect.any(Function));
    });

    it('deve marcar como desacoplado após detach', () => {
      interceptor.attach(webContents);
      interceptor.detach();

      expect(interceptor.isAttached()).toBe(false);
    });

    it('não deve falhar ao chamar detach sem attach prévio', () => {
      expect(() => interceptor.detach()).not.toThrow();
    });
  });

  // ─── Interceptação de requisições HTTP (Requisitos 6.8, 17.1) ─

  describe('interceptação de requisições HTTP', () => {
    it('deve registrar requisição HTTP no ForensicLogger com dados completos', () => {
      interceptor.attach(webContents);
      const details = sampleRequestDetails();

      // Simula requisição HTTP completada
      webContents._onCompletedCallback!(details);

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (+1 entrada)
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('http_request');
      expect(entries[0].data).toMatchObject({
        url: 'https://exemplo.com.br/api/dados',
        method: 'GET',
        statusCode: 200,
        contentType: 'application/json',
        responseSize: 2048,
        redirectChain: [],
      });
    });

    it('deve incluir timestampUTC e ntpOffset do NTPClient', () => {
      mockGetAdjustedTimestamp.mockReturnValue('2025-06-15T14:00:00.000Z');
      mockGetOffset.mockReturnValue(300);

      interceptor.attach(webContents);
      webContents._onCompletedCallback!(sampleRequestDetails());

      const entries = logger.finalize();
      const data = entries[0].data as { timestampUTC: string; ntpOffset: number };
      expect(data.timestampUTC).toBe('2025-06-15T14:00:00.000Z');
      expect(data.ntpOffset).toBe(300);
    });

    it('deve extrair Content-Type case-insensitive dos headers', () => {
      interceptor.attach(webContents);
      webContents._onCompletedCallback!(sampleRequestDetails({
        responseHeaders: {
          'content-type': ['text/html; charset=utf-8'],
          'content-length': ['4096'],
        },
      }));

      const entries = logger.finalize();
      const data = entries[0].data as { contentType: string };
      expect(data.contentType).toBe('text/html; charset=utf-8');
    });

    it('deve retornar string vazia para Content-Type quando headers ausentes', () => {
      interceptor.attach(webContents);
      webContents._onCompletedCallback!(sampleRequestDetails({
        responseHeaders: undefined,
      }));

      const entries = logger.finalize();
      const data = entries[0].data as { contentType: string; responseSize: number };
      expect(data.contentType).toBe('');
      expect(data.responseSize).toBe(0);
    });

    it('deve registrar tamanho 0 quando Content-Length ausente', () => {
      interceptor.attach(webContents);
      webContents._onCompletedCallback!(sampleRequestDetails({
        responseHeaders: {
          'Content-Type': ['image/png'],
        },
      }));

      const entries = logger.finalize();
      const data = entries[0].data as { responseSize: number };
      expect(data.responseSize).toBe(0);
    });

    it('deve registrar método POST corretamente', () => {
      interceptor.attach(webContents);
      webContents._onCompletedCallback!(sampleRequestDetails({
        method: 'POST',
        statusCode: 201,
      }));

      const entries = logger.finalize();
      const data = entries[0].data as { method: string; statusCode: number };
      expect(data.method).toBe('POST');
      expect(data.statusCode).toBe(201);
    });

    it('deve acumular cadeia de redirects quando redirectURL presente', () => {
      interceptor.attach(webContents);

      // Primeira requisição com redirect
      webContents._onCompletedCallback!(sampleRequestDetails({
        url: 'https://exemplo.com.br/redir',
        redirectURL: 'https://exemplo.com.br/destino',
        statusCode: 301,
      }));

      const entries = logger.finalize();
      const data = entries[0].data as { redirectChain: string[] };
      expect(data.redirectChain).toEqual(['https://exemplo.com.br/destino']);
    });

    it('deve registrar múltiplas requisições em sequência', () => {
      interceptor.attach(webContents);

      webContents._onCompletedCallback!(sampleRequestDetails({ url: 'https://a.com/1' }));
      webContents._onCompletedCallback!(sampleRequestDetails({ url: 'https://a.com/2' }));
      webContents._onCompletedCallback!(sampleRequestDetails({ url: 'https://a.com/3' }));

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (+1 entrada)
      expect(entries).toHaveLength(4);
    });
  });

  // ─── Interceptação de navegações (Requisitos 6.9, 17.2) ────

  describe('interceptação de navegações', () => {
    it('deve registrar navegação will-navigate no ForensicLogger', () => {
      interceptor.attach(webContents);

      // Simula will-navigate: event, url
      webContents._emit('will-navigate', {}, 'https://destino.com.br/pagina');

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (+1 entrada)
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('navigation');
      expect(entries[0].data).toMatchObject({
        actionType: 'link_click',
        sourceUrl: 'https://exemplo.com.br',
        destinationUrl: 'https://destino.com.br/pagina',
        pageTitle: 'Página Exemplo',
      });
    });

    it('deve incluir timestampUTC do NTPClient na navegação', () => {
      mockGetAdjustedTimestamp.mockReturnValue('2025-06-15T15:00:00.000Z');

      interceptor.attach(webContents);
      webContents._emit('will-navigate', {}, 'https://destino.com.br');

      const entries = logger.finalize();
      const data = entries[0].data as { timestampUTC: string };
      expect(data.timestampUTC).toBe('2025-06-15T15:00:00.000Z');
    });

    it('deve usar getURL() e getTitle() do webContents como origem', () => {
      webContents.getURL = vi.fn().mockReturnValue('https://origem.com.br/atual');
      webContents.getTitle = vi.fn().mockReturnValue('Título Atual');

      interceptor.attach(webContents);
      webContents._emit('will-navigate', {}, 'https://destino.com.br');

      const entries = logger.finalize();
      const data = entries[0].data as { sourceUrl: string; pageTitle: string };
      expect(data.sourceUrl).toBe('https://origem.com.br/atual');
      expect(data.pageTitle).toBe('Título Atual');
    });
  });

  // ─── logExplicitNavigation ──────────────────────────────────

  describe('logExplicitNavigation', () => {
    it('deve registrar navegação com tipo de ação explícito', () => {
      interceptor.attach(webContents);

      interceptor.logExplicitNavigation(
        'address_bar',
        'https://origem.com.br',
        'https://destino.com.br',
        'Título',
      );

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (+1 entrada)
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('navigation');
      expect(entries[0].data).toMatchObject({
        actionType: 'address_bar',
        sourceUrl: 'https://origem.com.br',
        destinationUrl: 'https://destino.com.br',
        pageTitle: 'Título',
      });
    });

    it('deve registrar ação de reload', () => {
      interceptor.logExplicitNavigation(
        'reload',
        'https://pagina.com.br',
        'https://pagina.com.br',
        'Mesma Página',
      );

      const entries = logger.finalize();
      const data = entries[0].data as { actionType: string };
      expect(data.actionType).toBe('reload');
    });

    it('deve registrar ação de forward', () => {
      interceptor.logExplicitNavigation(
        'forward',
        'https://a.com',
        'https://b.com',
        'Avançar',
      );

      const entries = logger.finalize();
      const data = entries[0].data as { actionType: string };
      expect(data.actionType).toBe('forward');
    });

    it('deve registrar ação de back', () => {
      interceptor.logExplicitNavigation(
        'back',
        'https://b.com',
        'https://a.com',
        'Voltar',
      );

      const entries = logger.finalize();
      const data = entries[0].data as { actionType: string };
      expect(data.actionType).toBe('back');
    });
  });

  // ─── Integração: requisições + navegações ───────────────────

  describe('integração', () => {
    it('deve registrar requisições HTTP e navegações na mesma sessão', () => {
      interceptor.attach(webContents);

      // Navegação
      webContents._emit('will-navigate', {}, 'https://destino.com.br');

      // Requisições HTTP
      webContents._onCompletedCallback!(sampleRequestDetails({ url: 'https://destino.com.br/style.css' }));
      webContents._onCompletedCallback!(sampleRequestDetails({ url: 'https://destino.com.br/script.js' }));

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (+1 entrada)
      expect(entries).toHaveLength(4);
      expect(entries[0].type).toBe('navigation');
      expect(entries[1].type).toBe('http_request');
      expect(entries[2].type).toBe('http_request');
    });

    it('deve parar de interceptar após detach', () => {
      interceptor.attach(webContents);
      interceptor.detach();

      // Callback foi anulado pelo detach
      expect(webContents._onCompletedCallback).toBeNull();
    });
  });
});
