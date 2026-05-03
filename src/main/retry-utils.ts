/**
 * Utilitário de retry com backoff exponencial e jitter.
 *
 * Fornece a função genérica `withRetry<T>` que re-executa uma operação
 * assíncrona em caso de falha, com delay crescente entre tentativas.
 *
 * O delay é calculado como: `min(baseDelayMs * 2^attempt, maxDelayMs)` + jitter aleatório.
 * O jitter evita thundering herd quando múltiplos clientes fazem retry simultâneo.
 *
 * @module retry-utils
 * @see Requisito 1.4
 */

/**
 * Opções de configuração para retry com backoff exponencial.
 */
export interface RetryOptions {
  /** Número máximo de tentativas (não conta a execução inicial) */
  maxRetries: number;
  /** Delay base em milissegundos para a primeira tentativa */
  baseDelayMs: number;
  /** Delay máximo em milissegundos (teto do backoff) */
  maxDelayMs: number;
}

/**
 * Calcula o delay com backoff exponencial e jitter.
 *
 * Fórmula: `min(baseDelayMs * 2^attempt, maxDelayMs)` + jitter aleatório (0–25% do delay base).
 * O jitter é adicionado para evitar sincronização de retries entre clientes.
 *
 * @param attempt - Número da tentativa (0-indexed)
 * @param options - Opções de retry com baseDelayMs e maxDelayMs
 * @returns Delay em milissegundos para aguardar antes da próxima tentativa
 */
export function calculateDelay(attempt: number, options: Pick<RetryOptions, 'baseDelayMs' | 'maxDelayMs'>): number {
  const exponentialDelay = options.baseDelayMs * Math.pow(2, attempt);
  const cappedDelay = Math.min(exponentialDelay, options.maxDelayMs);
  // Jitter: 0–25% do delay calculado para evitar thundering herd
  const jitter = Math.random() * cappedDelay * 0.25;
  return cappedDelay + jitter;
}

/**
 * Executa uma função assíncrona com retry e backoff exponencial.
 *
 * A função `fn` é executada imediatamente. Se falhar, é re-executada até
 * `maxRetries` vezes com delay crescente entre tentativas. O callback
 * opcional `onRetry` é chamado antes de cada re-tentativa.
 *
 * @typeParam T - Tipo do valor retornado pela função
 * @param fn - Função assíncrona a ser executada
 * @param options - Configuração de retry (maxRetries, baseDelayMs, maxDelayMs)
 * @param onRetry - Callback opcional chamado antes de cada re-tentativa
 * @returns Resultado da função quando bem-sucedida
 * @throws Último erro se todas as tentativas falharem
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions,
  onRetry?: (attempt: number, error: Error) => void,
): Promise<T> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= options.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      // Se esgotou as tentativas, lança o último erro
      if (attempt >= options.maxRetries) {
        break;
      }

      // Notifica callback de retry antes de aguardar
      if (onRetry) {
        onRetry(attempt + 1, lastError);
      }

      // Aguarda delay com backoff exponencial + jitter
      const delay = calculateDelay(attempt, options);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError!;
}
