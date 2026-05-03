/**
 * Testes unitarios para ObservabilityLogger.
 *
 * Cobre os requisitos:
 * - 1.1: Formato JSON estruturado com campos obrigatorios
 * - 1.2: Span de operacao com inicio e duracao
 * - 1.3: Log de conclusao com durationMs e resultado
 * - 1.4: Log de erro com nome, mensagem e stack trace
 * - 1.5: Compatibilidade retroativa com interface Logger
 *
 * Os testes de propriedade (PBT) estao em observability-logger.property.test.ts.
 * Aqui cobrimos exemplos especificos e edge cases com testes unitarios.
 *
 * @module observability-logger.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createObservabilityLogger } from '../observability-logger';
import type { ObservabilityLogger } from '../observability-logger';
import { _resetFallbackWarn } from '../debug-tag-manager';

/**
 * Helper para capturar a string JSON emitida pelo logger.
 * O ObservabilityLogger emite JSON via console.log/warn/error (base logger).
 */
function captureJsonFromConsole(
  fn: () => void,
): Record<string, unknown> | null {
  let captured: string | null = null;

  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    const jsonArg = args.find((a) => typeof a === 'string' && a.startsWith('{'));
    if (jsonArg) captured = jsonArg as string;
  });
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const jsonArg = args.find((a) => typeof a === 'string' && a.startsWith('{'));
    if (jsonArg) captured = jsonArg as string;
  });
  const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    const jsonArg = args.find((a) => typeof a === 'string' && a.startsWith('{'));
    if (jsonArg) captured = jsonArg as string;
  });

  try {
    fn();
  } finally {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  }

  if (!captured) return null;
  try {
    return JSON.parse(captured) as Record<string, unknown>;
  } catch {
    return null;
  }
}

describe('ObservabilityLogger', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    _resetFallbackWarn();
    process.env.LEXATO_DEBUG_LOGS = 'true';
    delete process.env.LEXATO_DEBUG_PREFIX;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  // -- Compatibilidade retroativa com interface Logger (Requisito 1.5) --

  describe('compatibilidade retroativa com Logger', () => {
    it('deve expor metodos debug, info, warn e error', () => {
      const logger = createObservabilityLogger('TEST');

      expect(typeof logger.debug).toBe('function');
      expect(typeof logger.info).toBe('function');
      expect(typeof logger.warn).toBe('function');
      expect(typeof logger.error).toBe('function');
    });

    it('deve expor metodos de observabilidade adicionais', () => {
      const logger = createObservabilityLogger('TEST');

      expect(typeof logger.startOperation).toBe('function');
      expect(typeof logger.endOperation).toBe('function');
      expect(typeof logger.withContext).toBe('function');
    });

    it('nao deve lancar erro ao chamar cada metodo de log', () => {
      const logger = createObservabilityLogger('TEST');

      // Suprime saida no console durante o teste
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(() => logger.debug('mensagem debug')).not.toThrow();
      expect(() => logger.info('mensagem info')).not.toThrow();
      expect(() => logger.warn('mensagem warn')).not.toThrow();
      expect(() => logger.error('mensagem error')).not.toThrow();
    });
  });

  // -- Formato JSON de saida para cada nivel (Requisito 1.1) --

  describe('formato JSON de saida', () => {
    it('deve emitir JSON com campos obrigatorios para nivel INFO', () => {
      const logger = createObservabilityLogger('UPLOAD');

      const parsed = captureJsonFromConsole(() => {
        logger.info('Upload iniciado');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.timestamp).toBeDefined();
      expect(parsed!.level).toBe('INFO');
      expect(parsed!.module).toBe('UPLOAD');
      expect(parsed!.message).toBe('Upload iniciado');
    });

    it('deve emitir JSON com campos obrigatorios para nivel WARN', () => {
      const logger = createObservabilityLogger('NETWORK');

      const parsed = captureJsonFromConsole(() => {
        logger.warn('Conexao lenta detectada');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.level).toBe('WARN');
      expect(parsed!.module).toBe('NETWORK');
      expect(parsed!.message).toBe('Conexao lenta detectada');
    });

    it('deve emitir JSON com campos obrigatorios para nivel ERROR', () => {
      const logger = createObservabilityLogger('HASH');

      const parsed = captureJsonFromConsole(() => {
        logger.error('Falha no calculo de hash');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.level).toBe('ERROR');
      expect(parsed!.module).toBe('HASH');
      expect(parsed!.message).toBe('Falha no calculo de hash');
    });

    it('deve emitir JSON com campos obrigatorios para nivel DEBUG', () => {
      const logger = createObservabilityLogger('VIDEO');

      const parsed = captureJsonFromConsole(() => {
        logger.debug('Chunk gravado');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.level).toBe('DEBUG');
      expect(parsed!.module).toBe('VIDEO');
      // DEBUG deve conter o prefixo [LEXATO_DEBUG]
      expect((parsed!.message as string)).toContain('Chunk gravado');
    });

    it('deve emitir timestamp ISO 8601 valido', () => {
      const logger = createObservabilityLogger('TEST');

      const parsed = captureJsonFromConsole(() => {
        logger.info('Teste de timestamp');
      });

      expect(parsed).not.toBeNull();
      const date = new Date(parsed!.timestamp as string);
      expect(date.toISOString()).toBe(parsed!.timestamp);
    });

    it('deve concatenar multiplos argumentos em uma unica mensagem', () => {
      const logger = createObservabilityLogger('TEST');

      const parsed = captureJsonFromConsole(() => {
        logger.info('Parte', 3, 'de', 10, 'enviada');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.message).toBe('Parte 3 de 10 enviada');
    });
  });

  // -- withContext propagando correlationId e captureId (Requisitos 1.2, 1.5) --

  describe('withContext', () => {
    it('deve propagar correlationId no JSON emitido', () => {
      const logger = createObservabilityLogger('UPLOAD');
      const childLogger = logger.withContext({
        correlationId: '550e8400-e29b-41d4-a716-446655440000',
      });

      const parsed = captureJsonFromConsole(() => {
        childLogger.info('Upload em progresso');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.correlationId).toBe('550e8400-e29b-41d4-a716-446655440000');
    });

    it('deve propagar captureId no JSON emitido', () => {
      const logger = createObservabilityLogger('MERKLE');
      const childLogger = logger.withContext({
        captureId: 'cap-abc123',
      });

      const parsed = captureJsonFromConsole(() => {
        childLogger.info('Merkle tree construida');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.captureId).toBe('cap-abc123');
    });

    it('deve propagar correlationId e captureId juntos', () => {
      const logger = createObservabilityLogger('PISA');
      const childLogger = logger.withContext({
        correlationId: 'corr-123',
        captureId: 'cap-456',
        sessionId: 'sess-789',
      });

      const parsed = captureJsonFromConsole(() => {
        childLogger.info('PISA concluido');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.correlationId).toBe('corr-123');
      expect(parsed!.captureId).toBe('cap-456');
      expect(parsed!.sessionId).toBe('sess-789');
    });

    it('deve manter o mesmo moduleName no child logger', () => {
      const logger = createObservabilityLogger('SESSION_SYNC');
      const childLogger = logger.withContext({ correlationId: 'abc' });

      const parsed = captureJsonFromConsole(() => {
        childLogger.warn('Cookie expirado');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.module).toBe('SESSION_SYNC');
    });

    it('child logger deve ter metodos de observabilidade', () => {
      const logger = createObservabilityLogger('TEST');
      const child = logger.withContext({ correlationId: 'x' });

      expect(typeof child.startOperation).toBe('function');
      expect(typeof child.endOperation).toBe('function');
      expect(typeof child.withContext).toBe('function');
    });
  });

  // -- Supressao de debug em producao --

  describe('supressao de debug em producao', () => {
    it('deve emitir debug quando LEXATO_DEBUG_LOGS=true', () => {
      process.env.LEXATO_DEBUG_LOGS = 'true';
      const logger = createObservabilityLogger('TEST');

      const parsed = captureJsonFromConsole(() => {
        logger.debug('Mensagem de debug');
      });

      // Em ambiente de teste (nao packaged), debug e emitido
      expect(parsed).not.toBeNull();
      expect(parsed!.level).toBe('DEBUG');
    });

    // NOTA: Teste de supressao em producao (app.isPackaged = true) não e
    // possivel neste ambiente porque o vitest.config.ts mapeia 'electron'
    // para um mock via alias com app.isPackaged = false.
    // O comportamento e coberto pelos testes de propriedade.
  });

  // -- startOperation e endOperation (Requisitos 1.2, 1.3) --

  describe('startOperation / endOperation', () => {
    it('deve retornar SpanHandle com operationName e startTime', () => {
      const logger = createObservabilityLogger('UPLOAD');

      let span: ReturnType<ObservabilityLogger['startOperation']>;
      captureJsonFromConsole(() => {
        span = logger.startOperation('uploadPart');
      });

      expect(span!.operationName).toBe('uploadPart');
      expect(typeof span!.startTime).toBe('number');
      expect(span!.startTime).toBeGreaterThan(0);
    });

    it('endOperation deve emitir log com durationMs, operation e result', () => {
      const logger = createObservabilityLogger('HASH');

      let span: ReturnType<ObservabilityLogger['startOperation']>;
      captureJsonFromConsole(() => {
        span = logger.startOperation('calculateHash');
      });

      const parsed = captureJsonFromConsole(() => {
        logger.endOperation(span!, 'success');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.operation).toBe('calculateHash');
      expect(parsed!.result).toBe('success');
      expect(typeof parsed!.durationMs).toBe('number');
      expect(parsed!.durationMs as number).toBeGreaterThanOrEqual(0);
    });

    it('endOperation com failure deve emitir log de nivel ERROR', () => {
      const logger = createObservabilityLogger('PISA');

      let span: ReturnType<ObservabilityLogger['startOperation']>;
      captureJsonFromConsole(() => {
        span = logger.startOperation('pisaCheck');
      });

      const parsed = captureJsonFromConsole(() => {
        logger.endOperation(span!, 'failure');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.level).toBe('ERROR');
      expect(parsed!.result).toBe('failure');
    });

    it('endOperation com success deve emitir log de nivel INFO', () => {
      const logger = createObservabilityLogger('MERKLE');

      let span: ReturnType<ObservabilityLogger['startOperation']>;
      captureJsonFromConsole(() => {
        span = logger.startOperation('buildTree');
      });

      const parsed = captureJsonFromConsole(() => {
        logger.endOperation(span!, 'success');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.level).toBe('INFO');
    });
  });

  // -- Log de erro com estrutura completa (Requisito 1.4) --

  describe('log de erro com Error object', () => {
    it('deve extrair name, message e stack do Error passado como ultimo argumento', () => {
      const logger = createObservabilityLogger('IPC');
      const err = new Error('Falha na comunicacao IPC');
      err.name = 'IPCError';

      const parsed = captureJsonFromConsole(() => {
        logger.error('Erro no canal', err);
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.level).toBe('ERROR');

      const errorObj = parsed!.error as Record<string, unknown>;
      expect(errorObj).toBeDefined();
      expect(errorObj.name).toBe('IPCError');
      expect(errorObj.message).toBe('Falha na comunicacao IPC');
      expect(typeof errorObj.stack).toBe('string');
    });

    it('deve emitir log ERROR sem campo error quando não ha Error object', () => {
      const logger = createObservabilityLogger('TEST');

      const parsed = captureJsonFromConsole(() => {
        logger.error('Erro generico sem objeto Error');
      });

      expect(parsed).not.toBeNull();
      expect(parsed!.level).toBe('ERROR');
      expect(parsed!.error).toBeUndefined();
    });
  });
});
