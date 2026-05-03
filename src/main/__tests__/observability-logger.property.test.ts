/**
 * Testes de propriedade para o ObservabilityLogger.
 *
 * Cobre as propriedades 1, 2, 3 e 5 do design de observabilidade.
 * Cada propriedade valida um invariante universal do sistema de logging
 * usando geracao aleatoria de entradas via fast-check.
 *
 * @module observability-logger.property.test
 * @see design.md - ObservabilityLogger interface
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { createObservabilityLogger } from '../observability-logger';
import { _resetFallbackWarn } from '../debug-tag-manager';

// -- Geradores auxiliares --

/** Niveis de log validos para o ObservabilityLogger */
const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

/** Gera um nome de modulo alfanumerico não vazio */
const moduleNameArb = fc
  .string({ minLength: 1, maxLength: 30 })
  .filter((s) => s.trim().length > 0)
  .map((s) => s.trim());

/** Gera uma mensagem de log não vazia */
const messageArb = fc
  .string({ minLength: 1, maxLength: 100 })
  .filter((s) => s.trim().length > 0)
  .map((s) => s.trim());

/** Gera um nivel de log aleatorio */
const levelArb = fc.constantFrom(...LOG_LEVELS);

/** Gera um nome de operacao não vazio */
const operationNameArb = fc
  .string({ minLength: 1, maxLength: 40 })
  .filter((s) => s.trim().length > 0)
  .map((s) => s.trim());

/** Gera um resultado de operacao */
const resultArb = fc.constantFrom('success' as const, 'failure' as const);

/** Gera um contexto de log com campos opcionais */
const logContextArb = fc.record({
  correlationId: fc.option(fc.uuid(), { nil: undefined }),
  captureId: fc.option(fc.string({ minLength: 3, maxLength: 20 }), { nil: undefined }),
  sessionId: fc.option(fc.string({ minLength: 3, maxLength: 20 }), { nil: undefined }),
});

// -- Helper para capturar saida JSON --

/**
 * Captura a string JSON emitida pelo logger ao chamar um metodo de log.
 * O ObservabilityLogger emite JSON via o baseLogger (console.log/warn/error).
 * Retorna o objeto parseado ou null se não capturou.
 */
function captureJsonOutput(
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

// -- Testes de Propriedade --

describe('ObservabilityLogger - Testes de Propriedade', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    _resetFallbackWarn();
    // Garante que debug esta habilitado para os testes
    process.env.LEXATO_DEBUG_LOGS = 'true';
    delete process.env.LEXATO_DEBUG_PREFIX;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  /**
   * Propriedade 1: Estrutura de log JSON contem todos os campos obrigatorios
   *
   * Para qualquer combinacao de modulo, nivel de log e mensagem, o JSON
   * emitido pelo ObservabilityLogger DEVE conter os campos: timestamp
   * (ISO 8601 valido), level (DEBUG|INFO|WARN|ERROR), module (string nao
   * vazia) e message (string não vazia).
   *
   * Feature: capture-observability-logging, Property 1: Estrutura de log JSON contem todos os campos obrigatorios
   *
   * **Valida: Requisitos 1.1**
   */
  it('JSON emitido deve conter timestamp ISO 8601, level, module e message não vazios', () => {
    fc.assert(
      fc.property(
        moduleNameArb,
        levelArb,
        messageArb,
        (moduleName, level, message) => {
          const logger = createObservabilityLogger(moduleName);

          const parsed = captureJsonOutput(() => {
            (logger as Record<string, (...args: unknown[]) => void>)[level](message);
          });

          // O log deve ter sido capturado
          expect(parsed).not.toBeNull();
          if (!parsed) return;

          // timestamp deve ser ISO 8601 valido
          expect(typeof parsed.timestamp).toBe('string');
          const date = new Date(parsed.timestamp as string);
          expect(date.toISOString()).toBe(parsed.timestamp);

          // level deve ser o nivel correto em maiusculas
          expect(parsed.level).toBe(level.toUpperCase());

          // module deve ser string não vazia
          expect(typeof parsed.module).toBe('string');
          expect((parsed.module as string).length).toBeGreaterThan(0);

          // message deve ser string não vazia
          expect(typeof parsed.message).toBe('string');
          expect((parsed.message as string).length).toBeGreaterThan(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 2: Round-trip de span preserva duracao e contexto
   *
   * Para qualquer operacao com nome e contexto arbitrarios, chamar
   * `startOperation` seguido de `endOperation` DEVE produzir um log de
   * conclusao com `durationMs >= 0`, o mesmo `operationName` do span,
   * e o `result` especificado ('success' ou 'failure').
   *
   * Feature: capture-observability-logging, Property 2: Round-trip de span preserva duracao e contexto
   *
   * **Valida: Requisitos 1.2, 1.3**
   */
  it('startOperation/endOperation deve preservar durationMs >= 0, operationName e result', () => {
    fc.assert(
      fc.property(
        moduleNameArb,
        operationNameArb,
        resultArb,
        logContextArb,
        (moduleName, opName, result, context) => {
          const logger = createObservabilityLogger(moduleName, context);

          // Inicia a operacao (captura e descarta o log de inicio)
          let span: ReturnType<typeof logger.startOperation>;
          captureJsonOutput(() => {
            span = logger.startOperation(opName, context);
          });

          // Finaliza a operacao e captura o log de conclusao
          const endLog = captureJsonOutput(() => {
            logger.endOperation(span!, result);
          });

          expect(endLog).not.toBeNull();
          if (!endLog) return;

          // durationMs deve ser >= 0
          expect(typeof endLog.durationMs).toBe('number');
          expect(endLog.durationMs as number).toBeGreaterThanOrEqual(0);

          // operation deve ser o mesmo nome passado
          expect(endLog.operation).toBe(opName);

          // result deve ser o valor especificado
          expect(endLog.result).toBe(result);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 3: Logs de erro contem estrutura completa incluindo campo recoverable
   *
   * Para qualquer erro com nome, mensagem e stack trace arbitrarios, o log
   * de nivel ERROR emitido DEVE conter os campos `error.name`, `error.message`,
   * `error.stack` (quando disponivel), e o campo `recoverable` (boolean) no
   * nivel raiz do log.
   *
   * Feature: capture-observability-logging, Property 3: Logs de erro contem estrutura completa incluindo campo recoverable
   *
   * **Valida: Requisitos 1.4, 9.5**
   */
  it('log ERROR com erro deve conter error.name, error.message, error.stack e recoverable boolean', () => {
    fc.assert(
      fc.property(
        moduleNameArb,
        operationNameArb,
        fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim().length > 0),
        fc.string({ minLength: 1, maxLength: 80 }).filter((s) => s.trim().length > 0),
        fc.boolean(),
        (moduleName, opName, errorName, errorMessage, recoverable) => {
          const logger = createObservabilityLogger(moduleName);

          // Cria um erro com propriedades customizadas
          const err = new Error(errorMessage);
          err.name = errorName;

          // Inicia e finaliza operacao com falha, passando erro e recoverable
          let span: ReturnType<typeof logger.startOperation>;
          captureJsonOutput(() => {
            span = logger.startOperation(opName);
          });

          const endLog = captureJsonOutput(() => {
            logger.endOperation(span!, 'failure', {
              error: err,
              recoverable,
            });
          });

          expect(endLog).not.toBeNull();
          if (!endLog) return;

          // Deve conter campo error com name e message
          const errorObj = endLog.error as Record<string, unknown> | undefined;
          expect(errorObj).toBeDefined();
          if (!errorObj) return;

          expect(typeof errorObj.name).toBe('string');
          expect((errorObj.name as string).length).toBeGreaterThan(0);
          expect(typeof errorObj.message).toBe('string');
          expect((errorObj.message as string).length).toBeGreaterThan(0);

          // stack deve estar presente (Error sempre gera stack em V8)
          expect(typeof errorObj.stack).toBe('string');

          // recoverable deve ser boolean no nivel raiz
          expect(typeof endLog.recoverable).toBe('boolean');
          expect(endLog.recoverable).toBe(recoverable);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 5: Mensagens de debug sao prefixadas com tag do DebugTagManager
   *
   * Para qualquer mensagem de log de nivel DEBUG emitida quando debug esta
   * habilitado, a saida DEVE conter o prefixo definido pelo DebugTagManager
   * (padrao: `[LEXATO_DEBUG]`) antes da mensagem original.
   *
   * Feature: capture-observability-logging, Property 5: Mensagens de debug sao prefixadas com tag do DebugTagManager
   *
   * **Valida: Requisitos 11.2**
   */
  it('mensagens DEBUG devem conter prefixo [LEXATO_DEBUG] antes da mensagem', () => {
    fc.assert(
      fc.property(
        moduleNameArb,
        messageArb,
        (moduleName, message) => {
          // Garante debug habilitado e prefixo padrao
          process.env.LEXATO_DEBUG_LOGS = 'true';
          delete process.env.LEXATO_DEBUG_PREFIX;
          _resetFallbackWarn();

          const logger = createObservabilityLogger(moduleName);

          const parsed = captureJsonOutput(() => {
            logger.debug(message);
          });

          expect(parsed).not.toBeNull();
          if (!parsed) return;

          const emittedMessage = parsed.message as string;

          // A mensagem deve conter o prefixo [LEXATO_DEBUG]
          expect(emittedMessage).toContain('[LEXATO_DEBUG]');

          // A mensagem original deve estar presente apos o prefixo
          expect(emittedMessage).toContain(message);

          // O prefixo deve vir antes da mensagem original
          const prefixIndex = emittedMessage.indexOf('[LEXATO_DEBUG]');
          const messageIndex = emittedMessage.lastIndexOf(message);
          expect(prefixIndex).toBeLessThan(messageIndex);
        },
      ),
      { numRuns: 100 },
    );
  });
});
