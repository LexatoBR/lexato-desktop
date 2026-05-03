/**
 * Testes de propriedade para o NTPCrossValidator.
 *
 * Property 9: Cálculo de mediana é correto
 * Para qualquer array de offsets NTP com pelo menos 1 elemento,
 * a função calculateMedian deve retornar o valor central do array
 * ordenado (para arrays ímpares) ou a média dos dois valores centrais
 * (para arrays pares).
 *
 * **Valida: Requisito 5.2**
 *
 * @see design.md — NTP Cross Validator interface
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { NTPCrossValidator } from '../ntp-cross-validator';

// Feature: dns-security-hardening, Property 9: Cálculo de mediana é correto
// Validates: Requirements 5.2

/** Gerador de offset NTP em milissegundos (intervalo realista) */
const arbNTPOffset = fc.integer({ min: -60000, max: 60000 });

/** Gerador de array de offsets com pelo menos 1 elemento */
const arbOffsetArray = fc.array(arbNTPOffset, { minLength: 1, maxLength: 20 });

/**
 * Calcula a mediana de referência para verificação independente.
 * Implementação separada da produção para validar corretude.
 *
 * @param values - Array de números com pelo menos 1 elemento
 * @returns Valor da mediana calculado independentemente
 */
function referenceMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  return sorted[mid];
}

describe('NTPCrossValidator — Testes de Propriedade', () => {
  /**
   * Property 9: Cálculo de mediana é correto
   *
   * Para qualquer array de offsets NTP com >= 1 elemento, calculateMedian
   * deve retornar o valor central do array ordenado (ímpar) ou a média
   * dos dois valores centrais (par).
   *
   * Verificações:
   * 1. Resultado coincide com implementação de referência independente
   * 2. Para arrays ímpares, mediana é exatamente um elemento do array
   * 3. Para arrays pares, mediana está entre os dois valores centrais
   * 4. Mediana está dentro do intervalo [min, max] do array
   *
   * **Valida: Requisito 5.2**
   */
  it('calculateMedian() deve retornar a mediana correta para qualquer array de offsets', () => {
    fc.assert(
      fc.property(arbOffsetArray, (offsets) => {
        const result = NTPCrossValidator.calculateMedian(offsets);
        const expected = referenceMedian(offsets);

        // Resultado deve coincidir com a implementação de referência
        expect(result).toBe(expected);

        const sorted = [...offsets].sort((a, b) => a - b);
        const min = sorted[0];
        const max = sorted[sorted.length - 1];

        // Mediana deve estar dentro do intervalo [min, max]
        expect(result).toBeGreaterThanOrEqual(min);
        expect(result).toBeLessThanOrEqual(max);

        // Para arrays ímpares, mediana é exatamente um elemento do array
        if (offsets.length % 2 === 1) {
          expect(sorted).toContain(result);
        }

        // Para arrays pares, mediana é a média dos dois centrais
        if (offsets.length % 2 === 0) {
          const mid = Math.floor(sorted.length / 2);
          const expectedAvg = (sorted[mid - 1] + sorted[mid]) / 2;
          expect(result).toBe(expectedAvg);
        }
      }),
      { numRuns: 100 },
    );
  });

  // Feature: dns-security-hardening, Property 10: Outliers são identificados corretamente pelo threshold
  // Validates: Requirements 5.3

  /**
   * Property 10: Outliers são identificados corretamente pelo threshold
   *
   * Para qualquer conjunto de offsets NTP e uma mediana calculada,
   * todo offset cujo desvio absoluto em relação à mediana exceda 500ms
   * deve ser classificado como outlier, e todo offset dentro de 500ms
   * deve ser classificado como concordante (não aparecer nos outliers).
   *
   * Verificações:
   * 1. Offsets com |offset - mediana| > 500 aparecem nos outliers
   * 2. Offsets com |offset - mediana| <= 500 NÃO aparecem nos outliers
   * 3. Cada outlier retornado tem deviationFromMedian correto
   * 4. Outliers + concordantes = total de offsets
   *
   * **Valida: Requisito 5.3**
   */
  it('identifyOutliers() deve classificar corretamente outliers e concordantes pelo threshold de 500ms', () => {
    const OUTLIER_THRESHOLD_MS = 500;

    /** Gerador de respostas NTP com servidor e offset */
    const arbNTPResponses = fc.array(
      fc.record({
        server: fc.string({ minLength: 3, maxLength: 30 }),
        offset: fc.integer({ min: -60000, max: 60000 }),
      }),
      { minLength: 1, maxLength: 10 },
    );

    fc.assert(
      fc.property(arbNTPResponses, (responses) => {
        // Calcular mediana dos offsets
        const offsets = responses.map((r) => r.offset);
        const median = NTPCrossValidator.calculateMedian(offsets);

        // Chamar identifyOutliers com threshold de 500ms
        const outliers = NTPCrossValidator.identifyOutliers(
          responses,
          median,
          OUTLIER_THRESHOLD_MS,
        );

        const outlierServers = new Set(outliers.map((o) => o.server));

        for (const response of responses) {
          const deviation = Math.abs(response.offset - median);

          if (deviation > OUTLIER_THRESHOLD_MS) {
            // Offset com desvio > 500ms DEVE ser outlier
            const outlierEntry = outliers.find(
              (o) => o.server === response.server && o.offset === response.offset,
            );
            expect(outlierEntry).toBeDefined();
            expect(outlierEntry!.deviationFromMedian).toBe(deviation);
          } else {
            // Offset com desvio <= 500ms NÃO deve ser outlier
            const isOutlier = outliers.some(
              (o) => o.server === response.server && o.offset === response.offset,
            );
            expect(isOutlier).toBe(false);
          }
        }

        // Outliers + concordantes = total de respostas
        const concordantCount = responses.length - outliers.length;
        expect(concordantCount + outliers.length).toBe(responses.length);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: dns-security-hardening, Property 11: Número de concordantes determina confiabilidade
  // Validates: Requirements 5.4, 5.5

  /**
   * Property 11: Número de concordantes determina confiabilidade
   *
   * Para qualquer resultado de validação cruzada NTP, se o número de
   * respostas concordantes (dentro do Outlier Threshold de 500ms em
   * relação à mediana) for menor que 2, o resultado deve ter reliable=false.
   * Se for >= 2, reliable deve ser true.
   *
   * Abordagem:
   * - Gera arrays de offsets NTP com servidores
   * - Cria queryFn mockada que retorna os offsets gerados
   * - Chama validate() e verifica que reliable === (concordantCount >= 2)
   *
   * **Valida: Requisitos 5.4, 5.5**
   */
  it('validate() deve retornar reliable=true quando >= 2 concordantes e reliable=false quando < 2', async () => {
    const OUTLIER_THRESHOLD_MS = 500;

    /**
     * Gerador de array de offsets NTP com pelo menos 1 elemento.
     * Cada offset é um inteiro entre -60000 e 60000 ms.
     */
    const arbOffsetsArray = fc.array(
      fc.integer({ min: -60000, max: 60000 }),
      { minLength: 1, maxLength: 10 },
    );

    await fc.assert(
      fc.asyncProperty(arbOffsetsArray, async (offsets) => {
        // Construir lista de servidores com IPs fictícios
        const servers = offsets.map((_, i) => ({
          host: `server-${i}.ntp.org`,
          ip: `10.0.0.${i + 1}`,
          resolutionMethod: 'doh' as const,
        }));

        // queryFn mockada: retorna offset pré-definido para cada servidor (por índice de IP)
        const queryFn = async (ip: string, _timeoutMs: number) => {
          const index = servers.findIndex((s) => s.ip === ip);
          return { offset: offsets[index], roundTripMs: 50 };
        };

        const validator = new NTPCrossValidator();
        const result = await validator.validate(servers, queryFn);

        // Calcular mediana e concordantes esperados de forma independente
        const median = NTPCrossValidator.calculateMedian(offsets);
        const expectedConcordantCount = offsets.filter(
          (o) => Math.abs(o - median) <= OUTLIER_THRESHOLD_MS,
        ).length;

        // concordantCount deve corresponder ao cálculo independente
        expect(result.concordantCount).toBe(expectedConcordantCount);

        // reliable deve ser determinado pelo número de concordantes
        if (expectedConcordantCount < 2) {
          expect(result.reliable).toBe(false);
        } else {
          expect(result.reliable).toBe(true);
        }

        // Invariante: reliable === (concordantCount >= 2)
        expect(result.reliable).toBe(result.concordantCount >= 2);
      }),
      { numRuns: 100 },
    );
  });
});
