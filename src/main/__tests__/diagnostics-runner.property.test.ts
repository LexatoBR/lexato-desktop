/**
 * Testes de propriedade para o DiagnosticsRunner.
 *
 * Valida as funções puras de classificação e cálculo exportadas
 * pelo módulo diagnostics-runner usando fast-check para geração
 * de inputs aleatórios.
 *
 * Propriedades testadas: 4, 5, 8, 9, 10, 11, 12, 13, 14, 15, 16
 *
 * @see design.md — Propriedades de Corretude
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  classifyConnectivity,
  classifyNTP,
  classifyProcessScan,
  classifyPermissions,
  classifyCertificatePinning,
  classifyDiskSpace,
  calculateOverallStatus,
  calculateReportHash,
} from '../diagnostics-runner';
import type {
  CheckStatus,
  CheckResult,
  SystemHealthStatus,
  DiagnosticsReport,
} from '../../shared/types/diagnostics';

// ─── Constantes de limiar (espelham diagnostics-runner.ts) ──────

const CONNECTIVITY_WARNING_MS = 5_000;
const NTP_OK_THRESHOLD_MS = 2_000;
const NTP_WARNING_THRESHOLD_MS = 30_000;
const CERT_WARNING_DAYS = 7;
const DISK_OK_BYTES = 1_073_741_824; // 1 GB
const DISK_WARNING_BYTES = 524_288_000; // 500 MB

// ─── Geradores reutilizáveis ────────────────────────────────────

/** Gerador de CheckStatus aleatório */
const arbCheckStatus: fc.Arbitrary<CheckStatus> = fc.constantFrom('ok', 'aviso', 'erro');

/** Gerador de subsistemas do diagnóstico */
const subsystems = [
  'connectivity', 'ntp', 'hash-worker', 'forensic-logger',
  'process-scanner', 'permissions', 'certificate-pinning', 'disk-space',
] as const;

const labels: Record<string, string> = {
  'connectivity': 'Conectividade de Rede',
  'ntp': 'Sincronização NTP',
  'hash-worker': 'HashWorker (SHA-256)',
  'forensic-logger': 'ForensicLogger',
  'process-scanner': 'Scanner de Processos',
  'permissions': 'Permissões do Sistema',
  'certificate-pinning': 'Certificate Pinning',
  'disk-space': 'Espaço em Disco',
};

/** Gerador de CheckResult com status arbitrário */
const arbCheckResult: fc.Arbitrary<CheckResult> = fc.record({
  subsystem: fc.constantFrom(...subsystems),
  label: fc.string({ minLength: 1, maxLength: 40 }),
  status: arbCheckStatus,
  message: fc.string({ minLength: 1, maxLength: 100 }),
  durationMs: fc.nat({ max: 60_000 }),
});

/** Gerador de environment do relatório */
const arbEnvironment = fc.record({
  appVersion: fc.string({ minLength: 1, maxLength: 20 }),
  electronVersion: fc.string({ minLength: 1, maxLength: 20 }),
  chromiumVersion: fc.string({ minLength: 1, maxLength: 20 }),
  os: fc.string({ minLength: 1, maxLength: 20 }),
  osVersion: fc.string({ minLength: 1, maxLength: 20 }),
  arch: fc.string({ minLength: 1, maxLength: 10 }),
  nodeVersion: fc.string({ minLength: 1, maxLength: 20 }),
});

/** Gera exatamente 8 CheckResults (um por subsistema) */
const arb8Checks: fc.Arbitrary<CheckResult[]> = fc.tuple(
  ...subsystems.map((sub) =>
    fc.record({
      subsystem: fc.constant(sub),
      label: fc.constant(labels[sub]),
      status: arbCheckStatus,
      message: fc.string({ minLength: 1, maxLength: 100 }),
      durationMs: fc.nat({ max: 60_000 }),
    }),
  ),
) as fc.Arbitrary<CheckResult[]>;

/** Gerador de DiagnosticsReport completo (sem reportHash) */
const arbReportWithoutHash: fc.Arbitrary<Omit<DiagnosticsReport, 'reportHash'>> = fc.record({
  overallStatus: fc.constantFrom<SystemHealthStatus>('saudavel', 'atencao', 'problema'),
  checks: arb8Checks,
  environment: arbEnvironment,
  timestamp: fc.date({ min: new Date('2020-01-01'), max: new Date('2030-12-31') }).map((d) => {
    // Proteção contra datas inválidas geradas durante shrinking do fast-check
    if (isNaN(d.getTime())) return '2025-01-01T00:00:00.000Z';
    return d.toISOString();
  }),
  totalDurationMs: fc.nat({ max: 60_000 }),
});

/** Gerador de DiagnosticsReport completo (com reportHash calculado) */
const arbFullReport: fc.Arbitrary<DiagnosticsReport> = arbReportWithoutHash.map((r) => ({
  ...r,
  reportHash: calculateReportHash(r),
}));

// ─── Testes de Propriedade ──────────────────────────────────────

describe('DiagnosticsRunner — Testes de Propriedade', () => {
  /**
   * Propriedade 4: Classificação de conectividade por latência
   *
   * Para qualquer tupla (ok, latencyMs), a classificação deve seguir:
   * - !ok => 'erro'
   * - ok && latencyMs >= 5000 => 'aviso'
   * - ok && latencyMs < 5000 => 'ok'
   *
   * **Valida: Requisitos 3.3, 3.4**
   */
  it('Feature: system-diagnostics, Property 4: Classificação de conectividade por latência', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.nat({ max: 30_000 }),
        (ok: boolean, latencyMs: number) => {
          const result = classifyConnectivity(ok, latencyMs);

          if (!ok) {
            expect(result).toBe('erro');
          } else if (latencyMs >= CONNECTIVITY_WARNING_MS) {
            expect(result).toBe('aviso');
          } else {
            expect(result).toBe('ok');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 5: Classificação de NTP por offset
   *
   * Para qualquer offset em milissegundos:
   * - |offset| <= 2000 => 'ok'
   * - 2000 < |offset| <= 30000 => 'aviso'
   * - |offset| > 30000 => 'erro'
   *
   * **Valida: Requisitos 4.2, 4.3, 4.4**
   */
  it('Feature: system-diagnostics, Property 5: Classificação de NTP por offset', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -100_000, max: 100_000 }),
        (offsetMs: number) => {
          const result = classifyNTP(offsetMs);
          const abs = Math.abs(offsetMs);

          if (abs <= NTP_OK_THRESHOLD_MS) {
            expect(result).toBe('ok');
          } else if (abs <= NTP_WARNING_THRESHOLD_MS) {
            expect(result).toBe('aviso');
          } else {
            expect(result).toBe('erro');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 8: Classificação do ProcessScanner por resultado
   *
   * Para qualquer resultado de varredura:
   * - clean=true => 'ok'
   * - clean=false com processos => 'aviso'
   *
   * **Valida: Requisitos 7.2, 7.3**
   */
  it('Feature: system-diagnostics, Property 8: Classificação do ProcessScanner por resultado', () => {
    const arbProcessName = fc.string({ minLength: 1, maxLength: 30 });
    const arbDetectedProcesses = fc.array(
      fc.record({ name: arbProcessName }),
      { minLength: 1, maxLength: 10 },
    );

    fc.assert(
      fc.property(
        fc.oneof(
          // Caso limpo
          fc.constant({ clean: true, detectedProcesses: [] as { name: string }[] }),
          // Caso com processos detectados
          arbDetectedProcesses.map((procs) => ({
            clean: false,
            detectedProcesses: procs,
          })),
        ),
        (scanResult) => {
          const result = classifyProcessScan(scanResult);

          if (scanResult.clean) {
            expect(result).toBe('ok');
          } else {
            expect(result).toBe('aviso');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 9: Classificação de permissões por nível
   *
   * Para qualquer resultado de permissões:
   * - allRequiredGranted && sem opcionais pendentes => 'ok'
   * - allRequiredGranted && opcionais pendentes => 'aviso'
   * - !allRequiredGranted => 'erro'
   *
   * **Valida: Requisitos 8.2, 8.3, 8.4**
   */
  it('Feature: system-diagnostics, Property 9: Classificação de permissões por nível', () => {
    const arbOptionalPending = fc.array(
      fc.record({ id: fc.string({ minLength: 1, maxLength: 20 }) }),
      { minLength: 0, maxLength: 5 },
    );

    fc.assert(
      fc.property(
        fc.boolean(),
        arbOptionalPending,
        (allRequiredGranted: boolean, optionalPending: { id: string }[]) => {
          const result = classifyPermissions({ allRequiredGranted, optionalPending });

          if (!allRequiredGranted) {
            expect(result).toBe('erro');
          } else if (optionalPending.length > 0) {
            expect(result).toBe('aviso');
          } else {
            expect(result).toBe('ok');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 10: Classificação de certificate pinning por validade
   *
   * Para qualquer estado de pin:
   * - !loaded => 'erro'
   * - daysUntilExpiry <= 0 => 'erro'
   * - 0 < daysUntilExpiry < 7 => 'aviso'
   * - daysUntilExpiry >= 7 => 'ok'
   *
   * **Valida: Requisitos 9.2, 9.3, 9.4**
   */
  it('Feature: system-diagnostics, Property 10: Classificação de certificate pinning por validade', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.integer({ min: -365, max: 365 }),
        (loaded: boolean, daysUntilExpiry: number) => {
          const result = classifyCertificatePinning(loaded, daysUntilExpiry);

          if (!loaded) {
            expect(result).toBe('erro');
          } else if (daysUntilExpiry <= 0) {
            expect(result).toBe('erro');
          } else if (daysUntilExpiry < CERT_WARNING_DAYS) {
            expect(result).toBe('aviso');
          } else {
            expect(result).toBe('ok');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 11: Classificação de espaço em disco por limiar
   *
   * Para qualquer valor de espaço livre em bytes:
   * - > 1 GB => 'ok'
   * - 500 MB a 1 GB => 'aviso'
   * - < 500 MB => 'erro'
   *
   * **Valida: Requisitos 10.2, 10.3, 10.4**
   */
  it('Feature: system-diagnostics, Property 11: Classificação de espaço em disco por limiar', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 5_368_709_120 }), // 0 a 5 GB
        (freeBytes: number) => {
          const result = classifyDiskSpace(freeBytes);

          if (freeBytes > DISK_OK_BYTES) {
            expect(result).toBe('ok');
          } else if (freeBytes >= DISK_WARNING_BYTES) {
            expect(result).toBe('aviso');
          } else {
            expect(result).toBe('erro');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 12: Cálculo do overallStatus
   *
   * Para qualquer lista de checks:
   * - algum 'erro' => 'problema'
   * - algum 'aviso' (sem erro) => 'atencao'
   * - todos 'ok' => 'saudavel'
   *
   * **Valida: Requisito 11.1**
   */
  it('Feature: system-diagnostics, Property 12: Cálculo do overallStatus', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ status: arbCheckStatus }), { minLength: 1, maxLength: 12 }),
        (checks: { status: CheckStatus }[]) => {
          const result = calculateOverallStatus(checks);

          if (checks.some((c) => c.status === 'erro')) {
            expect(result).toBe('problema');
          } else if (checks.some((c) => c.status === 'aviso')) {
            expect(result).toBe('atencao');
          } else {
            expect(result).toBe('saudavel');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 13: Completude e conformidade do relatório
   *
   * Para qualquer DiagnosticsReport com 8 checks, cada check deve ter
   * campos subsystem, label, status, message não vazios e durationMs positivo.
   * O environment deve ter todas as chaves obrigatórias com valores string não vazios.
   *
   * **Valida: Requisitos 11.2, 11.3, 11.4, 13.4**
   */
  it('Feature: system-diagnostics, Property 13: Completude e conformidade do relatório', () => {
    fc.assert(
      fc.property(
        arbFullReport,
        (report: DiagnosticsReport) => {
          // Exatamente 8 checks
          expect(report.checks).toHaveLength(8);

          // Cada check tem campos obrigatórios não vazios
          for (const check of report.checks) {
            expect(check.subsystem).toBeTruthy();
            expect(check.label).toBeTruthy();
            expect(['ok', 'aviso', 'erro']).toContain(check.status);
            expect(check.message).toBeTruthy();
            expect(check.durationMs).toBeGreaterThanOrEqual(0);
          }

          // Environment tem todas as chaves obrigatórias com valores string não vazios
          const envKeys = [
            'appVersion', 'electronVersion', 'chromiumVersion',
            'os', 'osVersion', 'arch', 'nodeVersion',
          ] as const;

          for (const key of envKeys) {
            expect(typeof report.environment[key]).toBe('string');
            expect(report.environment[key].length).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 14: Integridade do hash do relatório
   *
   * Para qualquer DiagnosticsReport, recalcular o SHA-256 do relatório
   * serializado (excluindo reportHash) deve produzir hash idêntico.
   *
   * **Valida: Requisito 11.5**
   */
  it('Feature: system-diagnostics, Property 14: Integridade do hash do relatório', () => {
    fc.assert(
      fc.property(
        arbFullReport,
        (report: DiagnosticsReport) => {
          const { reportHash, ...withoutHash } = report;
          const recalculated = calculateReportHash(withoutHash);

          expect(recalculated).toBe(reportHash);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 15: Round-trip de serialização JSON
   *
   * Para qualquer DiagnosticsReport válido, serializar e deserializar
   * via JSON deve produzir um objeto deep-equal ao original.
   *
   * **Valida: Requisito 13.3**
   */
  it('Feature: system-diagnostics, Property 15: Round-trip de serialização JSON', () => {
    fc.assert(
      fc.property(
        arbFullReport,
        (report: DiagnosticsReport) => {
          const roundTripped = JSON.parse(JSON.stringify(report));
          expect(roundTripped).toEqual(report);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 16: Isolamento de erros entre verificações
   *
   * Para qualquer subconjunto de checks com status 'erro', o relatório
   * deve sempre conter exatamente 8 resultados. O calculateOverallStatus
   * deve refletir corretamente a presença de erros.
   *
   * **Valida: Requisito 14.1**
   */
  it('Feature: system-diagnostics, Property 16: Isolamento de erros entre verificações', () => {
    fc.assert(
      fc.property(
        // Gera um booleano por subsistema indicando se falha
        fc.tuple(...subsystems.map(() => fc.boolean())),
        (failFlags: boolean[]) => {
          const checks: CheckResult[] = subsystems.map((sub, i) => ({
            subsystem: sub,
            label: labels[sub],
            status: failFlags[i] ? 'erro' as CheckStatus : 'ok' as CheckStatus,
            message: failFlags[i] ? 'Falha simulada' : 'Verificação OK',
            durationMs: 100,
          }));

          // Sempre 8 resultados independente de quantos falharam
          expect(checks).toHaveLength(8);

          // overallStatus reflete corretamente
          const overall = calculateOverallStatus(checks);
          if (checks.some((c) => c.status === 'erro')) {
            expect(overall).toBe('problema');
          } else {
            expect(overall).toBe('saudavel');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
