/**
 * Teste de propriedade P10: ProcessScanner aguarda verificação de hash e codesign.
 *
 * Feature: audit-v4-production-readiness, Property 10: Await hash/codesign no ProcessScanner
 *
 * Verifica que matchProcesses() retorna executableHash (hex 64 chars ou undefined)
 * e codesignValid (boolean | null) para cada processo detectado.
 *
 * @see .kiro/specs/audit-v4-production-readiness/design.md
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('util', () => ({
  promisify: (fn: unknown) => fn,
}));

// Mock fs/promises para controlar computeExecutableHash
vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
}));

import { ProcessScanner, type ProcessPattern } from '../process-scanner';
import { readFile } from 'fs/promises';

const mockReadFile = vi.mocked(readFile);

describe('Feature: audit-v4-production-readiness, Property 10: Await hash/codesign', () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network unavailable')));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  /**
   * Property 10: Para qualquer processo detectado na blacklist, executableHash
   * deve ser string hex de 64 chars ou undefined (timeout), e codesignValid
   * deve ser boolean | null em macOS.
   *
   * Validates: Requisitos 7.1, 7.2, 7.3
   */
  it('executableHash é hex 64 chars ou undefined, codesignValid é boolean|null', async () => {
    // Simula plataforma Linux para evitar codesign
    Object.defineProperty(process, 'platform', { value: 'linux' });

    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            name: fc.constantFrom('obs64.exe', 'bandicam.exe', 'sharex.exe'),
            pid: fc.integer({ min: 1, max: 65535 }),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        fc.boolean(), // hashSucceeds — controla se o hash retorna ou falha
        async (processes, hashSucceeds) => {
          const scanner = new ProcessScanner();

          if (hashSucceeds) {
            // Simula leitura de arquivo bem-sucedida — retorna buffer fixo
            mockReadFile.mockResolvedValue(Buffer.from('fake-executable-content') as never);
          } else {
            // Simula arquivo inacessível
            mockReadFile.mockRejectedValue(new Error('ENOENT'));
          }

          const patterns: ProcessPattern[] = [
            { name: 'obs64\\.exe', category: 'screen_recorder', description: 'OBS' },
            { name: 'bandicam\\.exe', category: 'screen_recorder', description: 'Bandicam' },
            { name: 'sharex\\.exe', category: 'screen_recorder', description: 'ShareX' },
          ];

          const result = await scanner.matchProcesses(processes, patterns, 'windows');

          // Cada processo detectado deve ter executableHash e codesignValid
          for (const detected of result) {
            if (hashSucceeds) {
              // Hash deve ser string hex de 64 caracteres (SHA-256)
              expect(detected.executableHash).toMatch(/^[a-f0-9]{64}$/);
            } else {
              // Hash inacessível — undefined
              expect(detected.executableHash).toBeUndefined();
            }

            // Em Linux, codesignValid deve ser null (não aplicável)
            expect(detected.codesignValid).toBeNull();
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Caso concreto: em macOS, codesignValid deve ser boolean ou null.
   */
  it('em macOS, codesignValid é boolean ou null', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });

    const scanner = new ProcessScanner();
    mockReadFile.mockResolvedValue(Buffer.from('fake-content') as never);

    // Mock execFile para codesign — simula verificação bem-sucedida
    const { execFile } = await import('child_process');
    const mockExecFile = vi.mocked(execFile);
    mockExecFile.mockResolvedValue({ stdout: '', stderr: '' } as never);

    const processes = [{ name: 'OBS', pid: 100 }];
    const patterns: ProcessPattern[] = [
      { name: 'OBS', category: 'screen_recorder', description: 'OBS Studio' },
    ];

    const result = await scanner.matchProcesses(processes, patterns, 'macos');

    expect(result).toHaveLength(1);
    // codesignValid deve ser true, false ou null — nunca undefined
    expect([true, false, null]).toContain(result[0].codesignValid);
  });
});
