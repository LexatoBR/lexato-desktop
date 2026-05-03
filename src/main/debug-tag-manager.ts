/**
 * DebugTagManager - Gerenciador centralizado de prefixo de debug.
 *
 * Define e controla o prefixo identificador único aplicado a todos os logs
 * de debug/desenvolvimento, permitindo localização e remoção facilitada
 * antes da publicação em produção.
 *
 * @module debug-tag-manager
 * @see Requisitos 11.1, 11.2, 11.3, 11.4, 11.6
 */

/**
 * Prefixo padrão para logs de debug/desenvolvimento.
 * Utilizado como fallback quando a variável de ambiente não está definida.
 */
export const DEFAULT_DEBUG_PREFIX = '[LEXATO_DEBUG]';

/**
 * Prefixo configurável via variável de ambiente `LEXATO_DEBUG_PREFIX`.
 * Se a variável não estiver definida ou estiver vazia, utiliza `DEFAULT_DEBUG_PREFIX`.
 */
export const LEXATO_DEBUG_PREFIX: string = resolveDebugPrefix();

/** Flag interna para emitir warn de fallback apenas uma vez */
let _fallbackWarnEmitted = false;

/**
 * Resolve o prefixo de debug a partir da variável de ambiente.
 * Retorna o valor da env var se definido e não vazio, caso contrário o padrão.
 */
function resolveDebugPrefix(): string {
  const envPrefix = process.env.LEXATO_DEBUG_PREFIX;
  if (typeof envPrefix === 'string' && envPrefix.trim().length > 0) {
    return envPrefix.trim();
  }
  return DEFAULT_DEBUG_PREFIX;
}

/**
 * Verifica se logs de debug estão habilitados no ambiente atual.
 *
 * Em produção (`app.isPackaged`), retorna `false` a menos que
 * a variável de ambiente `LEXATO_DEBUG_LOGS` esteja definida como `'true'`.
 * Em desenvolvimento, retorna `true` por padrão.
 *
 * @returns `true` se logs de debug devem ser emitidos, `false` caso contrário
 */
export function isDebugEnabled(): boolean {
  const forceEnabled = process.env.LEXATO_DEBUG_LOGS === 'true';

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron');
    if (app?.isPackaged) {
      return forceEnabled;
    }
  } catch {
    // Fora do Electron (ex: testes), considera desenvolvimento
  }

  return true;
}

/**
 * Retorna o prefixo de debug ativo.
 *
 * Se o prefixo configurado (via env var) estiver vazio, undefined ou null,
 * aplica fallback para `DEFAULT_DEBUG_PREFIX` e emite warn informando
 * que o prefixo padrão está sendo utilizado.
 *
 * @returns Prefixo de debug ativo (nunca vazio)
 */
export function getDebugPrefix(): string {
  const envPrefix = process.env.LEXATO_DEBUG_PREFIX;

  if (typeof envPrefix === 'string' && envPrefix.trim().length > 0) {
    return envPrefix.trim();
  }

  // Emite warn apenas uma vez para não poluir logs
  if (!_fallbackWarnEmitted) {
    _fallbackWarnEmitted = true;
    console.warn(
      `[DebugTagManager] Prefixo de debug não configurado (LEXATO_DEBUG_PREFIX ausente ou vazio). Utilizando valor padrão: ${DEFAULT_DEBUG_PREFIX}`
    );
  }

  return DEFAULT_DEBUG_PREFIX;
}

/**
 * Reseta o estado interno do warn de fallback.
 * Utilizado apenas em testes para garantir isolamento entre cenários.
 *
 * @internal
 */
export function _resetFallbackWarn(): void {
  _fallbackWarnEmitted = false;
}
