/**
 * Teste de propriedade para classifyRAM.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 2: classifyRAM respeita limiares de memória
 *
 * Verifica que para qualquer valor inteiro não-negativo de freeBytes,
 * classifyRAM retorna o status correto conforme os limiares definidos.
 *
 * **Validates: Requirements 7.2, 7.3, 7.4**
 *
 * @see design.md — Property 2
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { classifyRAM } from '../diagnostics-runner';

/** Limiar de RAM livre para status 'ok' (2 GB) */
const RAM_OK_BYTES = 2 * 1024 * 1024 * 1024;

/** Limiar de RAM livre para status 'aviso' (1 GB) */
const RAM_WARNING_BYTES = 1 * 1024 * 1024 * 1024;

describe('classifyRAM — Teste de Propriedade', () => {
  /**
   * Property 2: classifyRAM respeita limiares de memória
   *
   * Para qualquer valor inteiro não-negativo de freeBytes:
   * - freeBytes > 2 GB => 'ok'
   * - 1 GB <= freeBytes <= 2 GB => 'aviso'
   * - freeBytes < 1 GB => 'erro'
   *
   * **Validates: Requirements 7.2, 7.3, 7.4**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 2: classifyRAM respeita limiares de memória', () => {
    // Feature: autoupdate-diagnostics-redesign, Property 2: classifyRAM respeita limiares
    fc.assert(
      fc.property(
        fc.nat({ max: 8 * 1024 * 1024 * 1024 }), // 0 a 8 GB
        (freeBytes: number) => {
          const result = classifyRAM(freeBytes);

          if (freeBytes > RAM_OK_BYTES) {
            expect(result).toBe('ok');
          } else if (freeBytes >= RAM_WARNING_BYTES) {
            expect(result).toBe('aviso');
          } else {
            expect(result).toBe('erro');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
