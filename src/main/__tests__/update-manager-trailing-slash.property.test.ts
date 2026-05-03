/**
 * Teste de propriedade para `ensureTrailingSlash`.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 1: ensureTrailingSlash é idempotente
 *
 * Verifica que para qualquer string URL, aplicar `ensureTrailingSlash` duas vezes
 * produz o mesmo resultado que aplicar uma vez, e o resultado sempre termina com `/`.
 *
 * **Validates: Requirements 1.5**
 *
 * @see design.md — Property 1
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { ensureTrailingSlash } from '../update-manager';

describe('Property 1: ensureTrailingSlash é idempotente', () => {
  // Feature: autoupdate-diagnostics-redesign, Property 1: ensureTrailingSlash é idempotente

  it('aplicar duas vezes produz o mesmo resultado que aplicar uma vez (idempotência)', () => {
    /**
     * **Validates: Requirements 1.5**
     *
     * Para qualquer string, ensureTrailingSlash(ensureTrailingSlash(s)) === ensureTrailingSlash(s)
     */
    fc.assert(
      fc.property(
        fc.webUrl(),
        (url: string) => {
          const once = ensureTrailingSlash(url);
          const twice = ensureTrailingSlash(once);
          expect(twice).toBe(once);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('resultado sempre termina com "/"', () => {
    /**
     * **Validates: Requirements 1.5**
     *
     * Para qualquer string, ensureTrailingSlash(s) sempre termina com `/`.
     */
    fc.assert(
      fc.property(
        fc.webUrl(),
        (url: string) => {
          const result = ensureTrailingSlash(url);
          expect(result.endsWith('/')).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('idempotência com strings arbitrárias (não apenas URLs)', () => {
    /**
     * **Validates: Requirements 1.5**
     *
     * Testa idempotência com strings genéricas para cobrir edge cases.
     */
    fc.assert(
      fc.property(
        fc.string(),
        (s: string) => {
          const once = ensureTrailingSlash(s);
          const twice = ensureTrailingSlash(once);
          expect(twice).toBe(once);
          expect(once.endsWith('/')).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
