/**
 * Testes de propriedade (PBT) para o mapeamento de rotas do FlowProgressIndicator.
 *
 * **Valida: Requisitos 6.1, 6.5**
 * Property 2: Mapeamento rota para etapa determinístico e completo
 *
 * Para qualquer `AppRoute` do fluxo (`pre-capture`, `capture`, `preview`,
 * `processing`), `getFlowStepIndex` retorna inteiro em [0, 3].
 * Para `onboarding`, retorna -1.
 * Mapeamento bijetivo: rotas distintas do fluxo mapeiam para índices distintos.
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { getFlowStepIndex } from '../FlowProgressIndicator';
import type { AppRoute } from '../../../stores/navigation-store';

/** Rotas que fazem parte do fluxo de captura */
const FLOW_ROUTES: AppRoute[] = ['pre-capture', 'capture', 'preview', 'processing'];

describe('Property 2: Mapeamento rota para etapa determinístico e completo', () => {
  /**
   * **Validates: Requirements 6.1, 6.5**
   *
   * Para qualquer rota do fluxo, o índice retornado está em [0, 3].
   */
  it('rotas do fluxo mapeiam para índices no intervalo [0, 3]', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FLOW_ROUTES),
        (route) => {
          const index = getFlowStepIndex(route);
          expect(index).toBeGreaterThanOrEqual(0);
          expect(index).toBeLessThanOrEqual(3);
          expect(Number.isInteger(index)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 6.5**
   *
   * A rota `onboarding` retorna -1 (não faz parte do fluxo).
   */
  it('rota onboarding retorna -1', () => {
    fc.assert(
      fc.property(
        fc.constant('onboarding' as AppRoute),
        (route) => {
          const index = getFlowStepIndex(route);
          expect(index).toBe(-1);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 6.1**
   *
   * Mapeamento bijetivo: rotas distintas do fluxo mapeiam para índices distintos.
   */
  it('rotas distintas do fluxo mapeiam para índices distintos (bijeção)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FLOW_ROUTES),
        fc.constantFrom(...FLOW_ROUTES),
        (routeA, routeB) => {
          if (routeA === routeB) return; // Pula pares iguais

          const indexA = getFlowStepIndex(routeA);
          const indexB = getFlowStepIndex(routeB);

          expect(indexA).not.toBe(indexB);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 6.1**
   *
   * O mapeamento é determinístico: mesma rota sempre retorna o mesmo índice.
   */
  it('mapeamento é determinístico — mesma rota retorna mesmo índice', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FLOW_ROUTES, 'onboarding' as AppRoute),
        (route) => {
          const index1 = getFlowStepIndex(route);
          const index2 = getFlowStepIndex(route);
          expect(index1).toBe(index2);
        },
      ),
      { numRuns: 100 },
    );
  });
});
