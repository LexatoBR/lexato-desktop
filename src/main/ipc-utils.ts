/**
 * Utilitários reutilizáveis para handlers IPC.
 *
 * Extrai padrões duplicados dos handlers CAPTURE_START_PISA,
 * CAPTURE_SCREENSHOT e CAPTURE_STOP_RECORDING para funções
 * compartilhadas, reduzindo duplicação e facilitando manutenção.
 *
 * @module ipc-utils
 * @see Requisitos 1.28, 2.28
 */

import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { ForensicLogger } from './forensic-logger';
import { BlockchainClient, type ImmediateTimestampResult } from './blockchain-client';
import { NTPClient } from './ntp-client';
import { AuthManager } from './auth-manager';
import type { ForensicLogEntry } from '../shared/types';
import { createLogger } from './logger';

// Logger estruturado substitui console.log direto — níveis controlados por LEXATO_LOG_LEVEL
const logger = createLogger('IPC-UTILS');

/**
 * Adapter do ForensicLogger para interfaces que exigem subconjunto de métodos.
 *
 * Compatibiliza o ForensicLogger concreto com as interfaces de injeção
 * de dependências usadas por screenshot-capture, video-capture e blockchain-client.
 */
export interface ForensicLoggerAdapter {
  logHtmlDownload: (data: { url: string; sha256: string; fileSize: number }) => void;
  logEvent: (type: string, data: Record<string, unknown>) => void;
  getLogHash: () => Promise<string>;
  startSession: (sessionId: string) => void;
  finalize: () => ForensicLogEntry[];
  getEntries: () => ForensicLogEntry[];
}

/**
 * Cria adapter do ForensicLogger para injeção de dependências.
 *
 * Encapsula chamadas ao ForensicLogger concreto, convertendo tipos
 * genéricos para os tipos específicos esperados pelo logger.
 *
 * @param logger - Instância concreta do ForensicLogger
 * @returns Adapter compatível com IForensicLogger de shared/types
 */
export function createForensicLoggerAdapter(logger: ForensicLogger): ForensicLoggerAdapter {
  return {
    logHtmlDownload: (data: { url: string; sha256: string; fileSize: number }) =>
      logger.logHtmlDownload(data),
    logEvent: (type: string, data: Record<string, unknown>) =>
      logger.logEvent(
        type as Parameters<ForensicLogger['logEvent']>[0],
        data as unknown as Parameters<ForensicLogger['logEvent']>[1],
      ),
    getLogHash: () => logger.getLogHash(),
    startSession: (sessionId: string) => logger.startSession(sessionId),
    finalize: () => logger.finalize(),
    getEntries: () => logger.getEntries(),
  };
}

/**
 * Metadados do ambiente de execução para inclusão na Merkle Tree.
 */
export interface SessionEnvironmentMetadata {
  os: string;
  osVersion: string;
  arch: string;
  lexatoVersion: string;
  electronVersion: string;
  chromiumVersion: string;
  /** IP público do usuário no momento da captura */
  publicIp?: string;
  /** IPs locais das interfaces de rede ativas */
  localIps?: string[];
}

/**
 * Coleta metadados do ambiente de execução atual.
 *
 * Utilizado por CAPTURE_SCREENSHOT e CAPTURE_STOP_RECORDING para
 * incluir informações do ambiente na sessão de captura e Merkle Tree.
 *
 * @returns Metadados do SO, versões do Electron, Chromium e app
 */
export function collectEnvironmentMetadata(): SessionEnvironmentMetadata {
  // IP é incluído de forma assíncrona via collectEnvironmentMetadataWithIP()
  return {
    os: os.platform(),
    osVersion: os.release(),
    arch: os.arch(),
    lexatoVersion: getLexatoVersion(),
    electronVersion: process.versions.electron ?? '',
    chromiumVersion: process.versions.chrome ?? '',
  };
}

/**
 * Retorna a versão do Lexato Desktop (package.json).
 * Em dev, app.getVersion() retorna a versão do Electron, não do app.
 */
function getLexatoVersion(): string {
  try {
    if (app.isPackaged) return app.getVersion();
    const pkgPath = path.join(app.getAppPath(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    return pkg.version ?? app.getVersion();
  } catch {
    return app.getVersion();
  }
}

/**
 * Coleta metadados do ambiente incluindo IP público (assíncrono).
 * Usa cache do IPResolver — não faz requisição se já resolvido.
 */
export async function collectEnvironmentMetadataWithIP(): Promise<SessionEnvironmentMetadata> {
  const base = collectEnvironmentMetadata();
  try {
    const { getCachedIP } = await import('./ip-resolver');
    const ipInfo = getCachedIP();
    if (ipInfo) {
      base.publicIp = ipInfo.publicIp;
      base.localIps = ipInfo.localIps;
    }
  } catch {
    // IP não disponível — não bloqueia o fluxo
  }
  return base;
}

/**
 * Registra timestamp imediato pós-captura via BlockchainClient.
 *
 * Decisão dinâmica blockchain vs SERPRO feita em tempo real com base
 * no custo de gas. Chave privada gerenciada exclusivamente pelo
 * backend via AWS Secrets Manager.
 *
 * Operação não-bloqueante: falhas são logadas mas não interrompem o fluxo.
 *
 * @param merkleRoot - Hash raiz da Merkle Tree da captura
 * @param captureId - Identificador único da captura
 * @param forensicLogger - Instância do ForensicLogger da sessão ativa
 * @returns Resultado do timestamping ou null se falhar
 */
export async function registerImmediateTimestamp(
  merkleRoot: string,
  captureId: string,
  forensicLogger: ForensicLogger | null,
): Promise<ImmediateTimestampResult | null> {
  try {
    const ntpClient = NTPClient.getInstance();

    // Adapter do ForensicLogger para o BlockchainClient
    const blockchainLoggerAdapter = {
      logEvent: (type: string, data: Record<string, unknown>) =>
        forensicLogger?.logEvent(
          type as Parameters<ForensicLogger['logEvent']>[0],
          data as unknown as Parameters<ForensicLogger['logEvent']>[1],
        ),
    };

    const blockchainClient = new BlockchainClient({
      forensicLogger: blockchainLoggerAdapter,
      ntpClient,
      config: { apiBaseUrl: process.env.LEXATO_API_URL ?? 'https://your-api-gateway.example.com' },
      getAccessToken: async () => {
        const token = await AuthManager.getInstance().getToken();
        return token?.accessToken ?? null;
      },
    });

    const result = await blockchainClient.registerImmediateTimestamp(merkleRoot, captureId);

    logger.debug(
      `Timestamping imediato ${result.status} via ${result.provider}` +
      `${result.network ? ` (${result.network})` : ''} — custo R$${(result.costBRL ?? 0).toFixed(4)}`,
    );

    return result;
  } catch (err) {
    logger.error('Falha no timestamping imediato (não-bloqueante):', err);
    return null;
  }
}
