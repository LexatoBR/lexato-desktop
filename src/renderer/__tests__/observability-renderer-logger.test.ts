/**
 * Testes unitarios para o ObservabilityRendererLogger.
 *
 * Valida: Requisitos 11.2, 11.7
 * - withContext propagando contexto fixo
 * - Prefixo de debug [LEXATO_DEBUG] no renderer
 * - Compatibilidade com interface existente do RendererLogger
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createObservabilityRendererLogger,
  isRendererDebugEnabled,
  getRendererDebugPrefix,
  DEFAULT_DEBUG_PREFIX,
  type ObservabilityRendererLogger,
} from '../utils/observability-renderer-logger';

// --- Helpers ---

const originalNodeEnv = process.env.NODE_ENV;
const originalDebugLogs = process.env.LEXATO_DEBUG_LOGS;
const originalDebugPrefix = process.env.LEXATO_DEBUG_PREFIX;

function setEnv(overrides: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function restoreEnv(): void {
  process.env.NODE_ENV = originalNodeEnv;
  if (originalDebugLogs === undefined) {
    delete process.env.LEXATO_DEBUG_LOGS;
  } else {
    process.env.LEXATO_DEBUG_LOGS = originalDebugLogs;
  }
  if (originalDebugPrefix === undefined) {
    delete process.env.LEXATO_DEBUG_PREFIX;
  } else {
    process.env.LEXATO_DEBUG_PREFIX = originalDebugPrefix;
  }
}

// --- Testes ---

describe('observability-renderer-logger', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setEnv({ NODE_ENV: 'development' });
  });

  afterEach(() => {
    restoreEnv();
  });

  // --- DEFAULT_DEBUG_PREFIX ---

  describe('DEFAULT_DEBUG_PREFIX', () => {
    it('deve ser [LEXATO_DEBUG]', () => {
      expect(DEFAULT_DEBUG_PREFIX).toBe('[LEXATO_DEBUG]');
    });
  });

  // --- isRendererDebugEnabled ---

  describe('isRendererDebugEnabled', () => {
    it('deve retornar true em desenvolvimento', () => {
      setEnv({ NODE_ENV: 'development' });
      expect(isRendererDebugEnabled()).toBe(true);
    });

    it('deve retornar false em producao sem LEXATO_DEBUG_LOGS', () => {
      setEnv({ NODE_ENV: 'production', LEXATO_DEBUG_LOGS: undefined });
      expect(isRendererDebugEnabled()).toBe(false);
    });

    it('deve retornar true em producao com LEXATO_DEBUG_LOGS=true', () => {
      setEnv({ NODE_ENV: 'production', LEXATO_DEBUG_LOGS: 'true' });
      expect(isRendererDebugEnabled()).toBe(true);
    });
  });

  // --- getRendererDebugPrefix ---

  describe('getRendererDebugPrefix', () => {
    it('deve retornar valor da env var quando definida', () => {
      setEnv({ LEXATO_DEBUG_PREFIX: '[CUSTOM_PREFIX]' });
      expect(getRendererDebugPrefix()).toBe('[CUSTOM_PREFIX]');
    });

    it('deve retornar DEFAULT_DEBUG_PREFIX quando env var não definida', () => {
      setEnv({ LEXATO_DEBUG_PREFIX: undefined });
      expect(getRendererDebugPrefix()).toBe('[LEXATO_DEBUG]');
    });

    it('deve retornar DEFAULT_DEBUG_PREFIX quando env var vazia', () => {
      setEnv({ LEXATO_DEBUG_PREFIX: '' });
      expect(getRendererDebugPrefix()).toBe('[LEXATO_DEBUG]');
    });

    it('deve retornar DEFAULT_DEBUG_PREFIX quando env var so tem whitespace', () => {
      setEnv({ LEXATO_DEBUG_PREFIX: '   ' });
      expect(getRendererDebugPrefix()).toBe('[LEXATO_DEBUG]');
    });
  });

  // --- Compatibilidade com RendererLogger ---

  describe('compatibilidade com RendererLogger', () => {
    let logger: ObservabilityRendererLogger;

    beforeEach(() => {
      logger = createObservabilityRendererLogger('TEST_MODULE');
    });

    it('deve ter metodo debug', () => {
      expect(typeof logger.debug).toBe('function');
    });

    it('deve ter metodo info', () => {
      expect(typeof logger.info).toBe('function');
    });

    it('deve ter metodo warn', () => {
      expect(typeof logger.warn).toBe('function');
    });

    it('deve ter metodo error', () => {
      expect(typeof logger.error).toBe('function');
    });

    it('deve ter metodo group', () => {
      expect(typeof logger.group).toBe('function');
    });

    it('deve ter metodo groupEnd', () => {
      expect(typeof logger.groupEnd).toBe('function');
    });

    it('deve ter metodo withContext', () => {
      expect(typeof logger.withContext).toBe('function');
    });

    it('deve emitir debug em desenvolvimento via console.log', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      logger.debug('mensagem teste');
      expect(spy).toHaveBeenCalled();
    });

    it('deve emitir warn sempre via console.warn', () => {
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      logger.warn('aviso teste');
      expect(spy).toHaveBeenCalled();
    });

    it('deve emitir error sempre via console.error', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      logger.error('erro teste');
      expect(spy).toHaveBeenCalled();
    });

    it('deve suprimir debug em producao', () => {
      setEnv({ NODE_ENV: 'production' });
      const prodLogger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      prodLogger.debug('nao deve aparecer');
      expect(spy).not.toHaveBeenCalled();
    });

    it('deve suprimir info em producao', () => {
      setEnv({ NODE_ENV: 'production' });
      const prodLogger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      prodLogger.info('nao deve aparecer');
      expect(spy).not.toHaveBeenCalled();
    });

    it('deve emitir warn em producao', () => {
      setEnv({ NODE_ENV: 'production' });
      const prodLogger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      prodLogger.warn('aviso em producao');
      expect(spy).toHaveBeenCalled();
    });

    it('deve emitir error em producao', () => {
      setEnv({ NODE_ENV: 'production' });
      const prodLogger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      prodLogger.error('erro em producao');
      expect(spy).toHaveBeenCalled();
    });
  });

  // --- Prefixo de debug ---

  describe('prefixo de debug', () => {
    it('deve prefixar mensagens debug com [LEXATO_DEBUG] em desenvolvimento', () => {
      setEnv({ NODE_ENV: 'development', LEXATO_DEBUG_PREFIX: undefined });
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

      logger.debug('mensagem de teste');

      expect(spy).toHaveBeenCalledTimes(1);
      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      expect(fullOutput).toContain('[LEXATO_DEBUG]');
      expect(fullOutput).toContain('mensagem de teste');
    });

    it('deve usar prefixo customizado da env var', () => {
      setEnv({ NODE_ENV: 'development', LEXATO_DEBUG_PREFIX: '[CUSTOM]' });
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

      logger.debug('mensagem custom');

      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      expect(fullOutput).toContain('[CUSTOM]');
      expect(fullOutput).toContain('mensagem custom');
    });

    it('nao deve prefixar mensagens info com [LEXATO_DEBUG]', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

      logger.info('mensagem info');

      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      expect(fullOutput).not.toContain('[LEXATO_DEBUG]');
    });

    it('nao deve prefixar mensagens warn com [LEXATO_DEBUG]', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      logger.warn('mensagem warn');

      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      expect(fullOutput).not.toContain('[LEXATO_DEBUG]');
    });

    it('nao deve prefixar mensagens error com [LEXATO_DEBUG]', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      logger.error('mensagem error');

      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      expect(fullOutput).not.toContain('[LEXATO_DEBUG]');
    });
  });

  // --- withContext ---

  describe('withContext', () => {
    it('deve propagar contexto fixo nas mensagens de debug', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const child = logger.withContext({ correlationId: 'abc-123', captureId: 'cap-456' });
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

      child.debug('operacao iniciada');

      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      expect(fullOutput).toContain('abc-123');
      expect(fullOutput).toContain('cap-456');
    });

    it('deve propagar contexto fixo nas mensagens de warn', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const child = logger.withContext({ correlationId: 'abc-123' });
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      child.warn('aviso com contexto');

      const args = spy.mock.calls[0];
      const fullOutput = args.map(String).join(' ');
      expect(fullOutput).toContain('abc-123');
    });

    it('deve propagar contexto fixo nas mensagens de error', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const child = logger.withContext({ sessionId: 'sess-789' });
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      child.error('erro com contexto');

      const args = spy.mock.calls[0];
      const fullOutput = args.map(String).join(' ');
      expect(fullOutput).toContain('sess-789');
    });

    it('deve mesclar contexto do pai com contexto do filho', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE', {
        correlationId: 'parent-id',
      });
      const child = logger.withContext({ captureId: 'child-cap' });
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

      child.debug('mensagem mesclada');

      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      expect(fullOutput).toContain('parent-id');
      expect(fullOutput).toContain('child-cap');
    });

    it('deve permitir sobrescrever campos do contexto pai', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE', {
        correlationId: 'old-id',
      });
      const child = logger.withContext({ correlationId: 'new-id' });
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

      child.debug('contexto atualizado');

      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      expect(fullOutput).toContain('new-id');
      expect(fullOutput).not.toContain('old-id');
    });

    it('logger sem contexto não deve incluir JSON de contexto vazio', () => {
      const logger = createObservabilityRendererLogger('TEST_MODULE');
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

      logger.debug('sem contexto');

      const args = spy.mock.calls[0];
      const fullOutput = args.join(' ');
      // Nao deve ter {} no output
      expect(fullOutput).not.toContain('{}');
    });
  });
});
