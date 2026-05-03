/**
 * Teste de propriedade para o DebugTagManager.
 *
 * Propriedade 6: Prefixo de debug invalido aplica fallback para valor padrao
 * Para qualquer valor de prefixo que seja vazio, undefined, null ou composto
 * apenas de whitespace, o DebugTagManager DEVE retornar o valor padrao
 * `[LEXATO_DEBUG]` e a funcao `getDebugPrefix()` DEVE sempre retornar uma
 * string não vazia.
 *
 * Feature: capture-observability-logging, Property 6: Prefixo de debug invalido aplica fallback para valor padrao
 *
 * **Valida: Requisitos 11.6**
 *
 * @module debug-tag-manager.property.test
 * @see design.md - DebugTagManager interface
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import {
  DEFAULT_DEBUG_PREFIX,
  getDebugPrefix,
  _resetFallbackWarn,
} from '../debug-tag-manager';

// -- Geradores auxiliares --

/**
 * Gera valores de prefixo invalidos: string vazia, apenas whitespace,
 * ou undefined (simulado removendo a env var).
 */
const invalidPrefixArb = fc.oneof(
  // String vazia
  fc.constant(''),
  // Apenas whitespace (espacos, tabs, newlines)
  fc
    .array(fc.constantFrom(' ', '\t', '\n', '\r', '  ', '\t\t'), {
      minLength: 1,
      maxLength: 10,
    })
    .map((chars) => chars.join('')),
  // Valor especial que sera tratado como "remover env var" (undefined)
  fc.constant('__UNDEFINED__'),
  // Valor especial para null (sera tratado como "remover env var")
  fc.constant('__NULL__'),
);

// -- Testes de Propriedade --

describe('DebugTagManager - Teste de Propriedade', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    _resetFallbackWarn();
    // Suprime warns do fallback durante testes de propriedade
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  /**
   * Propriedade 6: Prefixo de debug invalido aplica fallback para valor padrao
   *
   * Para qualquer valor de prefixo invalido (vazio, null, undefined, whitespace),
   * `getDebugPrefix()` DEVE retornar o valor padrao `[LEXATO_DEBUG]` e o
   * resultado DEVE ser uma string não vazia.
   *
   * Feature: capture-observability-logging, Property 6: Prefixo de debug invalido aplica fallback para valor padrao
   *
   * **Valida: Requisitos 11.6**
   */
  it('getDebugPrefix() deve retornar [LEXATO_DEBUG] para qualquer prefixo invalido', () => {
    fc.assert(
      fc.property(invalidPrefixArb, (invalidPrefix) => {
        _resetFallbackWarn();

        // Configura a env var com o valor invalido
        if (invalidPrefix === '__UNDEFINED__' || invalidPrefix === '__NULL__') {
          delete process.env.LEXATO_DEBUG_PREFIX;
        } else {
          process.env.LEXATO_DEBUG_PREFIX = invalidPrefix;
        }

        const result = getDebugPrefix();

        // Deve retornar string não vazia
        expect(typeof result).toBe('string');
        expect(result.length).toBeGreaterThan(0);

        // Deve ser exatamente o valor padrao
        expect(result).toBe(DEFAULT_DEBUG_PREFIX);
        expect(result).toBe('[LEXATO_DEBUG]');
      }),
      { numRuns: 100 },
    );
  });

  /**
   * Complemento da Propriedade 6: Prefixos validos sao preservados.
   * Garante que o fallback so ocorre para valores invalidos.
   *
   * Feature: capture-observability-logging, Property 6: Prefixo de debug invalido aplica fallback para valor padrao
   *
   * **Valida: Requisitos 11.6**
   */
  it('getDebugPrefix() deve preservar prefixos validos (nao vazios, não whitespace)', () => {
    const validPrefixArb = fc
      .string({ minLength: 1, maxLength: 40 })
      .filter((s) => s.trim().length > 0)
      .map((s) => s.trim());

    fc.assert(
      fc.property(validPrefixArb, (validPrefix) => {
        _resetFallbackWarn();
        process.env.LEXATO_DEBUG_PREFIX = validPrefix;

        const result = getDebugPrefix();

        expect(typeof result).toBe('string');
        expect(result.length).toBeGreaterThan(0);
        expect(result).toBe(validPrefix);
      }),
      { numRuns: 100 },
    );
  });
});
