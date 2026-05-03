/**
 * Teste de propriedade para classifyServiceLatency.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 4: classifyServiceLatency respeita limiares de latência
 *
 * Verifica que para qualquer par (ok, latencyMs) com latencyMs >= 0,
 * classifyServiceLatency retorna o status correto conforme os limiares.
 *
 * **Validates: Requirements 9.2, 9.3, 9.4**
 *
 * @see design.md — Property 4
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { classifyServiceLatency } from '../diagnostics-runner';

/** Limiar de latência para status 'ok' (ms) */
const LATENCY_OK_MS = 1_000;

/** Limiar de latência para status 'erro' (ms) */
const LATENCY_WARNING_MS = 3_000;

describe('classifyServiceLatency — Teste de Propriedade', () => {
  /**
   * Property 4: classifyServiceLatency respeita limiares de latência
   *
   * Para qualquer par (ok: boolean, latencyMs: number) com latencyMs >= 0:
   * - ok=false => 'erro'
   * - ok=true && latencyMs >= 3000 => 'erro'
   * - ok=true && 1000 <= latencyMs < 3000 => 'aviso'
   * - ok=true && latencyMs < 1000 => 'ok'
   *
   * **Validates: Requirements 9.2, 9.3, 9.4**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 4: classifyServiceLatency respeita limiares de latência', () => {
    // Feature: autoupdate-diagnostics-redesign, Property 4: classifyServiceLatency respeita limiares
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.nat({ max: 10_000 }),
        (ok: boolean, latencyMs: number) => {
          const result = classifyServiceLatency(ok, latencyMs);

          if (!ok) {
            expect(result).toBe('erro');
          } else if (latencyMs >= LATENCY_WARNING_MS) {
            expect(result).toBe('erro');
          } else if (latencyMs >= LATENCY_OK_MS) {
            expect(result).toBe('aviso');
          } else {
            expect(result).toBe('ok');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
