/**
 * Testes unitários para o ProcessScanner.
 *
 * Testa detecção de processos na blacklist, varredura pontual,
 * monitoramento contínuo e parsing de saída de comandos do SO.
 *
 * @see Requisitos 4.8, 4.9, 5.11, 5.16, 5.17
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('util', () => ({
  promisify: (fn: unknown) => fn,
}));

// Mock fs/promises para que computeExecutableHash resolva rapidamente
// sem tentar ler arquivos reais (evita timing issues com fake timers)
vi.mock('fs/promises', () => ({
  readFile: vi.fn().mockRejectedValue(new Error('ENOENT: mock')),
}));

import { ProcessScanner, DEFAULT_BLACKLIST, type ProcessBlacklist } from '../process-scanner';
import { execFile } from 'child_process';

const mockExecFile = vi.mocked(execFile);

// ─── Helpers ────────────────────────────────────────────────────

/** Gera saída CSV no formato do tasklist do Windows */
function windowsTasklistCSV(processes: Array<{ name: string; pid: number }>): string {
  return processes
    .map((p) => `"${p.name}","${p.pid}","Console","1","10,000 K"`)
    .join('\n');
}

/** Gera saída do ps -eo pid,comm (macOS/Linux) */
function psOutput(processes: Array<{ name: string; pid: number }>): string {
  const header = '  PID COMM';
  const lines = processes.map((p) => `${p.pid} ${p.name}`);
  return [header, ...lines].join('\n');
}

describe('ProcessScanner', () => {
  let scanner: ProcessScanner;
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network unavailable')));
    scanner = new ProcessScanner();
  });

  afterEach(() => {
    scanner.stopContinuousMonitoring();
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  // ─── Blacklist padrão ───────────────────────────────────────

  describe('Blacklist padrão', () => {
    it('deve conter processos Windows obrigatórios (Requisito 4.8)', () => {
      const windowsNames = DEFAULT_BLACKLIST.windows.map((p) => p.name);
      expect(windowsNames).toContain('obs64\\.exe');
      expect(windowsNames).toContain('bandicam\\.exe');
      expect(windowsNames).toContain('camtasia\\.exe');
      expect(windowsNames).toContain('sharex\\.exe');
    });

    it('deve conter processos macOS obrigatórios (Requisito 4.8)', () => {
      const macNames = DEFAULT_BLACKLIST.macos.map((p) => p.name);
      expect(macNames).toContain('^OBS$');
      expect(macNames).toContain('ScreenFlow');
    });

    it('deve conter processos Linux obrigatórios (Requisito 4.8)', () => {
      const linuxNames = DEFAULT_BLACKLIST.linux.map((p) => p.name);
      expect(linuxNames).toContain('simplescreenrecorder');
      expect(linuxNames).toContain('recordmydesktop');
    });

    it('deve categorizar processos corretamente', () => {
      for (const platform of ['windows', 'macos', 'linux'] as const) {
        for (const pattern of DEFAULT_BLACKLIST[platform]) {
          expect(['screen_recorder', 'virtual_cam', 'debugger', 'injector']).toContain(
            pattern.category,
          );
        }
      }
    });
  });

  // ─── matchProcesses ─────────────────────────────────────────

  describe('matchProcesses()', () => {
    it('deve detectar processo na blacklist (Requisito 4.8)', async () => {
      const processes = [
        { name: 'obs64.exe', pid: 1234 },
        { name: 'chrome.exe', pid: 5678 },
      ];
      const patterns = DEFAULT_BLACKLIST.windows;
      const result = await scanner.matchProcesses(processes, patterns, 'windows');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('obs64.exe');
      expect(result[0].pid).toBe(1234);
      expect(result[0].category).toBe('screen_recorder');
      expect(result[0].platform).toBe('windows');
    });

    it('deve detectar múltiplos processos na blacklist', async () => {
      const processes = [
        { name: 'obs64.exe', pid: 100 },
        { name: 'bandicam.exe', pid: 200 },
        { name: 'notepad.exe', pid: 300 },
      ];
      const result = await scanner.matchProcesses(processes, DEFAULT_BLACKLIST.windows, 'windows');

      expect(result).toHaveLength(2);
      expect(result.map((p) => p.name)).toContain('obs64.exe');
      expect(result.map((p) => p.name)).toContain('bandicam.exe');
    });

    it('não deve detectar processos normais (Requisito 4.9)', async () => {
      const processes = [
        { name: 'chrome.exe', pid: 100 },
        { name: 'explorer.exe', pid: 200 },
        { name: 'code.exe', pid: 300 },
        { name: 'node.exe', pid: 400 },
      ];
      const result = await scanner.matchProcesses(processes, DEFAULT_BLACKLIST.windows, 'windows');

      expect(result).toHaveLength(0);
    });

    it('deve fazer match case-insensitive', async () => {
      const processes = [{ name: 'OBS64.EXE', pid: 100 }];
      const result = await scanner.matchProcesses(processes, DEFAULT_BLACKLIST.windows, 'windows');

      expect(result).toHaveLength(1);
    });

    it('deve retornar lista vazia para lista de processos vazia', async () => {
      const result = await scanner.matchProcesses([], DEFAULT_BLACKLIST.windows, 'windows');
      expect(result).toHaveLength(0);
    });

    it('deve detectar processos macOS corretamente', async () => {
      const processes = [
        { name: 'OBS', pid: 500 },
        { name: 'Finder', pid: 100 },
      ];
      const result = await scanner.matchProcesses(processes, DEFAULT_BLACKLIST.macos, 'macos');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('OBS');
      expect(result[0].platform).toBe('macos');
    });

    it('deve detectar processos Linux corretamente', async () => {
      const processes = [
        { name: 'simplescreenrecorder', pid: 700 },
        { name: 'bash', pid: 1 },
      ];
      const result = await scanner.matchProcesses(processes, DEFAULT_BLACKLIST.linux, 'linux');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('simplescreenrecorder');
      expect(result[0].platform).toBe('linux');
    });
  });

  // ─── Parsing de saída de comandos ───────────────────────────

  describe('parseCSVProcessList()', () => {
    it('deve fazer parse correto da saída do tasklist Windows', () => {
      const csv = windowsTasklistCSV([
        { name: 'chrome.exe', pid: 1234 },
        { name: 'obs64.exe', pid: 5678 },
      ]);
      const result = scanner.parseCSVProcessList(csv);

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({ name: 'chrome.exe', pid: 1234 });
      expect(result[1]).toEqual({ name: 'obs64.exe', pid: 5678 });
    });

    it('deve ignorar linhas vazias', () => {
      const csv = '"chrome.exe","1234","Console","1","10,000 K"\n\n\n';
      const result = scanner.parseCSVProcessList(csv);
      expect(result).toHaveLength(1);
    });
  });

  describe('parsePSOutput()', () => {
    it('deve fazer parse correto da saída do ps (macOS/Linux)', () => {
      const output = psOutput([
        { name: 'bash', pid: 1 },
        { name: 'OBS', pid: 500 },
      ]);
      const result = scanner.parsePSOutput(output);

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({ name: 'bash', pid: 1 });
      expect(result[1]).toEqual({ name: 'OBS', pid: 500 });
    });

    it('deve extrair nome do executável sem caminho', () => {
      const output = '  PID COMM\n1234 /usr/bin/simplescreenrecorder\n';
      const result = scanner.parsePSOutput(output);

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('simplescreenrecorder');
    });

    it('deve pular o header', () => {
      const output = '  PID COMM\n';
      const result = scanner.parsePSOutput(output);
      expect(result).toHaveLength(0);
    });
  });

  // ─── scan() ─────────────────────────────────────────────────

  describe('scan()', () => {
    it('deve retornar clean=true quando nenhum processo da blacklist está ativo (Requisito 4.9)', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      mockExecFile.mockResolvedValueOnce({
        stdout: psOutput([
          { name: 'bash', pid: 1 },
          { name: 'node', pid: 200 },
        ]),
        stderr: '',
      } as never);

      // Avança timers para completar retries do fetch
      const scanPromise = scanner.scan();
      await vi.advanceTimersByTimeAsync(10000);
      const result = await scanPromise;

      expect(result.clean).toBe(true);
      expect(result.detectedProcesses).toHaveLength(0);
    });

    it('deve retornar clean=false quando processo da blacklist é detectado (Requisito 4.8)', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      mockExecFile.mockResolvedValueOnce({
        stdout: psOutput([
          { name: 'bash', pid: 1 },
          { name: 'simplescreenrecorder', pid: 999 },
        ]),
        stderr: '',
      } as never);

      // Avança timers para completar retries do fetch
      const scanPromise = scanner.scan();
      await vi.advanceTimersByTimeAsync(10000);
      const result = await scanPromise;

      expect(result.clean).toBe(false);
      expect(result.detectedProcesses).toHaveLength(1);
      expect(result.detectedProcesses[0].name).toBe('simplescreenrecorder');
      expect(result.detectedProcesses[0].category).toBe('screen_recorder');
    });

    it('deve retornar clean=true se a enumeração de processos falhar (melhor esforço)', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      mockExecFile.mockRejectedValueOnce(new Error('Comando não encontrado'));

      // Avança timers para completar retries do fetch
      const scanPromise = scanner.scan();
      await vi.advanceTimersByTimeAsync(10000);
      const result = await scanPromise;

      expect(result.clean).toBe(true);
      expect(result.detectedProcesses).toHaveLength(0);
    });

    it('deve usar tasklist no Windows', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      mockExecFile.mockResolvedValueOnce({
        stdout: windowsTasklistCSV([{ name: 'chrome.exe', pid: 100 }]),
        stderr: '',
      } as never);

      // Avança timers para completar retries do fetch
      const scanPromise = scanner.scan();
      await vi.advanceTimersByTimeAsync(10000);
      await scanPromise;

      expect(mockExecFile).toHaveBeenCalledWith(
        'tasklist',
        ['/FO', 'CSV', '/NH'],
        expect.objectContaining({ timeout: 5000 }),
      );
    });

    it('deve usar ps no macOS com detecção CGWindowList (Requisito 5.16)', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      // Primeira chamada: ps -eo pid,comm
      mockExecFile.mockResolvedValueOnce({
        stdout: psOutput([{ name: 'Finder', pid: 100 }]),
        stderr: '',
      } as never);

      // Segunda chamada: osascript (CGWindowListCopyWindowInfo)
      mockExecFile.mockResolvedValueOnce({
        stdout: '200,Safari\n300,ScreenFlow\n',
        stderr: '',
      } as never);

      // Avança timers para completar retries do fetch
      const scanPromise = scanner.scan();
      await vi.advanceTimersByTimeAsync(10000);
      const result = await scanPromise;

      expect(result.clean).toBe(false);
      expect(result.detectedProcesses.some((p) => p.name === 'ScreenFlow')).toBe(true);
    });
  });

  // ─── Monitoramento contínuo ─────────────────────────────────

  describe('startContinuousMonitoring() / stopContinuousMonitoring()', () => {
    it('deve iniciar monitoramento e invocar callback ao detectar processo (Requisito 5.11)', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const callback = vi.fn();

      mockExecFile.mockResolvedValue({
        stdout: psOutput([{ name: 'recordmydesktop', pid: 888 }]),
        stderr: '',
      } as never);

      scanner.startContinuousMonitoring(callback);
      expect(scanner.getIsMonitoring()).toBe(true);

      // Avança o timer para disparar a primeira varredura + retries do fetch
      await vi.advanceTimersByTimeAsync(15000);

      expect(callback).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'recordmydesktop',
          pid: 888,
          category: 'screen_recorder',
        }),
      );
    });

    it('deve parar monitoramento ao chamar stop', () => {
      scanner.startContinuousMonitoring(vi.fn());
      expect(scanner.getIsMonitoring()).toBe(true);

      scanner.stopContinuousMonitoring();
      expect(scanner.getIsMonitoring()).toBe(false);
    });

    it('não deve iniciar monitoramento duplicado', () => {
      const callback1 = vi.fn();
      const callback2 = vi.fn();

      scanner.startContinuousMonitoring(callback1);
      scanner.startContinuousMonitoring(callback2);

      // Apenas o primeiro deve estar ativo
      expect(scanner.getIsMonitoring()).toBe(true);
    });

    it('não deve invocar callback quando ambiente está limpo', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const callback = vi.fn();

      mockExecFile.mockResolvedValue({
        stdout: psOutput([{ name: 'bash', pid: 1 }]),
        stderr: '',
      } as never);

      scanner.startContinuousMonitoring(callback);
      // Avança o timer para disparar a primeira varredura + retries do fetch
      await vi.advanceTimersByTimeAsync(15000);

      expect(callback).not.toHaveBeenCalled();
    });

    it('deve continuar monitorando mesmo se uma varredura falhar (Requisito 5.17)', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const callback = vi.fn();

      // Primeira varredura falha (execFile rejeita)
      mockExecFile
        .mockRejectedValueOnce(new Error('Falha temporária'))
        // Segunda varredura detecta processo
        .mockResolvedValueOnce({
          stdout: psOutput([{ name: 'recordmydesktop', pid: 999 }]),
          stderr: '',
        } as never);

      scanner.startContinuousMonitoring(callback);

      // Primeira varredura (falha) + retries do fetch (7s de delay total)
      // O intervalo de monitoramento é 3s, então após 15s teremos ~2 varreduras
      await vi.advanceTimersByTimeAsync(10000);
      // A primeira varredura falhou, então callback não deve ter sido chamado ainda
      // (ou pode ter sido chamado se a segunda varredura já executou)

      // Avança mais tempo para garantir que a segunda varredura execute
      await vi.advanceTimersByTimeAsync(10000);

      // Após duas varreduras, o callback deve ter sido chamado pelo menos 1 vez
      // (a primeira falhou, a segunda detectou o processo)
      expect(callback).toHaveBeenCalled();
      expect(callback).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'recordmydesktop',
          pid: 999,
          category: 'screen_recorder',
        }),
      );
    });
  });

  // ─── Plataforma ─────────────────────────────────────────────

  describe('getCurrentPlatform()', () => {
    it('deve retornar "windows" para win32', () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      expect(scanner.getCurrentPlatform()).toBe('windows');
    });

    it('deve retornar "macos" para darwin', () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      expect(scanner.getCurrentPlatform()).toBe('macos');
    });

    it('deve retornar "linux" para linux', () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(scanner.getCurrentPlatform()).toBe('linux');
    });
  });

  // ─── Blacklist customizada ──────────────────────────────────

  describe('Blacklist customizada', () => {
    it('deve aceitar blacklist customizada no construtor', () => {
      const customBlacklist: ProcessBlacklist = {
        windows: [{ name: 'custom\\.exe', category: 'injector', description: 'Custom Tool' }],
        macos: [],
        linux: [],
      };
      const customScanner = new ProcessScanner(customBlacklist);
      const patterns = customScanner.getPatternsForPlatform('windows');

      expect(patterns).toHaveLength(1);
      expect(patterns[0].name).toBe('custom\\.exe');
    });
  });
});
