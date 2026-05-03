/**
 * Teste de propriedade: remoção de frame reduz a lista corretamente.
 *
 * Feature: approval-page-ux-polish, Property 3: Remoção de frame reduz a lista corretamente
 *
 * Para qualquer lista de frames com pelo menos um elemento e qualquer frame
 * selecionado dessa lista, chamar removeFrame(frameId) deve resultar em uma
 * lista que não contém mais o frame removido e cujo tamanho é exatamente
 * um a menos que o original.
 *
 * Teste puro sobre useFrameStore (sem DOM).
 *
 * Valida: Requisito 2.2
 */
import { describe, it, expect, beforeEach } from 'vitest';
import fc from 'fast-check';
import { useFrameStore } from '../stores/frame-store';

// ─── Arbitraries ────────────────────────────────────────────────

/**
 * Arbitrary para gerar um frame válido com campos obrigatórios.
 * Usa UUID para garantir unicidade de IDs entre frames.
 */
const frameArbitrary = fc.record({
  id: fc.uuid(),
  timestamp: fc.double({ min: 0, max: 3600, noNaN: true }).map((t) => Math.round(t * 100) / 100),
  selectedAt: fc.constant(new Date().toISOString()),
  selectedBy: fc.constant('desktop-user'),
  isAutomatic: fc.boolean(),
});

/**
 * Arbitrary para gerar listas não vazias de frames com IDs únicos.
 * Limita a 30 frames para manter os testes rápidos.
 */
const uniqueFramesArbitrary = fc
  .array(frameArbitrary, { minLength: 1, maxLength: 30 })
  .map((frames) => {
    const seen = new Set<string>();
    return frames.filter((f) => {
      if (seen.has(f.id)) return false;
      seen.add(f.id);
      return true;
    });
  })
  .filter((frames) => frames.length > 0);

// ─── Testes de Propriedade ──────────────────────────────────────

describe('FrameStore — Propriedade 3: Remoção de frame reduz a lista corretamente', () => {
  beforeEach(() => {
    useFrameStore.getState().reset();
  });

  /**
   * Feature: approval-page-ux-polish, Property 3: Remoção de frame reduz a lista corretamente
   *
   * Validates: Requirements 2.2
   */
  it('removeFrame reduz o tamanho em 1 e elimina o frame removido', () => {
    fc.assert(
      fc.property(
        uniqueFramesArbitrary.chain((frames) =>
          fc.record({
            frames: fc.constant(frames),
            // Seleciona um índice aleatório dentro da lista gerada
            targetIndex: fc.integer({ min: 0, max: frames.length - 1 }),
          }),
        ),
        ({ frames, targetIndex }) => {
          // Arrange — popular o store com os frames gerados
          useFrameStore.getState().reset();
          useFrameStore.setState({
            frames,
            mode: 'manual',
            limits: { maxFrames: 100, minIntervalSeconds: 0.5 },
          });

          const originalLength = frames.length;
          const targetFrame = frames[targetIndex];

          // Act — remover o frame selecionado
          useFrameStore.getState().removeFrame(targetFrame.id);

          // Assert
          const updatedFrames = useFrameStore.getState().frames;

          // O tamanho deve ser exatamente n-1
          expect(updatedFrames.length).toBe(originalLength - 1);

          // O frame removido não deve estar presente
          const removedStillPresent = updatedFrames.some((f) => f.id === targetFrame.id);
          expect(removedStillPresent).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
