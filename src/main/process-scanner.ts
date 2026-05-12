/**
 * ProcessScanner - Detecção de ferramentas de manipulação e gravação de tela.
 *
 * Realiza varredura de processos ativos para identificar softwares que possam
 * comprometer a integridade da captura forense (gravadores de tela, câmeras
 * virtuais, debuggers e injetores).
 *
 * Implementa blacklist por plataforma e monitoramento contínuo durante lockdown.
 *
 * @see Requisitos 4.8, 4.9, 5.11, 5.16, 5.17
 */
import { execFile } from 'child_process';
import { promisify } from 'util';
import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import type { ScanResult, DetectedProcess } from '../shared/types/index';
import { createLogger } from './logger';

const execFileAsync = promisify(execFile);

// ─── Tipos internos ─────────────────────────────────────────────

/** Padrão de processo na blacklist */
export interface ProcessPattern {
  /** Padrão regex para nome do processo */
  name: string;
  /** Categoria da ameaça */
  category: DetectedProcess['category'];
  /** Descrição legível da ameaça */
  description: string;
}

/** Blacklist completa por plataforma */
export interface ProcessBlacklist {
  windows: ProcessPattern[];
  macos: ProcessPattern[];
  linux: ProcessPattern[];
}

// ─── Blacklist padrão por plataforma ────────────────────────────

export const DEFAULT_BLACKLIST: ProcessBlacklist = {
  windows: [
    { name: 'obs64\\.exe', category: 'screen_recorder', description: 'OBS Studio 64-bit' },
    { name: 'obs32\\.exe', category: 'screen_recorder', description: 'OBS Studio 32-bit' },
    { name: 'bandicam\\.exe', category: 'screen_recorder', description: 'Bandicam' },
    { name: 'camtasia\\.exe', category: 'screen_recorder', description: 'Camtasia' },
    { name: 'sharex\\.exe', category: 'screen_recorder', description: 'ShareX' },
    { name: 'obs-virtualcam', category: 'virtual_cam', description: 'OBS Virtual Camera' },
    { name: 'manycam', category: 'virtual_cam', description: 'ManyCam Virtual Camera' },
    { name: 'x64dbg\\.exe', category: 'debugger', description: 'x64dbg Debugger' },
    { name: 'x32dbg\\.exe', category: 'debugger', description: 'x32dbg Debugger' },
    { name: 'ollydbg\\.exe', category: 'debugger', description: 'OllyDbg Debugger' },
    { name: 'cheatengine', category: 'injector', description: 'Cheat Engine' },
  ],
  macos: [
    { name: '^OBS$', category: 'screen_recorder', description: 'OBS Studio' },
    { name: 'ScreenFlow', category: 'screen_recorder', description: 'ScreenFlow' },
    { name: 'obs-virtualcam', category: 'virtual_cam', description: 'OBS Virtual Camera' },
    { name: 'CamTwist', category: 'virtual_cam', description: 'CamTwist Virtual Camera' },
    { name: '^lldb$', category: 'debugger', description: 'LLDB Debugger' },
  ],
  linux: [
    { name: 'simplescreenrecorder', category: 'screen_recorder', description: 'SimpleScreenRecorder' },
    { name: 'recordmydesktop', category: 'screen_recorder', description: 'RecordMyDesktop' },
    { name: '^obs$', category: 'screen_recorder', description: 'OBS Studio' },
    { name: 'kazam', category: 'screen_recorder', description: 'Kazam Screen Recorder' },
    { name: 'v4l2loopback', category: 'virtual_cam', description: 'V4L2 Loopback (Virtual Camera)' },
    { name: '^gdb$', category: 'debugger', description: 'GDB Debugger' },
    { name: 'strace', category: 'injector', description: 'strace (Process Tracer)' },
    { name: 'ptrace', category: 'injector', description: 'ptrace (Process Injection)' },
  ],
};

// ─── Intervalo de monitoramento contínuo (ms) ───────────────────

const MONITORING_INTERVAL_MS = 3000;

// ─── Cache TTL para blacklist remota (ms) — 1 hora ─────────────

export const BLACKLIST_CACHE_TTL = 3_600_000;

// ─── URL do endpoint de blacklist remota ────────────────────────

const REMOTE_BLACKLIST_URL = process.env.LEXATO_BLACKLIST_URL
  ?? 'https://your-api-gateway.example.com/v1/process-blacklist';

// ─── Logger do módulo ───────────────────────────────────────────

const log = createLogger('ProcessScanner');

// ─── Informação de processo do SO ───────────────────────────────

interface OSProcessInfo {
  name: string;
  pid: number;
}

// ─── ProcessScanner ─────────────────────────────────────────────

export class ProcessScanner {
  private blacklist: ProcessBlacklist;
  private monitoringTimer: ReturnType<typeof setInterval> | null = null;
  private isMonitoring = false;
  private lastFetchTime = 0;
  private cachedRemoteBlacklist: ProcessBlacklist | null = null;

  constructor(blacklist: ProcessBlacklist = DEFAULT_BLACKLIST) {
    this.blacklist = blacklist;
  }

  /**
   * Realiza varredura pontual de processos ativos.
   * Busca blacklist remota (com fallback para estática) antes de escanear.
   * Retorna resultado indicando se o ambiente está limpo.
   */
  async scan(): Promise<ScanResult> {
    // Busca e merge da blacklist remota antes da varredura
    const merged = await this.getMergedBlacklist();
    const processes = await this.listProcesses();
    const platform = this.getCurrentPlatform();
    const patterns = merged[platform] ?? [];
    const detectedProcesses = await this.matchProcesses(processes, patterns, platform);

    return {
      clean: detectedProcesses.length === 0,
      detectedProcesses,
    };
  }

  /**
   * Busca blacklist atualizada de endpoint remoto com cache TTL.
   * Retorna blacklist remota em caso de sucesso, ou null como fallback
   * para a blacklist estática DEFAULT_BLACKLIST.
   *
   * Implementa retry com backoff exponencial para erros transitórios (5xx, timeout).
   * Erros 4xx (exceto 429) não são retentados pois indicam problema de configuração.
   *
   * @returns Blacklist remota ou null se fetch falhar ou cache expirado
   */
  async fetchRemoteBlacklist(): Promise<ProcessBlacklist | null> {
    // Cache válido — retorna sem requisição
    if (
      this.cachedRemoteBlacklist
      && Date.now() - this.lastFetchTime < BLACKLIST_CACHE_TTL
    ) {
      return this.cachedRemoteBlacklist;
    }

    const MAX_RETRIES = 3;
    const BASE_DELAY_MS = 1000;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(REMOTE_BLACKLIST_URL, {
          signal: AbortSignal.timeout(5000),
        });

        if (response.ok) {
          // O endpoint GET /v1/process-blacklist e envolvido pelo middleware
          // do backend como { success: true, data: {...} }. Tentamos primeiro
          // extrair o campo .data; se nao existir, assumimos formato flat
          // (compatibilidade com endpoints que nao passam pelo middleware).
          const raw = (await response.json()) as
            | { success?: boolean; data?: ProcessBlacklist }
            | ProcessBlacklist;
          const remote = (raw && typeof raw === 'object' && 'data' in raw && raw.data)
            ? raw.data as ProcessBlacklist
            : raw as ProcessBlacklist;

          // Validacao de shape: blacklist remota invalida (faltando campos ou
          // tipos errados) e tratada como servidor inacessivel. Evita que a
          // Etapa 4 do PISA quebre com 'remote.windows is not iterable'.
          if (!remote
              || !Array.isArray(remote.windows)
              || !Array.isArray(remote.macos)
              || !Array.isArray(remote.linux)) {
            log.warn('Blacklist remota com formato invalido — usando DEFAULT_BLACKLIST', {
              hasData: raw !== null && raw !== undefined,
              windowsType: Array.isArray(remote?.windows) ? 'array' : typeof remote?.windows,
              macosType: Array.isArray(remote?.macos) ? 'array' : typeof remote?.macos,
              linuxType: Array.isArray(remote?.linux) ? 'array' : typeof remote?.linux,
            });
            return null;
          }

          this.cachedRemoteBlacklist = remote;
          this.lastFetchTime = Date.now();
          log.info('Blacklist remota carregada com sucesso');
          return remote;
        }

        // Erros 4xx (exceto 429 rate limit) não são retentáveis — problema de configuração
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          log.debug(
            `Blacklist remota retornou status ${response.status} — usando DEFAULT_BLACKLIST (endpoint pode não estar configurado)`,
          );
          return null;
        }

        // Erros 5xx ou 429 — retenta com backoff
        if (attempt < MAX_RETRIES - 1) {
          const delay = BASE_DELAY_MS * Math.pow(2, attempt);
          log.debug(`Blacklist remota retornou status ${response.status} — retentando em ${delay}ms (tentativa ${attempt + 1}/${MAX_RETRIES})`);
          await new Promise((resolve) => setTimeout(resolve, delay));
        } else {
          log.debug(`Blacklist remota retornou status ${response.status} após ${MAX_RETRIES} tentativas — usando DEFAULT_BLACKLIST`);
        }
      } catch (err) {
        // Erro de rede/timeout — retenta com backoff
        if (attempt < MAX_RETRIES - 1) {
          const delay = BASE_DELAY_MS * Math.pow(2, attempt);
          log.debug(`Falha ao buscar blacklist remota — retentando em ${delay}ms (tentativa ${attempt + 1}/${MAX_RETRIES})`, err);
          await new Promise((resolve) => setTimeout(resolve, delay));
        } else {
          log.debug('Falha ao buscar blacklist remota após todas as tentativas — usando DEFAULT_BLACKLIST', err);
        }
      }
    }

    return null;
  }

  /**
   * Retorna blacklist merged: união da DEFAULT_BLACKLIST com a remota.
   * Se a busca remota falhar, retorna apenas DEFAULT_BLACKLIST.
   *
   * @returns Blacklist combinada (estática + remota)
   */
  async getMergedBlacklist(): Promise<ProcessBlacklist> {
    const remote = await this.fetchRemoteBlacklist();

    if (!remote) {
      return this.blacklist;
    }

    // Defesa em profundidade: mesmo apos a validacao em fetchRemoteBlacklist,
    // garantimos que os campos sao arrays antes do spread. Se remoto for
    // incompleto, usamos array vazio como fallback por campo.
    const remoteWindows = Array.isArray(remote.windows) ? remote.windows : [];
    const remoteMacos = Array.isArray(remote.macos) ? remote.macos : [];
    const remoteLinux = Array.isArray(remote.linux) ? remote.linux : [];

    return {
      windows: [...this.blacklist.windows, ...remoteWindows],
      macos: [...this.blacklist.macos, ...remoteMacos],
      linux: [...this.blacklist.linux, ...remoteLinux],
    };
  }

  /**
   * Inicia monitoramento contínuo de processos durante lockdown.
   * Executa varredura periódica e invoca callback quando detecta ameaça.
   *
   * @see Requisitos 5.11, 5.16, 5.17
   */
  startContinuousMonitoring(callback: (detected: DetectedProcess) => void): void {
    if (this.isMonitoring) {
      return;
    }

    this.isMonitoring = true;
    this.monitoringTimer = setInterval(async () => {
      try {
        const result = await this.scan();
        for (const process of result.detectedProcesses) {
          callback(process);
        }
      } catch {
        // Falha silenciosa na varredura contínua — não interrompe o monitoramento
      }
    }, MONITORING_INTERVAL_MS);
  }

  /**
   * Para o monitoramento contínuo de processos.
   */
  stopContinuousMonitoring(): void {
    if (this.monitoringTimer) {
      clearInterval(this.monitoringTimer);
      this.monitoringTimer = null;
    }
    this.isMonitoring = false;
  }

  /**
   * Retorna se o monitoramento contínuo está ativo.
   */
  getIsMonitoring(): boolean {
    return this.isMonitoring;
  }

  // ─── Métodos internos ───────────────────────────────────────

  /**
   * Obtém a plataforma atual normalizada.
   */
  getCurrentPlatform(): DetectedProcess['platform'] {
    switch (process.platform) {
      case 'win32':
        return 'windows';
      case 'darwin':
        return 'macos';
      default:
        return 'linux';
    }
  }

  /**
   * Retorna os padrões de blacklist para a plataforma especificada.
   */
  getPatternsForPlatform(platform: DetectedProcess['platform']): ProcessPattern[] {
    return this.blacklist[platform] ?? [];
  }

  /**
   * Enumera processos ativos do SO.
   * Usa comandos nativos por plataforma:
   * - Windows: tasklist
   * - macOS: ps aux (+ CGWindowListCopyWindowInfo via osascript para gravação de tela)
   * - Linux: ps aux
   */
  async listProcesses(): Promise<OSProcessInfo[]> {
    const platform = this.getCurrentPlatform();

    try {
      switch (platform) {
        case 'windows':
          return await this.listWindowsProcesses();
        case 'macos':
          return await this.listMacOSProcesses();
        default:
          return await this.listLinuxProcesses();
      }
    } catch {
      // Se falhar a enumeração, retorna lista vazia (melhor esforço)
      return [];
    }
  }

  /**
   * Enumera processos no Windows via tasklist.
   */
  private async listWindowsProcesses(): Promise<OSProcessInfo[]> {
    const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], {
      timeout: 5000,
      windowsHide: true,
    });

    return this.parseCSVProcessList(stdout);
  }

  /**
   * Enumera processos no macOS via ps + detecção de gravação de tela
   * via CGWindowListCopyWindowInfo (osascript).
   *
   * @see Requisito 5.16 — detecção de gravação de tela externa
   */
  private async listMacOSProcesses(): Promise<OSProcessInfo[]> {
    const processes: OSProcessInfo[] = [];

    // Enumeração padrão via ps
    const { stdout: psOutput } = await execFileAsync('ps', ['-eo', 'pid,comm'], {
      timeout: 5000,
    });
    processes.push(...this.parsePSOutput(psOutput));

    // Detecção de gravação de tela via CGWindowListCopyWindowInfo (melhor esforço)
    try {
      const script = `
        use framework "CoreGraphics"
        set windowList to current application's CGWindowListCopyWindowInfo(current application's kCGWindowListOptionOnScreenOnly, current application's kCGNullWindowID) as list
        set result to ""
        repeat with w in windowList
          set ownerName to (w's kCGWindowOwnerName) as text
          set ownerPID to (w's kCGWindowOwnerPID) as integer
          set result to result & ownerPID & "," & ownerName & linefeed
        end repeat
        return result
      `;
      const { stdout: windowOutput } = await execFileAsync('osascript', ['-e', script], {
        timeout: 5000,
      });
      for (const line of windowOutput.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const commaIdx = trimmed.indexOf(',');
        if (commaIdx === -1) continue;
        const pid = parseInt(trimmed.substring(0, commaIdx), 10);
        const name = trimmed.substring(commaIdx + 1).trim();
        if (!isNaN(pid) && name) {
          processes.push({ name, pid });
        }
      }
    } catch {
      // CGWindowListCopyWindowInfo pode falhar sem permissões — melhor esforço
    }

    return processes;
  }

  /**
   * Enumera processos no Linux via ps.
   */
  private async listLinuxProcesses(): Promise<OSProcessInfo[]> {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid,comm'], {
      timeout: 5000,
    });

    return this.parsePSOutput(stdout);
  }

  /**
   * Faz parse da saída CSV do tasklist (Windows).
   */
  parseCSVProcessList(csv: string): OSProcessInfo[] {
    const results: OSProcessInfo[] = [];

    for (const line of csv.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      // Formato: "nome.exe","PID","Session Name","Session#","Mem Usage"
      const match = trimmed.match(/^"([^"]+)","(\d+)"/);
      if (match) {
        results.push({
          name: match[1],
          pid: parseInt(match[2], 10),
        });
      }
    }

    return results;
  }

  /**
   * Faz parse da saída do ps -eo pid,comm (macOS/Linux).
   */
  parsePSOutput(output: string): OSProcessInfo[] {
    const results: OSProcessInfo[] = [];
    const lines = output.split('\n');

    // Pula o header (primeira linha)
    for (let i = 1; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;

      const spaceIdx = trimmed.indexOf(' ');
      if (spaceIdx === -1) continue;

      const pid = parseInt(trimmed.substring(0, spaceIdx), 10);
      const comm = trimmed.substring(spaceIdx).trim();

      if (!isNaN(pid) && comm) {
        // Extrai apenas o nome do executável (sem caminho)
        const name = comm.split('/').pop() ?? comm;
        results.push({ name, pid });
      }
    }

    return results;
  }

  /**
   * Compara processos ativos contra padrões da blacklist.
   * Aguarda hash SHA-256 e verificação de codesign (macOS) com timeout
   * de 2 segundos antes de adicionar ao resultado (Requisito 7.1, 7.3).
   *
   * @param processes - Lista de processos ativos do SO
   * @param patterns - Padrões da blacklist para a plataforma
   * @param platform - Plataforma atual (windows, macos, linux)
   * @returns Lista de processos detectados como ameaça
   */
  async matchProcesses(
    processes: OSProcessInfo[],
    patterns: ProcessPattern[],
    platform: DetectedProcess['platform'],
  ): Promise<DetectedProcess[]> {
    const detected: DetectedProcess[] = [];

    for (const proc of processes) {
      for (const pattern of patterns) {
        const regex = new RegExp(pattern.name, 'i');
        if (regex.test(proc.name)) {
          // Aguarda hash SHA-256 com timeout de 2s (Requisito 7.1)
          const executableHash = await Promise.race([
            this.computeExecutableHash(proc.name),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
          ]).then((h) => h ?? undefined).catch(() => undefined);

          // macOS: aguarda verificação de codesign com timeout de 2s (Requisito 7.3)
          let codesignValid: boolean | null = null;
          if (process.platform === 'darwin') {
            codesignValid = await Promise.race([
              this.verifyCodesign(proc.name),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
            ]).catch(() => null);
          }

          detected.push({
            name: proc.name,
            pid: proc.pid,
            category: pattern.category,
            platform,
            executableHash,
            codesignValid,
          });
          break; // Um processo só precisa casar com um padrão
        }
      }
    }

    return detected;
  }

  /**
   * Computa hash SHA-256 do executável a partir do caminho.
   * Retorna hex digest ou null se o arquivo for inacessível.
   *
   * @param executablePath - Caminho ou nome do executável
   * @returns Hash SHA-256 em hex, ou null em caso de erro
   */
  private async computeExecutableHash(executablePath: string): Promise<string | null> {
    try {
      const fileBuffer = await readFile(executablePath);
      const sha256 = createHash('sha256').update(fileBuffer).digest('hex');
      return sha256;
    } catch {
      // Arquivo inacessível (permissão negada, não encontrado) — retorna null
      return null;
    }
  }

  /**
   * Verifica code signing do executável via `codesign --verify` (somente macOS).
   * Retorna true se válido, false se inválido, null se indisponível ou erro.
   *
   * @param executablePath - Caminho do executável a verificar
   * @returns true (válido), false (inválido), ou null (não aplicável/erro)
   */
  private async verifyCodesign(executablePath: string): Promise<boolean | null> {
    if (process.platform !== 'darwin') {
      return null;
    }

    try {
      await execFileAsync('codesign', ['--verify', '--deep', '--strict', executablePath], {
        timeout: 5000,
      });
      return true;
    } catch {
      // codesign falhou — assinatura inválida ou comando indisponível
      return false;
    }
  }
}
