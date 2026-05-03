/**
 * Teste de propriedade: Calculo de velocidade de upload.
 *
 * Testa a funcao pura calculateUploadSpeed exportada da ProcessingPage.
 * Usa fast-check para gerar pares arbitrarios (bytesDelta > 0, timeDeltaMs > 0)
 * e verifica que o resultado corresponde a formula esperada em MB/s com 1 casa decimal.
 *
 * Feature: desktop-ux-polish, Property 3: Upload speed calculation
 * **Validates: Requirements 11.3**
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { calculateUploadSpeed } from '../pages/ProcessingPage';

// =============================================================================
// TESTES DE PROPRIEDADE
// =============================================================================

describe('Upload Speed Calculation — Teste de Propriedade (fast-check)', () => {
  /**
   * Feature: desktop-ux-polish, Property 3
   * Calculo de velocidade de upload.
   *
   * Para qualquer par de valores (bytesDelta > 0, timeDeltaMs > 0),
   * a velocidade de upload retornada deve ser igual a
   * (bytesDelta / (1024 * 1024)) / (timeDeltaMs / 1000), formatada com 1 casa decimal.
   *
   * **Validates: Requirements 11.3**
   */
  describe('Property 3: Calculo de velocidade de upload', () => {
    it('resultado corresponde a formula (bytesDelta / 1048576) / (timeDeltaMs / 1000) com 1 casa decimal', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 10 * 1024 * 1024 * 1024 }), // bytesDelta: 1 byte a ~10 GB
          fc.integer({ min: 1, max: 60_000 }),                    // timeDeltaMs: 1ms a 60s
          (bytesDelta, timeDeltaMs) => {
            const result = calculateUploadSpeed(bytesDelta, timeDeltaMs);

            // Calculo esperado
            const timeDeltaSeconds = timeDeltaMs / 1000;
            const expectedSpeedMBs = bytesDelta / (1024 * 1024) / timeDeltaSeconds;
            const expected = expectedSpeedMBs.toFixed(1);

            expect(result).toBe(expected);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('retorna null quando bytesDelta <= 0', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: -1_000_000, max: 0 }), // bytesDelta <= 0
          fc.integer({ min: 1, max: 60_000 }),       // timeDeltaMs > 0
          (bytesDelta, timeDeltaMs) => {
            const result = calculateUploadSpeed(bytesDelta, timeDeltaMs);
            expect(result).toBeNull();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('retorna null quando timeDeltaMs <= 0', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 10 * 1024 * 1024 * 1024 }), // bytesDelta > 0
          fc.integer({ min: -60_000, max: 0 }),                    // timeDeltaMs <= 0
          (bytesDelta, timeDeltaMs) => {
            const result = calculateUploadSpeed(bytesDelta, timeDeltaMs);
            expect(result).toBeNull();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('resultado e sempre uma string numerica com exatamente 1 casa decimal', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 10 * 1024 * 1024 * 1024 }),
          fc.integer({ min: 1, max: 60_000 }),
          (bytesDelta, timeDeltaMs) => {
            const result = calculateUploadSpeed(bytesDelta, timeDeltaMs);
            expect(result).not.toBeNull();
            // Verifica formato: digitos opcionais, ponto, exatamente 1 digito
            expect(result).toMatch(/^\d+\.\d$/);
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
