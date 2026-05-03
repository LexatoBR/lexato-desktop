/**
 * Testes de propriedade e unitários para o DeepLinkRouter.
 *
 * Cobre as propriedades de correção definidas no design:
 * - Property 1: Validação de URL aceita apenas formato permitido
 * - Property 2: Sanitização preserva apenas caracteres válidos
 * - Property 3: Logging universal de deep links
 * - Property 4: Roteamento determinístico por primeiro segmento
 * - Property 5: Extração de URL de argumentos de linha de comando
 * - Property 6: Consistência de resultado independente da fonte
 *
 * Além de testes unitários para cenários específicos do roteador.
 *
 * @module deep-link-router.test
 * @see design.md — Seção "Testing Strategy"
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';

// ─── Mocks ──────────────────────────────────────────────────────

// Mock do logger
const mockLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

vi.mock('../logger', () => ({
  createLogger: vi.fn(() => mockLogger),
}));

// Mock do AuthManager
const mockAuthManager = {
  handleDeepLink: vi.fn().mockResolvedValue(undefined),
  getToken: vi.fn().mockResolvedValue({ accessToken: 'token', userId: 'user-1', expiresAt: 9999999999, refreshToken: 'rt' }),
  getCreditsBalance: vi.fn().mockResolvedValue({ balance: 10, expiringCredits: 0, expiringAt: null }),
  getInstance: vi.fn(),
};

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: () => mockAuthManager,
  },
}));

// Mock do WindowModeManager
const mockMainWindow = {
  isDestroyed: vi.fn(() => false),
  isMinimized: vi.fn(() => false),
  restore: vi.fn(),
  focus: vi.fn(),
  webContents: {
    send: vi.fn(),
  },
};

const mockWindowModeManager = {
  switchToWeb: vi.fn().mockResolvedValue(undefined),
  switchToNative: vi.fn().mockResolvedValue(undefined),
  getMainWindow: vi.fn(() => mockMainWindow),
  getInstance: vi.fn(),
};

vi.mock('../window-mode-manager', () => ({
  WindowModeManager: {
    getInstance: () => mockWindowModeManager,
  },
}));

// Mock do Electron app
const mockApp = {
  on: vi.fn(),
  setAsDefaultProtocolClient: vi.fn(() => true),
};

vi.mock('electron', () => ({
  app: {
    on: vi.fn(),
    setAsDefaultProtocolClient: vi.fn(() => true),
  },
  BrowserWindow: vi.fn(),
}));

// ─── Importações após mocks ────────────────────────────────────

import { DeepLinkRouter, extractDeepLinkFromArgs } from '../deep-link-router';
import { app } from 'electron';

// ─── Geradores auxiliares para fast-check ───────────────────────

/**
 * Gera um segmento de caminho válido conforme a regex VALID_ACTION_PATTERN.
 * Formato: começa com letra, seguido de letras, números ou hífens.
 */
const validSegmentArb = fc
  .tuple(
    fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')),
    fc.array(
      fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-'.split('')),
      { minLength: 0, maxLength: 10 },
    ),
  )
  .map(([first, rest]) => `${first}${rest.join('')}`);

/**
 * Gera uma ação válida (1 a 3 segmentos separados por /).
 */
const validActionArb = fc
  .array(validSegmentArb, { minLength: 1, maxLength: 3 })
  .map((segments) => segments.join('/'));

/**
 * Gera uma URL válida completa no formato lexato://<ação>.
 */
const validUrlArb = validActionArb.map((action) => `lexato://${action}`);

/**
 * Gera URLs inválidas de diversas formas.
 */
const invalidUrlArb = fc.oneof(
  // URL sem o prefixo correto
  fc.string({ minLength: 1, maxLength: 50 }).filter((s) => !s.startsWith('lexato://')),
  // URL com query parameters
  validActionArb.map((action) => `lexato://${action}?param=value`),
  // URL com fragments
  validActionArb.map((action) => `lexato://${action}#section`),
  // URL com path traversal
  fc.constant('lexato://../etc/passwd'),
  fc.constant('lexato://capture/../secret'),
  // URL com caracteres especiais no caminho
  fc.constant('lexato://capture;rm -rf /'),
  fc.constant('lexato://capture start'),
  fc.constant('lexato://.hidden'),
  fc.constant('lexato://123numeric'),
  // URL vazia após prefixo
  fc.constant('lexato://'),
);

/**
 * Gera strings arbitrárias com caracteres variados para testes de sanitização.
 * Usa unit: 'grapheme-composite' para gerar strings com caracteres unicode completos.
 */
const arbitraryStringArb = fc.string({ minLength: 0, maxLength: 100, unit: 'grapheme-composite' });

// ─── Setup e Teardown ───────────────────────────────────────────

describe('DeepLinkRouter', () => {
  let router: DeepLinkRouter;

  beforeEach(() => {
    vi.clearAllMocks();
    router = new DeepLinkRouter();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ═══════════════════════════════════════════════════════════════
  // PROPRIEDADE 1: Validação de URL aceita apenas formato permitido
  // ═══════════════════════════════════════════════════════════════

  describe('Feature: desktop-deep-linking, Property 1: Validação de URL aceita apenas formato permitido', () => {
    it('URLs válidas no formato lexato://<ação> devem retornar valid: true', () => {
      fc.assert(
        fc.property(validUrlArb, (url) => {
          const result = router.validateUrl(url);
          expect(result.valid).toBe(true);
          expect(result.action).toBeDefined();
          expect(result.reason).toBeUndefined();
        }),
        { numRuns: 100 },
      );
    });

    it('URLs inválidas devem retornar valid: false com motivo', () => {
      fc.assert(
        fc.property(invalidUrlArb, (url) => {
          const result = router.validateUrl(url);
          expect(result.valid).toBe(false);
          expect(result.reason).toBeDefined();
          expect(result.reason!.length).toBeGreaterThan(0);
        }),
        { numRuns: 100 },
      );
    });

    it('URLs com query parameters sempre são rejeitadas', () => {
      fc.assert(
        fc.property(
          validActionArb,
          fc.array(
            fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')),
            { minLength: 1, maxLength: 10 },
          ).map((arr) => arr.join('')),
          (action, param) => {
            const url = `lexato://${action}?key=${param}`;
            const result = router.validateUrl(url);
            expect(result.valid).toBe(false);
            expect(result.reason).toContain('query parameters');
          },
        ),
        { numRuns: 100 },
      );
    });

    it('URLs com fragments sempre são rejeitadas', () => {
      fc.assert(
        fc.property(
          validActionArb,
          // Gera fragmentos que não contêm '?' para evitar que a validação de query params
          // seja acionada antes da validação de fragments
          fc.array(
            fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')),
            { minLength: 1, maxLength: 10 },
          ).map((arr) => arr.join('')),
          (action, fragment) => {
            const url = `lexato://${action}#${fragment}`;
            const result = router.validateUrl(url);
            expect(result.valid).toBe(false);
            expect(result.reason).toContain('fragment');
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // PROPRIEDADE 2: Sanitização preserva apenas caracteres válidos
  // ═══════════════════════════════════════════════════════════════

  describe('Feature: desktop-deep-linking, Property 2: Sanitização preserva apenas caracteres válidos', () => {
    it('resultado contém apenas caracteres do conjunto [a-zA-Z0-9\\-/]', () => {
      fc.assert(
        fc.property(arbitraryStringArb, (input) => {
          const result = router.sanitizeUrl(input);
          // Verifica que o resultado contém apenas caracteres permitidos
          expect(result).toMatch(/^[a-zA-Z0-9\-/]*$/);
        }),
        { numRuns: 100 },
      );
    });

    it('nenhum caractere novo é introduzido (resultado é subconjunto da entrada)', () => {
      fc.assert(
        fc.property(arbitraryStringArb, (input) => {
          const result = router.sanitizeUrl(input);
          // Cada caractere do resultado deve existir na entrada original
          for (const char of result) {
            expect(input).toContain(char);
          }
        }),
        { numRuns: 100 },
      );
    });

    it('sanitização de URLs com prefixo lexato:// extrai apenas o caminho limpo', () => {
      fc.assert(
        fc.property(
          validActionArb,
          fc.string({ minLength: 0, maxLength: 30, unit: 'grapheme-composite' }),
          (action, suffix) => {
            const url = `lexato://${action}${suffix}`;
            const result = router.sanitizeUrl(url);
            // O resultado deve conter apenas caracteres válidos
            expect(result).toMatch(/^[a-zA-Z0-9\-/]*$/);
            // O resultado deve começar com a ação válida (antes de qualquer lixo)
            expect(result.startsWith(action)).toBe(true);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // PROPRIEDADE 3: Logging universal de deep links
  // ═══════════════════════════════════════════════════════════════

  describe('Feature: desktop-deep-linking, Property 3: Logging universal de deep links', () => {
    it('logger é chamado pelo menos uma vez por URL processada via handleUrl', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(validUrlArb, invalidUrlArb),
          async (url) => {
            // Reseta mocks de log para esta iteração
            mockLogger.info.mockClear();
            mockLogger.warn.mockClear();
            mockLogger.error.mockClear();
            mockLogger.debug.mockClear();

            // Garante que mocks de dependências estão configurados
            mockAuthManager.handleDeepLink.mockResolvedValue(undefined);
            mockAuthManager.getToken.mockResolvedValue({
              accessToken: 'tk', userId: 'u1', expiresAt: 9999999999, refreshToken: 'rt',
            });
            mockAuthManager.getCreditsBalance.mockResolvedValue({
              balance: 10, expiringCredits: 0, expiringAt: null,
            });

            await router.handleUrl(url);

            // O logger deve ser chamado pelo menos uma vez (info ou warn)
            const totalLogCalls = mockLogger.info.mock.calls.length + mockLogger.warn.mock.calls.length;
            expect(totalLogCalls).toBeGreaterThanOrEqual(1);

            // Verifica que o log contém a URL original ou a URL sanitizada em pelo menos uma chamada
            const allLogArgs = [
              ...mockLogger.info.mock.calls.map((c) => c.join(' ')),
              ...mockLogger.warn.mock.calls.map((c) => c.join(' ')),
            ].join(' ');

            // A URL pode estar escapada dentro de JSON.stringify, então verificamos
            // que pelo menos parte da URL (sem caracteres especiais) aparece no log.
            // Também verificamos a versão JSON-escaped para URLs com caracteres especiais.
            const sanitized = router.sanitizeUrl(url);
            const jsonEscapedUrl = JSON.stringify(url).slice(1, -1);
            const hasUrlOrSanitized = allLogArgs.includes(url)
              || (sanitized.length > 0 && allLogArgs.includes(sanitized))
              || allLogArgs.includes(jsonEscapedUrl);
            expect(hasUrlOrSanitized).toBe(true);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // PROPRIEDADE 4: Roteamento determinístico por primeiro segmento
  // ═══════════════════════════════════════════════════════════════

  describe('Feature: desktop-deep-linking, Property 4: Roteamento determinístico por primeiro segmento', () => {
    it('URLs com primeiro segmento não registrado retornam outcome unknown_action', async () => {
      // Gera segmentos que não são 'auth' nem 'capture'
      const unknownSegmentArb = validSegmentArb.filter(
        (s) => s.toLowerCase() !== 'auth' && s.toLowerCase() !== 'capture',
      );

      await fc.assert(
        fc.asyncProperty(
          unknownSegmentArb,
          fc.array(validSegmentArb, { minLength: 0, maxLength: 2 }),
          async (firstSegment, restSegments) => {
            const action = [firstSegment, ...restSegments].join('/');
            const url = `lexato://${action}`;

            const result = await router.handleUrl(url);
            expect(result.outcome).toBe('unknown_action');
            expect(result.action).toBe(action);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('URLs com primeiro segmento auth são roteadas para AuthManager', async () => {
      await fc.assert(
        fc.asyncProperty(
          validSegmentArb,
          async (subAction) => {
            mockAuthManager.handleDeepLink.mockClear();
            mockAuthManager.handleDeepLink.mockResolvedValue(undefined);
            const url = `lexato://auth/${subAction}`;

            const result = await router.handleUrl(url);
            expect(result.action).toBe(`auth/${subAction}`);
            expect(mockAuthManager.handleDeepLink).toHaveBeenCalledTimes(1);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('capture/start com sessão e créditos válidos roteia para WindowModeManager', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 100 }),
          async (creditBalance) => {
            mockWindowModeManager.switchToNative.mockClear();
            mockAuthManager.getToken.mockResolvedValue({
              accessToken: 'tk',
              userId: 'u1',
              expiresAt: 9999999999,
              refreshToken: 'rt',
            });
            mockAuthManager.getCreditsBalance.mockResolvedValue({
              balance: creditBalance,
              expiringCredits: 0,
              expiringAt: null,
            });

            const url = 'lexato://capture/start';
            const result = await router.handleUrl(url);

            expect(result.action).toBe('capture/start');
            expect(result.outcome).toBe('success');
            expect(mockWindowModeManager.switchToNative).toHaveBeenCalledWith('pre-capture');
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // PROPRIEDADE 5: Extração de URL de argumentos de linha de comando
  // ═══════════════════════════════════════════════════════════════

  describe('Feature: desktop-deep-linking, Property 5: Extração de URL de argumentos de linha de comando', () => {
    it('extrai URL lexato:// independentemente da posição no array', () => {
      fc.assert(
        fc.property(
          // Gera array de argumentos sem URLs lexato://
          fc.array(
            fc.string({ minLength: 0, maxLength: 30 }).filter((s) => !s.startsWith('lexato://')),
            { minLength: 0, maxLength: 10 },
          ),
          // Gera a URL lexato:// a ser inserida
          validActionArb,
          // Gera a posição de inserção
          fc.nat(),
          (args, action, positionSeed) => {
            const deepLinkUrl = `lexato://${action}`;
            const position = args.length === 0 ? 0 : positionSeed % (args.length + 1);

            // Insere a URL na posição aleatória
            const argv = [...args];
            argv.splice(position, 0, deepLinkUrl);

            const result = extractDeepLinkFromArgs(argv);
            expect(result).toBe(deepLinkUrl);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('retorna null quando nenhuma URL lexato:// está presente', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.string({ minLength: 0, maxLength: 30 }).filter((s) => !s.startsWith('lexato://')),
            { minLength: 0, maxLength: 10 },
          ),
          (args) => {
            const result = extractDeepLinkFromArgs(args);
            expect(result).toBeNull();
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // PROPRIEDADE 6: Consistência de resultado independente da fonte
  // ═══════════════════════════════════════════════════════════════

  describe('Feature: desktop-deep-linking, Property 6: Consistência de resultado independente da fonte', () => {
    it('resultado de handleUrl é idêntico para a mesma URL processada duas vezes', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(validUrlArb, invalidUrlArb),
          async (url) => {
            // Garante mocks configurados para cada iteração
            mockAuthManager.handleDeepLink.mockResolvedValue(undefined);
            mockAuthManager.getToken.mockResolvedValue({
              accessToken: 'tk', userId: 'u1', expiresAt: 9999999999, refreshToken: 'rt',
            });
            mockAuthManager.getCreditsBalance.mockResolvedValue({
              balance: 10, expiringCredits: 0, expiringAt: null,
            });

            // Simula processamento via open-url (macOS)
            const result1 = await router.handleUrl(url);

            // Simula processamento via second-instance (Windows/Linux)
            // A URL é extraída dos args e processada pelo mesmo handleUrl
            const result2 = await router.handleUrl(url);

            // Resultados devem ser idênticos
            expect(result1.outcome).toBe(result2.outcome);
            expect(result1.action).toBe(result2.action);
            expect(result1.handled).toBe(result2.handled);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('extração de argv + handleUrl produz mesmo resultado que handleUrl direto', async () => {
      await fc.assert(
        fc.asyncProperty(
          validUrlArb,
          fc.array(
            fc.string({ minLength: 0, maxLength: 20 }).filter((s) => !s.startsWith('lexato://')),
            { minLength: 0, maxLength: 5 },
          ),
          async (url, otherArgs) => {
            // Garante mocks configurados para cada iteração
            mockAuthManager.handleDeepLink.mockResolvedValue(undefined);
            mockAuthManager.getToken.mockResolvedValue({
              accessToken: 'tk', userId: 'u1', expiresAt: 9999999999, refreshToken: 'rt',
            });
            mockAuthManager.getCreditsBalance.mockResolvedValue({
              balance: 10, expiringCredits: 0, expiringAt: null,
            });

            // Caminho direto (open-url no macOS)
            const directResult = await router.handleUrl(url);

            // Caminho via argv (second-instance no Windows/Linux)
            const argv = [...otherArgs, url];
            const extractedUrl = extractDeepLinkFromArgs(argv);
            expect(extractedUrl).toBe(url);

            const argvResult = await router.handleUrl(extractedUrl!);

            // Resultados devem ser idênticos
            expect(directResult.outcome).toBe(argvResult.outcome);
            expect(directResult.action).toBe(argvResult.action);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // TESTES UNITÁRIOS DO DeepLinkRouter
  // ═══════════════════════════════════════════════════════════════

  describe('Testes unitários do DeepLinkRouter', () => {
    describe('Roteamento de capture/start', () => {
      it('roteia para WindowModeManager com sessão válida e créditos > 0', async () => {
        mockAuthManager.getToken.mockResolvedValue({
          accessToken: 'valid-token',
          userId: 'user-123',
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          refreshToken: 'refresh-token',
        });
        mockAuthManager.getCreditsBalance.mockResolvedValue({
          balance: 5,
          expiringCredits: 0,
          expiringAt: null,
        });

        const result = await router.handleUrl('lexato://capture/start');

        expect(result.outcome).toBe('success');
        expect(result.action).toBe('capture/start');
        expect(mockWindowModeManager.switchToNative).toHaveBeenCalledWith('pre-capture');
      });

      it('rejeita quando sessão está expirada e redireciona para login', async () => {
        mockAuthManager.getToken.mockResolvedValue(null);

        const result = await router.handleUrl('lexato://capture/start');

        expect(result.outcome).toBe('no_session');
        expect(result.action).toBe('capture/start');
        expect(mockWindowModeManager.switchToWeb).toHaveBeenCalledWith('/login');
        expect(mockWindowModeManager.switchToNative).not.toHaveBeenCalled();
      });

      it('notifica créditos insuficientes via IPC', async () => {
        mockAuthManager.getToken.mockResolvedValue({
          accessToken: 'valid-token',
          userId: 'user-123',
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          refreshToken: 'refresh-token',
        });
        mockAuthManager.getCreditsBalance.mockResolvedValue({
          balance: 0,
          expiringCredits: 0,
          expiringAt: null,
        });

        const result = await router.handleUrl('lexato://capture/start');

        expect(result.outcome).toBe('no_credits');
        expect(result.action).toBe('capture/start');
        expect(mockMainWindow.webContents.send).toHaveBeenCalledWith(
          'desktop:insufficient-credits',
          { balance: 0 },
        );
        expect(mockWindowModeManager.switchToNative).not.toHaveBeenCalled();
      });
    });

    describe('Roteamento de auth/callback', () => {
      it('roteia para AuthManager.handleDeepLink', async () => {
        mockAuthManager.handleDeepLink.mockResolvedValue(undefined);

        const result = await router.handleUrl('lexato://auth/callback');

        expect(result.outcome).toBe('success');
        expect(result.action).toBe('auth/callback');
        expect(mockAuthManager.handleDeepLink).toHaveBeenCalledWith('lexato://auth/callback');
      });

      it('retorna rejected quando AuthManager lança erro', async () => {
        mockAuthManager.handleDeepLink.mockRejectedValue(new Error('OAuth falhou'));

        const result = await router.handleUrl('lexato://auth/callback');

        expect(result.outcome).toBe('rejected');
        expect(result.action).toBe('auth/callback');
      });
    });

    describe('Rejeição de URLs inválidas', () => {
      it('rejeita URL com query parameters', async () => {
        const result = await router.handleUrl('lexato://capture/start?token=abc');

        expect(result.outcome).toBe('invalid_url');
        expect(result.handled).toBe(true);
      });

      it('rejeita URL com fragments', async () => {
        const result = await router.handleUrl('lexato://capture/start#section');

        expect(result.outcome).toBe('invalid_url');
        expect(result.handled).toBe(true);
      });

      it('rejeita URL com path traversal', async () => {
        const result = await router.handleUrl('lexato://../etc/passwd');

        expect(result.outcome).toBe('invalid_url');
        expect(result.handled).toBe(true);
      });

      it('rejeita URL com caracteres especiais', async () => {
        const result = await router.handleUrl('lexato://capture;rm -rf /');

        expect(result.outcome).toBe('invalid_url');
        expect(result.handled).toBe(true);
      });

      it('rejeita URL vazia', async () => {
        const result = await router.handleUrl('');

        expect(result.outcome).toBe('invalid_url');
        expect(result.handled).toBe(true);
      });
    });

    describe('Ação desconhecida', () => {
      it('loga ação desconhecida e retorna outcome unknown_action', async () => {
        const result = await router.handleUrl('lexato://unknown/action');

        expect(result.outcome).toBe('unknown_action');
        expect(result.action).toBe('unknown/action');
        expect(result.handled).toBe(true);
        // Verifica que o log foi registrado
        expect(mockLogger.info).toHaveBeenCalled();
      });

      it('capture com sub-ação não suportada retorna unknown_action', async () => {
        const result = await router.handleUrl('lexato://capture/stop');

        expect(result.outcome).toBe('unknown_action');
        expect(result.action).toBe('capture/stop');
      });
    });

    describe('Registro de protocolo', () => {
      it('registerListeners registra eventos open-url e second-instance', () => {
        router.registerListeners(null);

        expect(app.on).toHaveBeenCalledWith('open-url', expect.any(Function));
        expect(app.on).toHaveBeenCalledWith('second-instance', expect.any(Function));
      });
    });
  });
});
