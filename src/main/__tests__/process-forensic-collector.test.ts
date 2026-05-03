/**
 * Testes unitários para ProcessForensicCollector.
 *
 * Testa coleta de metadados forenses do processo (hash, codesign, versão),
 * monitoramento contínuo do PID, geração de relatório Markdown e cleanup.
 *
 * @see Requisitos 5.1–5.5
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos ───────────────────────────────────────────

// Usa vi.hoisted para garantir que o mock está disponível antes do hoisting
const { mockExecFile } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
}));

vi.mock('child_process', () => ({
  execFile: mockExecFile,
}));

vi.mock('util', () => ({
  promisify: () => mockExecFile,
}));

// Mock de fs/promises
vi.mock('fs/promises', () => ({
  stat: vi.fn().mockResolvedValue({
    mtime: new Date('2025-06-01T00:00:00.000Z'),
    mode: 0o100755,
    size: 123456789,
  }),
  readFile: vi.fn().mockRejectedValue(new Error('ENOENT: mock')),
}));

// Mock de fs
vi.mock('fs', () => ({
  constants: { F_OK: 0 },
  existsSync: vi.fn().mockReturnValue(true),
}));

// Mock do observability-logger
vi.mock('../observability-logger', () => ({
  createObservabilityLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue({ operationName: 'test', startTime: Date.now(), context: {} }),
    endOperation: vi.fn(),
    withContext: vi.fn(),
  }),
}));

import {
  ProcessForensicCollector,
  type ProcessForensicCollectorDeps,
} from '../process-forensic-collector';

// ─── Helpers de mock ────────────────────────────────────────────

function createMockNTPClient() {
  return {
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-06-15T10:30:00.000Z'),
    sync: vi.fn().mockResolvedValue(undefined),
    getOffset: vi.fn().mockReturnValue(0),
  };
}

function createMockForensicLogger() {
  return {
    logHtmlDownload: vi.fn(),
    logEvent: vi.fn(),
    getLogHash: vi.fn().mockResolvedValue('d'.repeat(64)),
    startSession: vi.fn(),
    finalize: vi.fn().mockReturnValue([]),
    getEntries: vi.fn().mockReturnValue([]),
  };
}

function createMockHashWorker() {
  return {
    hashFile: vi.fn().mockResolvedValue('a'.repeat(64)),
    hashString: vi.fn().mockResolvedValue('b'.repeat(64)),
    hashBuffer: vi.fn().mockResolvedValue('c'.repeat(64)),
    terminate: vi.fn().mockResolvedValue(undefined),
  };
}

function createMockProcessScanner() {
  return {
    listProcesses: vi.fn().mockResolvedValue([
      { name: 'WhatsApp', pid: 12345 },
    ]),
    scan: vi.fn().mockResolvedValue({ clean: true, detectedProcesses: [] }),
    matchProcesses: vi.fn().mockResolvedValue([]),
    parseCSVProcessList: vi.fn().mockReturnValue([]),
    parsePSOutput: vi.fn().mockReturnValue([]),
    getCurrentPlatform: vi.fn().mockReturnValue('macos'),
    getPatternsForPlatform: vi.fn().mockReturnValue([]),
    startContinuousMonitoring: vi.fn(),
    stopContinuousMonitoring: vi.fn(),
    getIsMonitoring: vi.fn().mockReturnValue(false),
    computeExecutableHash: vi.fn().mockResolvedValue('h'.repeat(64)),
    verifyCodesign: vi.fn().mockResolvedValue(true),
  };
}

function createDeps(): ProcessForensicCollectorDeps {
  return {
    ntpClient: createMockNTPClient() as unknown as ProcessForensicCollectorDeps['ntpClient'],
    forensicLogger: createMockForensicLogger() as unknown as ProcessForensicCollectorDeps['forensicLogger'],
    processScanner: createMockProcessScanner() as unknown as ProcessForensicCollectorDeps['processScanner'],
    hashWorker: createMockHashWorker() as unknown as ProcessForensicCollectorDeps['hashWorker'],
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('ProcessForensicCollector', () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.clearAllMocks();
    Object.defineProperty(process, 'platform', { value: 'darwin' });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  // ─── collect() ────────────────────────────────────────────────

  describe('collect()', () => {
    it('deve coletar metadados forenses do processo', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      // Mock lsof para caminho do executável
      mockExecFile.mockResolvedValueOnce({
        stdout: 'p12345\nn/Applications/WhatsApp.app/Contents/MacOS/WhatsApp\n',
        stderr: '',
      });

      // Mock codesign
      mockExecFile.mockResolvedValueOnce({ stdout: '', stderr: '' });

      // Mock defaults read (versão)
      mockExecFile.mockResolvedValueOnce({ stdout: '2.2450.6\n', stderr: '' });

      await collector.collect(12345);

      // Deve ter registrado evento no ForensicLogger
      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({ event: 'session_start' }),
      );
    });

    it('deve usar ProcessScanner para identificar nome do processo', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      // Mock lsof
      mockExecFile.mockResolvedValueOnce({
        stdout: 'p12345\nn/Applications/WhatsApp.app\n',
        stderr: '',
      });
      // Mock codesign
      mockExecFile.mockResolvedValueOnce({ stdout: '', stderr: '' });
      // Mock defaults read
      mockExecFile.mockResolvedValueOnce({ stdout: '2.2450.6\n', stderr: '' });

      await collector.collect(12345);

      expect(deps.processScanner.listProcesses).toHaveBeenCalled();
    });

    it('deve calcular hash SHA-256 do executável', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      // Mock lsof
      mockExecFile.mockResolvedValueOnce({
        stdout: 'p12345\nn/Applications/WhatsApp.app\n',
        stderr: '',
      });
      // Mock codesign
      mockExecFile.mockResolvedValueOnce({ stdout: '', stderr: '' });
      // Mock defaults read
      mockExecFile.mockResolvedValueOnce({ stdout: '2.2450.6\n', stderr: '' });

      await collector.collect(12345);

      expect(deps.hashWorker.hashFile).toHaveBeenCalled();
    });

    it('deve tratar erro ao obter caminho do executável', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      // lsof falha
      mockExecFile.mockRejectedValue(new Error('Command failed'));

      await collector.collect(12345);

      // Não deve lançar erro — coleta continua com dados parciais
      const result = await collector.stop();
      expect(result.pid).toBe(12345);
    });
  });

  // ─── startMonitoring() ────────────────────────────────────────

  describe('startMonitoring()', () => {
    it('deve detectar PID ausente e invocar callback com stopped', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);
      const onStatusChange = vi.fn();

      // Mock process.kill para simular PID inexistente
      const originalKill = process.kill;
      process.kill = vi.fn().mockImplementation(() => {
        throw new Error('ESRCH');
      }) as unknown as typeof process.kill;

      collector.startMonitoring(12345, onStatusChange);

      // Avança 30s para primeiro ciclo de monitoramento
      await vi.advanceTimersByTimeAsync(30_000);

      expect(onStatusChange).toHaveBeenCalledWith('stopped');

      process.kill = originalKill;
    });

    it('não deve invocar callback quando PID está ativo', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);
      const onStatusChange = vi.fn();

      // Mock process.kill para simular PID existente
      const originalKill = process.kill;
      process.kill = vi.fn().mockImplementation(() => {
        // process.kill(pid, 0) não lança erro quando PID existe
      }) as unknown as typeof process.kill;

      collector.startMonitoring(12345, onStatusChange);

      await vi.advanceTimersByTimeAsync(30_000);

      expect(onStatusChange).not.toHaveBeenCalled();

      process.kill = originalKill;
    });

    it('deve ignorar chamada duplicada de startMonitoring', () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      collector.startMonitoring(12345, vi.fn());
      collector.startMonitoring(12345, vi.fn()); // Duplicada

      // Não deve lançar erro
      collector.cleanup();
    });

    it('deve registrar log de monitoramento', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      const originalKill = process.kill;
      process.kill = vi.fn() as unknown as typeof process.kill;

      collector.startMonitoring(12345, vi.fn());

      await vi.advanceTimersByTimeAsync(30_000);

      // Parar e verificar log de monitoramento
      const result = await collector.stop();
      // Deve ter pelo menos a entrada inicial + 1 ciclo
      expect(result.monitoringLog.length).toBeGreaterThanOrEqual(1);

      process.kill = originalKill;
    });
  });

  // ─── Geração de relatório Markdown ────────────────────────────

  describe('geração de relatório Markdown', () => {
    it('deve gerar relatório com seções obrigatórias', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      // Coleta mínima
      mockExecFile.mockRejectedValue(new Error('mock'));
      await collector.collect(12345);

      const result = await collector.stop();

      expect(result.reportMarkdown).toContain('# Relatório Forense do Processo');
      expect(result.reportMarkdown).toContain('## Identificação do Processo');
      expect(result.reportMarkdown).toContain('## Integridade do Executável');
      expect(result.reportMarkdown).toContain('## Metadados do Arquivo');
      expect(result.reportMarkdown).toContain('## Coleta');
      expect(result.reportMarkdown).toContain('## Log de Monitoramento do Processo');
    });

    it('deve calcular hash SHA-256 do relatório', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      mockExecFile.mockRejectedValue(new Error('mock'));
      await collector.collect(12345);

      const result = await collector.stop();

      expect(result.reportHash).toBe('b'.repeat(64));
      expect(deps.hashWorker.hashString).toHaveBeenCalledWith(result.reportMarkdown);
    });

    it('deve incluir PID e nome do processo no relatório', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      mockExecFile.mockRejectedValue(new Error('mock'));
      await collector.collect(12345);

      const result = await collector.stop();

      expect(result.reportMarkdown).toContain('12345');
      expect(result.reportMarkdown).toContain('WhatsApp');
      expect(result.pid).toBe(12345);
      expect(result.processName).toBe('WhatsApp');
    });
  });

  // ─── cleanup() ────────────────────────────────────────────────

  describe('cleanup()', () => {
    it('deve parar timer e limpar estado', () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      const originalKill = process.kill;
      process.kill = vi.fn() as unknown as typeof process.kill;

      collector.startMonitoring(12345, vi.fn());
      collector.cleanup();

      // Avança timers — não deve executar mais ciclos
      vi.advanceTimersByTime(60_000);

      process.kill = originalKill;
    });

    it('deve ser seguro chamar cleanup múltiplas vezes', () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      collector.cleanup();
      collector.cleanup(); // Segunda chamada — não deve lançar erro
    });

    it('deve resetar todos os campos internos', async () => {
      const deps = createDeps();
      const collector = new ProcessForensicCollector(deps);

      mockExecFile.mockRejectedValue(new Error('mock'));
      await collector.collect(12345);

      collector.cleanup();

      // Após cleanup, stop() deve retornar resultado com campos vazios
      const result = await collector.stop();
      expect(result.pid).toBe(0);
      expect(result.processName).toBe('');
      expect(result.executablePath).toBe('');
      expect(result.monitoringLog).toHaveLength(0);
    });
  });
});
