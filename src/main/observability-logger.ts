/**
 * ObservabilityLogger - Logger estruturado com contexto forense e spans.
 *
 * Estende o `createLogger` existente adicionando:
 * - Saída JSON estruturada com campos padronizados
 * - Spans de operação para medição de duração (startOperation/endOperation)
 * - Contexto forense propagável (correlationId, captureId, sessionId)
 * - Integração com DebugTagManager para prefixo de debug
 * - Integração com Sanitizer para mascaramento de dados sensíveis
 *
 * O sistema de logging NUNCA causa falhas no fluxo principal.
 * Erros internos são tratados com fallback silencioso.
 *
 * @module observability-logger
 * @see Requisitos 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 11.2, 11.7
 */

import { createLogger, type Logger } from './logger';
import { isDebugEnabled, getDebugPrefix } from './debug-tag-manager';
import { sanitizeObject } from './sanitizer';

/**
 * Handle retornado por `startOperation` para calcular duração.
 * Imutável após criação - os campos são readonly.
 */
export interface SpanHandle {
  readonly operationName: string;
  readonly startTime: number;
  readonly context: LogContext;
}

/**
 * Contexto estruturado para logs de observabilidade.
 * Propagado entre operações e child loggers via `withContext`.
 */
export interface LogContext {
  correlationId?: string;
  captureId?: string;
  sessionId?: string;
  module?: string;
  [key: string]: unknown;
}

/**
 * Interface estendida do Logger com métodos de observabilidade.
 * Mantém compatibilidade retroativa com a interface `Logger` existente.
 */
export interface ObservabilityLogger extends Logger {
  /** Inicia uma operação e retorna handle para medição de duração */
  startOperation(operation: string, context?: LogContext): SpanHandle;

  /** Finaliza uma operação com resultado e duração calculada */
  endOperation(
    span: SpanHandle,
    result: 'success' | 'failure',
    details?: Record<string, unknown>,
  ): void;

  /** Cria child logger com contexto fixo adicional */
  withContext(context: LogContext): ObservabilityLogger;
}

/** Níveis de log válidos para saída estruturada */
type StructuredLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

/**
 * Entrada de log estruturada emitida pelo ObservabilityLogger.
 * Todos os campos opcionais são incluídos apenas quando relevantes.
 */
interface StructuredLogEntry {
  timestamp: string;
  level: StructuredLevel;
  module: string;
  operation?: string;
  correlationId?: string;
  captureId?: string;
  sessionId?: string;
  message: string;
  durationMs?: number;
  result?: 'success' | 'failure';
  recoverable?: boolean;
  error?: {
    name: string;
    message: string;
    stack?: string;
    code?: string;
  };
  [key: string]: unknown;
}

/**
 * Emite um log JSON estruturado de forma segura.
 * Se a serialização falhar, emite como string plana via console.error.
 *
 * @param baseLogger - Logger base para emissão
 * @param level - Nível do log
 * @param entry - Entrada estruturada a ser emitida
 */
function safeEmitJson(
  baseLogger: Logger,
  level: StructuredLevel,
  entry: StructuredLogEntry,
): void {
  try {
    const json = JSON.stringify(entry);
    switch (level) {
      case 'DEBUG':
        baseLogger.debug(json);
        break;
      case 'INFO':
        baseLogger.info(json);
        break;
      case 'WARN':
        baseLogger.warn(json);
        break;
      case 'ERROR':
        baseLogger.error(json);
        break;
    }
  } catch {
    // Fallback: se JSON.stringify falhar (referência circular, etc.),
    // emite como string plana para não perder o log
    console.error(
      `[ObservabilityLogger] Falha na serialização JSON: module=${entry.module}, level=${entry.level}, message=${entry.message}`,
    );
  }
}

/**
 * Sanitiza uma entrada de log de forma segura.
 * Se a sanitização falhar, retorna a entrada original com flag de erro.
 *
 * @param entry - Entrada a ser sanitizada
 * @returns Entrada sanitizada ou original com _sanitizationFailed
 */
function safeSanitize(
  entry: Record<string, unknown>,
): Record<string, unknown> {
  try {
    return sanitizeObject(entry);
  } catch {
    // Fallback: emite sem sanitização mas com flag de rastreabilidade
    return { ...entry, _sanitizationFailed: true };
  }
}

/**
 * Extrai informações de erro de forma segura para inclusão no log.
 *
 * @param err - Valor de erro (pode ser Error, string ou qualquer tipo)
 * @returns Objeto com campos name, message, stack e code
 */
function extractErrorInfo(
  err: unknown,
): { name: string; message: string; stack?: string; code?: string } {
  if (err instanceof Error) {
    return {
      name: err.name,
      message: err.message,
      stack: err.stack,
      code: (err as Error & { code?: string }).code,
    };
  }
  if (typeof err === 'string') {
    return { name: 'Error', message: err };
  }
  return { name: 'UnknownError', message: String(err) };
}

/**
 * Constrói a mensagem de debug com prefixo do DebugTagManager quando aplicável.
 *
 * @param message - Mensagem original
 * @returns Mensagem prefixada se debug habilitado, ou original
 */
function buildDebugMessage(message: string): string {
  try {
    if (isDebugEnabled()) {
      const prefix = getDebugPrefix();
      return `${prefix} ${message}`;
    }
  } catch {
    // Fallback silencioso - não interrompe o fluxo
  }
  return message;
}

/**
 * Constrói uma entrada de log estruturada com todos os campos obrigatórios.
 *
 * @param level - Nível do log
 * @param moduleName - Nome do módulo emissor
 * @param message - Mensagem descritiva
 * @param context - Contexto forense
 * @param extra - Campos adicionais (operation, durationMs, result, error, etc.)
 * @returns Entrada estruturada sanitizada
 */
function buildLogEntry(
  level: StructuredLevel,
  moduleName: string,
  message: string,
  context: LogContext,
  extra?: Record<string, unknown>,
): StructuredLogEntry {
  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    module: moduleName,
    message: level === 'DEBUG' ? buildDebugMessage(message) : message,
    ...(context.correlationId && { correlationId: context.correlationId }),
    ...(context.captureId && { captureId: context.captureId }),
    ...(context.sessionId && { sessionId: context.sessionId }),
    ...extra,
  };

  return safeSanitize(entry) as StructuredLogEntry;
}

/**
 * Cria um ObservabilityLogger com prefixo de módulo e contexto forense.
 *
 * Estende o `createLogger` existente mantendo compatibilidade retroativa
 * com os métodos debug, info, warn e error. Adiciona métodos de
 * observabilidade: startOperation, endOperation e withContext.
 *
 * @param moduleName - Nome do módulo para prefixo (ex: 'UPLOAD', 'PISA')
 * @param context - Contexto forense inicial (correlationId, captureId, sessionId)
 * @returns ObservabilityLogger com métodos estendidos
 */
export function createObservabilityLogger(
  moduleName: string,
  context: LogContext = {},
): ObservabilityLogger {
  const baseLogger = createLogger(moduleName);
  const currentContext: LogContext = { ...context, module: moduleName };

  const logger: ObservabilityLogger = {
    /**
     * Emite log de nível DEBUG com saída JSON estruturada.
     * Prefixado com tag do DebugTagManager quando debug habilitado.
     */
    debug(...args: unknown[]): void {
      const message = args.map(String).join(' ');
      const entry = buildLogEntry('DEBUG', moduleName, message, currentContext);
      safeEmitJson(baseLogger, 'DEBUG', entry);
    },

    /**
     * Emite log de nível INFO com saída JSON estruturada.
     */
    info(...args: unknown[]): void {
      const message = args.map(String).join(' ');
      const entry = buildLogEntry('INFO', moduleName, message, currentContext);
      safeEmitJson(baseLogger, 'INFO', entry);
    },

    /**
     * Emite log de nível WARN com saída JSON estruturada.
     */
    warn(...args: unknown[]): void {
      const message = args.map(String).join(' ');
      const entry = buildLogEntry('WARN', moduleName, message, currentContext);
      safeEmitJson(baseLogger, 'WARN', entry);
    },

    /**
     * Emite log de nível ERROR com saída JSON estruturada.
     * Se o último argumento for um Error, extrai name, message e stack.
     * Inclui campo `recoverable` quando presente nos detalhes.
     */
    error(...args: unknown[]): void {
      const lastArg = args[args.length - 1];
      const hasError = lastArg instanceof Error;
      const messageArgs = hasError ? args.slice(0, -1) : args;
      const message = messageArgs.map(String).join(' ');

      const extra: Record<string, unknown> = {};
      if (hasError) {
        extra.error = extractErrorInfo(lastArg);
      }

      const entry = buildLogEntry(
        'ERROR',
        moduleName,
        message,
        currentContext,
        extra,
      );
      safeEmitJson(baseLogger, 'ERROR', entry);
    },

    /**
     * Inicia uma operação e retorna handle para medição de duração.
     *
     * @param operation - Nome da operação (ex: 'uploadPart', 'calculateHash')
     * @param operationContext - Contexto adicional para esta operação
     * @returns SpanHandle com timestamp de início
     */
    startOperation(
      operation: string,
      operationContext?: LogContext,
    ): SpanHandle {
      const mergedContext = { ...currentContext, ...operationContext };
      const span: SpanHandle = {
        operationName: operation,
        startTime: Date.now(),
        context: mergedContext,
      };

      const entry = buildLogEntry(
        'INFO',
        moduleName,
        `Operação iniciada: ${operation}`,
        mergedContext,
        { operation },
      );
      safeEmitJson(baseLogger, 'INFO', entry);

      return span;
    },

    /**
     * Finaliza uma operação com resultado e duração calculada.
     * Emite log JSON estruturado com durationMs e resultado.
     *
     * @param span - Handle retornado por startOperation
     * @param result - Resultado da operação ('success' ou 'failure')
     * @param details - Campos adicionais (error, recoverable, etc.)
     */
    endOperation(
      span: SpanHandle,
      result: 'success' | 'failure',
      details?: Record<string, unknown>,
    ): void {
      // Calcula duração de forma segura
      let durationMs: number;
      try {
        durationMs = Date.now() - span.startTime;
        if (!Number.isFinite(durationMs) || durationMs < 0) {
          durationMs = -1;
        }
      } catch {
        durationMs = -1;
      }

      const extra: Record<string, unknown> = {
        operation: span.operationName,
        durationMs,
        result,
        ...details,
      };

      // Extrai informações de erro se presente nos detalhes.
      // Sempre converte para formato estruturado (name, message, stack)
      // pois o spread acima copia o Error bruto cujas propriedades
      // não são enumeráveis e seriam perdidas na sanitização.
      if (details?.error) {
        extra.error = extractErrorInfo(details.error);
      }

      const level: StructuredLevel = result === 'failure' ? 'ERROR' : 'INFO';
      const entry = buildLogEntry(
        level,
        moduleName,
        `Operação finalizada: ${span.operationName} (${result})`,
        span.context,
        extra,
      );
      safeEmitJson(baseLogger, level, entry);
    },

    /**
     * Cria child logger com contexto fixo adicional.
     * O novo logger herda o contexto do pai e adiciona os campos fornecidos.
     *
     * @param childContext - Contexto adicional a ser mesclado
     * @returns Novo ObservabilityLogger com contexto combinado
     */
    withContext(childContext: LogContext): ObservabilityLogger {
      return createObservabilityLogger(moduleName, {
        ...currentContext,
        ...childContext,
      });
    },
  };

  return logger;
}
