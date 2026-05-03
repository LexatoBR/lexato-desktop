/**
 * Testes de propriedade (PBT) para a geometria do RippleEffect.
 *
 * **Valida: Requisito 2.3**
 * Property 1: Geometria do ripple garante cobertura total
 *
 * Para quaisquer dimensões positivas de container e coordenadas de clique
 * dentro do container, `calculateRippleGeometry` deve retornar escala tal
 * que o raio final cubra a distância máxima de qualquer canto ao ponto de
 * clique. `calculateRippleTranslation` deve retornar coordenadas de início
 * dentro dos limites do container.
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import {
  calculateRippleGeometry,
  calculateRippleTranslation,
} from '../RippleEffect';

describe('Property 1: Geometria do ripple garante cobertura total', () => {
  /**
   * **Validates: Requirements 2.3**
   *
   * Para quaisquer dimensões positivas de container, o raio final do ripple
   * (initialSize * scale / 2) deve ser >= à distância máxima de qualquer
   * canto do container ao centro do ripple.
   */
  it('raio final do ripple cobre a distância máxima de qualquer canto ao centro', () => {
    fc.assert(
      fc.property(
        // Dimensões positivas do container (mínimo 6px para garantir initialSize > 0,
        // pois initialSize = Math.floor(maxDim * 0.2) e Math.floor(5 * 0.2) = 1)
        fc.float({ min: 6, max: 2000, noNaN: true }),
        fc.float({ min: 6, max: 2000, noNaN: true }),
        (width, height) => {
          const { initialSize, scale } = calculateRippleGeometry(width, height);

          // initialSize deve ser positivo para containers com dimensões >= 6px
          expect(initialSize).toBeGreaterThan(0);
          // scale deve ser >= 1 (ripple cresce, não encolhe)
          expect(scale).toBeGreaterThanOrEqual(1);

          // Raio final do ripple
          const finalRadius = (initialSize * scale) / 2;

          // Diagonal do container — distância máxima possível de qualquer canto ao centro
          const diagonal = Math.sqrt(width ** 2 + height ** 2);

          // O raio final deve cobrir pelo menos metade da diagonal
          // (pior caso: clique no canto, ripple precisa alcançar o canto oposto)
          expect(finalRadius).toBeGreaterThanOrEqual(diagonal / 2);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 2.3**
   *
   * A duração da animação deve ser positiva e limitada a um intervalo razoável.
   */
  it('duração da animação é positiva e limitada entre 400ms e 1000ms', () => {
    fc.assert(
      fc.property(
        fc.float({ min: 1, max: 2000, noNaN: true }),
        fc.float({ min: 1, max: 2000, noNaN: true }),
        (width, height) => {
          const { duration } = calculateRippleGeometry(width, height);
          expect(duration).toBeGreaterThanOrEqual(400);
          expect(duration).toBeLessThanOrEqual(1000);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 2.3**
   *
   * Para quaisquer coordenadas de clique dentro do container,
   * `calculateRippleTranslation` deve retornar coordenadas de fim (endX, endY)
   * que centralizam o ripple no container.
   */
  it('coordenadas finais do ripple centralizam no container', () => {
    fc.assert(
      fc.property(
        fc.float({ min: 1, max: 2000, noNaN: true }),
        fc.float({ min: 1, max: 2000, noNaN: true }),
        fc.float({ min: 0, max: 1, noNaN: true }),
        fc.float({ min: 0, max: 1, noNaN: true }),
        (width, height, clickXRatio, clickYRatio) => {
          const clickX = clickXRatio * width;
          const clickY = clickYRatio * height;
          const { initialSize } = calculateRippleGeometry(width, height);

          if (initialSize <= 0) return; // Pula containers muito pequenos

          const { endX, endY } = calculateRippleTranslation(
            clickX,
            clickY,
            width,
            height,
            initialSize,
          );

          // endX e endY devem centralizar o ripple no container
          const expectedEndX = (width - initialSize) / 2;
          const expectedEndY = (height - initialSize) / 2;

          expect(endX).toBeCloseTo(expectedEndX, 5);
          expect(endY).toBeCloseTo(expectedEndY, 5);
        },
      ),
      { numRuns: 100 },
    );
  });
});
