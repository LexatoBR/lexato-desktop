/**
 * Sanitizer - Sanitização centralizada de dados sensíveis para logs.
 *
 * Mascara recursivamente valores de chaves sensíveis (tokens, senhas,
 * chaves privadas) e padrões de dados pessoais (CPF) e hashes de
 * transação blockchain em strings e objetos.
 *
 * Reutiliza os padrões regex do backend (`backend/certification/src/utils/logger.ts`):
 * `mascararCPF` e `mascararTxHash`.
 *
 * @module sanitizer
 * @see Requisitos 1.6
 */

/**
 * Chaves sensíveis que devem ter seus valores mascarados como `[REDACTED]`.
 * A verificação é case-insensitive e usa `includes`, ou seja, uma chave
 * como `user_password` será detectada por conter `password`.
 */
export const SENSITIVE_KEYS: string[] = [
  'password',
  'token',
  'secret',
  'api_key',
  'private_key',
  'authorization',
  'credential',
  'client_secret',
];

// -- Padrões regex reutilizados do backend --

/** CPF formatado: XXX.XXX.XXX-XX */
const CPF_FORMATADO_PATTERN = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g;

/** CPF não formatado: 11 dígitos consecutivos (sem contexto hex ao redor) */
const CPF_NAO_FORMATADO_PATTERN = /(?<![0-9a-fA-F-])\b\d{11}\b(?![0-9a-fA-F-])/g;

/** Hash de transação blockchain: 0x + 64 caracteres hexadecimais */
const TX_HASH_PATTERN = /0x[a-fA-F0-9]{64}/g;

/**
 * Mascara um CPF mantendo apenas os últimos 4 dígitos visíveis.
 *
 * @param cpf - CPF a ser mascarado (com ou sem formatação)
 * @returns CPF mascarado no formato `***.***.*XX-XX`
 */
function mascararCPF(cpf: string): string {
  const digitos = cpf.replace(/\D/g, '');
  if (digitos.length !== 11) {
    return cpf;
  }
  const ultimos4 = digitos.slice(-4);
  return `***.***.*${ultimos4.slice(0, 2)}-${ultimos4.slice(2)}`;
}

/**
 * Mascara um hash de transação blockchain, exibindo apenas
 * os primeiros 10 e últimos 8 caracteres.
 *
 * @param txHash - Hash de transação (0x + 64 hex chars)
 * @returns Hash mascarado no formato `0xABCDEFGH...abcdefgh`
 */
function mascararTxHash(txHash: string): string {
  if (!txHash.startsWith('0x') || txHash.length !== 66) {
    return txHash;
  }
  const inicio = txHash.slice(0, 10);
  const fim = txHash.slice(-8);
  return `${inicio}...${fim}`;
}

/**
 * Verifica se uma chave é considerada sensível.
 * A comparação é case-insensitive e usa `includes`.
 *
 * @param key - Nome da chave a verificar
 * @returns `true` se a chave contém algum dos termos sensíveis
 */
function isSensitiveKey(key: string): boolean {
  const keyLower = key.toLowerCase();
  return SENSITIVE_KEYS.some((sensitive) => keyLower.includes(sensitive));
}

/**
 * Sanitiza um objeto recursivamente, mascarando dados sensíveis.
 *
 * - Chaves sensíveis têm seus valores substituídos por `[REDACTED]`
 * - Strings têm CPFs e hashes de transação mascarados
 * - Arrays e objetos aninhados são processados recursivamente
 * - Referências circulares são detectadas e substituídas por `[Circular]`
 *
 * @param obj - Objeto a ser sanitizado
 * @returns Cópia do objeto com dados sensíveis mascarados
 */
export function sanitizeObject(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const seen = new WeakSet<object>();
  return sanitizeObjectInternal(obj, seen) as Record<string, unknown>;
}

/**
 * Implementação interna recursiva com detecção de referência circular.
 */
function sanitizeObjectInternal(
  value: unknown,
  seen: WeakSet<object>,
  key?: string,
): unknown {
  // Chave sensível: mascara o valor inteiro
  if (key && isSensitiveKey(key)) {
    return '[REDACTED]';
  }

  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return sanitizeString(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);
    return value.map((item) => sanitizeObjectInternal(item, seen));
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);

    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      result[k] = sanitizeObjectInternal(v, seen, k);
    }
    return result;
  }

  return value;
}

/**
 * Sanitiza uma string, mascarando CPFs e hashes de transação blockchain.
 *
 * - CPFs formatados (XXX.XXX.XXX-XX) são mascarados para `***.***.*XX-XX`
 * - CPFs não formatados (11 dígitos) são mascarados da mesma forma
 * - Hashes de transação (0x + 64 hex) são mascarados para `0xABCD...efgh`
 *
 * @param text - Texto a ser sanitizado
 * @returns Texto com dados sensíveis mascarados
 */
export function sanitizeString(text: string): string {
  let resultado = text.replace(CPF_FORMATADO_PATTERN, (match) =>
    mascararCPF(match),
  );
  resultado = resultado.replace(CPF_NAO_FORMATADO_PATTERN, (match) =>
    mascararCPF(match),
  );
  resultado = resultado.replace(TX_HASH_PATTERN, (match) =>
    mascararTxHash(match),
  );
  return resultado;
}
