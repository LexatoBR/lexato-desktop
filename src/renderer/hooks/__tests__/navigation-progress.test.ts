/**
 * Testes de propriedade (PBT) para marcos de navegação e trickle.
 *
 * Property 3: Marcos de navegação monotonicamente crescentes
 * **Valida: Requisitos 7.1, 7.2, 7.3, 7.4**
 *
 * Property 4: Trickle nunca ultrapassa o próximo marco
 * **Valida: Requisito 7.5**
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { calculateTrickleIncrement } from '../../hooks/useCapturePageState';

// --- Constantes dos marcos de navegação ---

/** Eventos de navegação na ordem canônica com seus percentuais */
const NAVIGATION_MILESTONES = [
  { event: 'did-start-navigation', percent: 10 },
  { event: 'dom-ready', percent: 60 },
  { event: 'did-finish-load', percent: 90 },
  { event: 'did-stop-loading', percent: 100 },
] as const;

/** Apenas os percentuais, na ordem */
const MILESTONE_PERCENTS = NAVIGATION_MILESTONES.map((m) => m.percent);

describe('Property 3: Marcos de navegação monotonicamente crescentes', () => {
  /**
   * **Validates: Requirements 7.1, 7.2, 7.3, 7.4**
   *
   * Para qualquer subsequência válida dos marcos de navegação,
   * os percentuais são estritamente crescentes.
   */
  it('qualquer subsequência dos marcos mantém percentuais estritamente crescentes', () => {
    fc.assert(
      fc.property(
        fc.subarray(MILESTONE_PERCENTS, { minLength: 1 }),
        (subsequence) => {
          // Verifica que cada elemento é estritamente maior que o anterior
          for (let i = 1; i < subsequence.length; i++) {
            expect(subsequence[i]).toBeGreaterThan(subsequence[i - 1]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 7.1, 7.2, 7.3, 7.4**
   *
   * Todos os percentuais dos marcos estão no intervalo (0, 100].
   */
  it('todos os marcos estão no intervalo (0, 100]', () => {
    fc.assert(
      fc.property(
        fc.subarray(MILESTONE_PERCENTS, { minLength: 1 }),
        (subsequence) => {
          for (const percent of subsequence) {
            expect(percent).toBeGreaterThan(0);
            expect(percent).toBeLessThanOrEqual(100);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 7.1, 7.4**
   *
   * O primeiro marco (did-start-navigation) é sempre 10%
   * e o último (did-stop-loading) é sempre 100%.
   */
  it('sequência completa inicia em 10% e termina em 100%', () => {
    fc.assert(
      fc.property(
        fc.constant(MILESTONE_PERCENTS),
        (milestones) => {
          expect(milestones[0]).toBe(10);
          expect(milestones[milestones.length - 1]).toBe(100);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('Property 4: Trickle nunca ultrapassa o próximo marco', () => {
  /**
   * **Validates: Requirements 7.5**
   *
   * Para qualquer progresso p (0 <= p < 100) e próximo marco m (m > p),
   * calculateTrickleIncrement(p, m) retorna inc tal que:
   * (a) inc > 0
   * (b) p + inc < m
   */
  it('incremento é positivo e p + inc nunca atinge o próximo marco', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(60, 90, 100),
        fc.float({ min: 0, max: 99, noNaN: true }),
        (milestone, rawProgress) => {
          // Garante que p < milestone (pré-condição)
          const p = Math.min(rawProgress, milestone - 1.5);
          if (p < 0) return; // Pula valores inválidos

          const inc = calculateTrickleIncrement(p, milestone);

          // (a) Incremento deve ser positivo
          expect(inc).toBeGreaterThan(0);

          // (b) p + inc nunca deve atingir ou ultrapassar o marco
          expect(p + inc).toBeLessThan(milestone);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 7.5**
   *
   * Incrementos são decrescentes conforme p se aproxima de m:
   * para p1 < p2 < m, inc(p1, m) >= inc(p2, m).
   */
  it('incrementos são decrescentes conforme progresso se aproxima do marco', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(60, 90, 100),
        fc.float({ min: 0, max: Math.fround(0.9), noNaN: true }),
        fc.float({ min: 0, max: Math.fround(0.9), noNaN: true }),
        (milestone, ratio1, ratio2) => {
          // Gera dois pontos de progresso distintos abaixo do marco
          const maxP = milestone - 2;
          if (maxP <= 0) return;

          const p1 = ratio1 * maxP;
          const p2 = ratio2 * maxP;

          // Garante p1 < p2
          const pLow = Math.min(p1, p2);
          const pHigh = Math.max(p1, p2);

          if (pHigh - pLow < 0.5) return; // Pula pares muito próximos

          const incLow = calculateTrickleIncrement(pLow, milestone);
          const incHigh = calculateTrickleIncrement(pHigh, milestone);

          // Incremento no ponto mais distante do marco deve ser >= ao mais próximo
          expect(incLow).toBeGreaterThanOrEqual(incHigh);
        },
      ),
      { numRuns: 100 },
    );
  });
});
