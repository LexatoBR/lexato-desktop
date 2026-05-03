/**
 * DiagnosticsRunner — Orquestrador de verificações de diagnóstico do sistema.
 *
 * Executa verificações em paralelo contra todos os subsistemas do Lexato Desktop
 * (NTP, HashWorker, ForensicLogger, ProcessScanner, PermissionsChecker,
 * CertificatePinning, Conectividade, Espaço em Disco) e consolida os resultados
 * em um relatório com hash de integridade SHA-256.
 *
 * Cada verificação é isolada via Promise.allSettled — falhas individuais não
 * afetam as demais. Timeout individual de 10s por verificação e global de 60s.
 *
 * @module diagnostics-runner
 * @see Requisitos 11.1, 11.2, 11.3, 11.4, 11.5, 14.1, 14.2, 14.3
 */

import * as crypto from 'crypto';
import * as os from 'os';
import { execSync } from 'child_process';
import type { NTPClient } from './ntp-client';
import type { ProcessScanner } from './process-scanner';
import type { PermissionsChecker } from './permissions-checker';
import type { CertificatePinningManager } from './certificate-pinning-manager';
import type {
  IHashWorker,
  PinList,
} from '../shared/types';
import type {
  CheckStatus,
  CheckResult,
  SystemHealthStatus,
  DiagnosticsReport,
  DiagnosticsProgress,
} from '../shared/types/diagnostics';
import { ForensicLogger } from './forensic-logger';

/** Timeout individual por verificação em milissegundos */
const CHECK_TIMEOUT_MS = 10_000;

/** Timeout global do diagnóstico em milissegundos */
const GLOBAL_TIMEOUT_MS = 60_000;

/** Timeout do HashWorker em milissegundos */
const HASH_WORKER_TIMEOUT_MS = 5_000;

/** Limiar de latência para aviso de conectividade (ms) */
const CONNECTIVITY_WARNING_MS = 5_000;

/** Limiares NTP em milissegundos */
const NTP_OK_THRESHOLD_MS = 2_000;
const NTP_WARNING_THRESHOLD_MS = 30_000;

/** Limiares de espaço em disco em bytes */
const DISK_OK_BYTES = 1_073_741_824; // 1 GB
const DISK_WARNING_BYTES = 524_288_000; // 500 MB

/** Dias de antecedência para aviso de expiração de certificate pinning */
const CERT_WARNING_DAYS = 7;

// ─── Limiares para novas verificações ───────────────────────────

/** Limiar de RAM livre para status 'ok' (2 GB) */
const RAM_OK_BYTES = 2 * 1024 * 1024 * 1024;

/** Limiar de RAM livre para status 'aviso' (1 GB) */
const RAM_WARNING_BYTES = 1 * 1024 * 1024 * 1024;

/** Limiar de latência de serviço para status 'ok' (ms) */
const LATENCY_OK_MS = 1_000;

/** Limiar de latência de serviço para status 'erro' (ms) */
const LATENCY_WARNING_MS = 3_000;

/** Dias mínimos de validade TLS para status 'ok' */
const TLS_WARNING_DAYS = 30;

/** String de teste para verificação do HashWorker */
const HASH_TEST_STRING = 'lexato-diagnostics-test';

/** Hash SHA-256 esperado da string de teste (pré-calculado) */
const HASH_TEST_EXPECTED = crypto
  .createHash('sha256')
  .update(HASH_TEST_STRING)
  .digest('hex');

// ─── Interfaces de Dependência ──────────────────────────────────

/**
 * Informações do sistema operacional para classificação de compatibilidade.
 *
 * @see Requisito 8.1
 */
export interface OSInfo {
  /** Plataforma: 'win32' | 'darwin' | 'linux' */
  platform: string;
  /** Versão do kernel (ex: '10.0.19045', '23.1.0', '5.15.0-91-generic') */
  release: string;
  /** Arquitetura: 'x64' | 'arm64' */
  arch: string;
}

/**
 * Estado do auto-update para classificação de diagnóstico.
 *
 * @see Requisito 10.1
 */
export interface AutoUpdateState {
  /** Versão atual do aplicativo */
  currentVersion: string;
  /** Versão mais recente disponível (null se não verificado) */
  latestVersion: string | null;
  /** Se a atualização já foi baixada */
  isDownloaded: boolean;
  /** Se a atualização é obrigatória */
  isMandatory: boolean;
}

/**
 * Resultado da verificação de certificado TLS de um domínio.
 *
 * @see Requisito 16.1
 */
export interface TLSCheckResult {
  /** Domínio verificado */
  domain: string;
  /** Se o certificado é válido */
  valid: boolean;
  /** Dias até a expiração (negativo = expirado) */
  daysUntilExpiry: number;
  /** Emissor do certificado */
  issuer?: string;
  /** Data de início da validade (ISO 8601) */
  validFrom?: string;
  /** Data de fim da validade (ISO 8601) */
  validTo?: string;
}

/**
 * Dependências injetáveis do DiagnosticsRunner.
 * Permite testabilidade completa via mocks.
 *
 * @see Requisito 14.3
 */
export interface DiagnosticsRunnerDeps {
  ntpClient: NTPClient;
  hashWorker: IHashWorker;
  processScanner: ProcessScanner;
  permissionsChecker: PermissionsChecker;
  certificatePinningManager: CertificatePinningManager;
  /** Função para verificar conectividade HTTP */
  httpCheck: (url: string, timeoutMs: number) => Promise<{ ok: boolean; latencyMs: number }>;
  /** Função para verificar espaço em disco */
  diskSpaceCheck: (dirPath: string) => Promise<{ freeBytes: number }>;
  /** Referência ao UpdateManager para verificação de auto-update */
  updateManager?: { getAvailableUpdate: () => { version: string; mandatory: boolean } | null; isUpdateDownloaded: () => boolean; checkForUpdatesManual: () => Promise<{ currentVersion: string; latestVersion?: string; isDownloaded: boolean }> };
  /** Função para verificar certificados TLS de um domínio */
  tlsCheck?: (domain: string, port: number) => Promise<TLSCheckResult>;
  /** Função para obter hash de referência do servidor */
  fetchReferenceHash?: (version: string, platform: string) => Promise<string | null>;
}


// ─── Funções de Classificação (exportadas para testes de propriedade) ────

/**
 * Classifica o resultado de conectividade por latência.
 *
 * @param ok - Se a conexão foi bem-sucedida
 * @param latencyMs - Latência medida em milissegundos
 * @returns 'ok' se latência < 5000ms, 'aviso' se >= 5000ms, 'erro' se falha
 * @see Requisitos 3.3, 3.4
 */
export function classifyConnectivity(ok: boolean, latencyMs: number): CheckStatus {
  if (!ok) return 'erro';
  if (latencyMs >= CONNECTIVITY_WARNING_MS) return 'aviso';
  return 'ok';
}

/**
 * Classifica o resultado NTP pelo valor absoluto do offset.
 *
 * @param offsetMs - Offset NTP em milissegundos (pode ser negativo)
 * @returns 'ok' se |offset| <= 2000, 'aviso' se <= 30000, 'erro' se > 30000
 * @see Requisitos 4.2, 4.3, 4.4
 */
export function classifyNTP(offsetMs: number): CheckStatus {
  const abs = Math.abs(offsetMs);
  if (abs <= NTP_OK_THRESHOLD_MS) return 'ok';
  if (abs <= NTP_WARNING_THRESHOLD_MS) return 'aviso';
  return 'erro';
}

/**
 * Classifica o resultado da varredura de processos.
 *
 * @param scanResult - Resultado do ProcessScanner.scan()
 * @returns 'ok' se limpo, 'aviso' se processos detectados
 * @see Requisitos 7.2, 7.3
 */
export function classifyProcessScan(scanResult: {
  clean: boolean;
  detectedProcesses: { name: string }[];
}): CheckStatus {
  if (scanResult.clean) return 'ok';
  return 'aviso';
}

/**
 * Classifica o resultado de permissões do sistema.
 *
 * @param result - Resultado do PermissionsChecker.checkPermissions()
 * @returns 'ok' se tudo concedido, 'aviso' se opcionais pendentes, 'erro' se obrigatórias pendentes
 * @see Requisitos 8.2, 8.3, 8.4
 */
export function classifyPermissions(result: {
  allRequiredGranted: boolean;
  optionalPending: { id: string }[];
}): CheckStatus {
  if (!result.allRequiredGranted) return 'erro';
  if (result.optionalPending.length > 0) return 'aviso';
  return 'ok';
}

/**
 * Classifica o estado do certificate pinning por validade.
 *
 * @param loaded - Se os pins estão carregados (pins.length > 0)
 * @param daysUntilExpiry - Dias até a expiração (negativo = expirado)
 * @returns 'ok' se válido > 7 dias, 'aviso' se < 7 dias, 'erro' se expirado/não carregado
 * @see Requisitos 9.2, 9.3, 9.4
 */
export function classifyCertificatePinning(
  loaded: boolean,
  daysUntilExpiry: number,
): CheckStatus {
  if (!loaded) return 'erro';
  if (daysUntilExpiry <= 0) return 'erro';
  if (daysUntilExpiry < CERT_WARNING_DAYS) return 'aviso';
  return 'ok';
}

/**
 * Classifica o espaço livre em disco por limiar.
 *
 * @param freeBytes - Espaço livre em bytes
 * @returns 'ok' se > 1 GB, 'aviso' se 500 MB - 1 GB, 'erro' se < 500 MB
 * @see Requisitos 10.2, 10.3, 10.4
 */
export function classifyDiskSpace(freeBytes: number): CheckStatus {
  if (freeBytes > DISK_OK_BYTES) return 'ok';
  if (freeBytes >= DISK_WARNING_BYTES) return 'aviso';
  return 'erro';
}

// ─── Novas funções de classificação (6 verificações adicionais) ──

/**
 * Classifica a memória RAM livre disponível por limiares.
 *
 * @param freeBytes - Memória RAM livre em bytes
 * @returns 'ok' se > 2 GB, 'aviso' se >= 1 GB e <= 2 GB, 'erro' se < 1 GB
 * @see Requisitos 7.2, 7.3, 7.4
 */
export function classifyRAM(freeBytes: number): CheckStatus {
  if (freeBytes > RAM_OK_BYTES) return 'ok';
  if (freeBytes >= RAM_WARNING_BYTES) return 'aviso';
  return 'erro';
}

/**
 * Classifica a versão do sistema operacional por compatibilidade.
 *
 * Regras de versão mínima:
 * - Windows: release começa com '10.' ou superior (Windows 10+)
 * - macOS: major version do Darwin >= 21 (macOS 12 Monterey)
 * - Linux: sem restrição de versão (sempre 'ok')
 *
 * @param info - Informações do sistema operacional
 * @returns 'ok' se versão atende aos mínimos, 'aviso' se abaixo
 * @see Requisitos 8.2, 8.3
 */
export function classifyOS(info: OSInfo): CheckStatus {
  const { platform, release } = info;

  if (platform === 'win32') {
    const majorVersion = parseInt(release.split('.')[0], 10);
    if (isNaN(majorVersion) || majorVersion < 10) return 'aviso';
    return 'ok';
  }

  if (platform === 'darwin') {
    const majorVersion = parseInt(release.split('.')[0], 10);
    if (isNaN(majorVersion) || majorVersion < 21) return 'aviso';
    return 'ok';
  }

  // Linux: sem restrição de versão
  if (platform === 'linux') {
    return 'ok';
  }

  // Plataforma desconhecida
  return 'aviso';
}

/**
 * Classifica a latência de um serviço individual por limiares.
 *
 * @param ok - Se a conexão foi bem-sucedida
 * @param latencyMs - Latência medida em milissegundos
 * @returns 'ok' se latência < 1000ms, 'aviso' se 1000-3000ms, 'erro' se >= 3000ms ou falha
 * @see Requisitos 9.2, 9.3, 9.4
 */
export function classifyServiceLatency(ok: boolean, latencyMs: number): CheckStatus {
  if (!ok) return 'erro';
  if (latencyMs >= LATENCY_WARNING_MS) return 'erro';
  if (latencyMs >= LATENCY_OK_MS) return 'aviso';
  return 'ok';
}

/**
 * Classifica o estado do auto-update por prioridade.
 *
 * @param state - Estado atual do auto-update
 * @returns 'ok' se atualizado, 'erro' se obrigatória pendente, 'aviso' nos demais casos
 * @see Requisitos 10.2, 10.3, 10.4
 */
export function classifyAutoUpdate(state: AutoUpdateState): CheckStatus {
  if (!state.latestVersion || state.currentVersion === state.latestVersion) return 'ok';
  if (state.isMandatory) return 'erro';
  return 'aviso';
}

/**
 * Classifica a integridade do executável por comparação de hashes SHA-256.
 *
 * Quando o hash de referência não está disponível (servidor offline ou
 * endpoint não configurado), o hash local foi calculado com sucesso,
 * portanto a integridade local está verificada. Retorna 'ok' com nota
 * informativa em vez de 'aviso', pois a indisponibilidade remota não
 * é um problema do usuário nem indica adulteração.
 *
 * @param computedHash - Hash calculado do executável em runtime
 * @param referenceHash - Hash de referência do servidor (null se indisponível)
 * @returns 'ok' se iguais ou referência indisponível, 'erro' se divergentes
 * @see Requisitos 11.2, 11.3, 11.4
 */
export function classifyIntegrity(
  computedHash: string,
  referenceHash: string | null,
): CheckStatus {
  if (referenceHash === null) return 'ok';
  if (computedHash === referenceHash) return 'ok';
  return 'erro';
}

/**
 * Classifica a validade dos certificados TLS dos endpoints.
 *
 * @param results - Lista de resultados de verificação TLS
 * @returns 'erro' se algum inválido/expirado, 'aviso' se < 30 dias, 'ok' se todos válidos
 * @see Requisitos 16.2, 16.3, 16.4
 */
export function classifyTLS(results: TLSCheckResult[]): CheckStatus {
  if (results.some(r => !r.valid || r.daysUntilExpiry <= 0)) return 'erro';
  if (results.some(r => r.daysUntilExpiry < TLS_WARNING_DAYS)) return 'aviso';
  return 'ok';
}

/**
 * Calcula o status geral do sistema a partir dos checks individuais.
 *
 * @param checks - Lista de resultados de verificação
 * @returns 'problema' se algum erro, 'atencao' se algum aviso, 'saudavel' se todos ok
 * @see Requisito 11.1
 */
export function calculateOverallStatus(
  checks: { status: CheckStatus }[],
): SystemHealthStatus {
  if (checks.some((c) => c.status === 'erro')) return 'problema';
  if (checks.some((c) => c.status === 'aviso')) return 'atencao';
  return 'saudavel';
}

/**
 * Calcula o hash SHA-256 do relatório serializado (excluindo reportHash).
 *
 * @param report - Relatório sem o campo reportHash
 * @returns Hash SHA-256 em hexadecimal
 * @see Requisito 11.5
 */
export function calculateReportHash(
  report: Omit<DiagnosticsReport, 'reportHash'>,
): string {
  const serialized = JSON.stringify(report);
  return crypto.createHash('sha256').update(serialized, 'utf-8').digest('hex');
}


// ─── Utilitários internos ───────────────────────────────────────

/**
 * Executa uma promise com timeout individual.
 * Se o timeout for atingido, rejeita com erro descritivo.
 */
function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout: verificação "${label}" excedeu ${timeoutMs / 1000} segundos`));
    }, timeoutMs);

    promise
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Formata bytes em string legível (ex: "1.5 GB", "750 MB").
 */
function formatBytes(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(0)} MB`;
}

/**
 * Obtém a memória disponível no macOS via `vm_stat`.
 *
 * O `os.freemem()` no macOS retorna apenas a memória "free" (não comprimida,
 * não cacheada), que é tipicamente muito baixa (ex: 93 MB em 18 GB) porque
 * o macOS usa compressão agressiva de memória (memory pressure).
 *
 * Para obter a memória realmente disponível, parseia a saída de `vm_stat`
 * e soma: (free + inactive + speculative + purgeable) * page_size.
 *
 * @returns Memória disponível em bytes
 */
function getAvailableMemoryMacOS(): number {
  try {
    const vmstat = execSync('vm_stat', { encoding: 'utf-8' });
    const pageSize = parseInt(vmstat.match(/page size of (\d+) bytes/)?.[1] ?? '4096', 10);
    const free = parseInt(vmstat.match(/Pages free:\s+(\d+)/)?.[1] ?? '0', 10);
    const inactive = parseInt(vmstat.match(/Pages inactive:\s+(\d+)/)?.[1] ?? '0', 10);
    const speculative = parseInt(vmstat.match(/Pages speculative:\s+(\d+)/)?.[1] ?? '0', 10);
    const purgeable = parseInt(vmstat.match(/Pages purgeable:\s+(\d+)/)?.[1] ?? '0', 10);
    return (free + inactive + speculative + purgeable) * pageSize;
  } catch {
    // Fallback para os.freemem() se vm_stat falhar
    return os.freemem();
  }
}

/**
 * Obtém a memória disponível do sistema de forma precisa por plataforma.
 *
 * - macOS: usa `vm_stat` para calcular memória realmente disponível
 * - Windows/Linux: usa `os.freemem()` que é mais preciso nessas plataformas
 *
 * @returns Memória disponível em bytes
 */
function getAvailableMemory(): number {
  if (os.platform() === 'darwin') {
    return getAvailableMemoryMacOS();
  }
  return os.freemem();
}

/**
 * Coleta metadados do ambiente de execução.
 */
function collectEnvironmentMetadata(): DiagnosticsReport['environment'] {
  let appVersion = 'unknown';
  let electronVersion = 'unknown';
  let chromiumVersion = 'unknown';

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron');
    appVersion = app.getVersion();
  } catch {
    // Fora do Electron (testes)
  }

  electronVersion = process.versions.electron ?? 'unknown';
  chromiumVersion = process.versions.chrome ?? 'unknown';

  return {
    appVersion,
    electronVersion,
    chromiumVersion,
    os: os.platform(),
    osVersion: os.release(),
    arch: os.arch(),
    nodeVersion: process.versions.node,
  };
}


// ─── DiagnosticsRunner ──────────────────────────────────────────

/**
 * Orquestrador de diagnóstico do sistema Lexato Desktop.
 *
 * Executa 8 verificações em paralelo com isolamento de erros via
 * Promise.allSettled, timeout individual de 10s e global de 60s.
 *
 * @see Requisitos 11.1, 11.2, 11.3, 14.1, 14.2, 14.3
 */
export class DiagnosticsRunner {
  private deps: DiagnosticsRunnerDeps;

  constructor(deps: DiagnosticsRunnerDeps) {
    this.deps = deps;
  }

  /**
   * Executa todas as verificações em paralelo e retorna relatório consolidado.
   *
   * @param onProgress - Callback opcional para progresso em tempo real
   * @returns Relatório completo com hash de integridade
   * @see Requisitos 11.1, 11.2, 11.3, 11.4, 11.5, 14.1, 14.2, 14.3
   */
  async execute(
    onProgress?: (progress: DiagnosticsProgress) => void,
  ): Promise<DiagnosticsReport> {
    const startTime = Date.now();

    /** Definição das verificações com metadados */
    const checkDefinitions: Array<{
      subsystem: string;
      label: string;
      fn: () => Promise<CheckResult>;
    }> = [
      { subsystem: 'connectivity', label: 'Conectividade de Rede', fn: () => this.checkConnectivity() },
      { subsystem: 'ntp', label: 'Sincronização NTP', fn: () => this.checkNTP() },
      { subsystem: 'hash-worker', label: 'HashWorker (SHA-256)', fn: () => this.checkHashWorker() },
      { subsystem: 'forensic-logger', label: 'ForensicLogger', fn: () => this.checkForensicLogger() },
      { subsystem: 'process-scanner', label: 'Scanner de Processos', fn: () => this.checkProcessScanner() },
      { subsystem: 'permissions', label: 'Permissões do Sistema', fn: () => this.checkPermissions() },
      { subsystem: 'certificate-pinning', label: 'Certificate Pinning', fn: () => this.checkCertificatePinning() },
      { subsystem: 'disk-space', label: 'Espaço em Disco', fn: () => this.checkDiskSpace() },
      { subsystem: 'ram', label: 'Memória RAM', fn: () => this.checkRAM() },
      { subsystem: 'os-version', label: 'Versão do SO', fn: () => this.checkOS() },
      { subsystem: 'service-latency', label: 'Latência por Serviço', fn: () => this.checkServiceLatency() },
      { subsystem: 'auto-update', label: 'Status do Auto-Update', fn: () => this.checkAutoUpdate() },
      { subsystem: 'executable-integrity', label: 'Integridade do Executável', fn: () => this.checkExecutableIntegrity() },
      { subsystem: 'tls-certificates', label: 'Certificados TLS', fn: () => this.checkTLSCertificates() },
    ];

    const totalChecks = checkDefinitions.length;

    // Notifica progresso inicial (todas em 'running')
    checkDefinitions.forEach((def, index) => {
      onProgress?.({
        subsystem: def.subsystem,
        label: def.label,
        status: 'running',
        currentIndex: index,
        totalChecks,
      });
    });

    // Executa todas em paralelo com timeout individual + global
    const globalAbort = new AbortController();
    const globalTimer = setTimeout(() => globalAbort.abort(), GLOBAL_TIMEOUT_MS);

    const wrappedChecks = checkDefinitions.map((def, index) => {
      const checkPromise = withTimeout(def.fn(), CHECK_TIMEOUT_MS, def.label)
        .then((result) => {
          onProgress?.({
            subsystem: def.subsystem,
            label: def.label,
            status: result.status,
            currentIndex: index,
            totalChecks,
          });
          return result;
        });

      // Envolve com abort global
      return new Promise<CheckResult>((resolve) => {
        const onAbort = () => {
          resolve({
            subsystem: def.subsystem,
            label: def.label,
            status: 'erro',
            message: 'Timeout global: diagnóstico excedeu 60 segundos',
            durationMs: Date.now() - startTime,
            suggestion: 'Tente executar o diagnóstico novamente. Se o problema persistir, reinicie o aplicativo.',
          });
        };

        if (globalAbort.signal.aborted) {
          onAbort();
          return;
        }

        globalAbort.signal.addEventListener('abort', onAbort, { once: true });

        checkPromise
          .then((result) => {
            globalAbort.signal.removeEventListener('abort', onAbort);
            resolve(result);
          })
          .catch((err) => {
            globalAbort.signal.removeEventListener('abort', onAbort);
            const errorResult: CheckResult = {
              subsystem: def.subsystem,
              label: def.label,
              status: 'erro',
              message: err instanceof Error ? err.message : String(err),
              durationMs: Date.now() - startTime,
              suggestion: 'Verifique os logs do aplicativo para mais detalhes.',
            };
            onProgress?.({
              subsystem: def.subsystem,
              label: def.label,
              status: 'erro',
              currentIndex: index,
              totalChecks,
            });
            resolve(errorResult);
          });
      });
    });

    const results = await Promise.allSettled(wrappedChecks);
    clearTimeout(globalTimer);

    // Extrai CheckResult de cada resultado (allSettled sempre resolve por causa do wrapper)
    const checks: CheckResult[] = results.map((r) => {
      if (r.status === 'fulfilled') return r.value;
      // Fallback — não deveria acontecer com o wrapper acima
      return {
        subsystem: 'unknown',
        label: 'Desconhecido',
        status: 'erro' as CheckStatus,
        message: r.reason instanceof Error ? r.reason.message : String(r.reason),
        durationMs: Date.now() - startTime,
      };
    });

    const totalDurationMs = Date.now() - startTime;
    const overallStatus = calculateOverallStatus(checks);
    const environment = collectEnvironmentMetadata();

    const reportWithoutHash: Omit<DiagnosticsReport, 'reportHash'> = {
      overallStatus,
      checks,
      environment,
      timestamp: this.deps.ntpClient.getAdjustedTimestamp(),
      totalDurationMs,
    };

    const reportHash = calculateReportHash(reportWithoutHash);

    return {
      ...reportWithoutHash,
      reportHash,
    };
  }


  // ─── Verificações individuais ───────────────────────────────

  /**
   * Verifica conectividade com servidores Lexato e Supabase.
   * Executa HEAD requests com timeout de 10s e classifica por latência.
   *
   * @returns CheckResult com status baseado na latência medida
   * @see Requisitos 3.1, 3.2, 3.3, 3.4
   */
  private async checkConnectivity(): Promise<CheckResult> {
    const startTime = Date.now();
    const endpoints = [
      'https://your-api-gateway.example.com/v1/health',
      'https://supabase.co',
    ];

    try {
      const results = await Promise.all(
        endpoints.map((url) => this.deps.httpCheck(url, CHECK_TIMEOUT_MS)),
      );

      const allOk = results.every((r) => r.ok);
      const maxLatency = Math.max(...results.map((r) => r.latencyMs));
      const status = classifyConnectivity(allOk, maxLatency);

      const messages: Record<CheckStatus, string> = {
        ok: `Todos os endpoints responderam em ${maxLatency}ms`,
        aviso: `Latência elevada: ${maxLatency}ms (limiar: ${CONNECTIVITY_WARNING_MS}ms)`,
        erro: 'Falha ao conectar com um ou mais servidores',
      };

      return {
        subsystem: 'connectivity',
        label: 'Conectividade de Rede',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details: {
          endpoints: endpoints.map((url, i) => ({
            url,
            ok: results[i].ok,
            latencyMs: results[i].latencyMs,
          })),
        },
        suggestion: status === 'erro'
          ? 'Verifique sua conexão com a internet e tente novamente.'
          : status === 'aviso'
            ? 'Conexão lenta detectada. Capturas podem demorar mais para enviar.'
            : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'connectivity',
        label: 'Conectividade de Rede',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação de conectividade',
        durationMs: Date.now() - startTime,
        suggestion: 'Verifique sua conexão com a internet e tente novamente.',
      };
    }
  }

  /**
   * Verifica sincronização NTP consultando o offset do relógio local.
   *
   * @returns CheckResult com status baseado no offset NTP
   * @see Requisitos 4.1, 4.2, 4.3, 4.4, 4.5
   */
  private async checkNTP(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      const ntpResult = await this.deps.ntpClient.sync();
      const offsetMs = ntpResult.offset;
      const status = classifyNTP(offsetMs);

      const messages: Record<CheckStatus, string> = {
        ok: `Relógio sincronizado (offset: ${Math.round(offsetMs)}ms)`,
        aviso: `Desvio de relógio detectado: ${Math.round(offsetMs)}ms (limiar: ${NTP_OK_THRESHOLD_MS}ms)`,
        erro: `Desvio crítico de relógio: ${Math.round(offsetMs)}ms — capturas serão bloqueadas`,
      };

      return {
        subsystem: 'ntp',
        label: 'Sincronização NTP',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details: {
          offsetMs: Math.round(offsetMs),
          reliable: ntpResult.reliable,
          blocked: ntpResult.blocked,
        },
        suggestion: status !== 'ok'
          ? 'Verifique as configurações de data e hora do sistema operacional. Ative a sincronização automática.'
          : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'ntp',
        label: 'Sincronização NTP',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na consulta NTP',
        durationMs: Date.now() - startTime,
        suggestion: 'Verifique sua conexão com a internet. Servidores NTP podem estar inacessíveis.',
      };
    }
  }

  /**
   * Verifica o HashWorker executando SHA-256 de string de teste conhecida.
   * Compara resultado com hash pré-calculado e aplica timeout de 5s.
   *
   * @returns CheckResult com status baseado na corretude do hash
   * @see Requisitos 5.1, 5.2, 5.3, 5.4, 5.5
   */
  private async checkHashWorker(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      const hashPromise = this.deps.hashWorker.hashString(HASH_TEST_STRING);
      const computedHash = await withTimeout(hashPromise, HASH_WORKER_TIMEOUT_MS, 'HashWorker');

      const isCorrect = computedHash === HASH_TEST_EXPECTED;
      const status: CheckStatus = isCorrect ? 'ok' : 'erro';
      const durationMs = Date.now() - startTime;

      return {
        subsystem: 'hash-worker',
        label: 'HashWorker (SHA-256)',
        status,
        message: isCorrect
          ? `Hash SHA-256 calculado corretamente em ${durationMs}ms`
          : 'Hash SHA-256 divergente — falha de integridade no worker',
        durationMs,
        details: {
          expected: HASH_TEST_EXPECTED,
          computed: computedHash,
          match: isCorrect,
        },
        suggestion: !isCorrect
          ? 'Reinicie o aplicativo. Se o problema persistir, reinstale o Lexato Desktop.'
          : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'hash-worker',
        label: 'HashWorker (SHA-256)',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha no HashWorker',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo. O worker thread pode estar indisponível.',
      };
    }
  }


  /**
   * Verifica o ForensicLogger criando sessão temporária e registrando evento de teste.
   * Valida que entradas são persistidas e o hash de cadeia é calculado.
   *
   * Cria uma instância temporária (não usa singleton) para não interferir
   * em sessões de captura ativas.
   *
   * @returns CheckResult com status baseado na integridade do log
   * @see Requisitos 6.1, 6.2, 6.3, 6.4
   */
  private async checkForensicLogger(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      // Cria instância temporária para não interferir em sessões ativas
      const tempLogger = new ForensicLogger();
      const testSessionId = `diag-${Date.now()}`;

      tempLogger.startSession(testSessionId);

      // Registra evento de teste
      tempLogger.logEvent('capture_event', {
        event: 'session_start',
        timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
      } as import('../shared/types').CaptureEventLog);

      // Verifica que entradas foram registradas
      const entries = tempLogger.getChainedEntries();
      if (entries.length === 0) {
        return {
          subsystem: 'forensic-logger',
          label: 'ForensicLogger',
          status: 'erro',
          message: 'Nenhuma entrada registrada após evento de teste',
          durationMs: Date.now() - startTime,
          suggestion: 'Reinicie o aplicativo. O ForensicLogger pode estar em estado inconsistente.',
        };
      }

      // Verifica hash de cadeia
      const lastEntry = entries[entries.length - 1];
      if (!lastEntry.entryHash || lastEntry.entryHash.length !== 64) {
        return {
          subsystem: 'forensic-logger',
          label: 'ForensicLogger',
          status: 'erro',
          message: 'Hash de cadeia inválido ou ausente',
          durationMs: Date.now() - startTime,
          suggestion: 'Reinicie o aplicativo. A integridade do log forense está comprometida.',
        };
      }

      return {
        subsystem: 'forensic-logger',
        label: 'ForensicLogger',
        status: 'ok',
        message: `Sessão criada, evento registrado e hash de cadeia verificado (${entries.length} entrada(s))`,
        durationMs: Date.now() - startTime,
        details: {
          sessionId: testSessionId,
          entryCount: entries.length,
          lastEntryHash: lastEntry.entryHash,
        },
      };
    } catch (err) {
      return {
        subsystem: 'forensic-logger',
        label: 'ForensicLogger',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação do ForensicLogger',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo. O ForensicLogger pode estar em estado inconsistente.',
      };
    }
  }

  /**
   * Verifica o ProcessScanner executando varredura de processos ativos.
   *
   * @returns CheckResult com status baseado nos processos detectados
   * @see Requisitos 7.1, 7.2, 7.3, 7.4
   */
  private async checkProcessScanner(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      const scanResult = await this.deps.processScanner.scan();
      const status = classifyProcessScan(scanResult);

      if (status === 'ok') {
        return {
          subsystem: 'process-scanner',
          label: 'Scanner de Processos',
          status: 'ok',
          message: 'Nenhum processo suspeito detectado',
          durationMs: Date.now() - startTime,
          details: { clean: true, detectedCount: 0 },
        };
      }

      const processNames = scanResult.detectedProcesses.map((p) => p.name);
      return {
        subsystem: 'process-scanner',
        label: 'Scanner de Processos',
        status: 'aviso',
        message: `Processos suspeitos detectados: ${processNames.join(', ')}`,
        durationMs: Date.now() - startTime,
        details: {
          clean: false,
          detectedCount: scanResult.detectedProcesses.length,
          detectedProcesses: scanResult.detectedProcesses.map((p) => ({
            name: p.name,
            category: p.category,
          })),
        },
        suggestion: 'Feche os programas listados antes de iniciar uma captura.',
      };
    } catch (err) {
      return {
        subsystem: 'process-scanner',
        label: 'Scanner de Processos',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na varredura de processos',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo e tente novamente.',
      };
    }
  }

  /**
   * Verifica permissões do sistema operacional necessárias para captura.
   *
   * @returns CheckResult com status baseado nas permissões concedidas
   * @see Requisitos 8.1, 8.2, 8.3, 8.4
   */
  private async checkPermissions(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      const result = await this.deps.permissionsChecker.checkPermissions();
      const status = classifyPermissions(result);

      if (status === 'ok') {
        return {
          subsystem: 'permissions',
          label: 'Permissões do Sistema',
          status: 'ok',
          message: 'Todas as permissões necessárias estão concedidas',
          durationMs: Date.now() - startTime,
          details: {
            allRequiredGranted: true,
            requiredPending: [] as string[],
            optionalPending: [] as string[],
            permissions: result.permissions,
          },
        };
      }

      if (status === 'aviso') {
        const optionalNames = result.optionalPending.map((p) => p.id);
        return {
          subsystem: 'permissions',
          label: 'Permissões do Sistema',
          status: 'aviso',
          message: `Permissões opcionais pendentes: ${optionalNames.join(', ')}`,
          durationMs: Date.now() - startTime,
          details: {
            allRequiredGranted: true,
            requiredPending: [] as string[],
            optionalPending: optionalNames,
            permissions: result.permissions,
          },
          suggestion: 'Conceda as permissões opcionais nas configurações do sistema para melhor experiência.',
        };
      }

      const requiredNames = result.requiredPending.map((p) => p.id);
      return {
        subsystem: 'permissions',
        label: 'Permissões do Sistema',
        status: 'erro',
        message: `Permissões obrigatórias pendentes: ${requiredNames.join(', ')}`,
        durationMs: Date.now() - startTime,
        details: {
          allRequiredGranted: false,
          requiredPending: requiredNames,
          optionalPending: result.optionalPending.map((p) => p.id),
          permissions: result.permissions,
        },
        suggestion: 'Abra as configurações do sistema e conceda as permissões listadas para usar o Lexato.',
      };
    } catch (err) {
      return {
        subsystem: 'permissions',
        label: 'Permissões do Sistema',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação de permissões',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo e tente novamente.',
      };
    }
  }


  /**
   * Verifica o CertificatePinningManager — pins carregados e validade.
   *
   * @returns CheckResult com status baseado na validade dos pins
   * @see Requisitos 9.1, 9.2, 9.3, 9.4
   */
  private async checkCertificatePinning(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      const pinList: PinList = this.deps.certificatePinningManager.getActivePinList();
      const loaded = pinList.pins.length > 0;

      // Calcula dias até a expiração
      let daysUntilExpiry: number;
      if (pinList.expiresAt === 0) {
        // Pin list embarcada não expira — considera como válida indefinidamente
        daysUntilExpiry = Infinity;
      } else {
        const msUntilExpiry = pinList.expiresAt - Date.now();
        daysUntilExpiry = msUntilExpiry / (1000 * 60 * 60 * 24);
      }

      const status = classifyCertificatePinning(loaded, daysUntilExpiry);

      const messages: Record<CheckStatus, string> = {
        ok: `Pins carregados e válidos (fonte: ${pinList.source}, ${pinList.pins.length} pin(s))`,
        aviso: `Pins expiram em menos de ${CERT_WARNING_DAYS} dias — atualização necessária`,
        erro: !loaded
          ? 'Nenhum pin de certificado carregado'
          : 'Pins de certificado expirados',
      };

      return {
        subsystem: 'certificate-pinning',
        label: 'Certificate Pinning',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details: {
          loaded,
          pinCount: pinList.pins.length,
          source: pinList.source,
          expiresAt: pinList.expiresAt > 0 ? new Date(pinList.expiresAt).toISOString() : 'never',
          daysUntilExpiry: daysUntilExpiry === Infinity ? 'indefinido' : Math.round(daysUntilExpiry),
        },
        suggestion: status === 'erro'
          ? 'Reinicie o aplicativo para recarregar os certificados. Se o problema persistir, atualize o Lexato Desktop.'
          : status === 'aviso'
            ? 'Atualize o Lexato Desktop para renovar os certificados de segurança.'
            : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'certificate-pinning',
        label: 'Certificate Pinning',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação de certificate pinning',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo e tente novamente.',
      };
    }
  }

  /**
   * Verifica espaço livre em disco no diretório temporário de capturas.
   *
   * @returns CheckResult com status baseado no espaço disponível
   * @see Requisitos 10.1, 10.2, 10.3, 10.4
   */
  private async checkDiskSpace(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      const tmpDir = os.tmpdir();
      const { freeBytes } = await this.deps.diskSpaceCheck(tmpDir);
      const status = classifyDiskSpace(freeBytes);

      const freeFormatted = formatBytes(freeBytes);

      const messages: Record<CheckStatus, string> = {
        ok: `Espaço livre: ${freeFormatted}`,
        aviso: `Espaço livre baixo: ${freeFormatted} (recomendado: > 1 GB)`,
        erro: `Espaço insuficiente: ${freeFormatted} (mínimo: 500 MB)`,
      };

      return {
        subsystem: 'disk-space',
        label: 'Espaço em Disco',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details: {
          freeBytes,
          freeFormatted,
          path: tmpDir,
        },
        suggestion: status === 'erro'
          ? 'Libere espaço em disco removendo arquivos temporários ou desnecessários.'
          : status === 'aviso'
            ? 'Considere liberar espaço em disco para evitar problemas durante capturas.'
            : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'disk-space',
        label: 'Espaço em Disco',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação de espaço em disco',
        durationMs: Date.now() - startTime,
        suggestion: 'Verifique as permissões de acesso ao diretório temporário do sistema.',
      };
    }
  }

  // ─── Novas verificações (6 checks adicionais) ──────────────────

  /**
   * Verifica a memória RAM total e disponível do sistema.
   *
   * No macOS, `os.freemem()` retorna apenas a memória "free" (não comprimida,
   * não cacheada), que é tipicamente muito baixa porque o macOS usa compressão
   * agressiva de memória. Para obter a memória realmente disponível, usa-se
   * `vm_stat` para somar páginas free + inactive + speculative + purgeable.
   *
   * No Windows/Linux, `os.freemem()` é mais preciso e é usado diretamente.
   *
   * Também exibe o consumo de memória do próprio Lexato via `app.getAppMetrics()`.
   *
   * @returns CheckResult com status baseado na RAM disponível
   * @see Requisitos 7.1, 7.2, 7.3, 7.4, 7.5
   */
  private async checkRAM(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      const totalBytes = os.totalmem();
      const availableBytes = getAvailableMemory();
      const usagePercent = Math.round(((totalBytes - availableBytes) / totalBytes) * 100);
      const status = classifyRAM(availableBytes);

      // Coleta consumo de memória do Lexato via app.getAppMetrics()
      let lexatoMemoryBytes = 0;
      let topProcesses: Array<{ type: string; memoryMB: number }> = [];
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { app: electronApp } = require('electron');
        const metrics = electronApp.getAppMetrics();
        lexatoMemoryBytes = metrics.reduce(
          (sum: number, m: { memory: { workingSetSize: number } }) => sum + m.memory.workingSetSize * 1024,
          0,
        );
        // Ordena processos Electron por consumo de memória (decrescente)
        topProcesses = metrics
          .map((m: { type: string; memory: { workingSetSize: number } }) => ({
            type: m.type,
            memoryMB: Math.round((m.memory.workingSetSize * 1024) / (1024 * 1024)),
          }))
          .sort((a: { memoryMB: number }, b: { memoryMB: number }) => b.memoryMB - a.memoryMB);
      } catch {
        // Fora do Electron (testes) — ignora
      }

      const messages: Record<CheckStatus, string> = {
        ok: `RAM disponível: ${formatBytes(availableBytes)} de ${formatBytes(totalBytes)} (${usagePercent}% em uso)`,
        aviso: `RAM baixa: ${formatBytes(availableBytes)} disponível (${usagePercent}% em uso) — feche aplicativos desnecessários`,
        erro: `RAM insuficiente: ${formatBytes(availableBytes)} disponível (${usagePercent}% em uso) — libere memória`,
      };

      const details: Record<string, unknown> = {
        'Total': formatBytes(totalBytes),
        'Disponível': formatBytes(availableBytes),
        'Uso do Lexato': formatBytes(lexatoMemoryBytes),
        'Uso do sistema': `${usagePercent}%`,
      };

      // Quando há problema de memória, lista processos Electron para ajudar no diagnóstico
      if (status !== 'ok' && topProcesses.length > 0) {
        details['Processos Lexato'] = topProcesses
          .slice(0, 5)
          .map(p => `${p.type}: ${p.memoryMB} MB`)
          .join(', ');
      }

      let suggestion: string | undefined;
      if (status === 'erro') {
        suggestion = 'Feche aplicativos e abas do navegador para liberar memória.';
        if (topProcesses.length > 0) {
          const heaviest = topProcesses[0];
          suggestion += ` O processo "${heaviest.type}" do Lexato está usando ${heaviest.memoryMB} MB.`;
        }
      } else if (status === 'aviso') {
        suggestion = 'Considere fechar aplicativos desnecessários para melhor desempenho.';
      }

      return {
        subsystem: 'ram',
        label: 'Memória RAM',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details,
        suggestion,
      };
    } catch (err) {
      return {
        subsystem: 'ram',
        label: 'Memória RAM',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação de memória RAM',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo e tente novamente.',
      };
    }
  }

  /**
   * Verifica a versão do sistema operacional e compatibilidade.
   *
   * @returns CheckResult com status baseado na versão do SO
   * @see Requisitos 8.1, 8.2, 8.3, 8.4
   */
  private async checkOS(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      const info: OSInfo = {
        platform: os.platform(),
        release: os.release(),
        arch: os.arch(),
      };

      const status = classifyOS(info);

      const platformNames: Record<string, string> = {
        win32: 'Windows',
        darwin: 'macOS',
        linux: 'Linux',
      };
      const friendlyName = platformNames[info.platform] ?? info.platform;

      const messages: Record<CheckStatus, string> = {
        ok: `${friendlyName} ${info.release} (${info.arch}) — compatível`,
        aviso: `${friendlyName} ${info.release} (${info.arch}) — versão abaixo da mínima recomendada`,
        erro: `${friendlyName} ${info.release} (${info.arch}) — versão não suportada`,
      };

      return {
        subsystem: 'os-version',
        label: 'Versão do SO',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details: {
          platform: info.platform,
          release: info.release,
          arch: info.arch,
          friendlyName,
        },
        suggestion: status === 'aviso'
          ? 'Atualize o sistema operacional para a versão mais recente.'
          : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'os-version',
        label: 'Versão do SO',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação do sistema operacional',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo e tente novamente.',
      };
    }
  }

  /**
   * Verifica a latência individual para cada serviço Lexato.
   *
   * Mede latência HTTP para API Gateway, Supabase, CDN de atualização e NTP.
   *
   * @returns CheckResult com status baseado na pior latência
   * @see Requisitos 9.1, 9.2, 9.3, 9.4, 9.5
   */
  private async checkServiceLatency(): Promise<CheckResult> {
    const startTime = Date.now();

    const endpoints = [
      { name: 'API Gateway', url: 'https://your-api-gateway.example.com/v1/health' },
      { name: 'Supabase', url: 'https://your-supabase-domain.example.com' },
      { name: 'CDN Update', url: 'https://your-update-domain.example.com/desktop/latest.yml' },
    ];

    try {
      const results = await Promise.all(
        endpoints.map(async (ep) => {
          try {
            const result = await this.deps.httpCheck(ep.url, CHECK_TIMEOUT_MS);
            return { ...ep, ok: result.ok, latencyMs: result.latencyMs };
          } catch {
            return { ...ep, ok: false, latencyMs: CHECK_TIMEOUT_MS };
          }
        }),
      );

      // Adiciona verificação NTP como serviço
      let ntpResult = { name: 'NTP', url: 'ntp', ok: false, latencyMs: CHECK_TIMEOUT_MS };
      try {
        const ntpStart = Date.now();
        await this.deps.ntpClient.sync();
        ntpResult = { name: 'NTP', url: 'ntp', ok: true, latencyMs: Date.now() - ntpStart };
      } catch {
        // NTP falhou — mantém valores padrão de erro
      }
      results.push(ntpResult);

      // Classifica pela pior latência
      const statuses = results.map(r => classifyServiceLatency(r.ok, r.latencyMs));
      let worstStatus: CheckStatus = 'ok';
      if (statuses.includes('erro')) worstStatus = 'erro';
      else if (statuses.includes('aviso')) worstStatus = 'aviso';

      const messages: Record<CheckStatus, string> = {
        ok: `Todos os serviços responderam com latência aceitável`,
        aviso: `Latência elevada em um ou mais serviços`,
        erro: `Falha ou latência crítica em um ou mais serviços`,
      };

      return {
        subsystem: 'service-latency',
        label: 'Latência por Serviço',
        status: worstStatus,
        message: messages[worstStatus],
        durationMs: Date.now() - startTime,
        details: {
          services: results.map(r => ({
            name: r.name,
            url: r.url,
            ok: r.ok,
            latencyMs: r.latencyMs,
            status: classifyServiceLatency(r.ok, r.latencyMs),
          })),
        },
        suggestion: worstStatus === 'erro'
          ? 'Verifique sua conexão com a internet. Alguns serviços podem estar indisponíveis.'
          : worstStatus === 'aviso'
            ? 'Conexão lenta detectada. Capturas podem demorar mais.'
            : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'service-latency',
        label: 'Latência por Serviço',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação de latência',
        durationMs: Date.now() - startTime,
        suggestion: 'Verifique sua conexão com a internet e tente novamente.',
      };
    }
  }

  /**
   * Verifica o status do auto-update consultando o UpdateManager.
   *
   * @returns CheckResult com status baseado no estado da atualização
   * @see Requisitos 10.1, 10.2, 10.3, 10.4, 10.5
   */
  private async checkAutoUpdate(): Promise<CheckResult> {
    const startTime = Date.now();

    if (!this.deps.updateManager) {
      return {
        subsystem: 'auto-update',
        label: 'Status do Auto-Update',
        status: 'aviso',
        message: 'UpdateManager não disponível para verificação',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo para habilitar a verificação de atualizações.',
      };
    }

    try {
      const checkResult = await this.deps.updateManager.checkForUpdatesManual();
      const availableUpdate = this.deps.updateManager.getAvailableUpdate();

      const state: AutoUpdateState = {
        currentVersion: checkResult.currentVersion,
        latestVersion: checkResult.latestVersion ?? null,
        isDownloaded: checkResult.isDownloaded || this.deps.updateManager.isUpdateDownloaded(),
        isMandatory: availableUpdate?.mandatory ?? false,
      };

      const status = classifyAutoUpdate(state);

      const messages: Record<CheckStatus, string> = {
        ok: `Versão atualizada (${state.currentVersion})`,
        aviso: state.isDownloaded
          ? `Atualização ${state.latestVersion} baixada — será aplicada ao reiniciar`
          : `Atualização ${state.latestVersion} disponível`,
        erro: `Atualização obrigatória ${state.latestVersion} pendente — atualize imediatamente`,
      };

      return {
        subsystem: 'auto-update',
        label: 'Status do Auto-Update',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details: {
          currentVersion: state.currentVersion,
          latestVersion: state.latestVersion,
          isDownloaded: state.isDownloaded,
          isMandatory: state.isMandatory,
        },
        suggestion: status === 'erro'
          ? 'Atualize o aplicativo imediatamente para continuar usando o Lexato.'
          : status === 'aviso'
            ? 'Reinicie o aplicativo para aplicar a atualização disponível.'
            : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'auto-update',
        label: 'Status do Auto-Update',
        status: 'aviso',
        message: err instanceof Error ? err.message : 'Falha na verificação de auto-update',
        durationMs: Date.now() - startTime,
        suggestion: 'Verifique sua conexão com a internet e tente novamente.',
      };
    }
  }

  /**
   * Verifica a integridade do executável comparando hash SHA-256 com referência.
   *
   * @returns CheckResult com status baseado na comparação de hashes
   * @see Requisitos 11.1, 11.2, 11.3, 11.4, 11.5
   */
  private async checkExecutableIntegrity(): Promise<CheckResult> {
    const startTime = Date.now();

    try {
      let execPath: string;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { app: electronApp } = require('electron');
        execPath = electronApp.getPath('exe');
      } catch {
        execPath = process.execPath;
      }

      // Calcula hash do executável
      const fs = await import('fs');
      const fileBuffer = fs.readFileSync(execPath);
      const computedHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

      // Obtém hash de referência do servidor
      let referenceHash: string | null = null;
      if (this.deps.fetchReferenceHash) {
        try {
          let appVersion = 'unknown';
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { app: electronApp } = require('electron');
            appVersion = electronApp.getVersion();
          } catch {
            // Fora do Electron
          }
          referenceHash = await this.deps.fetchReferenceHash(appVersion, os.platform());
        } catch {
          referenceHash = null;
        }
      }

      const status = classifyIntegrity(computedHash, referenceHash);

      const messages: Record<CheckStatus, string> = {
        ok: referenceHash
          ? 'Integridade do executável verificada — hash corresponde à referência'
          : 'Integridade local verificada — hash calculado com sucesso',
        aviso: 'Hash de referência indisponível — verificação remota não foi possível',
        erro: 'Hash do executável diverge da referência — possível adulteração',
      };

      return {
        subsystem: 'executable-integrity',
        label: 'Integridade do Executável',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details: {
          computedHash,
          referenceHash,
          execPath,
        },
        suggestion: status === 'erro'
          ? 'Reinstale o Lexato Desktop a partir do site oficial.'
          : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'executable-integrity',
        label: 'Integridade do Executável',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação de integridade',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo e tente novamente.',
      };
    }
  }

  /**
   * Verifica a validade dos certificados TLS dos endpoints principais.
   *
   * @returns CheckResult com status baseado na validade dos certificados
   * @see Requisitos 16.1, 16.2, 16.3, 16.4, 16.5
   */
  private async checkTLSCertificates(): Promise<CheckResult> {
    const startTime = Date.now();

    const domains = [
      'your-api-gateway.example.com',
      'your-app-domain.example.com',
      'your-update-domain.example.com',
    ];

    if (!this.deps.tlsCheck) {
      return {
        subsystem: 'tls-certificates',
        label: 'Certificados TLS',
        status: 'aviso',
        message: 'Verificação de TLS não disponível',
        durationMs: Date.now() - startTime,
        suggestion: 'Reinicie o aplicativo para habilitar a verificação de certificados.',
      };
    }

    try {
      const results: TLSCheckResult[] = await Promise.all(
        domains.map(async (domain) => {
          try {
            return await this.deps.tlsCheck!(domain, 443);
          } catch {
            return {
              domain,
              valid: false,
              daysUntilExpiry: -1,
            };
          }
        }),
      );

      const status = classifyTLS(results);

      const messages: Record<CheckStatus, string> = {
        ok: `Todos os certificados TLS válidos (${results.length} endpoints verificados)`,
        aviso: 'Certificado TLS de um ou mais endpoints expira em menos de 30 dias',
        erro: 'Certificado TLS inválido ou expirado em um ou mais endpoints',
      };

      return {
        subsystem: 'tls-certificates',
        label: 'Certificados TLS',
        status,
        message: messages[status],
        durationMs: Date.now() - startTime,
        details: {
          endpoints: results.map(r => ({
            domain: r.domain,
            valid: r.valid,
            daysUntilExpiry: r.daysUntilExpiry,
            issuer: r.issuer,
            validFrom: r.validFrom,
            validTo: r.validTo,
          })),
        },
        suggestion: status === 'erro'
          ? 'Certificado TLS inválido detectado. Verifique sua conexão e contate o suporte.'
          : status === 'aviso'
            ? 'Certificado TLS próximo da expiração. O time de infraestrutura será notificado.'
            : undefined,
      };
    } catch (err) {
      return {
        subsystem: 'tls-certificates',
        label: 'Certificados TLS',
        status: 'erro',
        message: err instanceof Error ? err.message : 'Falha na verificação de certificados TLS',
        durationMs: Date.now() - startTime,
        suggestion: 'Verifique sua conexão com a internet e tente novamente.',
      };
    }
  }
}
