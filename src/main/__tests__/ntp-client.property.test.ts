/**
 * Teste de propriedade para o NTPClient.
 *
 * Propriedade 1: Consistência de offset NTP
 * Para qualquer offset calculado, `getAdjustedTimestamp()` deve retornar
 * timestamp = Date.now() + offset (dentro de tolerância de execução).
 *
 * **Valida: Requisitos 4.13, 4.14, 4.15**
 *
 * @see design.md — NTPClient interface
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';

vi.mock('dgram', () => ({ createSocket: vi.fn() }));
vi.mock('dns', () => ({
  lookup: vi.fn((_h: string, _f: number, cb: (e: Error | null, a: string) => void) => cb(null, '127.0.0.1')),
}));

import { NTPClient } from '../ntp-client';

/** Tolerância em ms para diferença causada pelo tempo de execução */
const TOLERANCE_MS = 50;

describe('NTPClient — Teste de Propriedade', () => {
  beforeEach(() => {
    NTPClient.resetInstance();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Propriedade 1: Consistência de offset NTP
   *
   * Para qualquer offset inteiro no intervalo [-60000ms, +60000ms],
   * `getAdjustedTimestamp()` deve retornar um timestamp que equivale
   * a `Date.now() + offset`, dentro de uma tolerância de execução.
   *
   * **Valida: Requisitos 4.13, 4.14, 4.15**
   */
  it('getAdjustedTimestamp() deve retornar timestamp = Date.now() + offset para qualquer offset', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -60_000, max: 60_000 }),
        (offset: number) => {
          NTPClient.resetInstance();
          const client = NTPClient.getInstance();

          // Injeta o offset diretamente no estado interno para testar a propriedade
          // sem depender do fluxo UDP completo
          (client as unknown as { offset: number }).offset = offset;

          const now = Date.now();
          const adjustedTimestamp = client.getAdjustedTimestamp();
          const adjustedMs = new Date(adjustedTimestamp).getTime();

          const expected = now + offset;
          const diff = Math.abs(adjustedMs - expected);

          // O timestamp ajustado deve estar dentro da tolerância de execução
          expect(diff).toBeLessThanOrEqual(TOLERANCE_MS);

          // O formato deve ser ISO 8601 válido
          expect(adjustedTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        },
      ),
      { numRuns: 200 },
    );
  });
});
