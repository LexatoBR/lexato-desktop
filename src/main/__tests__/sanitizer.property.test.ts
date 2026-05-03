/**
 * Teste de propriedade para o Sanitizer.
 *
 * Propriedade 4: Sanitizacao remove dados sensiveis do output
 * Para qualquer objeto contendo chaves sensiveis (password, token, secret,
 * api_key, private_key, authorization, credential, client_secret) misturadas
 * a chaves normais, o valor associado a cada chave sensivel DEVE ser
 * substituido por `[REDACTED]` na saida. Nenhum valor original de chave
 * sensivel deve aparecer no JSON sanitizado.
 *
 * Feature: capture-observability-logging, Property 4: Sanitizacao remove dados sensiveis do output
 *
 * **Valida: Requisitos 1.6**
 *
 * @see design.md - Sanitizer interface
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { sanitizeObject, SENSITIVE_KEYS } from '../sanitizer';

// -- Geradores auxiliares --

/**
 * Gera uma chave que contem um dos termos sensiveis definidos em SENSITIVE_KEYS.
 * Exemplos: "user_password", "my_token_value", "x_authorization_header"
 */
const sensitiveKeyArb = fc
  .tuple(
    fc.constantFrom(...SENSITIVE_KEYS),
    fc.constantFrom('', 'user_', 'my_', 'app_', 'x_'),
  )
  .map(([sensitive, prefix]) => `${prefix}${sensitive}`);

/**
 * Gera um valor sensivel não vazio (simula tokens, senhas, chaves).
 * Exclui a string "[REDACTED]" para garantir que o valor original
 * e distinguivel do valor sanitizado.
 */
const sensitiveValueArb = fc
  .string({ minLength: 4, maxLength: 64 })
  .filter((s) => {
    const trimmed = s.trim();
    // Exclui valores que sao substrings naturais de JSON (separadores, aspas, etc.)
    // e valores muito curtos que podem gerar falsos positivos
    return (
      trimmed.length >= 4 &&
      s !== '[REDACTED]' &&
      !/^[\s,:{}[\]"]+$/.test(trimmed)
    );
  });

/**
 * Gera uma chave "normal" que NAO contem nenhum termo sensivel.
 */
const normalKeyArb = fc
  .string({ minLength: 1, maxLength: 20 })
  .filter((key) => {
    const lower = key.toLowerCase();
    return SENSITIVE_KEYS.every((sk) => !lower.includes(sk));
  });

/**
 * Gera um valor qualquer para chaves normais.
 */
const normalValueArb = fc.oneof(
  fc.string({ minLength: 0, maxLength: 32 }),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
);

// -- Testes de Propriedade --

describe('Sanitizer - Teste de Propriedade', () => {
  /**
   * Propriedade 4: Sanitizacao remove dados sensiveis do output
   *
   * Gera objetos com chaves sensiveis misturadas a chaves normais.
   * Verifica que nenhum valor original de chave sensivel aparece
   * no JSON sanitizado e que todos foram substituidos por [REDACTED].
   *
   * Feature: capture-observability-logging, Property 4: Sanitizacao remove dados sensiveis do output
   *
   * **Valida: Requisitos 1.6**
   */
  it('valores de chaves sensiveis devem ser substituidos por [REDACTED] no output', () => {
    fc.assert(
      fc.property(
        // Gera 1-5 pares sensivel + 0-5 pares normais
        fc.array(fc.tuple(sensitiveKeyArb, sensitiveValueArb), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.array(fc.tuple(normalKeyArb, normalValueArb), {
          minLength: 0,
          maxLength: 5,
        }),
        (sensitivePairs, normalPairs) => {
          // Monta objeto com chaves sensiveis e normais misturadas
          const input: Record<string, unknown> = {};
          const originalSensitiveValues: string[] = [];

          for (const [key, value] of sensitivePairs) {
            input[key] = value;
            originalSensitiveValues.push(value);
          }
          for (const [key, value] of normalPairs) {
            input[key] = value;
          }

          const sanitized = sanitizeObject(input);
          const sanitizedJson = JSON.stringify(sanitized);

          // Verifica que cada chave sensivel foi substituida por [REDACTED]
          for (const [key] of sensitivePairs) {
            expect(sanitized[key]).toBe('[REDACTED]');
          }

          // Verifica que nenhum valor original sensivel aparece no JSON
          // serializado como valor (escapado para JSON)
          for (const originalValue of originalSensitiveValues) {
            const jsonEncodedValue = JSON.stringify(originalValue);
            expect(sanitizedJson).not.toContain(jsonEncodedValue);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 4 (objetos aninhados): Sanitizacao remove dados sensiveis
   * mesmo em objetos profundamente aninhados.
   *
   * Feature: capture-observability-logging, Property 4: Sanitizacao remove dados sensiveis do output
   *
   * **Valida: Requisitos 1.6**
   */
  it('valores de chaves sensiveis em objetos aninhados devem ser [REDACTED]', () => {
    fc.assert(
      fc.property(
        sensitiveKeyArb,
        sensitiveValueArb,
        normalKeyArb,
        (sensitiveKey, sensitiveValue, wrapperKey) => {
          // Objeto com chave sensivel dentro de um objeto aninhado
          const input: Record<string, unknown> = {
            [wrapperKey]: {
              [sensitiveKey]: sensitiveValue,
              safe: 'visible',
            },
          };

          const sanitized = sanitizeObject(input);
          const inner = sanitized[wrapperKey] as Record<string, unknown>;

          expect(inner[sensitiveKey]).toBe('[REDACTED]');
          expect(inner['safe']).toBe('visible');

          // Valor original não deve aparecer no JSON serializado
          const json = JSON.stringify(sanitized);
          expect(json).not.toContain(JSON.stringify(sensitiveValue));
        },
      ),
      { numRuns: 100 },
    );
  });
});
