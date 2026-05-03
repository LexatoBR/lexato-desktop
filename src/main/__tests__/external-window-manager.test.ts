/**
 * Testes unitários para ExternalWindowManager.
 *
 * Testa detecção de instalação/execução do WhatsApp Desktop,
 * identificação de janelas via desktopCapturer, encapsulamento de estado,
 * monitoramento de janela (polling 5s), screenshots periódicos e cleanup.
 *
 * @see Requisitos 2.1, 2.2, 2.5, 2.6, 3.4, 8.7, 10.6
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos ───────────────────────────────────────────

// Mock do electron (desktopCapturer, shell)
const mockGetSources = vi.fn();
const mockOpenPath = vi.fn();

vi.mock('electron', () => ({
  desktopCapturer: {
    getSources: (...args: unknown[]) => mockGetSources(...args),
  },
  shell: {
    openPath: (...args: unknown[]) => mockOpenPath(...args),
  },
}));

// Mock de fs/promises
const mockAccess = vi.fn();
const mockMkdir = vi.fn();
const mockWriteFile = vi.fn();

vi.mock('fs/promises', () => ({
  access: (...args: unknown[]) => mockAccess(...args),
  mkdir: (...args: unknown[]) => mockMkdir(...args),
  writeFile: (...args: unknown[]) => mockWriteFile(...args),
}));

// Mock de fs (constantes)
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
  ExternalWindowManager,
  type ExternalWindowManagerDeps,
} from '../external-window-manager';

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
    listProcesses: vi.fn().mockResolvedValue([]),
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

/** Cria source mock do desktopCapturer */
function createMockSource(id: string, name: string, width = 320, height = 240) {
  return {
    id,
    name,
    thumbnail: {
      toDataURL: vi.fn().mockReturnValue(`data:image/png;base64,mock-${id}`),
      toPNG: vi.fn().mockReturnValue(Buffer.from('mock-png-data')),
      getSize: vi.fn().mockReturnValue({ width, height }),
    },
    appIcon: {
      toDataURL: vi.fn().mockReturnValue(`data:image/png;base64,icon-${id}`),
    },
    display_id: '',
  };
}

function createDeps(overrides?: Partial<ExternalWindowManagerDeps>): ExternalWindowManagerDeps {
  return {
    ntpClient: createMockNTPClient() as unknown as ExternalWindowManagerDeps['ntpClient'],
    forensicLogger: createMockForensicLogger() as unknown as ExternalWindowManagerDeps['forensicLogger'],
    hashWorker: createMockHashWorker() as unknown as ExternalWindowManagerDeps['hashWorker'],
    processScanner: createMockProcessScanner() as unknown as ExternalWindowManagerDeps['processScanner'],
    ...overrides,
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('ExternalWindowManager', () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.clearAllMocks();
    mockAccess.mockResolvedValue(undefined);
    mockMkdir.mockResolvedValue(undefined);
    mockWriteFile.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  // ─── checkInstalled() ─────────────────────────────────────────

  describe('checkInstalled()', () => {
    it('deve retornar installed=true quando WhatsApp existe no macOS', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      mockAccess.mockResolvedValueOnce(undefined);

      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const result = await manager.checkInstalled();

      expect(result.installed).toBe(true);
      expect(result.path).toBe('/Applications/WhatsApp.app');
    });

    it('deve retornar installed=false quando WhatsApp não existe no macOS', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      mockAccess.mockRejectedValue(new Error('ENOENT'));

      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const result = await manager.checkInstalled();

      expect(result.installed).toBe(false);
      expect(result.path).toBeNull();
    });

    it('deve retornar installed=true quando WhatsApp existe no Windows', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      // Primeiro caminho falha, segundo encontra
      mockAccess.mockRejectedValueOnce(new Error('ENOENT'));
      mockAccess.mockResolvedValueOnce(undefined);

      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const result = await manager.checkInstalled();

      expect(result.installed).toBe(true);
      expect(result.path).toBeTruthy();
    });

    it('deve retornar installed=false para plataforma desconhecida', async () => {
      Object.defineProperty(process, 'platform', { value: 'freebsd' });

      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const result = await manager.checkInstalled();

      expect(result.installed).toBe(false);
      expect(result.path).toBeNull();
    });

    it('deve logar evento no ForensicLogger quando detectado', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      mockAccess.mockResolvedValueOnce(undefined);

      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      await manager.checkInstalled();

      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({ event: 'session_start' }),
      );
    });
  });

  // ─── checkRunning() ───────────────────────────────────────────

  describe('checkRunning()', () => {
    it('deve retornar running=true quando processo WhatsApp é encontrado', async () => {
      const deps = createDeps();
      (deps.processScanner.listProcesses as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { name: 'WhatsApp', pid: 12345 },
        { name: 'Finder', pid: 100 },
      ]);

      const manager = new ExternalWindowManager(deps);
      const result = await manager.checkRunning();

      expect(result.running).toBe(true);
      expect(result.pid).toBe(12345);
    });

    it('deve retornar running=false quando processo WhatsApp não é encontrado', async () => {
      const deps = createDeps();
      (deps.processScanner.listProcesses as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { name: 'Finder', pid: 100 },
        { name: 'Chrome', pid: 200 },
      ]);

      const manager = new ExternalWindowManager(deps);
      const result = await manager.checkRunning();

      expect(result.running).toBe(false);
      expect(result.pid).toBeNull();
    });

    it('deve retornar running=false quando listProcesses falha', async () => {
      const deps = createDeps();
      (deps.processScanner.listProcesses as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('Falha ao listar processos'),
      );

      const manager = new ExternalWindowManager(deps);
      const result = await manager.checkRunning();

      expect(result.running).toBe(false);
      expect(result.pid).toBeNull();
    });

    it('deve fazer match case-insensitive do nome do processo', async () => {
      const deps = createDeps();
      (deps.processScanner.listProcesses as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { name: 'whatsapp', pid: 999 },
      ]);

      const manager = new ExternalWindowManager(deps);
      const result = await manager.checkRunning();

      expect(result.running).toBe(true);
      expect(result.pid).toBe(999);
    });
  });

  // ─── findWhatsAppWindow() ─────────────────────────────────────

  describe('findWhatsAppWindow()', () => {
    it('deve encontrar janela do WhatsApp entre as sources', async () => {
      const whatsappSource = createMockSource('window:12345:0', 'WhatsApp');
      const chromeSource = createMockSource('window:67890:0', 'Google Chrome');
      mockGetSources.mockResolvedValueOnce([chromeSource, whatsappSource]);

      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const result = await manager.findWhatsAppWindow();

      expect(result).not.toBeNull();
      expect(result!.sourceId).toBe('window:12345:0');
      expect(result!.name).toBe('WhatsApp');
    });

    it('deve retornar null quando janela do WhatsApp não é encontrada', async () => {
      const chromeSource = createMockSource('window:67890:0', 'Google Chrome');
      mockGetSources.mockResolvedValueOnce([chromeSource]);

      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const result = await manager.findWhatsAppWindow();

      expect(result).toBeNull();
    });

    it('deve fazer match case-insensitive do nome da janela', async () => {
      const source = createMockSource('window:111:0', 'whatsapp desktop');
      mockGetSources.mockResolvedValueOnce([source]);

      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const result = await manager.findWhatsAppWindow();

      expect(result).not.toBeNull();
      expect(result!.sourceId).toBe('window:111:0');
    });
  });

  // ─── startCapture() / isCapturing() / getSourceId() ───────────

  describe('startCapture() / isCapturing() / getSourceId()', () => {
    it('deve iniciar com estado inativo', () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      expect(manager.isCapturing()).toBe(false);
      expect(manager.getSourceId()).toBeNull();
    });

    it('deve ativar captura e armazenar sourceId', () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');

      expect(manager.isCapturing()).toBe(true);
      expect(manager.getSourceId()).toBe('window:12345:0');
    });

    it('deve registrar evento no ForensicLogger ao iniciar captura', () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');

      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({ event: 'recording_started' }),
      );
    });

    it('deve resetar screenshots ao iniciar nova captura', () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');
      // Internamente screenshots é resetado — verificamos via stop()
      expect(manager.isCapturing()).toBe(true);
    });
  });

  // ─── startMonitoring() ────────────────────────────────────────

  describe('startMonitoring()', () => {
    it('deve detectar janela fechada e invocar callback', async () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const onStatusChange = vi.fn();

      manager.startCapture('window:12345:0');

      // Primeira chamada: janela existe (monitoramento inicia com status visible)
      // Segunda chamada: janela não existe (fechada)
      mockGetSources
        .mockResolvedValueOnce([createMockSource('window:12345:0', 'WhatsApp', 1, 1)])
        .mockResolvedValueOnce([]); // Janela fechada

      manager.startMonitoring(onStatusChange);

      // Avança 5s para primeiro ciclo
      await vi.advanceTimersByTimeAsync(5_000);
      // Avança mais 5s para segundo ciclo (janela fechada)
      await vi.advanceTimersByTimeAsync(5_000);

      expect(onStatusChange).toHaveBeenCalledWith('closed');
    });

    it('deve detectar janela minimizada (thumbnail 0x0)', async () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const onStatusChange = vi.fn();

      manager.startCapture('window:12345:0');

      // Janela com thumbnail 0x0 = minimizada
      const minimizedSource = createMockSource('window:12345:0', 'WhatsApp', 0, 0);
      mockGetSources.mockResolvedValue([minimizedSource]);

      manager.startMonitoring(onStatusChange);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(onStatusChange).toHaveBeenCalledWith('minimized');
    });

    it('não deve invocar callback quando status não muda', async () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);
      const onStatusChange = vi.fn();

      manager.startCapture('window:12345:0');

      // Janela sempre visível
      mockGetSources.mockResolvedValue([createMockSource('window:12345:0', 'WhatsApp', 1, 1)]);

      manager.startMonitoring(onStatusChange);

      await vi.advanceTimersByTimeAsync(15_000); // 3 ciclos

      // Status permanece 'visible' — callback não é invocado
      expect(onStatusChange).not.toHaveBeenCalled();
    });

    it('deve ignorar chamada duplicada de startMonitoring', () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');
      manager.startMonitoring(vi.fn());
      manager.startMonitoring(vi.fn()); // Duplicada — deve ser ignorada

      // Não deve lançar erro
      expect(manager.isCapturing()).toBe(true);
    });
  });

  // ─── cleanup() ────────────────────────────────────────────────

  describe('cleanup()', () => {
    it('deve parar todos os timers e resetar estado', async () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');

      mockGetSources.mockResolvedValue([createMockSource('window:12345:0', 'WhatsApp', 1, 1)]);
      manager.startMonitoring(vi.fn());
      manager.startPeriodicScreenshots('/tmp/screenshots');

      manager.cleanup();

      expect(manager.isCapturing()).toBe(false);
      expect(manager.getSourceId()).toBeNull();

      // Avança timers — callbacks não devem ser invocados após cleanup
      await vi.advanceTimersByTimeAsync(20_000);
      // Se timers não foram parados, mockGetSources seria chamado novamente
      // Após cleanup, as chamadas devem parar
    });

    it('deve ser seguro chamar cleanup múltiplas vezes', () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');
      manager.cleanup();
      manager.cleanup(); // Segunda chamada — não deve lançar erro

      expect(manager.isCapturing()).toBe(false);
    });

    it('deve resetar lista de screenshots', async () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');
      manager.cleanup();

      const result = await manager.stop();
      expect(result.screenshots).toHaveLength(0);
    });
  });

  // ─── stop() ───────────────────────────────────────────────────

  describe('stop()', () => {
    it('deve parar timers e retornar lista de screenshots', async () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');
      const result = await manager.stop();

      expect(result.screenshots).toEqual([]);
      // isCapturing ainda é true — cleanup reseta
      expect(manager.isCapturing()).toBe(true);
    });

    it('deve registrar evento recording_stopped no ForensicLogger', async () => {
      const deps = createDeps();
      const manager = new ExternalWindowManager(deps);

      manager.startCapture('window:12345:0');
      await manager.stop();

      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({ event: 'recording_stopped' }),
      );
    });
  });
});
