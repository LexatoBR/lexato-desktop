/**
 * PISAEngine — Processo de Inicialização Segura de Ambiente.
 *
 * Orquestra todas as etapas de verificação de integridade do ambiente
 * de execução antes de cada sessão de captura forense. Cada etapa é
 * executada em sequência, com hash individual registrado no ForensicLogger.
 *
 * Etapas:
 * 1. Verificar conectividade (API Lexato, Supabase, S3)
 * 2. Verificar hash SHA-256 do executável
 * 3. Verificar hash SHA-256 dos binários críticos do Chromium
 * 4. Escanear processos ativos (delegar ao ProcessScanner)
 * 5. Verificar permissões do SO
 * 6. Coletar metadados do ambiente
 * 7. Consultar NTP (delegar ao NTPClient)
 * 8. Gerar hash de inicialização (primeira folha da Merkle Tree)
 *
 * Utiliza injeção de dependências para testabilidade.
 *
 * @module pisa-engine
 * @see Requisitos 4.1 a 4.19
 */

import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import * as path from 'path';
import { app, safeStorage } from 'electron';
import type {
  PISAResult,
  EnvironmentMetadata,
  NTPResult,
  ScanResult,
  PISAStepLog,
  IForensicLogger as ISharedForensicLogger,
  IHashWorker as ISharedHashWorker,
} from '../shared/types';
import { createObservabilityLogger, type ObservabilityLogger, type SpanHandle } from './observability-logger';

// ─── Tipos internos ─────────────────────────────────────────────

/** Resultado de uma etapa individual do PISA */
export interface StepResult {
  step: string;
  status: 'ok' | 'fail';
  hash: string;
  details?: string;
}

/** Cache local assinado do hash de referência do executável */
export interface HashCache {
  executableHash: string;
  chromiumHash: string;
  signature: string;
  cachedAt: string;
}

/** Códigos de erro específicos do PISA */
export enum PISAErrorCode {
  CONNECTIVITY_FAILED = 'PISA_ERR_CONNECTIVITY',
  EXECUTABLE_HASH_MISMATCH = 'PISA_ERR_EXEC_HASH',
  CHROMIUM_HASH_MISMATCH = 'PISA_ERR_CHROMIUM_HASH',
  MALICIOUS_PROCESS_DETECTED = 'PISA_ERR_PROCESS',
  PERMISSIONS_MISSING = 'PISA_ERR_PERMISSIONS',
  NTP_BLOCKED = 'PISA_ERR_NTP_BLOCKED',
  INIT_HASH_FAILED = 'PISA_ERR_INIT_HASH',
}

// ─── Interfaces de dependências injetáveis ──────────────────────

/** Interface mínima do ProcessScanner para injeção */
export interface IProcessScanner {
  scan(): Promise<ScanResult>;
}

/** Interface mínima do NTPClient para injeção */
export interface INTPClient {
  sync(): Promise<NTPResult>;
  getAdjustedTimestamp(): string;
}

/** Interface mínima do ForensicLogger para injeção — re-exporta da shared/types */
export type IForensicLogger = Pick<ISharedForensicLogger, 'logEvent'>;

/** Interface mínima do HashWorker para injeção — re-exporta da shared/types */
export type IHashWorker = Pick<ISharedHashWorker, 'hashFile' | 'hashString'>;

/** Funções de rede para verificação de conectividade (injetável para testes) */
export interface INetworkClient {
  checkEndpoint(url: string): Promise<boolean>;
  fetchReferenceHash(): Promise<{ executableHash: string; chromiumHash: string }>;
}

/** Funções de plataforma para verificação de permissões (injetável para testes) */
export interface IPermissionsChecker {
  checkPermissions(): Promise<{ granted: boolean; missing: string[] }>;
}

/** Funções de sistema para obter caminhos e metadados (injetável para testes) */
export interface ISystemInfo {
  getExecutablePath(): string;
  getChromiumPath(): string;
  getScreenResolution(): string;
  getAppVersion(): string;
  getElectronVersion(): string;
  getChromiumVersion(): string;
}

/** Dependências do PISAEngine */
export interface PISADependencies {
  processScanner: IProcessScanner;
  ntpClient: INTPClient;
  forensicLogger: IForensicLogger;
  hashWorker: IHashWorker;
  networkClient: INetworkClient;
  permissionsChecker: IPermissionsChecker;
  systemInfo: ISystemInfo;
  /** Indica se o app está empacotado (produção). Em dev, verificações de hash são puladas. */
  isPackaged?: boolean;
}

/** Contexto opcional para execução do PISA, propagado nos logs de observabilidade */
export interface PISAExecutionContext {
  captureType?: string;
  targetUrl?: string;
  correlationId?: string;
  captureId?: string;
}


// ─── Constantes ─────────────────────────────────────────────────

/** Endpoints verificados na etapa de conectividade */
const CONNECTIVITY_ENDPOINTS = [
  'https://your-api-gateway.example.com/v1/health',
  'https://supabase.co',
  'https://s3.amazonaws.com',
];

/** Caminho do cache local do hash de referência */
const HASH_CACHE_FILENAME = '.lexato-hash-cache.json';

// ─── PISAEngine ─────────────────────────────────────────────────

/**
 * Motor do Processo de Inicialização Segura de Ambiente (PISA).
 *
 * Executa 8 etapas sequenciais de verificação antes de cada captura,
 * registrando o hash de cada etapa no ForensicLogger e retornando
 * PISA_OK ou PISA_FALHA com código de erro específico.
 *
 * Todas as dependências são injetadas via construtor para testabilidade.
 *
 * @see Requisitos 4.1 a 4.19
 */
export class PISAEngine {
  private readonly processScanner: IProcessScanner;
  private readonly ntpClient: INTPClient;
  private readonly forensicLogger: IForensicLogger;
  private readonly hashWorker: IHashWorker;
  private readonly networkClient: INetworkClient;
  private readonly permissionsChecker: IPermissionsChecker;
  private readonly systemInfo: ISystemInfo;
  private readonly isPackaged: boolean;
  private readonly logger: ObservabilityLogger;

  /** Cache local do hash de referência para tolerância a falhas de rede */
  private hashCache: HashCache | null = null;

  /**
   * Memoização do resultado de {@link INetworkClient.fetchReferenceHash} dentro de
   * uma única execução do PISA. Evita duas chamadas consecutivas ao servidor
   * (uma em `verifyExecutableHash`, outra em `verifyChromiumHash`) e garante
   * coerência entre as duas etapas — se a chamada falha na Etapa 2, a Etapa 3
   * não reexecuta a tentativa e cai direto no fallback de cache/TOFU.
   *
   * Reset automático pelo {@link clearExecutionState} no início de cada execute().
   */
  private referenceFetchResult:
    | { status: 'fulfilled'; value: { executableHash: string; chromiumHash: string } }
    | { status: 'rejected'; error: Error }
    | null = null;

  /** Caminho do arquivo de log de diagnóstico PISA */
  private readonly pisaLogPath: string;

  constructor(deps: PISADependencies) {
    this.processScanner = deps.processScanner;
    this.ntpClient = deps.ntpClient;
    this.forensicLogger = deps.forensicLogger;
    this.hashWorker = deps.hashWorker;
    this.networkClient = deps.networkClient;
    this.permissionsChecker = deps.permissionsChecker;
    this.systemInfo = deps.systemInfo;
    this.isPackaged = deps.isPackaged ?? true;
    this.logger = createObservabilityLogger('PISA');

    // Log de diagnóstico em arquivo local para troubleshooting
    try {
      const userDataPath = app?.getPath?.('userData') ?? os.tmpdir();
      this.pisaLogPath = path.join(userDataPath, 'pisa-debug.log');
    } catch {
      this.pisaLogPath = path.join(os.tmpdir(), 'lexato-pisa-debug.log');
    }
  }

  /**
   * Grava log de diagnóstico em arquivo local.
   * Usado para troubleshooting de falhas PISA em produção.
   */
  private debugLog(message: string, data?: Record<string, unknown>): void {
    try {
      const timestamp = new Date().toISOString();
      const entry = data
        ? `[${timestamp}] ${message} ${JSON.stringify(data)}\n`
        : `[${timestamp}] ${message}\n`;
      fs.appendFileSync(this.pisaLogPath, entry, 'utf-8');
    } catch {
      // Falha silenciosa — log de diagnóstico não deve impedir execução
    }
  }

  /**
   * Executa todas as etapas PISA em sequência.
   *
   * Cada etapa gera um hash individual registrado no ForensicLogger.
   * Se qualquer etapa crítica falhar, retorna PISA_FALHA com código de erro.
   *
   * @param context - Contexto opcional com captureType, targetUrl e IDs de correlação
   * @returns Resultado completo do PISA com status, hashes e metadados
   * @see Requisitos 4.1, 4.16, 4.17, 4.18
   */
  async execute(context?: PISAExecutionContext): Promise<PISAResult> {
    const span = this.logger.startOperation('pisaCheck', {
      captureType: context?.captureType,
      targetUrl: context?.targetUrl,
      correlationId: context?.correlationId,
      captureId: context?.captureId,
    });

    this.logger.info('Processo PISA iniciado', JSON.stringify({
      captureType: context?.captureType ?? 'unknown',
      targetUrl: context?.targetUrl ?? 'unknown',
      isPackaged: this.isPackaged,
    }));

    // Limpa cache local antes de cada captura para forçar consulta fresca ao servidor.
    // Garante que hashes de referência estejam sempre atualizados, especialmente
    // após auto-update onde o cache pode conter hashes da versão anterior.
    this.clearLocalCache();

    // Reseta memoização de fetchReferenceHash para esta execução.
    this.referenceFetchResult = null;

    this.debugLog('========== PISA EXECUTE INICIADO ==========', {
      captureType: context?.captureType,
      isPackaged: this.isPackaged,
      pisaLogPath: this.pisaLogPath,
      appVersion: this.systemInfo.getAppVersion(),
      platform: process.platform,
      arch: process.arch,
      execPath: this.systemInfo.getExecutablePath(),
    });

    const stepResults: StepResult[] = [];
    const stepHashes: Record<string, string> = {};

    // Etapa 1: Verificar conectividade (Requisito 4.2, 4.3)
    const connectivityResult = await this.checkConnectivity();
    stepResults.push(connectivityResult);
    stepHashes['connectivity'] = connectivityResult.hash;
    this.logStep(connectivityResult);

    if (connectivityResult.status === 'fail') {
      const failResult = this.buildFailResult(
        PISAErrorCode.CONNECTIVITY_FAILED,
        connectivityResult.details ?? 'Falha na verificação de conectividade',
        stepHashes,
      );
      this.logPisaFailure(span, failResult, 'checkConnectivity');
      return failResult;
    }

    // Etapa 2: Verificar hash do executável (Requisito 4.4, 4.5, 4.19)
    const execHashResult = await this.verifyExecutableHash();
    stepResults.push(execHashResult);
    stepHashes['executableHash'] = execHashResult.hash;
    this.logStep(execHashResult);

    if (execHashResult.status === 'fail') {
      const failResult = this.buildFailResult(
        PISAErrorCode.EXECUTABLE_HASH_MISMATCH,
        execHashResult.details ?? 'Hash do executável diverge do esperado',
        stepHashes,
      );
      this.logPisaFailure(span, failResult, 'verifyExecutableHash');
      return failResult;
    }

    // Etapa 3: Verificar hash do Chromium (Requisito 4.6, 4.7)
    const chromiumResult = await this.verifyChromiumHash();
    stepResults.push(chromiumResult);
    stepHashes['chromiumHash'] = chromiumResult.hash;
    this.logStep(chromiumResult);

    if (chromiumResult.status === 'fail') {
      const failResult = this.buildFailResult(
        PISAErrorCode.CHROMIUM_HASH_MISMATCH,
        chromiumResult.details ?? 'Hash do Chromium diverge do esperado',
        stepHashes,
      );
      this.logPisaFailure(span, failResult, 'verifyChromiumHash');
      return failResult;
    }

    // Etapa 4: Escanear processos (Requisito 4.8, 4.9)
    const processResult = await this.scanProcesses();
    stepResults.push(processResult);
    stepHashes['processScan'] = processResult.hash;
    this.logStep(processResult);

    if (processResult.status === 'fail') {
      const failResult = this.buildFailResult(
        PISAErrorCode.MALICIOUS_PROCESS_DETECTED,
        processResult.details ?? 'Ferramenta de manipulação detectada',
        stepHashes,
      );
      this.logPisaFailure(span, failResult, 'scanProcesses');
      return failResult;
    }

    // Etapa 5: Verificar permissões (Requisito 4.10, 4.11)
    const permissionsResult = await this.checkPermissions();
    stepResults.push(permissionsResult);
    stepHashes['permissions'] = permissionsResult.hash;
    this.logStep(permissionsResult);

    if (permissionsResult.status === 'fail') {
      const failResult = this.buildFailResult(
        PISAErrorCode.PERMISSIONS_MISSING,
        permissionsResult.details ?? 'Permissões obrigatórias ausentes',
        stepHashes,
      );
      this.logPisaFailure(span, failResult, 'checkPermissions');
      return failResult;
    }

    // Etapa 6: Coletar metadados (Requisito 4.12)
    const metadata = await this.collectMetadata();
    const metadataHash = await this.hashWorker.hashString(JSON.stringify(metadata));
    const metadataStep: StepResult = {
      step: 'collectMetadata',
      status: 'ok',
      hash: metadataHash,
    };
    stepResults.push(metadataStep);
    stepHashes['metadata'] = metadataHash;
    this.logStep(metadataStep);

    // Etapa 7: Verificar NTP (Requisito 4.13, 4.14, 4.15)
    const ntpResult = await this.checkNTP();
    const ntpHash = await this.hashWorker.hashString(JSON.stringify(ntpResult));
    const ntpStepStatus = ntpResult.blocked ? 'fail' : 'ok';
    const ntpDetails = ntpResult.blocked
      ? `Desvio NTP de ${Math.abs(ntpResult.offset)}ms excede limite de 30s`
      : !ntpResult.reliable
        ? `Alerta: desvio NTP de ${Math.abs(ntpResult.offset)}ms excede 2s`
        : undefined;

    const ntpStep: StepResult = {
      step: 'checkNTP',
      status: ntpStepStatus,
      hash: ntpHash,
      details: ntpDetails,
    };
    stepResults.push(ntpStep);
    stepHashes['ntp'] = ntpHash;
    this.logStep(ntpStep);

    if (ntpResult.blocked) {
      const failResult = this.buildFailResult(
        PISAErrorCode.NTP_BLOCKED,
        ntpStep.details ?? 'Relógio local não é confiável',
        stepHashes,
        metadata,
        ntpResult.offset,
      );
      this.logPisaFailure(span, failResult, 'checkNTP');
      return failResult;
    }

    // Etapa 8: Gerar hash de inicialização (Requisito 4.16)
    const initHash = await this.generateInitHash(stepResults);
    stepHashes['initHash'] = initHash;

    const initStep: StepResult = {
      step: 'generateInitHash',
      status: 'ok',
      hash: initHash,
    };
    this.logStep(initStep);

    this.logger.info('Processo PISA concluido com sucesso', JSON.stringify({
      result: 'PISA_OK',
      stepsExecuted: stepResults.length,
      initHash,
    }));
    this.logger.endOperation(span, 'success', {
      result: 'PISA_OK',
      stepsExecuted: stepResults.length,
      initHash,
    });

    return {
      status: 'PISA_OK',
      initHash,
      metadata,
      ntpOffset: ntpResult.offset,
      stepHashes,
    };
  }

  /**
   * Registra falha do PISA com log ERROR e finaliza o span de operação.
   *
   * @param span - Handle do span iniciado em execute()
   * @param failResult - Resultado PISA_FALHA construído
   * @param failedStep - Nome da etapa que falhou
   * @see Requisitos 2.2, 2.3
   */
  private logPisaFailure(span: SpanHandle, failResult: PISAResult, failedStep: string): void {
    this.logger.error(
      `Processo PISA falhou na etapa: ${failedStep}`,
      JSON.stringify({
        errorCode: failResult.errorCode,
        errorMessage: failResult.errorMessage,
        failedStep,
        os: failResult.metadata.os || os.platform(),
        osVersion: failResult.metadata.osVersion || os.release(),
        arch: failResult.metadata.arch || os.arch(),
        isPackaged: this.isPackaged,
        recoverable: false,
      }),
    );
    this.logger.endOperation(span, 'failure', {
      errorCode: failResult.errorCode,
      failedStep,
      recoverable: false,
    });
  }

  /**
   * Etapa 1: Verifica conectividade com API Lexato, Supabase e S3.
   *
   * @returns Resultado da etapa com hash dos endpoints verificados
   * @see Requisitos 4.2, 4.3
   */
  async checkConnectivity(): Promise<StepResult> {
    const results: Record<string, boolean> = {};

    for (const endpoint of CONNECTIVITY_ENDPOINTS) {
      try {
        results[endpoint] = await this.networkClient.checkEndpoint(endpoint);
      } catch {
        results[endpoint] = false;
      }
    }

    const allConnected = Object.values(results).every(Boolean);
    const failedEndpoints = Object.entries(results)
      .filter(([, ok]) => !ok)
      .map(([url]) => url);

    const hash = await this.hashWorker.hashString(JSON.stringify(results));

    return {
      step: 'checkConnectivity',
      status: allConnected ? 'ok' : 'fail',
      hash,
      details: allConnected
        ? undefined
        : `Endpoints inacessíveis: ${failedEndpoints.join(', ')}`,
    };
  }

  /**
   * Etapa 2: Verifica integridade do executável via SHA-256.
   *
   * Compara o hash do binário local com o hash de referência do servidor.
   * Utiliza cache local assinado como fallback em caso de falha de rede.
   *
   * @returns Resultado da etapa com hash do executável
   * @see Requisitos 4.4, 4.5, 4.19
   */
  async verifyExecutableHash(): Promise<StepResult> {
    try {
      this.debugLog('verifyExecutableHash: início', { isPackaged: this.isPackaged });

      if (!this.isPackaged) {
        const devHash = await this.hashWorker.hashString('dev-mode-skip');
        return { step: 'verifyExecutableHash', status: 'ok', hash: devHash, details: 'Verificação ignorada em modo desenvolvimento' };
      }

      const execPath = this.systemInfo.getExecutablePath();
      const localHash = await this.hashWorker.hashFile(execPath);

      let referenceHash: string;
      const refs = await this.fetchReferenceHashOnce();
      if (refs) {
        referenceHash = refs.executableHash;
      } else {
        const cached = this.getHashCache();
        const cachedExec = cached?.executableHash && cached.executableHash.length > 0
          ? cached.executableHash
          : null;
        if (!cachedExec) {
          this.debugLog('verifyExecutableHash: TOFU ativado (sem cache válido para executável)');
          this.updateHashCache({ executableHash: localHash });
          return {
            step: 'verifyExecutableHash',
            status: 'ok',
            hash: localHash,
            details: 'TOFU: hash de referência inicializado a partir do binário local (servidor inacessível, cache ausente)',
          };
        }
        referenceHash = cachedExec;
      }

      const match = localHash === referenceHash;
      if (!match) {
        this.debugLog('verifyExecutableHash: MISMATCH', {
          localPrefix: localHash.substring(0, 16),
          refPrefix: referenceHash.substring(0, 16),
        });
      }

      return {
        step: 'verifyExecutableHash',
        status: match ? 'ok' : 'fail',
        hash: localHash,
        details: match
          ? undefined
          : `Hash local (${localHash.substring(0, 16)}...) diverge do esperado (${referenceHash.substring(0, 16)}...)`,
      };
    } catch (err) {
      const errorHash = await this.hashWorker.hashString(`exec-error:${(err as Error).message}`);
      return {
        step: 'verifyExecutableHash',
        status: 'fail',
        hash: errorHash,
        details: `Erro ao verificar executável: ${(err as Error).message}`,
      };
    }
  }

  /**
   * Etapa 3: Verifica integridade dos binários críticos do Chromium.
   *
   * @returns Resultado da etapa com hash do Chromium
   * @see Requisitos 4.6, 4.7
   */
  async verifyChromiumHash(): Promise<StepResult> {
    try {
      this.debugLog('verifyChromiumHash: início', { isPackaged: this.isPackaged });

      if (!this.isPackaged) {
        const devHash = await this.hashWorker.hashString('dev-mode-skip-chromium');
        return { step: 'verifyChromiumHash', status: 'ok', hash: devHash, details: 'Verificação ignorada em modo desenvolvimento' };
      }

      const chromiumPath = this.systemInfo.getChromiumPath();

      // Log detalhado para diagnóstico de mismatch pós-update
      let fileSize = 0;
      try {
        const stat = fs.statSync(chromiumPath);
        fileSize = stat.size;
      } catch { /* ignora */ }

      this.debugLog('verifyChromiumHash: calculando hash local', {
        chromiumPath,
        fileSize,
        appVersion: this.systemInfo.getAppVersion(),
        platform: process.platform,
        arch: process.arch,
        execPath: this.systemInfo.getExecutablePath(),
      });

      const localHash = await this.hashWorker.hashFile(chromiumPath);

      this.debugLog('verifyChromiumHash: hash local calculado', {
        localHash,
        fileSize,
      });

      let referenceHash: string;
      const refs = await this.fetchReferenceHashOnce();
      if (refs) {
        referenceHash = refs.chromiumHash;
        this.debugLog('verifyChromiumHash: hash de referência obtido do servidor', {
          referenceHash,
          executableHashRef: refs.executableHash,
        });
      } else {
        const cached = this.getHashCache();
        const cachedChromium = cached?.chromiumHash && cached.chromiumHash.length > 0
          ? cached.chromiumHash
          : null;
        if (!cachedChromium) {
          this.debugLog('verifyChromiumHash: TOFU ativado (sem cache válido para Chromium)');
          this.updateHashCache({ chromiumHash: localHash });
          return {
            step: 'verifyChromiumHash',
            status: 'ok',
            hash: localHash,
            details: 'TOFU: hash do Chromium inicializado a partir do binário local (servidor inacessível, cache ausente)',
          };
        }
        referenceHash = cachedChromium;
      }

      const match = localHash === referenceHash;
      if (!match) {
        this.debugLog('verifyChromiumHash: MISMATCH DETECTADO', {
          localHash,
          referenceHash,
          localPrefix: localHash.substring(0, 16),
          refPrefix: referenceHash.substring(0, 16),
          chromiumPath,
          fileSize,
          appVersion: this.systemInfo.getAppVersion(),
          electronVersion: this.systemInfo.getElectronVersion(),
        });
      }

      return {
        step: 'verifyChromiumHash',
        status: match ? 'ok' : 'fail',
        hash: localHash,
        details: match
          ? undefined
          : `Hash do Chromium (${localHash.substring(0, 16)}...) diverge do esperado (${referenceHash.substring(0, 16)}...)`,
      };
    } catch (err) {
      const errorHash = await this.hashWorker.hashString(`chromium-error:${(err as Error).message}`);
      return {
        step: 'verifyChromiumHash',
        status: 'fail',
        hash: errorHash,
        details: `Erro ao verificar Chromium: ${(err as Error).message}`,
      };
    }
  }

  /**
   * Etapa 4: Escaneia processos ativos via ProcessScanner.
   *
   * @returns Resultado da etapa com hash da varredura
   * @see Requisitos 4.8, 4.9
   */
  async scanProcesses(): Promise<StepResult> {
    try {
      const scanResult = await this.processScanner.scan();
      const hash = await this.hashWorker.hashString(JSON.stringify(scanResult));

      if (!scanResult.clean) {
        const names = scanResult.detectedProcesses.map((p) => `${p.name} (${p.category})`);
        return {
          step: 'scanProcesses',
          status: 'fail',
          hash,
          details: `Processos detectados: ${names.join(', ')}`,
        };
      }

      return { step: 'scanProcesses', status: 'ok', hash };
    } catch (err) {
      const errorHash = await this.hashWorker.hashString(`scan-error:${(err as Error).message}`);
      return {
        step: 'scanProcesses',
        status: 'fail',
        hash: errorHash,
        details: `Erro na varredura de processos: ${(err as Error).message}`,
      };
    }
  }

  /**
   * Etapa 5: Verifica permissões do SO necessárias para captura.
   *
   * @returns Resultado da etapa com hash das permissões
   * @see Requisitos 4.10, 4.11
   */
  async checkPermissions(): Promise<StepResult> {
    try {
      const result = await this.permissionsChecker.checkPermissions();
      const hash = await this.hashWorker.hashString(JSON.stringify(result));

      if (!result.granted) {
        return {
          step: 'checkPermissions',
          status: 'fail',
          hash,
          details: `Permissões ausentes: ${result.missing.join(', ')}`,
        };
      }

      return { step: 'checkPermissions', status: 'ok', hash };
    } catch (err) {
      const errorHash = await this.hashWorker.hashString(`perm-error:${(err as Error).message}`);
      return {
        step: 'checkPermissions',
        status: 'fail',
        hash: errorHash,
        details: `Erro ao verificar permissões: ${(err as Error).message}`,
      };
    }
  }

  /**
   * Etapa 6: Coleta metadados do ambiente de execução.
   *
   * Inclui SO, versão, arquitetura, resolução, timezone, locale
   * e versões do runtime (Electron, Chromium, Node.js, V8).
   *
   * @returns Metadados completos do ambiente
   * @see Requisito 4.12
   */
  async collectMetadata(): Promise<EnvironmentMetadata> {
    return {
      os: os.platform(),
      osVersion: os.release(),
      arch: os.arch(),
      screenResolution: this.systemInfo.getScreenResolution(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      lexatoVersion: this.systemInfo.getAppVersion(),
      electronVersion: this.systemInfo.getElectronVersion(),
      chromiumVersion: this.systemInfo.getChromiumVersion(),
      nodeVersion: process.versions.node,
      v8Version: process.versions.v8,
      timestampUTC: this.ntpClient.getAdjustedTimestamp(),
    };
  }

  /**
   * Etapa 7: Consulta servidores NTP e calcula desvio do relógio.
   *
   * @returns Resultado NTP com offset, confiabilidade e status de bloqueio
   * @see Requisitos 4.13, 4.14, 4.15
   */
  async checkNTP(): Promise<NTPResult> {
    return this.ntpClient.sync();
  }

  /**
   * Etapa 8: Gera hash SHA-256 de todos os dados coletados nas etapas anteriores.
   *
   * Este hash é a primeira folha da Merkle Tree da sessão de captura.
   *
   * @param steps - Resultados de todas as etapas anteriores
   * @returns Hash SHA-256 hexadecimal de inicialização
   * @see Requisito 4.16
   */
  async generateInitHash(steps: StepResult[]): Promise<string> {
    const payload = JSON.stringify(steps.map((s) => ({ step: s.step, hash: s.hash })));
    return this.hashWorker.hashString(payload);
  }

  // ─── Cache local do hash de referência (Requisito 4.19) ─────

  /**
   * Busca hashes de referência no servidor com memoização por execução PISA.
   *
   * A chamada de rede é executada uma única vez por execute(), e o resultado
   * (sucesso ou falha) é reutilizado tanto por verifyExecutableHash quanto por
   * verifyChromiumHash. Isso elimina a janela em que o executável conseguia
   * falar com o servidor mas o Chromium não (ou vice-versa), o que antes
   * produzia cache inconsistente com hash vazio.
   *
   * Quando a chamada é bem-sucedida, o cache local é atualizado com ambos os
   * hashes em uma única operação. Em caso de falha, o método retorna `null`
   * e cada etapa cai no fallback TOFU/cache granular.
   *
   * @returns Hashes de referência ou `null` se o servidor estiver inacessível
   *   ou retornar hashes vazios/inválidos.
   */
  private async fetchReferenceHashOnce(): Promise<{
    executableHash: string;
    chromiumHash: string;
  } | null> {
    if (this.referenceFetchResult) {
      return this.referenceFetchResult.status === 'fulfilled'
        ? this.referenceFetchResult.value
        : null;
    }

    try {
      const refs = await this.networkClient.fetchReferenceHash();
      const execOk = typeof refs.executableHash === 'string' && refs.executableHash.length > 0;
      const chrOk = typeof refs.chromiumHash === 'string' && refs.chromiumHash.length > 0;

      // Considera apenas respostas com ambos os hashes preenchidos. Caso contrário,
      // tratamos como "servidor inacessível" e ativamos o caminho TOFU por etapa,
      // evitando usar string vazia como referência e gerar MISMATCH falso.
      if (!execOk || !chrOk) {
        this.debugLog('fetchReferenceHashOnce: resposta do servidor incompleta', {
          executableHashLen: refs.executableHash?.length ?? 0,
          chromiumHashLen: refs.chromiumHash?.length ?? 0,
        });
        this.referenceFetchResult = {
          status: 'rejected',
          error: new Error('Servidor retornou hashes incompletos'),
        };
        return null;
      }

      this.referenceFetchResult = { status: 'fulfilled', value: refs };
      this.updateHashCache({
        executableHash: refs.executableHash,
        chromiumHash: refs.chromiumHash,
      });
      return refs;
    } catch (err) {
      this.debugLog('fetchReferenceHashOnce: servidor inacessível', {
        error: (err as Error).message,
      });
      this.referenceFetchResult = { status: 'rejected', error: err as Error };
      return null;
    }
  }

  /**
   * Deriva chave HMAC para assinatura do cache.
   *
   * Fluxo principal: usa safeStorage.encryptString() via keychain do SO.
   * Fallback: deriva via PBKDF2 com salt baseado em hostname da máquina,
   * garantindo que a chave seja única por máquina e não hardcoded.
   *
   * @returns Buffer com chave HMAC derivada
   * @see Requisito 2.4 — Chave HMAC derivada via PBKDF2
   */
  private deriveHmacKey(): Buffer {
    // Verifica disponibilidade antes de tentar usar safeStorage
    if (safeStorage.isEncryptionAvailable()) {
      try {
        return safeStorage.encryptString('pisa-cache-hmac-key');
      } catch {
        // safeStorage reportou disponível mas falhou — segue para PBKDF2
      }
    }

    // Fallback seguro: PBKDF2 com salt baseado em machine-id (hostname)
    const salt = `lexato-pisa-${os.hostname()}`;
    return crypto.pbkdf2Sync('pisa-cache-hmac-key', salt, 100_000, 32, 'sha256');
  }

  /**
   * Atualiza o cache local com os hashes de referência do servidor.
   *
   * Aceita atualização parcial: hashes não informados preservam o valor
   * previamente armazenado (memória ou disco). Isto evita que o fluxo TOFU
   * de uma etapa (executável) sobrescreva a referência já coletada pela
   * outra etapa (Chromium) com string vazia. O cache é assinado com HMAC
   * para detectar adulteração.
   *
   * @param partial - Hashes a atualizar. Campos omitidos são preservados
   *   do cache anterior quando disponíveis.
   */
  private updateHashCache(partial: {
    executableHash?: string;
    chromiumHash?: string;
  }): void {
    const previous = this.hashCache ?? this.readRawCacheFromDisk();

    const executableHash =
      typeof partial.executableHash === 'string' && partial.executableHash.length > 0
        ? partial.executableHash
        : previous?.executableHash ?? '';
    const chromiumHash =
      typeof partial.chromiumHash === 'string' && partial.chromiumHash.length > 0
        ? partial.chromiumHash
        : previous?.chromiumHash ?? '';

    const appVersion = this.systemInfo.getAppVersion();
    const data = JSON.stringify({ executableHash, chromiumHash, appVersion, timestamp: Date.now() });

    // Deriva chave HMAC via safeStorage ou PBKDF2 (Requisito 2.4)
    const hmacKey = this.deriveHmacKey();

    const signature = crypto.createHmac('sha256', hmacKey).update(data).digest('hex');

    this.hashCache = {
      executableHash,
      chromiumHash,
      signature,
      cachedAt: this.ntpClient.getAdjustedTimestamp(),
    };

    // Persiste em disco para tolerância a reinicializações
    try {
      const cachePath = this.getCachePath();
      fs.writeFileSync(cachePath, JSON.stringify({ ...this.hashCache, appVersion, data }), 'utf-8');
    } catch {
      // Falha silenciosa — cache em memória ainda disponível
    }
  }

  /**
   * Lê o arquivo de cache bruto do disco sem validar assinatura.
   *
   * Usado apenas pelo `updateHashCache` quando precisa preservar um hash
   * previamente gravado (ex.: atualização parcial pós-TOFU). A verificação
   * HMAC é feita no fluxo de leitura para uso como referência em
   * `getHashCache`, não aqui.
   */
  private readRawCacheFromDisk(): HashCache | null {
    try {
      const cachePath = this.getCachePath();
      if (!fs.existsSync(cachePath)) return null;
      const raw = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as Partial<HashCache>;
      if (!raw.executableHash && !raw.chromiumHash) return null;
      return {
        executableHash: raw.executableHash ?? '',
        chromiumHash: raw.chromiumHash ?? '',
        signature: raw.signature ?? '',
        cachedAt: raw.cachedAt ?? '',
      };
    } catch {
      return null;
    }
  }

  /**
   * Recupera o cache local do hash de referência.
   * Verifica assinatura para detectar adulteração.
   */
  private getHashCache(): HashCache | null {
    // Tenta cache em memória primeiro
    if (this.hashCache) {
      return this.verifyCache(this.hashCache) ? this.hashCache : null;
    }

    // Tenta carregar do disco
    try {
      const cachePath = this.getCachePath();
      if (!fs.existsSync(cachePath)) return null;

      const raw = fs.readFileSync(cachePath, 'utf-8');
      const parsed = JSON.parse(raw);

      // Invalida cache se a versão do app mudou (ex: após auto-update)
      if (parsed.appVersion && parsed.appVersion !== this.systemInfo.getAppVersion()) {
        this.debugLog('getHashCache: cache invalidado por mudança de versão', {
          cachedVersion: parsed.appVersion,
          currentVersion: this.systemInfo.getAppVersion(),
        });
        fs.unlinkSync(cachePath);
        return null;
      }

      const cached: HashCache = parsed;
      if (this.verifyCache(cached)) {
        this.hashCache = cached;
        return cached;
      }
    } catch {
      // Cache corrompido ou inacessível
    }

    return null;
  }

  /**
   * Verifica a assinatura do cache para detectar adulteração.
   */
  private verifyCache(cache: HashCache): boolean {
    // Reconstrói o payload de dados para verificação HMAC
    // Tenta ler o campo `data` do disco; se indisponível, cache inválido
    let dataPayload: string | null = null;
    try {
      const cachePath = this.getCachePath();
      if (fs.existsSync(cachePath)) {
        const raw = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
        dataPayload = raw.data ?? null;
      }
    } catch { /* cache corrompido */ }

    if (!dataPayload) return false;

    // Deriva chave HMAC via safeStorage ou PBKDF2 (Requisito 2.4)
    const hmacKey = this.deriveHmacKey();

    const expectedSignature = crypto.createHmac('sha256', hmacKey).update(dataPayload).digest('hex');
    return cache.signature === expectedSignature;
  }

  /**
   * Retorna o caminho do arquivo de cache local.
   * Método separado para facilitar mock em testes.
   */
  protected getCachePath(): string {
    return `${os.tmpdir()}/${HASH_CACHE_FILENAME}`;
  }

  /**
   * Limpa o cache local de hashes de referência (memória e disco).
   *
   * Deve ser chamado:
   * - No startup do app (antes da verificação de auto-update)
   * - No início de cada execução do PISA (antes de cada captura)
   *
   * Isso força o PISA a consultar o servidor para obter hashes frescos,
   * evitando que hashes stale de uma versão anterior causem falha de
   * integridade após auto-update.
   */
  clearLocalCache(): void {
    this.hashCache = null;
    try {
      const cachePath = this.getCachePath();
      if (fs.existsSync(cachePath)) {
        fs.unlinkSync(cachePath);
        this.debugLog('clearLocalCache: cache local removido', { cachePath });
      }
    } catch (err) {
      this.debugLog('clearLocalCache: erro ao remover cache', {
        error: (err as Error).message,
      });
    }
  }

  // ─── Métodos auxiliares ─────────────────────────────────────

  /**
   * Registra uma etapa PISA no ForensicLogger.
   *
   * @see Requisito 4.17
   */
  private logStep(step: StepResult): void {
    const logEntry: PISAStepLog = {
      timestampUTC: this.ntpClient.getAdjustedTimestamp(),
      step: step.step,
      status: step.status,
      hash: step.hash,
      details: step.details,
    };
    this.forensicLogger.logEvent('pisa_step', logEntry);
  }

  /**
   * Constrói resultado PISA_FALHA com código de erro específico.
   *
   * @see Requisito 4.18
   */
  private buildFailResult(
    errorCode: PISAErrorCode,
    errorMessage: string,
    stepHashes: Record<string, string>,
    metadata?: EnvironmentMetadata,
    ntpOffset?: number,
  ): PISAResult {
    return {
      status: 'PISA_FALHA',
      errorCode,
      errorMessage,
      initHash: '',
      metadata: metadata ?? this.emptyMetadata(),
      ntpOffset: ntpOffset ?? 0,
      stepHashes,
    };
  }

  /**
   * Retorna metadados vazios para resultados de falha precoce.
   */
  private emptyMetadata(): EnvironmentMetadata {
    return {
      os: '',
      osVersion: '',
      arch: '',
      screenResolution: '',
      timezone: '',
      locale: '',
      lexatoVersion: '',
      electronVersion: '',
      chromiumVersion: '',
      nodeVersion: '',
      v8Version: '',
      timestampUTC: '',
    };
  }
}
