/**
 * Sanitizador de linhas de log para remoção de dados sensíveis.
 *
 * Remove tokens JWT, Bearer tokens, cookies Supabase, hashes SHA-256,
 * passwords, API keys e secrets antes de exibir logs ao usuário.
 *
 * @module log-sanitizer
 * @see Requisitos 12.4
 */

/**
 * Padrões regex para dados sensíveis que devem ser removidos dos logs.
 *
 * Cada padrão é recriado a cada chamada para evitar problemas com
 * o estado interno de regex com flag `g` (lastIndex).
 */
function getSensitivePatterns(): RegExp[] {
  return [
    /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,   // Tokens JWT (header.payload)
    /Bearer\s+[A-Za-z0-9._-]+/gi,                      // Bearer tokens
    /sb-[a-z]+-auth-token=[^;\s]+/gi,                   // Cookies Supabase
    /\b[a-f0-9]{64}\b/gi,                               // Hashes SHA-256 (64 caracteres hex)
    /password[=:]\s*\S+/gi,                              // Passwords em formato key=value
    /api[_-]?key[=:]\s*\S+/gi,                           // API keys
    /secret[=:]\s*\S+/gi,                                // Secrets
  ];
}

/**
 * Sanitiza um array de linhas de log, substituindo dados sensíveis por `[REDACTED]`.
 *
 * @param lines - Linhas de log a sanitizar
 * @returns Linhas sanitizadas com dados sensíveis substituídos
 */
export function sanitizeLogLines(lines: string[]): string[] {
  const patterns = getSensitivePatterns();

  return lines.map((line) => {
    let sanitized = line;
    for (const pattern of patterns) {
      sanitized = sanitized.replace(pattern, '[REDACTED]');
    }
    return sanitized;
  });
}
