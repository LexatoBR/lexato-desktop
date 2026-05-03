/**
 * Teste de propriedade para histórico de diagnósticos.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 10: Histórico de diagnósticos nunca excede 5 entradas
 *
 * Verifica que para qualquer sequência de N chamadas a saveDiagnosticsReport,
 * o histórico nunca excede 5 entradas e as mais recentes são preservadas.
 *
 * **Validates: Requirements 13.2**
 *
 * @see design.md — Property 10
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  saveDiagnosticsReport,
  getDiagnosticsHistory,
  MAX_HISTORY,
} from '../diagnostics-history';
import type { PersistedDiagnosticsReport } from '../diagnostics-history';

/** Diretório temporário para testes */
let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexato-diag-history-test-'));
});

afterEach(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch { /* ignora */ }
});

/**
 * Gera um relatório de diagnóstico arbitrário para testes.
 */
function reportArbitrary(): fc.Arbitrary<PersistedDiagnosticsReport> {
  return fc.record({
    timestamp: fc.integer({ min: 1704067200000, max: 1798761600000 })
      .map((ms) => new Date(ms).toISOString()),
    status: fc.constantFrom('ok', 'aviso', 'erro'),
    checks: fc.nat({ max: 20 }),
  }) as fc.Arbitrary<PersistedDiagnosticsReport>;
}

describe('Histórico de diagnósticos — Teste de Propriedade', () => {
  /**
   * Property 10: Histórico de diagnósticos nunca excede 5 entradas
   *
   * Para qualquer sequência de N chamadas a saveDiagnosticsReport,
   * o arquivo de histórico deve conter no máximo 5 entradas,
   * com as mais recentes preservadas.
   *
   * **Validates: Requirements 13.2**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 10: Histórico de diagnósticos nunca excede 5 entradas', () => {
    fc.assert(
      fc.property(
        fc.array(reportArbitrary(), { minLength: 1, maxLength: 15 }),
        (reports: PersistedDiagnosticsReport[]) => {
          // Limpa o diretório para cada execução da propriedade
          const historyFile = path.join(tempDir, 'diagnostics-history.json');
          if (fs.existsSync(historyFile)) {
            fs.unlinkSync(historyFile);
          }

          // Salva cada relatório sequencialmente
          for (const report of reports) {
            saveDiagnosticsReport(report, tempDir);
          }

          // Verifica que o histórico nunca excede MAX_HISTORY
          const history = getDiagnosticsHistory(tempDir);
          expect(history.length).toBeLessThanOrEqual(MAX_HISTORY);

          // Verifica que os relatórios mais recentes são preservados
          const expectedCount = Math.min(reports.length, MAX_HISTORY);
          expect(history.length).toBe(expectedCount);

          // O primeiro item do histórico deve ser o último relatório salvo
          if (reports.length > 0) {
            expect(history[0].timestamp).toBe(reports[reports.length - 1].timestamp);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
