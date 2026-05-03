/**
 * Teste de propriedade para classifyIntegrity.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 6: classifyIntegrity respeita comparação de hashes
 *
 * Verifica que para qualquer par de strings (computedHash, referenceHash),
 * classifyIntegrity retorna o status correto conforme a comparação.
 *
 * **Validates: Requirements 11.2, 11.3, 11.4**
 *
 * @see design.md — Property 6
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { classifyIntegrity } from '../diagnostics-runner';

describe('classifyIntegrity — Teste de Propriedade', () => {
  /**
   * Property 6: classifyIntegrity respeita comparação de hashes
   *
   * Para qualquer par de strings (computedHash, referenceHash):
   * - referenceHash é null => 'ok' (integridade local verificada)
   * - computedHash === referenceHash => 'ok'
   * - computedHash !== referenceHash => 'erro'
   *
   * **Validates: Requirements 11.2, 11.3, 11.4**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 6: classifyIntegrity respeita comparação de hashes', () => {
    // Feature: autoupdate-diagnostics-redesign, Property 6: classifyIntegrity respeita hashes

    /** Gerador de hash SHA-256 (64 caracteres hexadecimais) */
    const arbHash = fc.stringMatching(/^[0-9a-f]{64}$/);

    // Caso 1: referenceHash é null => 'ok' (integridade local verificada)
    fc.assert(
      fc.property(arbHash, (computedHash: string) => {
        expect(classifyIntegrity(computedHash, null)).toBe('ok');
      }),
      { numRuns: 100 },
    );

    // Caso 2: hashes iguais => 'ok'
    fc.assert(
      fc.property(arbHash, (hash: string) => {
        expect(classifyIntegrity(hash, hash)).toBe('ok');
      }),
      { numRuns: 100 },
    );

    // Caso 3: hashes diferentes => 'erro'
    fc.assert(
      fc.property(
        arbHash,
        arbHash,
        (computed: string, reference: string) => {
          // Garante que são diferentes
          fc.pre(computed !== reference);
          expect(classifyIntegrity(computed, reference)).toBe('erro');
        },
      ),
      { numRuns: 100 },
    );
  });
});
