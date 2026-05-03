/**
 * NTP Client para sincronização de tempo com servidores NTP confiáveis.
 *
 * Implementa o protocolo NTP via UDP (dgram) para calcular o desvio
 * entre o relógio local e servidores NTP (pool.ntp.org, time.google.com).
 *
 * Camadas de proteção DNS (DNS Security Hardening):
 * - DoH Resolver: resolução DNS via HTTPS (Cloudflare/Google)
 * - IPs Hardcoded: fallback com IPs conhecidos de servidores NTP
 * - dns.lookup(): último recurso via resolver do SO
 *
 * Limiares:
 * - Alerta: desvio > 2 segundos (reliable = false)
 * - Bloqueio: desvio > 30 segundos (blocked = true)
 *
 * @module ntp-client
 * @see Requisitos 3.1, 3.2, 4.1–4.6, 4.13, 4.14, 4.15, 7.1–7.3
 */

import * as dgram from 'dgram';
import * as dns from 'dns';
import * as https from 'https';
import type { NTPResult } from '../shared/types';
import { DoHResolver } from './doh-resolver';
import { ForensicLogger } from './forensic-logger';
import {
  NTPCrossValidator,
  type ValidationDetails,
  type NTPServerInfo,
  type NTPQueryFn,
} from './ntp-cross-validator';

/** Porta padrão do protocolo NTP */
const NTP_PORT = 123;

/** Timeout para cada consulta NTP em milissegundos */
const NTP_TIMEOUT_MS = 5_000;

/** Limiar de alerta: desvio > 2 segundos */
const ALERT_THRESHOLD_MS = 2_000;

/** Limiar de bloqueio: desvio > 30 segundos */
const BLOCK_THRESHOLD_MS = 30_000;

/** Servidores NTP confiáveis consultados em paralelo para validação cruzada */
const NTP_SERVERS = ['pool.ntp.org', 'time.google.com', 'time.cloudflare.com'];

/** Intervalo de re-sincronização periódica em milissegundos (5 minutos) */
const RESYNC_INTERVAL = 300_000;

/**
 * Diferença em segundos entre a época NTP (1 Jan 1900) e a época Unix (1 Jan 1970).
 * Valor: 70 anos em segundos.
 */
const NTP_EPOCH_DELTA = 2_208_988_800;

/**
 * Representa um timestamp NTP com parte inteira (segundos) e fracionária.
 */
interface NTPTimestamp {
  seconds: number;
  fraction: number;
}

/**
 * Converte um NTPTimestamp para milissegundos Unix.
 */
function ntpTimestampToMs(ts: NTPTimestamp): number {
  const unixSeconds = ts.seconds - NTP_EPOCH_DELTA;
  const fractionMs = (ts.fraction / 0x100000000) * 1000;
  return unixSeconds * 1000 + fractionMs;
}

/**
 * Lê um timestamp NTP de 8 bytes a partir de um Buffer na posição indicada.
 */
function readNTPTimestamp(buffer: Buffer, offset: number): NTPTimestamp {
  return {
    seconds: buffer.readUInt32BE(offset),
    fraction: buffer.readUInt32BE(offset + 4),
  };
}

/**
 * Escreve o timestamp atual no formato NTP em um Buffer na posição indicada.
 */
function writeNTPTimestamp(buffer: Buffer, offset: number, timeMs: number): void {
  const ntpSeconds = Math.floor(timeMs / 1000) + NTP_EPOCH_DELTA;
  const fractionMs = timeMs % 1000;
  const ntpFraction = Math.floor((fractionMs / 1000) * 0x100000000);
  buffer.writeUInt32BE(ntpSeconds, offset);
  buffer.writeUInt32BE(ntpFraction, offset + 4);
}

/**
 * Cria o pacote NTP de 48 bytes para envio ao servidor.
 * Configura como cliente NTP versão 4 (LI=0, VN=4, Mode=3).
 */
function createNTPPacket(originTimeMs: number): Buffer {
  const packet = Buffer.alloc(48);
  // Byte 0: LI (2 bits) = 0, VN (3 bits) = 4, Mode (3 bits) = 3 (client)
  // 0b00_100_011 = 0x23
  packet[0] = 0x23;
  // Escreve Transmit Timestamp (bytes 40-47) com o horário de envio
  writeNTPTimestamp(packet, 40, originTimeMs);
  return packet;
}

/**
 * Resolve o hostname para um endereço IP via DNS.
 */
function resolveHost(hostname: string): Promise<string> {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, 4, (err, address) => {
      if (err) {
        reject(new Error(`Falha ao resolver DNS para ${hostname}: ${err.message}`));
      } else {
        resolve(address);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Interfaces e tipos para Resolution Chain (DNS Security Hardening)
// ---------------------------------------------------------------------------

/**
 * Resultado da resolução DNS com metadados de segurança.
 *
 * Registra qual método da Resolution Chain foi utilizado para resolver
 * o hostname, permitindo rastreabilidade forense completa.
 *
 * @see Requisitos 4.1–4.5
 */
export interface ResolutionResult {
  /** Endereço IP resolvido */
  ip: string;
  /** Método de resolução utilizado na Resolution Chain */
  method: 'doh' | 'hardcoded' | 'os_dns';
  /** Tempo de resolução em milissegundos */
  durationMs: number;
  /** Provedor DoH utilizado (presente apenas quando method=doh) */
  provider?: 'cloudflare' | 'google';
}

/**
 * Entrada na lista de IPs hardcoded de servidores NTP.
 *
 * Mapeia hostnames para IPs conhecidos, permitindo bypass de DNS
 * quando DoH falha.
 *
 * @see Requisitos 3.1, 3.2
 */
export interface HardcodedIPEntry {
  /** Hostname associado ao mapeamento */
  hostname: string;
  /** Lista de endereços IPv4 conhecidos */
  ips: string[];
  /** Provedor/organização responsável pelos servidores */
  provider: string;
}

// ---------------------------------------------------------------------------
// Constantes para IPs hardcoded de servidores NTP
// ---------------------------------------------------------------------------

/**
 * Lista embarcada de IPs de servidores NTP confiáveis.
 *
 * Utilizada como fallback quando DoH falha, eliminando dependência
 * de resolução DNS. IPs de Google e NIST são estáveis e bem documentados.
 *
 * @see Requisitos 3.1, 3.2
 */
export const HARDCODED_NTP_IPS: HardcodedIPEntry[] = [
  {
    hostname: 'time.google.com',
    ips: ['216.239.35.0', '216.239.35.4', '216.239.35.8', '216.239.35.12'],
    provider: 'Google',
  },
  {
    hostname: 'time.nist.gov',
    ips: ['132.163.97.1', '132.163.97.2', '132.163.97.3'],
    provider: 'NIST',
  },
];

// ---------------------------------------------------------------------------
// Validação de endereços IPv4
// ---------------------------------------------------------------------------

/**
 * Valida se uma string é um endereço IPv4 válido.
 *
 * Verifica formato de 4 octetos (0-255) separados por pontos,
 * sem espaços, caracteres extras ou zeros à esquerda inválidos.
 *
 * @param ip - String a validar como endereço IPv4
 * @returns true se o endereço for IPv4 válido, false caso contrário
 * @see Requisito 9.2
 */
export function isValidIPv4(ip: string): boolean {
  if (typeof ip !== 'string') return false;

  const parts = ip.split('.');
  if (parts.length !== 4) return false;

  for (const part of parts) {
    // Rejeitar partes vazias ou com caracteres não numéricos
    if (part.length === 0 || !/^\d+$/.test(part)) return false;

    // Rejeitar zeros à esquerda (ex: "01", "001") exceto "0" isolado
    if (part.length > 1 && part[0] === '0') return false;

    const num = parseInt(part, 10);
    if (num < 0 || num > 255) return false;
  }

  return true;
}

/** TTL do cache da lista remota de IPs em milissegundos (24 horas) */
export const REMOTE_IP_LIST_CACHE_TTL = 86_400_000;

/** Número mínimo de IPs válidos para aceitar uma lista remota */
export const MIN_HARDCODED_IPS = 3;

/**
 * Endpoint de Remote Config para atualização da lista de IPs NTP.
 * Segue o mesmo padrão do endpoint de certificate pins.
 *
 * @see Requisito 3.3
 */
const REMOTE_NTP_IPS_ENDPOINT = 'https://your-api-gateway.example.com/v1/ntp-servers';

/** Timeout para busca da lista remota de IPs em milissegundos */
const REMOTE_FETCH_TIMEOUT_MS = 10_000;

/** Timeout total para sincronização completa (resolução DNS + consultas NTP + validação) */
const SYNC_TOTAL_TIMEOUT_MS = 10_000;

/**
 * Realiza uma consulta NTP diretamente a um endereço IP via UDP.
 *
 * Diferente de `queryNTPServer()`, esta função não resolve hostname via DNS —
 * recebe o IP já resolvido pela Resolution Chain. Usada pelo NTPCrossValidator
 * como queryFn injetável.
 *
 * @param ip - Endereço IP do servidor NTP (já resolvido)
 * @param timeoutMs - Timeout em milissegundos para a consulta
 * @returns Objeto com offset (ms) e roundTripMs
 * @see Requisitos 6.2, 6.3
 */
function queryNTPServerByIP(
  ip: string,
  timeoutMs: number = NTP_TIMEOUT_MS,
): Promise<{ offset: number; roundTripMs: number }> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;

    const cleanup = () => {
      if (!settled) {
        settled = true;
        try {
          socket.close();
        } catch {
          // Socket já fechado, ignorar
        }
      }
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timeout ao consultar servidor NTP ${ip}`));
    }, timeoutMs);

    socket.on('error', (err) => {
      clearTimeout(timer);
      cleanup();
      reject(new Error(`Erro de socket ao consultar ${ip}: ${err.message}`));
    });

    socket.on('message', (msg) => {
      clearTimeout(timer);
      const t4 = Date.now();

      if (msg.length < 48) {
        cleanup();
        reject(new Error(`Resposta NTP inválida de ${ip}: tamanho ${msg.length} bytes`));
        return;
      }

      try {
        const t2 = ntpTimestampToMs(readNTPTimestamp(msg, 32));
        const t3 = ntpTimestampToMs(readNTPTimestamp(msg, 40));
        const offset = ((t2 - t1) + (t3 - t4)) / 2;
        const roundTripMs = (t4 - t1) - (t3 - t2);

        cleanup();
        resolve({ offset, roundTripMs });
      } catch (err) {
        cleanup();
        reject(new Error(`Erro ao processar resposta NTP de ${ip}: ${(err as Error).message}`));
      }
    });

    // T1 = Originate Timestamp
    const t1 = Date.now();
    const packet = createNTPPacket(t1);

    // Envia diretamente ao IP sem resolução DNS
    socket.send(packet, 0, packet.length, NTP_PORT, ip, (err) => {
      if (err) {
        clearTimeout(timer);
        cleanup();
        reject(new Error(`Falha ao enviar pacote NTP para ${ip}: ${err.message}`));
      }
    });
  });
}

/**
 * Realiza uma consulta NTP a um servidor específico via UDP.
 * Retorna o offset calculado em milissegundos usando o algoritmo NTP padrão:
 *   offset = ((T2 - T1) + (T3 - T4)) / 2
 *
 * Onde:
 * - T1 = Originate Timestamp (cliente envia)
 * - T2 = Receive Timestamp (servidor recebe)
 * - T3 = Transmit Timestamp (servidor envia)
 * - T4 = Destination Timestamp (cliente recebe)
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function _queryNTPServer(server: string, timeoutMs: number = NTP_TIMEOUT_MS): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    let resolved = false;

    const cleanup = () => {
      if (!resolved) {
        resolved = true;
        try {
          socket.close();
        } catch {
          // Socket já fechado, ignorar
        }
      }
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timeout ao consultar servidor NTP ${server}`));
    }, timeoutMs);

    socket.on('error', (err) => {
      clearTimeout(timer);
      cleanup();
      reject(new Error(`Erro de socket ao consultar ${server}: ${err.message}`));
    });

    socket.on('message', (msg) => {
      clearTimeout(timer);
      const t4 = Date.now(); // Destination Timestamp

      if (msg.length < 48) {
        cleanup();
        reject(new Error(`Resposta NTP inválida de ${server}: tamanho ${msg.length} bytes`));
        return;
      }

      try {
        // T2 = Receive Timestamp (bytes 32-39)
        const t2 = ntpTimestampToMs(readNTPTimestamp(msg, 32));
        // T3 = Transmit Timestamp (bytes 40-47)
        const t3 = ntpTimestampToMs(readNTPTimestamp(msg, 40));

        // offset = ((T2 - T1) + (T3 - T4)) / 2
        const offset = ((t2 - t1) + (t3 - t4)) / 2;

        cleanup();
        resolve(offset);
      } catch (err) {
        cleanup();
        reject(new Error(`Erro ao processar resposta NTP de ${server}: ${(err as Error).message}`));
      }
    });

    // T1 = Originate Timestamp
    const t1 = Date.now();
    const packet = createNTPPacket(t1);

    resolveHost(server)
      .then((address) => {
        if (resolved) return;
        socket.send(packet, 0, packet.length, NTP_PORT, address, (err) => {
          if (err) {
            clearTimeout(timer);
            cleanup();
            reject(new Error(`Falha ao enviar pacote NTP para ${server}: ${err.message}`));
          }
        });
      })
      .catch((err) => {
        clearTimeout(timer);
        cleanup();
        reject(err);
      });
  });
}

/**
 * Cliente NTP singleton para sincronização de tempo.
 *
 * Consulta múltiplos servidores NTP para confiabilidade e calcula
 * o desvio entre o relógio local e o tempo NTP.
 *
 * Uso:
 * ```typescript
 * const ntp = NTPClient.getInstance();
 * const result = await ntp.sync();
 * const timestamp = ntp.getAdjustedTimestamp();
 * ```
 */
export class NTPClient {
  private static instance: NTPClient | null = null;

  /** Último offset NTP calculado em milissegundos */
  private offset: number = 0;

  /** Indica se já houve pelo menos uma sincronização bem-sucedida */
  private synced: boolean = false;

  /** Timestamp da última sincronização bem-sucedida */
  private lastSyncTime: number = 0;

  /** Timer para re-sincronização periódica durante sessões ativas */
  private resyncTimer: ReturnType<typeof setInterval> | null = null;

  /** Resolver DNS-over-HTTPS — criado uma vez no construtor (singleton) */
  private dohResolver: DoHResolver;

  /** Validador cruzado NTP — consulta múltiplos servidores e calcula mediana */
  private crossValidator: NTPCrossValidator;

  /** Último método de resolução DNS utilizado na sincronização */
  private lastResolutionMethod: 'doh' | 'hardcoded' | 'os_dns' | null = null;

  /** Detalhes da última validação cruzada NTP */
  private lastValidationDetails: ValidationDetails | null = null;

  /** Referência ao ForensicLogger da sessão ativa (pode ser null fora de sessão) */
  private forensicLogger: ForensicLogger | null = null;

  /** Lista remota de IPs NTP obtida via Remote Config (cache local) */
  private remoteIPList: HardcodedIPEntry[] | null = null;

  /** Timestamp da última busca bem-sucedida da lista remota de IPs */
  private remoteIPListFetchedAt: number = 0;

  private constructor() {
    this.dohResolver = new DoHResolver();
    this.crossValidator = new NTPCrossValidator();
  }

  /**
   * Retorna a instância singleton do NTPClient.
   */
  static getInstance(): NTPClient {
    if (!NTPClient.instance) {
      NTPClient.instance = new NTPClient();
    }
    return NTPClient.instance;
  }

  /**
   * Sincroniza com servidores NTP usando Resolution Chain e validação cruzada.
   *
   * Fluxo:
   * 1. Resolve todos os servidores NTP via resolveWithChain() para obter IPs
   * 2. Passa servidores resolvidos + queryFn para NTPCrossValidator.validate()
   * 3. Usa o medianOffset do resultado como offset do NTPClient
   * 4. Implementa timeout total de 10s via Promise.race()
   * 5. Registra ntp_validation ou ntp_validation_failed no ForensicLogger
   *
   * @returns Resultado NTP com offset, confiabilidade e status de bloqueio
   * @see Requisitos 6.1, 6.2, 6.3, 6.4, 6.5, 7.4, 7.5, 8.3, 8.5
   */
  async sync(): Promise<NTPResult> {
    // Timeout total de 10s para sincronização completa (Req 8.5)
    const syncPromise = this.performSync();
    const timeoutPromise = new Promise<NTPResult>((resolve) => {
      setTimeout(() => {
        this.logNtpValidationFailed({
          servers_queried: NTP_SERVERS.length,
          responses_received: 0,
          offsets: [],
          reason: 'Timeout total de sincronização excedido (10s)',
          timestampUTC: this.getAdjustedTimestamp(),
        });
        resolve({ offset: 0, reliable: false, blocked: false });
      }, SYNC_TOTAL_TIMEOUT_MS);
    });

    return Promise.race([syncPromise, timeoutPromise]);
  }

  /**
   * Executa a sincronização NTP com Resolution Chain e validação cruzada.
   *
   * Método interno que realiza o trabalho real de sincronização,
   * separado do sync() para permitir controle de timeout externo.
   *
   * @returns Resultado NTP com offset, confiabilidade e status de bloqueio
   */
  private async performSync(): Promise<NTPResult> {
    // 1. Resolver todos os servidores NTP via Resolution Chain
    const resolvedServers: NTPServerInfo[] = [];
    for (const server of NTP_SERVERS) {
      try {
        const resolution = await this.resolveWithChain(server);
        resolvedServers.push({
          host: server,
          ip: resolution.ip,
          resolutionMethod: resolution.method,
        });
      } catch {
        // Servidor não pôde ser resolvido — prosseguir com os demais
      }
    }

    // Sem servidores resolvidos — falha total
    if (resolvedServers.length === 0) {
      this.logNtpValidationFailed({
        servers_queried: NTP_SERVERS.length,
        responses_received: 0,
        offsets: [],
        reason: 'Nenhum servidor NTP pôde ser resolvido via Resolution Chain',
        timestampUTC: this.getAdjustedTimestamp(),
      });
      return { offset: 0, reliable: false, blocked: false };
    }

    // 2. Criar queryFn que usa queryNTPServerByIP (sem resolução DNS)
    const queryFn: NTPQueryFn = (ip: string, timeoutMs: number) =>
      queryNTPServerByIP(ip, timeoutMs);

    // 3. Validação cruzada via NTPCrossValidator
    const validationResult = await this.crossValidator.validate(resolvedServers, queryFn);

    // 4. Armazenar detalhes da validação
    this.lastValidationDetails = {
      serverOffsets: validationResult.responses.map((r) => ({
        server: r.server,
        offset: r.offset,
      })),
      medianOffset: validationResult.medianOffset,
      outliers: validationResult.outliers.map((o) => ({
        server: o.server,
        offset: o.offset,
        deviationFromMedian: Math.abs(o.offset - validationResult.medianOffset),
      })),
      timestamp: this.getAdjustedTimestamp(),
    };

    // 5. Atualizar offset e estado de sincronização
    if (validationResult.responses.length > 0) {
      this.offset = validationResult.medianOffset;
      this.synced = true;
      this.lastSyncTime = Date.now();
    }

    // 6. Determinar confiabilidade e bloqueio
    // reliable considera TANTO cross-validation reliable QUANTO threshold de 2s
    const absOffset = Math.abs(validationResult.medianOffset);
    const reliable = validationResult.reliable && absOffset <= ALERT_THRESHOLD_MS;
    // blocked considera TANTO cross-validation blocked QUANTO threshold de 30s
    const blocked = validationResult.blocked || absOffset > BLOCK_THRESHOLD_MS;

    // 7. Logging forense
    if (validationResult.reliable) {
      this.logNtpValidation({
        servers_queried: resolvedServers.length,
        responses_received: validationResult.responses.length,
        median_offset: validationResult.medianOffset,
        outliers: validationResult.outliers.map((o) => ({
          server: o.server,
          offset: o.offset,
          deviation_from_median: Math.abs(o.offset - validationResult.medianOffset),
        })),
        accepted_offset: validationResult.medianOffset,
        timestampUTC: this.getAdjustedTimestamp(),
      });
    } else {
      this.logNtpValidationFailed({
        servers_queried: resolvedServers.length,
        responses_received: validationResult.responses.length,
        offsets: validationResult.responses.map((r) => ({
          server: r.server,
          offset: r.offset,
        })),
        reason: validationResult.responses.length < 2
          ? `Respostas insuficientes: ${validationResult.responses.length} de ${resolvedServers.length}`
          : `Concordantes insuficientes: ${validationResult.concordantCount} de ${validationResult.responses.length}`,
        timestampUTC: this.getAdjustedTimestamp(),
      });
    }

    return {
      offset: validationResult.medianOffset,
      reliable,
      blocked,
    };
  }

  /**
   * Retorna timestamp UTC corrigido com o offset NTP.
   *
   * Se ainda não houve sincronização, retorna o timestamp local sem correção.
   *
   * @returns String ISO 8601 com timestamp UTC ajustado
   * @see Requisito 4.13
   */
  getAdjustedTimestamp(): string {
    const adjustedMs = Date.now() + this.offset;
    return new Date(adjustedMs).toISOString();
  }

  /**
   * Retorna o offset NTP atual em milissegundos.
   */
  getOffset(): number {
    return this.offset;
  }

  /**
   * Indica se o cliente já realizou pelo menos uma sincronização.
   */
  isSynced(): boolean {
    return this.synced;
  }

  /**
   * Retorna o timestamp da última sincronização bem-sucedida.
   */
  getLastSyncTime(): number {
    return this.lastSyncTime;
  }

  /**
   * Inicia re-sincronização periódica a cada 5 minutos.
   *
   * Deve ser chamado ao iniciar uma sessão de captura para garantir
   * que o offset NTP seja atualizado durante sessões longas.
   *
   * @returns void
   */
  startPeriodicSync(): void {
    // Evita múltiplos timers simultâneos
    if (this.resyncTimer !== null) {
      return;
    }

    this.resyncTimer = setInterval(async () => {
      try {
        const result = await this.sync();
        // Offset atualizado internamente pelo sync()
        void result;
      } catch {
        // Falha silenciosa — próximo ciclo tentará novamente
      }
    }, RESYNC_INTERVAL);
  }

  /**
   * Verifica se a sincronização está obsoleta (> 5 minutos) e re-sincroniza se necessário.
   *
   * Útil para verificação sob demanda antes de operações críticas de timestamp.
   *
   * @returns Resultado NTP se re-sincronização foi executada, null se ainda válida
   */
  async checkAndResync(): Promise<NTPResult | null> {
    if (Date.now() - this.lastSyncTime > RESYNC_INTERVAL) {
      return this.sync();
    }
    return null;
  }

  /**
   * Para a re-sincronização periódica.
   *
   * Deve ser chamado ao encerrar uma sessão de captura para liberar o timer.
   *
   * @returns void
   */
  stopPeriodicSync(): void {
    if (this.resyncTimer !== null) {
      clearInterval(this.resyncTimer);
      this.resyncTimer = null;
    }
  }

  /**
   * Define o ForensicLogger da sessão ativa para logging de resolução DNS.
   *
   * O ForensicLogger é instanciado por sessão de captura, não é singleton.
   * Deve ser chamado ao iniciar uma sessão para habilitar logging forense
   * dos eventos de resolução DNS.
   *
   * @param logger - Instância do ForensicLogger da sessão ativa, ou null para desabilitar
   */
  setForensicLogger(logger: ForensicLogger | null): void {
    this.forensicLogger = logger;
  }

  /**
   * Retorna o método de resolução DNS utilizado na última sincronização.
   *
   * @returns Método utilizado ('doh', 'hardcoded', 'os_dns') ou null se nunca sincronizou
   * @see Requisito 6.4
   */
  getLastResolutionMethod(): 'doh' | 'hardcoded' | 'os_dns' | null {
    return this.lastResolutionMethod;
  }

  /**
   * Retorna detalhes da última validação cruzada NTP.
   *
   * Inclui offsets individuais de cada servidor, mediana calculada,
   * outliers descartados e timestamp da validação.
   *
   * @returns Detalhes da validação ou null se nunca sincronizou
   * @see Requisito 6.5
   */
  getLastValidationDetails(): ValidationDetails | null {
    return this.lastValidationDetails;
  }

  /**
   * Busca atualização da lista de IPs hardcoded via Remote Config.
   *
   * Faz requisição HTTPS GET ao endpoint de configuração remota para obter
   * lista atualizada de servidores NTP. Valida cada IP com `isValidIPv4()`
   * e exige mínimo de 3 IPs válidos para aceitar a atualização.
   *
   * Em caso de falha (rede, timeout, JSON inválido, lista insuficiente),
   * mantém a lista embarcada inalterada e loga warning via console.warn.
   *
   * @returns Promise que resolve quando a busca é concluída (sucesso ou falha)
   * @throws Nunca — falhas são tratadas internamente com degradação graciosa
   * @see Requisitos 3.3, 3.4, 3.5, 3.6, 9.1–9.6, 7.6
   */
  async fetchRemoteIPList(): Promise<void> {
    // Se o cache ainda é válido, não buscar novamente
    if (this.isRemoteIPListCacheValid()) {
      return;
    }

    try {
      const remoteList = await this.fetchRemoteIPListFromEndpoint();
      if (!remoteList) {
        return;
      }

      // Filtrar apenas entradas com IPs IPv4 válidos
      const validatedList: HardcodedIPEntry[] = remoteList.map((entry) => ({
        hostname: entry.hostname,
        ips: entry.ips.filter((ip) => isValidIPv4(ip)),
        provider: entry.provider,
      }));

      // Contar total de IPs válidos em todas as entradas
      const totalValidIPs = validatedList.reduce((sum, entry) => sum + entry.ips.length, 0);

      // Rejeitar lista com menos de 3 IPs válidos (Req 3.5, 9.3)
      if (totalValidIPs < MIN_HARDCODED_IPS) {
        console.warn(
          `[NTPClient] Lista remota rejeitada: ${totalValidIPs} IPs válidos (mínimo: ${MIN_HARDCODED_IPS})`,
        );
        return;
      }

      // Contagem anterior para logging forense
      const previousIPCount = this.remoteIPList
        ? this.remoteIPList.reduce((sum, entry) => sum + entry.ips.length, 0)
        : HARDCODED_NTP_IPS.reduce((sum, entry) => sum + entry.ips.length, 0);

      // Atualizar cache local
      this.remoteIPList = validatedList;
      this.remoteIPListFetchedAt = Date.now();

      // Registrar evento de atualização no ForensicLogger (Req 7.6)
      this.logSecurityConfigUpdate({
        previous_ip_count: previousIPCount,
        new_ip_count: totalValidIPs,
        source: 'remote_config' as const,
        timestampUTC: this.getAdjustedTimestamp(),
      });
    } catch (err) {
      // Degradação graciosa — manter lista embarcada (Req 3.6, 9.4)
      console.warn(
        `[NTPClient] Falha ao buscar lista remota de IPs: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Verifica se o cache da lista remota de IPs ainda é válido.
   *
   * O cache expira após 24 horas (REMOTE_IP_LIST_CACHE_TTL), forçando
   * nova busca na próxima inicialização.
   *
   * @returns true se o cache existe e não expirou, false caso contrário
   * @see Requisito 9.5
   */
  isRemoteIPListCacheValid(): boolean {
    return (
      this.remoteIPList !== null &&
      (Date.now() - this.remoteIPListFetchedAt) < REMOTE_IP_LIST_CACHE_TTL
    );
  }

  /**
   * Faz requisição HTTPS GET ao endpoint de Remote Config para obter lista de IPs NTP.
   *
   * Segue o mesmo padrão de `fetchRemotePinList()` do CertificatePinningManager:
   * módulo `https` nativo, timeout de 10s, degradação graciosa.
   *
   * @returns Lista de entradas de IPs ou null em caso de falha
   */
  private fetchRemoteIPListFromEndpoint(): Promise<HardcodedIPEntry[] | null> {
    return new Promise((resolve) => {
      const request = https.get(REMOTE_NTP_IPS_ENDPOINT, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          console.warn(
            `[NTPClient] Remote Config retornou HTTP ${res.statusCode}`,
          );
          resolve(null);
          return;
        }

        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString();
        });

        res.on('end', () => {
          try {
            const json = JSON.parse(data) as { ntpServers?: HardcodedIPEntry[] };

            if (!json.ntpServers || !Array.isArray(json.ntpServers)) {
              console.warn('[NTPClient] Resposta Remote Config sem campo ntpServers válido');
              resolve(null);
              return;
            }

            resolve(json.ntpServers);
          } catch {
            console.warn('[NTPClient] JSON inválido na resposta Remote Config');
            resolve(null);
          }
        });

        res.on('error', () => {
          resolve(null);
        });
      });

      request.on('timeout', () => {
        request.destroy();
        console.warn('[NTPClient] Timeout ao buscar lista remota de IPs');
        resolve(null);
      });

      request.on('error', (err: Error) => {
        console.warn(`[NTPClient] Erro de rede ao buscar lista remota: ${err.message}`);
        resolve(null);
      });

      // Timeout de 10s para não bloquear inicialização (mesmo padrão do pin list)
      request.setTimeout(REMOTE_FETCH_TIMEOUT_MS);
    });
  }

  /**
   * Resolve hostname seguindo a Resolution Chain: DoH -> hardcoded -> dns.lookup().
   *
   * Tenta cada método em ordem determinística, registrando no ForensicLogger
   * o método utilizado com todos os campos obrigatórios. Para de tentar
   * assim que um método obtém sucesso.
   *
   * @param hostname - Nome de domínio a resolver (ex: "time.google.com")
   * @returns Resultado da resolução com IP, método e duração
   * @throws Error se todos os três métodos falharem
   * @see Requisitos 4.1–4.6, 7.1–7.3
   */
  private async resolveWithChain(hostname: string): Promise<ResolutionResult> {
    const chainStart = Date.now();
    let dohError: string | undefined;

    // 1. Tentar DoH Resolver (método mais seguro)
    try {
      const dohStart = Date.now();
      const dohResult = await this.dohResolver.resolve(hostname);
      const dohDuration = Date.now() - dohStart;

      if (dohResult) {
        const result: ResolutionResult = {
          ip: dohResult.ip,
          method: 'doh',
          durationMs: dohDuration,
          provider: dohResult.provider,
        };

        this.lastResolutionMethod = 'doh';
        this.logDnsResolution({
          hostname,
          ip: dohResult.ip,
          method: 'doh',
          provider: dohResult.provider,
          ttl: dohResult.ttl,
          duration_ms: dohDuration,
          timestampUTC: this.getAdjustedTimestamp(),
        });

        return result;
      }

      dohError = 'Ambos provedores DoH falharam';
    } catch (err) {
      dohError = (err as Error).message;
    }

    // 2. Tentar Hardcoded IP List (fallback sem DNS)
    // Priorizar lista remota atualizada, se disponível (Req 3.3, 9.1)
    const activeIPList = this.remoteIPList ?? HARDCODED_NTP_IPS;
    const hardcodedEntry = activeIPList.find((e) => e.hostname === hostname);
    if (hardcodedEntry && hardcodedEntry.ips.length > 0) {
      const hardcodedDuration = Date.now() - chainStart;
      // Selecionar IP aleatório para distribuir carga entre servidores
      const randomIndex = Math.floor(Math.random() * hardcodedEntry.ips.length);
      const ip = hardcodedEntry.ips[randomIndex];

      const result: ResolutionResult = {
        ip,
        method: 'hardcoded',
        durationMs: hardcodedDuration,
      };

      this.lastResolutionMethod = 'hardcoded';
      this.logDnsResolution({
        hostname,
        ip,
        method: 'hardcoded',
        reason: dohError ?? 'DoH falhou',
        duration_ms: hardcodedDuration,
        timestampUTC: this.getAdjustedTimestamp(),
      });

      return result;
    }

    // 3. Último recurso: dns.lookup() do SO (segurança reduzida)
    try {
      const dnsStart = Date.now();
      const ip = await resolveHost(hostname);
      const dnsDuration = Date.now() - dnsStart;

      const result: ResolutionResult = {
        ip,
        method: 'os_dns',
        durationMs: dnsDuration,
      };

      this.lastResolutionMethod = 'os_dns';
      this.logDnsResolution({
        hostname,
        ip,
        method: 'os_dns',
        reason: hardcodedEntry
          ? `DoH falhou: ${dohError}; hardcoded sem IPs disponíveis`
          : `DoH falhou: ${dohError}; hostname não encontrado na lista hardcoded`,
        security_level: 'degraded',
        duration_ms: dnsDuration,
        timestampUTC: this.getAdjustedTimestamp(),
      });

      return result;
    } catch (dnsErr) {
      // 4. Todos os métodos falharam — registrar falha total
      const totalDuration = Date.now() - chainStart;
      const reason = `Falha total na Resolution Chain para ${hostname}: DoH: ${dohError}; dns.lookup: ${(dnsErr as Error).message}`;

      this.logDnsResolution({
        hostname,
        ip: '',
        method: 'os_dns',
        reason,
        security_level: 'degraded',
        duration_ms: totalDuration,
        timestampUTC: this.getAdjustedTimestamp(),
        failed: true,
      });

      throw new Error(reason);
    }
  }

  /**
   * Registra evento de resolução DNS no ForensicLogger.
   *
   * Usa ForensicLogger da sessão ativa quando disponível.
   * Fora de sessão, usa console.warn como fallback para não perder
   * informações de diagnóstico.
   *
   * @param event - Dados do evento de resolução DNS
   */
  private logDnsResolution(event: {
    hostname: string;
    ip: string;
    method: 'doh' | 'hardcoded' | 'os_dns';
    provider?: 'cloudflare' | 'google';
    ttl?: number;
    reason?: string;
    security_level?: 'normal' | 'degraded';
    duration_ms: number;
    timestampUTC: string;
    failed?: boolean;
  }): void {
    if (this.forensicLogger) {
      this.forensicLogger.logEvent('dns_resolution' as import('../shared/types').ForensicLogEntry['type'], event as unknown as import('../shared/types').ForensicLogEntry['data']);
    } else {
      // Fora de sessão de captura — fallback para console
      console.warn('[NTPClient] dns_resolution:', JSON.stringify(event));
    }
  }

  /**
   * Registra evento de validação NTP bem-sucedida no ForensicLogger.
   *
   * Inclui detalhes completos da validação cruzada: servidores consultados,
   * respostas recebidas, mediana, outliers e offset aceito.
   *
   * @param event - Dados do evento de validação NTP
   * @see Requisitos 5.6, 7.4
   */
  private logNtpValidation(event: {
    servers_queried: number;
    responses_received: number;
    median_offset: number;
    outliers: Array<{ server: string; offset: number; deviation_from_median: number }>;
    accepted_offset: number;
    timestampUTC: string;
  }): void {
    if (this.forensicLogger) {
      this.forensicLogger.logEvent('ntp_validation' as import('../shared/types').ForensicLogEntry['type'], event as unknown as import('../shared/types').ForensicLogEntry['data']);
    } else {
      console.warn('[NTPClient] ntp_validation:', JSON.stringify(event));
    }
  }

  /**
   * Registra evento de falha na validação NTP no ForensicLogger.
   *
   * Registrado quando a validação cruzada falha (< 2 concordantes,
   * timeout total excedido ou nenhum servidor resolvido).
   *
   * @param event - Dados do evento de falha na validação NTP
   * @see Requisito 7.5
   */
  private logNtpValidationFailed(event: {
    servers_queried: number;
    responses_received: number;
    offsets: Array<{ server: string; offset: number }>;
    reason: string;
    timestampUTC: string;
  }): void {
    if (this.forensicLogger) {
      this.forensicLogger.logEvent('ntp_validation_failed' as import('../shared/types').ForensicLogEntry['type'], event as unknown as import('../shared/types').ForensicLogEntry['data']);
    } else {
      console.warn('[NTPClient] ntp_validation_failed:', JSON.stringify(event));
    }
  }

  /**
   * Registra evento de atualização de configuração de segurança no ForensicLogger.
   *
   * Registrado quando a Hardcoded IP List é atualizada via Remote Config,
   * incluindo contagens de IPs anterior e nova para rastreabilidade.
   *
   * @param event - Dados do evento de atualização de configuração
   * @see Requisitos 7.6, 9.6
   */
  private logSecurityConfigUpdate(event: {
    previous_ip_count: number;
    new_ip_count: number;
    source: 'remote_config';
    timestampUTC: string;
  }): void {
    if (this.forensicLogger) {
      this.forensicLogger.logEvent('security_config_update' as import('../shared/types').ForensicLogEntry['type'], event as unknown as import('../shared/types').ForensicLogEntry['data']);
    } else {
      console.warn('[NTPClient] security_config_update:', JSON.stringify(event));
    }
  }

  /**
   * Reseta o estado interno (útil para testes).
   * @internal
   */
  static resetInstance(): void {
    if (NTPClient.instance) {
      NTPClient.instance.stopPeriodicSync();
    }
    NTPClient.instance = null;
  }
}
