/**
 * Teste de propriedade para classifyAutoUpdate.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 5: classifyAutoUpdate respeita estados de atualização
 *
 * Verifica que para qualquer AutoUpdateState válido, classifyAutoUpdate
 * retorna o status correto conforme as regras de prioridade.
 *
 * **Validates: Requirements 10.2, 10.3, 10.4**
 *
 * @see design.md — Property 5
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { classifyAutoUpdate, type AutoUpdateState } from '../diagnostics-runner';

describe('classifyAutoUpdate — Teste de Propriedade', () => {
  /**
   * Property 5: classifyAutoUpdate respeita estados de atualização
   *
   * Para qualquer AutoUpdateState válido:
   * - currentVersion == latestVersion => 'ok'
   * - latestVersion é null => 'ok'
   * - isMandatory é true (com atualização disponível) => 'erro'
   * - demais casos com atualização disponível => 'aviso'
   *
   * **Validates: Requirements 10.2, 10.3, 10.4**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 5: classifyAutoUpdate respeita estados de atualização', () => {
    // Feature: autoupdate-diagnostics-redesign, Property 5: classifyAutoUpdate respeita estados

    /** Gerador de versão semântica simples */
    const arbVersion = fc.tuple(
      fc.nat({ max: 10 }),
      fc.nat({ max: 20 }),
      fc.nat({ max: 50 }),
    ).map(([major, minor, patch]) => `${major}.${minor}.${patch}`);

    /** Gerador de AutoUpdateState */
    const arbState: fc.Arbitrary<AutoUpdateState> = fc.record({
      currentVersion: arbVersion,
      latestVersion: fc.oneof(arbVersion, fc.constant(null as string | null)),
      isDownloaded: fc.boolean(),
      isMandatory: fc.boolean(),
    });

    fc.assert(
      fc.property(arbState, (state: AutoUpdateState) => {
        const result = classifyAutoUpdate(state);

        if (!state.latestVersion || state.currentVersion === state.latestVersion) {
          expect(result).toBe('ok');
        } else if (state.isMandatory) {
          expect(result).toBe('erro');
        } else {
          expect(result).toBe('aviso');
        }
      }),
      { numRuns: 100 },
    );
  });
});
