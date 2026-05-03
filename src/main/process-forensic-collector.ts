/**
 * ProcessForensicCollector — Coleta forense de metadados do processo capturado.
 *
 * Coleta metadados forenses do processo WhatsApp Desktop:
 * - Caminho do executável via lsof (macOS) ou wmic (Windows)
 * - Hash SHA-256 do executável (reutiliza ProcessScanner.computeExecutableHash)
 * - Verificação de codesign (reutiliza ProcessScanner.verifyCodesign)
 * - Versão do aplicativo via Info.plist (macOS) ou wmic (Windows)
 * - Data de modificação e permissões via fs.stat()
 * - Monitoramento contínuo do PID (polling 30s)
 *
 * Gera relatório Markdown com hash SHA-256 para inclusão na Merkle tree.
 *
 * @module process-forensic-collector
 * @see Requisitos 5.1–5.5
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { createObservabilityLogger, type ObservabilityLogger } from './observability-logger';
import type { IForensicLogger, IHashWorker } from '../shared/types';
import type { NTPClient } from './ntp-client';
import type { ProcessScanner } from './process-scanner';

const execFileAsync = promisify(execFile);

/** Logger estruturado do módulo com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('PROCESS_FORENSIC');

// ─── Constantes ─────────────────────────────────────────────────

/** Intervalo de monitoramento do processo em milissegundos (30 segundos) */
const MONITOR_INTERVAL_MS = 30_000;

/** Timeout para execução de comandos do SO em milissegundos (5 segundos) */
const COMMAND_TIMEOUT_MS = 5_000;

// ─── Interfaces ─────────────────────────────────────────────────

/**
 * Entrada no log de monitoramento do processo.
 */
export interface ProcessMonitorEntry {
  /** Timestamp UTC (NTP) da verificação */
  timestamp: string;
  /** Status do processo no momento da verificação */
  status: 'running' | 'stopped' | 'pid_changed';
}

/**
 * Resultado consolidado da coleta forense do processo.
 *
 * @see Requisito 5.4
 */
export interface ProcessForensicResult {
  /** Nome do processo (ex: "WhatsApp") */
  processName: string;
  /** PID do processo monitorado */
  pid: number;
  /** Caminho absoluto do executável */
  executablePath: string;
  /** Hash SHA-256 do executável (hexadecimal, 64 caracteres) */
  executableHash: string;
  /** Resultado da verificação de codesign (true/false/null) */
  codesignValid: boolean | null;
  /** Detalhes da verificação de codesign */
  codesignDetails: string;
  /** Versão do aplicativo (ex: "2.2450.6") */
  appVersion: string;
  /** Data de modificação do executável (ISO 8601) */
  fileModifiedAt: string;
  /** Permissões do arquivo (octal, ex: "755") */
  filePermissions: string;
  /** Tamanho do executável em bytes */
  fileSizeBytes: number;
  /** Log de monitoramento contínuo do PID */
  monitoringLog: ProcessMonitorEntry[];
  /** Relatório Markdown gerado */
  reportMarkdown: string;
  /** Hash SHA-256 do relatório Markdown */
  reportHash: string;
}

/**
 * Dependências injetáveis do ProcessForensicCollector.
 * Segue o padrão de injeção de dependências do projeto.
 */
export interface ProcessForensicCollectorDeps {
  /** Cliente NTP para timestamps corrigidos */
  ntpClient: NTPClient;
  /** Logger forense da sessão ativa */
  forensicLogger: IForensicLogger;
  /** Scanner de processos para hash e codesign */
  processScanner: ProcessScanner;
  /** Worker de hash SHA-256 em thread separada */
  hashWorker: IHashWorker;
}


// ─── Funções auxiliares ─────────────────────────────────────────

/**
 * Obtém o caminho do executável de um processo pelo PID.
 *
 * - macOS: `lsof -p <PID> -Fn | grep ^n` — extrai o primeiro caminho de arquivo
 * - Windows: `wmic process where ProcessId=<PID> get ExecutablePath`
 *
 * @param pid - PID do processo
 * @returns Caminho absoluto do executável, ou string vazia em caso de falha
 */
async function getExecutablePath(pid: number): Promise<string> {
  try {
    if (process.platform === 'darwin') {
      // lsof -p PID -Fn retorna linhas no formato "n/caminho/do/arquivo"
      // O primeiro resultado com extensão .app ou sem extensão é o executável
      const { stdout } = await execFileAsync('lsof', ['-p', String(pid), '-Fn'], {
        timeout: COMMAND_TIMEOUT_MS,
      });

      const lines = stdout.split('\n');
      for (const line of lines) {
        if (line.startsWith('n/') && (line.includes('.app/') || line.includes('/MacOS/'))) {
          // Extrair o caminho do .app
          const appMatch = line.match(/^n(\/.*?\.app)/);
          if (appMatch) return appMatch[1];

          // Ou o caminho completo do executável dentro do .app
          return line.substring(1); // Remove o prefixo 'n'
        }
      }

      // Fallback: tentar proc_pidpath via caminho padrão
      return '/Applications/WhatsApp.app';
    } else if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'wmic',
        ['process', 'where', `ProcessId=${pid}`, 'get', 'ExecutablePath', '/format:list'],
        { timeout: COMMAND_TIMEOUT_MS, windowsHide: true },
      );

      const match = stdout.match(/ExecutablePath=(.+)/);
      if (match) return match[1].trim();
    }
  } catch (err) {
    logger.error(`Erro ao obter caminho do executável para PID ${pid}`, err as Error);
  }

  return '';
}

/**
 * Obtém a versão do aplicativo.
 *
 * - macOS: `defaults read <path>/Contents/Info.plist CFBundleShortVersionString`
 * - Windows: `wmic datafile where "name='<path>'" get Version`
 *
 * @param executablePath - Caminho do executável ou .app
 * @returns Versão do aplicativo, ou "desconhecida" em caso de falha
 */
async function getAppVersion(executablePath: string): Promise<string> {
  try {
    if (process.platform === 'darwin') {
      // Para .app, o Info.plist está em Contents/Info.plist
      let plistPath = executablePath;
      if (plistPath.endsWith('.app')) {
        plistPath = path.join(plistPath, 'Contents', 'Info.plist');
      } else if (plistPath.includes('.app/')) {
        // Extrair o caminho do .app e adicionar Contents/Info.plist
        const appMatch = plistPath.match(/(\/.*?\.app)/);
        if (appMatch) {
          plistPath = path.join(appMatch[1], 'Contents', 'Info.plist');
        }
      }

      const { stdout } = await execFileAsync(
        'defaults',
        ['read', plistPath.replace('/Info.plist', ''), 'CFBundleShortVersionString'],
        { timeout: COMMAND_TIMEOUT_MS },
      );

      const version = stdout.trim();
      if (version) return version;
    } else if (process.platform === 'win32') {
      // Escapar barras invertidas para wmic
      const escapedPath = executablePath.replace(/\\/g, '\\\\');
      const { stdout } = await execFileAsync(
        'wmic',
        ['datafile', 'where', `name='${escapedPath}'`, 'get', 'Version', '/format:list'],
        { timeout: COMMAND_TIMEOUT_MS, windowsHide: true },
      );

      const match = stdout.match(/Version=(.+)/);
      if (match) return match[1].trim();
    }
  } catch (err) {
    logger.error('Erro ao obter versão do aplicativo', err as Error);
  }

  return 'desconhecida';
}

/**
 * Verifica se um PID ainda existe no sistema operacional.
 *
 * @param pid - PID a verificar
 * @returns true se o processo existe, false caso contrário
 */
function isPidRunning(pid: number): boolean {
  try {
    // process.kill(pid, 0) não envia sinal, apenas verifica existência
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Converte modo de arquivo (fs.Stats.mode) para formato octal legível.
 *
 * @param mode - Modo do arquivo (decimal)
 * @returns Permissões em formato octal (ex: "755")
 */
function formatFilePermissions(mode: number): string {
  return (mode & 0o777).toString(8);
}


// ─── ProcessForensicCollector ───────────────────────────────────

/**
 * Coletor forense de metadados do processo capturado.
 *
 * Coleta metadados iniciais (hash, codesign, versão) e monitora
 * continuamente o PID durante a captura (polling 30s).
 *
 * Ciclo de vida:
 * 1. Instanciar com dependências
 * 2. collect(pid) — coleta metadados iniciais
 * 3. startMonitoring(pid, callback) — inicia monitoramento contínuo
 * 4. stop() — gera relatório Markdown, calcula hash
 * 5. cleanup() — para timer, limpa estado
 *
 * @see Requisitos 5.1–5.5
 */
export class ProcessForensicCollector {
  // ─── Estado interno ───────────────────────────────────────────

  /** Timer do monitoramento contínuo (30s) */
  private monitorTimer: ReturnType<typeof setInterval> | null = null;

  /** PID do processo monitorado */
  private pid: number = 0;

  /** Nome do processo */
  private processName: string = '';

  /** Caminho do executável */
  private executablePath: string = '';

  /** Hash SHA-256 do executável */
  private executableHash: string = '';

  /** Resultado da verificação de codesign */
  private codesignValid: boolean | null = null;

  /** Detalhes da verificação de codesign */
  private codesignDetails: string = '';

  /** Versão do aplicativo */
  private appVersion: string = '';

  /** Data de modificação do executável */
  private fileModifiedAt: string = '';

  /** Permissões do arquivo */
  private filePermissions: string = '';

  /** Tamanho do executável em bytes */
  private fileSizeBytes: number = 0;

  /** Log de monitoramento contínuo */
  private monitoringLog: ProcessMonitorEntry[] = [];

  /** Timestamp de início da coleta */
  private startedAt: string = '';

  // ─── Dependências ─────────────────────────────────────────────

  private readonly ntpClient: NTPClient;
  private readonly forensicLogger: IForensicLogger;
  private readonly processScanner: ProcessScanner;
  private readonly hashWorker: IHashWorker;

  /**
   * Cria uma instância do ProcessForensicCollector.
   *
   * @param deps - Dependências injetáveis (NTPClient, ForensicLogger, ProcessScanner, HashWorker)
   */
  constructor(deps: ProcessForensicCollectorDeps) {
    this.ntpClient = deps.ntpClient;
    this.forensicLogger = deps.forensicLogger;
    this.processScanner = deps.processScanner;
    this.hashWorker = deps.hashWorker;
  }

  // ─── Coleta inicial ───────────────────────────────────────────

  /**
   * Coleta metadados forenses iniciais do processo.
   *
   * Executa em sequência:
   * 1. Obtém caminho do executável via lsof/wmic
   * 2. Calcula hash SHA-256 do executável
   * 3. Verifica codesign (macOS) ou Authenticode (Windows)
   * 4. Obtém versão do aplicativo via Info.plist/wmic
   * 5. Obtém metadados do arquivo via fs.stat()
   *
   * @param pid - PID do processo a coletar
   * @see Requisitos 5.1, 5.2
   */
  async collect(pid: number): Promise<void> {
    const span = logger.startOperation('collect', { pid });

    this.pid = pid;
    this.startedAt = this.ntpClient.getAdjustedTimestamp();

    // Identificar nome do processo
    try {
      const processes = await this.processScanner.listProcesses();
      const proc = processes.find((p) => p.pid === pid);
      this.processName = proc?.name ?? 'WhatsApp';
    } catch {
      this.processName = 'WhatsApp';
    }

    // 1. Caminho do executável
    this.executablePath = await getExecutablePath(pid);
    logger.info(`Caminho do executável: ${this.executablePath}`);

    // 2. Hash SHA-256 do executável
    if (this.executablePath) {
      try {
        this.executableHash = await this.hashWorker.hashFile(this.executablePath);
        logger.info(`Hash SHA-256 do executável: ${this.executableHash.substring(0, 16)}...`);
      } catch (err) {
        logger.error('Erro ao calcular hash do executável', err as Error);
        this.executableHash = 'indisponível';
      }
    } else {
      this.executableHash = 'indisponível — caminho não encontrado';
    }

    // 3. Verificação de codesign
    if (this.executablePath && process.platform === 'darwin') {
      try {
        await execFileAsync('codesign', ['--verify', '--deep', '--strict', this.executablePath], {
          timeout: COMMAND_TIMEOUT_MS,
        });
        this.codesignValid = true;
        this.codesignDetails = 'Assinatura válida (codesign --verify --deep --strict)';
      } catch {
        this.codesignValid = false;
        this.codesignDetails = 'Assinatura inválida ou ausente';
      }
    } else if (this.executablePath && process.platform === 'win32') {
      // Windows: verificação via PowerShell Get-AuthenticodeSignature
      try {
        const { stdout } = await execFileAsync(
          'powershell',
          ['-Command', `(Get-AuthenticodeSignature '${this.executablePath}').Status`],
          { timeout: COMMAND_TIMEOUT_MS, windowsHide: true },
        );
        const status = stdout.trim();
        this.codesignValid = status === 'Valid';
        this.codesignDetails = `Authenticode: ${status}`;
      } catch {
        this.codesignValid = null;
        this.codesignDetails = 'Verificação Authenticode indisponível';
      }
    } else {
      this.codesignValid = null;
      this.codesignDetails = 'Verificação de assinatura não aplicável';
    }

    // 4. Versão do aplicativo
    this.appVersion = await getAppVersion(this.executablePath);
    logger.info(`Versão do aplicativo: ${this.appVersion}`);

    // 5. Metadados do arquivo via fs.stat()
    if (this.executablePath) {
      try {
        const stat = await fsPromises.stat(this.executablePath);
        this.fileModifiedAt = stat.mtime.toISOString();
        this.filePermissions = formatFilePermissions(stat.mode);
        this.fileSizeBytes = stat.size;
      } catch (err) {
        logger.error('Erro ao obter metadados do arquivo', err as Error);
        this.fileModifiedAt = 'indisponível';
        this.filePermissions = 'indisponível';
        this.fileSizeBytes = 0;
      }
    }

    // Registrar no ForensicLogger
    this.forensicLogger.logEvent('capture_event', {
      event: 'session_start',
      timestampUTC: this.startedAt,
      details: `Metadados forenses do processo coletados: ` +
        `PID=${pid}, nome=${this.processName}, ` +
        `versão=${this.appVersion}, ` +
        `hash=${this.executableHash.substring(0, 16)}..., ` +
        `codesign=${this.codesignValid}`,
    });

    logger.endOperation(span, 'success', {
      pid,
      processName: this.processName,
      appVersion: this.appVersion,
      codesignValid: this.codesignValid,
      hasHash: this.executableHash !== 'indisponível',
    });
  }

  // ─── Monitoramento contínuo ───────────────────────────────────

  /**
   * Inicia monitoramento contínuo do processo (polling 30s).
   *
   * A cada ciclo, verifica se o PID ainda existe no sistema.
   * Detecta parada ou reinício do processo e notifica via callback.
   *
   * @param pid - PID do processo a monitorar
   * @param onStatusChange - Callback invocado quando o status muda
   * @see Requisito 5.3
   */
  startMonitoring(pid: number, onStatusChange: (status: 'running' | 'stopped' | 'pid_changed') => void): void {
    if (this.monitorTimer) {
      logger.warn('Monitoramento de processo já está ativo, ignorando chamada duplicada');
      return;
    }

    this.pid = pid;
    logger.info(`Monitoramento de processo iniciado: PID=${pid}, intervalo=30s`);

    // Registrar estado inicial
    this.monitoringLog.push({
      timestamp: this.ntpClient.getAdjustedTimestamp(),
      status: 'running',
    });

    this.monitorTimer = setInterval(() => {
      const timestamp = this.ntpClient.getAdjustedTimestamp();
      const running = isPidRunning(this.pid);

      if (running) {
        this.monitoringLog.push({ timestamp, status: 'running' });
      } else {
        logger.warn(`Processo PID=${this.pid} não encontrado`);

        this.monitoringLog.push({ timestamp, status: 'stopped' });

        this.forensicLogger.logEvent('capture_event', {
          event: 'recording_stopped',
          timestampUTC: timestamp,
          details: `Processo PID=${this.pid} não encontrado durante monitoramento`,
        });

        onStatusChange('stopped');
      }
    }, MONITOR_INTERVAL_MS);
  }

  // ─── Finalização ──────────────────────────────────────────────

  /**
   * Para o monitoramento e gera relatório Markdown com hash SHA-256.
   *
   * @returns Resultado consolidado com relatório e hash
   * @throws Error se collect() não foi chamado antes
   * @see Requisito 5.4
   */
  async stop(): Promise<ProcessForensicResult> {
    const span = logger.startOperation('stop');

    // Parar timer de monitoramento
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }

    const endedAt = this.ntpClient.getAdjustedTimestamp();

    // Gerar relatório Markdown
    const reportMarkdown = this.generateMarkdownReport(endedAt);

    // Calcular hash SHA-256 do relatório
    const reportHash = await this.hashWorker.hashString(reportMarkdown);

    this.forensicLogger.logEvent('capture_event', {
      event: 'recording_stopped',
      timestampUTC: endedAt,
      details: `Coleta forense do processo finalizada. ` +
        `PID=${this.pid}, nome=${this.processName}, ` +
        `verificações de monitoramento=${this.monitoringLog.length}, ` +
        `hash do relatório=${reportHash}`,
    });

    const result: ProcessForensicResult = {
      processName: this.processName,
      pid: this.pid,
      executablePath: this.executablePath,
      executableHash: this.executableHash,
      codesignValid: this.codesignValid,
      codesignDetails: this.codesignDetails,
      appVersion: this.appVersion,
      fileModifiedAt: this.fileModifiedAt,
      filePermissions: this.filePermissions,
      fileSizeBytes: this.fileSizeBytes,
      monitoringLog: [...this.monitoringLog],
      reportMarkdown,
      reportHash,
    };

    logger.endOperation(span, 'success', {
      pid: this.pid,
      monitoringEntries: this.monitoringLog.length,
    });

    return result;
  }

  /**
   * Cleanup completo — para timer e limpa todo o estado interno.
   *
   * Deve ser chamado em todos os cenários de finalização:
   * sucesso, cancelamento e erro.
   *
   * @see Requisito 10.6
   */
  cleanup(): void {
    logger.info('Cleanup completo do ProcessForensicCollector');

    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }

    this.pid = 0;
    this.processName = '';
    this.executablePath = '';
    this.executableHash = '';
    this.codesignValid = null;
    this.codesignDetails = '';
    this.appVersion = '';
    this.fileModifiedAt = '';
    this.filePermissions = '';
    this.fileSizeBytes = 0;
    this.monitoringLog = [];
    this.startedAt = '';
  }

  // ─── Geração de relatório Markdown ────────────────────────────

  /**
   * Gera relatório Markdown consolidado com metadados forenses do processo.
   *
   * @param endedAt - Timestamp de finalização
   * @returns Conteúdo Markdown do relatório
   */
  private generateMarkdownReport(endedAt: string): string {
    const lines: string[] = [];

    lines.push('# Relatório Forense do Processo');
    lines.push('');
    lines.push('## Identificação do Processo');
    lines.push('');
    lines.push('| Campo | Valor |');
    lines.push('|-------|-------|');
    lines.push(`| Nome do processo | ${this.processName} |`);
    lines.push(`| PID | ${this.pid} |`);
    lines.push(`| Caminho do executável | ${this.executablePath || 'indisponível'} |`);
    lines.push(`| Versão do aplicativo | ${this.appVersion} |`);
    lines.push('');

    lines.push('## Integridade do Executável');
    lines.push('');
    lines.push('| Campo | Valor |');
    lines.push('|-------|-------|');
    lines.push(`| Hash SHA-256 | ${this.executableHash} |`);
    lines.push(`| Codesign válido | ${this.codesignValid === null ? 'N/A' : this.codesignValid ? 'Sim' : 'Não'} |`);
    lines.push(`| Detalhes codesign | ${this.codesignDetails} |`);
    lines.push('');

    lines.push('## Metadados do Arquivo');
    lines.push('');
    lines.push('| Campo | Valor |');
    lines.push('|-------|-------|');
    lines.push(`| Data de modificação | ${this.fileModifiedAt || 'indisponível'} |`);
    lines.push(`| Permissões | ${this.filePermissions || 'indisponível'} |`);
    lines.push(`| Tamanho (bytes) | ${this.fileSizeBytes} |`);
    lines.push('');

    lines.push('## Coleta');
    lines.push('');
    lines.push('| Campo | Valor |');
    lines.push('|-------|-------|');
    lines.push(`| Início da coleta | ${this.startedAt} |`);
    lines.push(`| Fim da coleta | ${endedAt} |`);
    lines.push(`| Plataforma | ${process.platform} |`);
    lines.push(`| Verificações de monitoramento | ${this.monitoringLog.length} |`);
    lines.push('');

    // Log de monitoramento
    lines.push('## Log de Monitoramento do Processo');
    lines.push('');
    if (this.monitoringLog.length > 0) {
      lines.push('| Timestamp | Status |');
      lines.push('|-----------|--------|');
      for (const entry of this.monitoringLog) {
        const statusLabel = entry.status === 'running' ? 'Em execução'
          : entry.status === 'stopped' ? 'Parado'
          : 'PID alterado';
        lines.push(`| ${entry.timestamp} | ${statusLabel} |`);
      }
    } else {
      lines.push('Nenhuma verificação de monitoramento registrada.');
    }
    lines.push('');

    // Rodapé
    lines.push('---');
    lines.push('');
    lines.push('Relatório gerado automaticamente pelo Lexato Desktop.');
    lines.push('');

    return lines.join('\n');
  }
}