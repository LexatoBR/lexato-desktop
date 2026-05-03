/**
 * Testes unitários para o Renderer Logger.
 *
 * Valida: Requisitos 1, 14 | Design DC-01
 * - Sanitização de campos sensíveis (userId, email, fullName)
 * - Supressão de debug/info em produção
 * - Agrupamento por fase via console.group/groupEnd em desenvolvimento
 * - warn/error sempre emitidos independente do ambiente
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createRendererLogger,
  sanitizeArg,
  truncateSensitiveValue,
  isProductionEnv,
} from '../utils/renderer-logger';

// ─── Helpers ────────────────────────────────────────────────────

const originalNodeEnv = process.env.NODE_ENV;

function setEnv(env: string): void {
  process.env.NODE_ENV = env;
}

function restoreEnv(): void {
  process.env.NODE_ENV = originalNodeEnv;
}

// ─── Testes ─────────────────────────────────────────────────────

describe('renderer-logger', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    restoreEnv();
  });

  // ─── truncateSensitiveValue ─────────────────────────────────

  describe('truncateSensitiveValue', () => {
    it('deve truncar valor longo para formato user:XXXX...', () => {
      expect(truncateSensitiveValue('a1b2c3d4e5')).toBe('user:a1b2...');
    });

    it('deve mascarar valor curto (<=4 chars) como user:****', () => {
      expect(truncateSensitiveValue('ab')).toBe('user:****');
      expect(truncateSensitiveValue('abcd')).toBe('user:****');
    });

    it('deve converter valores não-string para string antes de truncar', () => {
      expect(truncateSensitiveValue(12345)).toBe('user:1234...');
      expect(truncateSensitiveValue(null)).toBe('user:****'); // "null" tem 4 chars
    });
  });

  // ─── sanitizeArg ────────────────────────────────────────────

  describe('sanitizeArg', () => {
    it('deve sanitizar campos sensíveis em objetos planos', () => {
      const input = {
        userId: 'abc123def456',
        email: 'user@example.com',
        fullName: 'João Silva',
        status: 'active',
      };

      const result = sanitizeArg(input) as Record<string, unknown>;

      expect(result.userId).toBe('user:abc1...');
      expect(result.email).toBe('user:user...');
      expect(result.fullName).toBe('user:João...');
      expect(result.status).toBe('active');
    });

    it('deve sanitizar campos sensíveis em strings JSON', () => {
      const input = '{"userId":"abc123","email":"test@mail.com"}';
      const result = sanitizeArg(input) as string;

      expect(result).toContain('"user:abc1..."');
      expect(result).toContain('"user:test..."');
    });

    it('deve retornar null/undefined sem alteração', () => {
      expect(sanitizeArg(null)).toBeNull();
      expect(sanitizeArg(undefined)).toBeUndefined();
    });

    it('deve retornar objetos sem campos sensíveis inalterados', () => {
      const input = { status: 'ok', count: 42 };
      const result = sanitizeArg(input);
      expect(result).toBe(input); // mesma referência — sem cópia desnecessária
    });

    it('deve retornar números e booleanos inalterados', () => {
      expect(sanitizeArg(42)).toBe(42);
      expect(sanitizeArg(true)).toBe(true);
    });
  });

  // ─── isProductionEnv ──────────────────────────────────────────

  describe('isProductionEnv', () => {
    it('deve retornar true quando NODE_ENV é production', () => {
      setEnv('production');
      expect(isProductionEnv()).toBe(true);
    });

    it('deve retornar false quando NODE_ENV é development', () => {
      setEnv('development');
      expect(isProductionEnv()).toBe(false);
    });

    it('deve retornar false quando NODE_ENV é test', () => {
      setEnv('test');
      expect(isProductionEnv()).toBe(false);
    });
  });

  // ─── createRendererLogger — desenvolvimento ─────────────────

  describe('createRendererLogger (desenvolvimento)', () => {
    beforeEach(() => {
      setEnv('development');
    });

    it('deve emitir debug em desenvolvimento', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      // Recria logger após mudar env
      const logger = createRendererLogger('TEST');
      logger.debug('mensagem de debug');

      expect(spy).toHaveBeenCalledWith('[TEST]', 'mensagem de debug');
    });

    it('deve emitir info em desenvolvimento', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.info('mensagem de info');

      expect(spy).toHaveBeenCalledWith('[TEST]', 'mensagem de info');
    });

    it('deve emitir warn em desenvolvimento', () => {
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.warn('mensagem de warn');

      expect(spy).toHaveBeenCalledWith('[TEST]', 'mensagem de warn');
    });

    it('deve emitir error em desenvolvimento', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.error('mensagem de error');

      expect(spy).toHaveBeenCalledWith('[TEST]', 'mensagem de error');
    });

    it('deve chamar console.group em desenvolvimento', () => {
      const spy = vi.spyOn(console, 'group').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.group('Fase de Captura');

      expect(spy).toHaveBeenCalledWith('[TEST] Fase de Captura');
    });

    it('deve chamar console.groupEnd em desenvolvimento', () => {
      const spy = vi.spyOn(console, 'groupEnd').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.groupEnd();

      expect(spy).toHaveBeenCalledOnce();
    });

    it('deve sanitizar campos sensíveis nos argumentos', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.debug('user:', { userId: 'abc123', email: 'test@mail.com', status: 'ok' });

      expect(spy).toHaveBeenCalledWith(
        '[TEST]',
        'user:',
        expect.objectContaining({
          userId: 'user:abc1...',
          email: 'user:test...',
          status: 'ok',
        }),
      );
    });
  });

  // ─── createRendererLogger — produção ────────────────────────

  describe('createRendererLogger (produção)', () => {
    beforeEach(() => {
      setEnv('production');
    });

    it('deve suprimir debug em produção', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.debug('não deve aparecer');

      expect(spy).not.toHaveBeenCalled();
    });

    it('deve suprimir info em produção', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.info('não deve aparecer');

      expect(spy).not.toHaveBeenCalled();
    });

    it('deve emitir warn em produção', () => {
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.warn('aviso importante');

      expect(spy).toHaveBeenCalledWith('[TEST]', 'aviso importante');
    });

    it('deve emitir error em produção', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.error('erro crítico');

      expect(spy).toHaveBeenCalledWith('[TEST]', 'erro crítico');
    });

    it('deve suprimir console.group em produção', () => {
      const spy = vi.spyOn(console, 'group').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.group('Fase');

      expect(spy).not.toHaveBeenCalled();
    });

    it('deve suprimir console.groupEnd em produção', () => {
      const spy = vi.spyOn(console, 'groupEnd').mockImplementation(() => {});
      const logger = createRendererLogger('TEST');
      logger.groupEnd();

      expect(spy).not.toHaveBeenCalled();
    });
  });
});
