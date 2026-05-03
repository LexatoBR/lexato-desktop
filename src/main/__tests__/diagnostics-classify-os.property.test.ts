/**
 * Teste de propriedade para classifyOS.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 3: classifyOS respeita versões mínimas suportadas
 *
 * Verifica que para qualquer combinação válida de (platform, release, arch),
 * classifyOS retorna o status correto conforme as regras de versão mínima.
 *
 * **Validates: Requirements 8.2, 8.3**
 *
 * @see design.md — Property 3
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { classifyOS, type OSInfo } from '../diagnostics-runner';

describe('classifyOS — Teste de Propriedade', () => {
  /**
   * Property 3: classifyOS respeita versões mínimas suportadas
   *
   * Para qualquer combinação válida de (platform, release, arch):
   * - Windows 10+ (major >= 10) => 'ok'
   * - Windows < 10 => 'aviso'
   * - macOS Darwin 21+ (major >= 21) => 'ok'
   * - macOS Darwin < 21 => 'aviso'
   * - Linux qualquer => 'ok'
   *
   * **Validates: Requirements 8.2, 8.3**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 3: classifyOS respeita versões mínimas suportadas', () => {
    // Feature: autoupdate-diagnostics-redesign, Property 3: classifyOS respeita versões mínimas

    const arbArch = fc.constantFrom('x64', 'arm64');

    // Gerador de OSInfo para Windows com versão válida
    const arbWindowsOK: fc.Arbitrary<OSInfo> = fc.record({
      platform: fc.constant('win32'),
      release: fc.integer({ min: 10, max: 20 }).chain((major) =>
        fc.tuple(fc.nat({ max: 9 }), fc.nat({ max: 99999 })).map(
          ([minor, build]) => `${major}.${minor}.${build}`,
        ),
      ),
      arch: arbArch,
    });

    const arbWindowsOld: fc.Arbitrary<OSInfo> = fc.record({
      platform: fc.constant('win32'),
      release: fc.integer({ min: 1, max: 9 }).chain((major) =>
        fc.tuple(fc.nat({ max: 9 }), fc.nat({ max: 99999 })).map(
          ([minor, build]) => `${major}.${minor}.${build}`,
        ),
      ),
      arch: arbArch,
    });

    // Gerador de OSInfo para macOS com Darwin >= 21
    const arbMacOSOK: fc.Arbitrary<OSInfo> = fc.record({
      platform: fc.constant('darwin'),
      release: fc.integer({ min: 21, max: 30 }).chain((major) =>
        fc.tuple(fc.nat({ max: 9 }), fc.nat({ max: 9 })).map(
          ([minor, patch]) => `${major}.${minor}.${patch}`,
        ),
      ),
      arch: arbArch,
    });

    const arbMacOSOld: fc.Arbitrary<OSInfo> = fc.record({
      platform: fc.constant('darwin'),
      release: fc.integer({ min: 1, max: 20 }).chain((major) =>
        fc.tuple(fc.nat({ max: 9 }), fc.nat({ max: 9 })).map(
          ([minor, patch]) => `${major}.${minor}.${patch}`,
        ),
      ),
      arch: arbArch,
    });

    // Gerador de OSInfo para Linux (sempre ok)
    const arbLinux: fc.Arbitrary<OSInfo> = fc.record({
      platform: fc.constant('linux'),
      release: fc.tuple(fc.nat({ max: 10 }), fc.nat({ max: 99 }), fc.nat({ max: 999 })).map(
        ([major, minor, patch]) => `${major}.${minor}.${patch}`,
      ),
      arch: arbArch,
    });

    // Testa Windows compatível => 'ok'
    fc.assert(
      fc.property(arbWindowsOK, (info: OSInfo) => {
        expect(classifyOS(info)).toBe('ok');
      }),
      { numRuns: 100 },
    );

    // Testa Windows antigo => 'aviso'
    fc.assert(
      fc.property(arbWindowsOld, (info: OSInfo) => {
        expect(classifyOS(info)).toBe('aviso');
      }),
      { numRuns: 100 },
    );

    // Testa macOS compatível => 'ok'
    fc.assert(
      fc.property(arbMacOSOK, (info: OSInfo) => {
        expect(classifyOS(info)).toBe('ok');
      }),
      { numRuns: 100 },
    );

    // Testa macOS antigo => 'aviso'
    fc.assert(
      fc.property(arbMacOSOld, (info: OSInfo) => {
        expect(classifyOS(info)).toBe('aviso');
      }),
      { numRuns: 100 },
    );

    // Testa Linux => sempre 'ok'
    fc.assert(
      fc.property(arbLinux, (info: OSInfo) => {
        expect(classifyOS(info)).toBe('ok');
      }),
      { numRuns: 100 },
    );
  });
});
