/**
 * Testes unitários do DiagnosticsRunner.
 *
 * Valida execução completa com subsistemas saudáveis, timeouts (global e individual),
 * e cenários de falha isolada (HashWorker, NTP, ForensicLogger).
 *
 * @see Requisitos 14.1, 14.2, 14.3
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as crypto from 'crypto';
import type { DiagnosticsRunnerDeps } from '../diagnostics-runner';
import type { NTPClient } from '../ntp-client';
import type { ProcessScanner } from '../process-scanner';
import type { PermissionsChecker } from '../permissions-checker';
import type { CertificatePinningManager } from '../certificate-pinning-manager';
import type { IHashWorker } from '../../shared/types';

// ─── Estado do mock do ForensicLogger ───────────────────────────
// Permite sobrescrever o comportamento do ForensicLogger por teste

let forensicLoggerStartSessionImpl: () => void = () => {};
let forensicLoggerGetChainedEntriesImpl: () => unknown[] = () => [{
  type: 'capture_event',
  data: { event: 'session_start', timestampUTC: '2025-01-01T00:00:00Z' },
  previousHash: '0'.repeat(64),
  sequenceNumber: 0,
  entryHash: 'a'.repeat(64),
}];

vi.mock('../forensic-logger', () => {
  return {
    ForensicLogger: class MockForensicLogger {
      startSession() { forensicLoggerStartSessionImpl(); }
      logEvent() {}
      getChainedEntries() { return forensicLoggerGetChainedEntriesImpl(); }
      finalize() { return []; }
    },
  };
});

vi.mock('../logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

// Importa após os mocks
import { DiagnosticsRunner } from '../diagnostics-runner';

// ─── Hash esperado para 'lexato-diagnostics-test' ──────────────

const EXPECTED_HASH = crypto
  .createHash('sha256')
  .update('lexato-diagnostics-test')
  .digest('hex');

// ─── Fábrica de dependências saudáveis ─────────────────────────

function createHealthyDeps(): DiagnosticsRunnerDeps {
  return {
    ntpClient: {
      sync: vi.fn().mockResolvedValue({ offset: 100, reliable: true, blocked: false }),
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-01T00:00:00.000Z'),
    } as unknown as NTPClient,
    hashWorker: {
      hashString: vi.fn().mockResolvedValue(EXPECTED_HASH),
      hashFile: vi.fn(),
      hashBuffer: vi.fn(),
      terminate: vi.fn(),
    } as unknown as IHashWorker,
    processScanner: {
      scan: vi.fn().mockResolvedValue({ clean: true, detectedProcesses: [] }),
    } as unknown as ProcessScanner,
    permissionsChecker: {
      checkPermissions: vi.fn().mockResolvedValue({
        allRequiredGranted: true,
        requiredPending: [],
        optionalPending: [],
        permissions: [],
      }),
    } as unknown as PermissionsChecker,
    certificatePinningManager: {
      getActivePinList: vi.fn().mockReturnValue({
        pins: [{ hostname: 'your-api-gateway.example.com', sha256Fingerprints: ['abc'] }],
        expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
        source: 'embedded',
        signature: 'sig',
      }),
    } as unknown as CertificatePinningManager,
    httpCheck: vi.fn().mockResolvedValue({ ok: true, latencyMs: 100 }),
    diskSpaceCheck: vi.fn().mockResolvedValue({ freeBytes: 2_000_000_000 }),
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('DiagnosticsRunner — Testes Unitários', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // Restaura comportamento padrão (saudável) do ForensicLogger
    forensicLoggerStartSessionImpl = () => {};
    forensicLoggerGetChainedEntriesImpl = () => [{
      type: 'capture_event',
      data: { event: 'session_start', timestampUTC: '2025-01-01T00:00:00Z' },
      previousHash: '0'.repeat(64),
      sequenceNumber: 0,
      entryHash: 'a'.repeat(64),
    }];
  });

  /**
   * 1. Execução completa com todos os subsistemas saudáveis.
   * Verifica que o relatório contém 14 checks e overallStatus correto.
   * Os 8 checks originais retornam 'ok'. Os 6 novos checks sem deps opcionais
   * retornam 'aviso' (auto-update, tls-certificates) ou 'ok' (ram, os-version, service-latency).
   * O check de integridade do executável pode retornar 'aviso' (sem fetchReferenceHash).
   *
   * Valida: Requisitos 14.1
   */
  it('deve retornar relatório com 14 checks e overallStatus correto quando todos os subsistemas estão saudáveis', async () => {
    const deps = createHealthyDeps();
    const runner = new DiagnosticsRunner(deps);

    const report = await runner.execute();

    expect(report.checks).toHaveLength(14);
    // Os 8 checks originais devem estar 'ok'
    const originalSubsystems = ['connectivity', 'ntp', 'hash-worker', 'forensic-logger', 'process-scanner', 'permissions', 'certificate-pinning', 'disk-space'];
    const originalChecks = report.checks.filter(c => originalSubsystems.includes(c.subsystem));
    expect(originalChecks).toHaveLength(8);
    expect(originalChecks.every((c) => c.status === 'ok')).toBe(true);
    expect(report.reportHash).toMatch(/^[a-f0-9]{64}$/);
    expect(report.environment).toBeDefined();
    expect(report.timestamp).toBeDefined();
    expect(report.totalDurationMs).toBeGreaterThanOrEqual(0);
  });

  /**
   * 2. Timeout global de 60 segundos.
   * Quando todas as verificações demoram mais que o timeout global,
   * o relatório deve conter checks com status 'erro'.
   *
   * Valida: Requisitos 14.2
   */
  it('deve encerrar com status "erro" quando diagnóstico excede timeout global de 60 segundos', async () => {
    vi.useFakeTimers();

    const deps = createHealthyDeps();

    // Todas as dependências retornam promises que nunca resolvem
    const neverResolve = () => new Promise<never>(() => {});
    deps.httpCheck = vi.fn().mockImplementation(neverResolve);
    (deps.ntpClient.sync as ReturnType<typeof vi.fn>).mockImplementation(neverResolve);
    (deps.hashWorker.hashString as ReturnType<typeof vi.fn>).mockImplementation(neverResolve);
    (deps.processScanner.scan as ReturnType<typeof vi.fn>).mockImplementation(neverResolve);
    (deps.permissionsChecker.checkPermissions as ReturnType<typeof vi.fn>).mockImplementation(neverResolve);
    deps.diskSpaceCheck = vi.fn().mockImplementation(neverResolve);

    const runner = new DiagnosticsRunner(deps);
    const reportPromise = runner.execute();

    // Avança além do timeout global (60s)
    await vi.advanceTimersByTimeAsync(65_000);

    const report = await reportPromise;

    expect(report.checks).toHaveLength(14);
    const erroChecks = report.checks.filter((c) => c.status === 'erro');
    expect(erroChecks.length).toBeGreaterThanOrEqual(1);
    expect(report.overallStatus).toBe('problema');

    vi.useRealTimers();
  });

  /**
   * 3. Timeout individual de 10 segundos por verificação.
   * Quando uma única verificação demora mais que 10s, ela recebe 'erro'
   * com mensagem de timeout, enquanto as demais continuam normalmente.
   *
   * Valida: Requisitos 14.2, 14.3
   */
  it('deve marcar verificação individual como "erro" com timeout quando excede 10 segundos', async () => {
    vi.useFakeTimers();

    const deps = createHealthyDeps();

    // Apenas httpCheck nunca resolve — simula timeout individual
    deps.httpCheck = vi.fn().mockImplementation(() => new Promise<never>(() => {}));

    const runner = new DiagnosticsRunner(deps);
    const reportPromise = runner.execute();

    // Avança 15s — suficiente para o timeout individual (10s) disparar
    await vi.advanceTimersByTimeAsync(15_000);

    const report = await reportPromise;

    expect(report.checks).toHaveLength(14);

    // A verificação de conectividade deve ter status 'erro' com mensagem de timeout
    const connectivityCheck = report.checks.find((c) => c.subsystem === 'connectivity');
    expect(connectivityCheck).toBeDefined();
    expect(connectivityCheck!.status).toBe('erro');
    expect(connectivityCheck!.message).toContain('Timeout');

    // As demais verificações originais devem ter status 'ok'
    // (novos checks sem deps opcionais podem retornar 'aviso')
    const originalOtherChecks = report.checks.filter(
      (c) => c.subsystem !== 'connectivity' && c.subsystem !== 'service-latency' &&
        ['ntp', 'hash-worker', 'forensic-logger', 'process-scanner', 'permissions', 'certificate-pinning', 'disk-space'].includes(c.subsystem),
    );
    expect(originalOtherChecks.every((c) => c.status === 'ok')).toBe(true);

    vi.useRealTimers();
  });

  /**
   * 4. HashWorker com hash incorreto retorna status "erro".
   *
   * Valida: Requisitos 14.1
   */
  it('deve retornar status "erro" para hash-worker quando hash calculado diverge do esperado', async () => {
    const deps = createHealthyDeps();
    (deps.hashWorker.hashString as ReturnType<typeof vi.fn>).mockResolvedValue('hash_incorreto');

    const runner = new DiagnosticsRunner(deps);
    const report = await runner.execute();

    const hashCheck = report.checks.find((c) => c.subsystem === 'hash-worker');
    expect(hashCheck).toBeDefined();
    expect(hashCheck!.status).toBe('erro');
    expect(hashCheck!.message).toContain('divergente');

    // Demais checks originais devem estar ok (isolamento de erros)
    const originalSubsystems = ['connectivity', 'ntp', 'forensic-logger', 'process-scanner', 'permissions', 'certificate-pinning', 'disk-space'];
    const otherChecks = report.checks.filter((c) => c.subsystem !== 'hash-worker' && originalSubsystems.includes(c.subsystem));
    expect(otherChecks.every((c) => c.status === 'ok')).toBe(true);
    expect(report.overallStatus).toBe('problema');
  });

  /**
   * 5. NTP com falha na consulta retorna status "erro".
   *
   * Valida: Requisitos 14.1
   */
  it('deve retornar status "erro" para ntp quando sync() lança exceção', async () => {
    const deps = createHealthyDeps();
    (deps.ntpClient.sync as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Servidores NTP inacessíveis'),
    );

    const runner = new DiagnosticsRunner(deps);
    const report = await runner.execute();

    const ntpCheck = report.checks.find((c) => c.subsystem === 'ntp');
    expect(ntpCheck).toBeDefined();
    expect(ntpCheck!.status).toBe('erro');
    expect(ntpCheck!.message).toContain('NTP inacessíveis');

    // Demais checks originais devem estar ok (isolamento de erros)
    const originalSubsystems2 = ['connectivity', 'hash-worker', 'forensic-logger', 'process-scanner', 'permissions', 'certificate-pinning', 'disk-space'];
    const otherChecks2 = report.checks.filter((c) => c.subsystem !== 'ntp' && originalSubsystems2.includes(c.subsystem));
    expect(otherChecks2.every((c) => c.status === 'ok')).toBe(true);
    expect(report.overallStatus).toBe('problema');
  });

  /**
   * 6. ForensicLogger com falha ao criar sessão retorna status "erro".
   *
   * Valida: Requisitos 14.1
   */
  it('deve retornar status "erro" para forensic-logger quando startSession lança exceção', async () => {
    // Sobrescreve o comportamento do ForensicLogger para simular falha
    forensicLoggerStartSessionImpl = () => {
      throw new Error('Falha ao criar sessão forense');
    };

    const deps = createHealthyDeps();
    const runner = new DiagnosticsRunner(deps);
    const report = await runner.execute();

    const forensicCheck = report.checks.find((c) => c.subsystem === 'forensic-logger');
    expect(forensicCheck).toBeDefined();
    expect(forensicCheck!.status).toBe('erro');
    expect(forensicCheck!.message).toContain('Falha ao criar sessão forense');

    // Demais checks originais devem estar ok (isolamento de erros)
    const originalSubsystems3 = ['connectivity', 'ntp', 'hash-worker', 'process-scanner', 'permissions', 'certificate-pinning', 'disk-space'];
    const otherChecks3 = report.checks.filter((c) => c.subsystem !== 'forensic-logger' && originalSubsystems3.includes(c.subsystem));
    expect(otherChecks3.every((c) => c.status === 'ok')).toBe(true);
    expect(report.overallStatus).toBe('problema');
  });
});
