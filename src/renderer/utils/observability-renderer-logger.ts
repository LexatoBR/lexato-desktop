/**
 * ObservabilityRendererLogger - Logger de observabilidade para o renderer process.
 *
 * Estende o `createRendererLogger` existente adicionando:
 * - Contexto propagável via `withContext` (correlationId, captureId, etc.)
 * - Prefixo de debug `[LEXATO_DEBUG]` consistente com o main process
 * - Compatibilidade retroativa com a interface `RendererLogger`
 *
 * O renderer não tem acesso ao DebugTagManager do main process (Node.js/Electron),
 * então replica a lógica de prefixo localmente usando a mesma constante padrão.
 *
 * @module observability-renderer-logger
 * @see Requisitos 10.1, 10.2, 10.3, 11.2, 11.7
 */

import {
  createRendererLogger,
  isProductionEnv,
  sanitizeArg,
  type RendererLogger,
} from './renderer-logger';

/**
 * Prefixo padrão para logs de debug no renderer.
 * Replicado do DebugTagManager para consistência entre processos.
 */
export const DEFAULT_DEBUG_PREFIX = '[LEXATO_DEBUG]';

/**
 * Interface estendida do RendererLogger com suporte a contexto.
 * Mantém compatibilidade retroativa com todos os métodos do RendererLogger.
 */
export interface ObservabilityRendererLogger extends RendererLogger {
  /** Cria child logger com contexto fixo adicional */
  withContext(context: Record<string, unknown>): ObservabilityRendererLogger;
}

/**
 * Verifica se logs de debug estão habilitados no renderer.
 *
 * Em produção (`NODE_ENV=production`), retorna `false` a menos que
 * `LEXATO_DEBUG_LOGS` esteja definido como `'true'`.
 * Em desenvolvimento, retorna `true` por padrão.
 *
 * @returns `true` se logs de debug devem ser emitidos
 */
export function isRendererDebugEnabled(): boolean {
  try {
    if (isProductionEnv()) {
      return process.env.LEXATO_DEBUG_LOGS === 'true';
    }
  } catch {
    // Fora do contexto esperado, considera desenvolvimento
  }
  return true;
}

/**
 * Retorna o prefixo de debug para o renderer.
 *
 * Usa `LEXATO_DEBUG_PREFIX` da env var se disponível,
 * caso contrário aplica fallback para `DEFAULT_DEBUG_PREFIX`.
 *
 * @returns Prefixo de debug ativo (nunca vazio)
 */
export function getRendererDebugPrefix(): string {
  try {
    const envPrefix = process.env.LEXATO_DEBUG_PREFIX;
    if (typeof envPrefix === 'string' && envPrefix.trim().length > 0) {
      return envPrefix.trim();
    }
  } catch {
    // Fallback silencioso
  }
  return DEFAULT_DEBUG_PREFIX;
}

/**
 * Prefixa uma mensagem de debug com a tag do DebugTagManager quando aplicável.
 *
 * @param message - Mensagem original
 * @returns Mensagem prefixada se debug habilitado, ou original
 */
function buildRendererDebugMessage(message: string): string {
  if (isRendererDebugEnabled()) {
    return `${getRendererDebugPrefix()} ${message}`;
  }
  return message;
}

/**
 * Cria logger de observabilidade para o renderer process.
 *
 * Estende o `createRendererLogger` mantendo compatibilidade retroativa
 * com os métodos debug, info, warn, error, group e groupEnd.
 * Adiciona `withContext` para propagação de contexto forense.
 *
 * Mensagens de debug são prefixadas com `[LEXATO_DEBUG]` quando
 * debug está habilitado, garantindo consistência com o main process.
 *
 * @param moduleName - Nome do módulo para prefixo (ex: 'CAPTURE_STORE')
 * @param context - Contexto inicial (correlationId, captureId, etc.)
 * @returns ObservabilityRendererLogger com métodos estendidos
 */
export function createObservabilityRendererLogger(
  moduleName: string,
  context: Record<string, unknown> = {},
): ObservabilityRendererLogger {
  const baseLogger = createRendererLogger(moduleName);
  const currentContext = { ...context };
  const production = isProductionEnv();

  /**
   * Formata o sufixo de contexto para inclusão nos logs.
   * Retorna string vazia se não houver contexto relevante.
   */
  function formatContextSuffix(): string {
    const keys = Object.keys(currentContext);
    if (keys.length === 0) return '';
    try {
      return ` ${JSON.stringify(sanitizeArg(currentContext))}`;
    } catch {
      return '';
    }
  }

  const logger: ObservabilityRendererLogger = {
    debug(...args: unknown[]): void {
      if (production) return;
      const message = args.map(String).join(' ');
      const prefixed = buildRendererDebugMessage(message);
      const ctxSuffix = formatContextSuffix();
      baseLogger.debug(`${prefixed}${ctxSuffix}`);
    },

    info(...args: unknown[]): void {
      if (production) return;
      const ctxSuffix = formatContextSuffix();
      baseLogger.info(...args.map(sanitizeArg), ctxSuffix || undefined);
    },

    warn(...args: unknown[]): void {
      const ctxSuffix = formatContextSuffix();
      baseLogger.warn(...args.map(sanitizeArg), ctxSuffix || undefined);
    },

    error(...args: unknown[]): void {
      const ctxSuffix = formatContextSuffix();
      baseLogger.error(...args.map(sanitizeArg), ctxSuffix || undefined);
    },

    group(label: string): void {
      baseLogger.group(label);
    },

    groupEnd(): void {
      baseLogger.groupEnd();
    },

    /**
     * Cria child logger com contexto fixo adicional.
     * O novo logger herda o contexto do pai e adiciona os campos fornecidos.
     *
     * @param childContext - Contexto adicional a ser mesclado
     * @returns Novo ObservabilityRendererLogger com contexto combinado
     */
    withContext(childContext: Record<string, unknown>): ObservabilityRendererLogger {
      return createObservabilityRendererLogger(moduleName, {
        ...currentContext,
        ...childContext,
      });
    },
  };

  return logger;
}
