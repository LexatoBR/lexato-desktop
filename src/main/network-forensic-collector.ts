/**
 * NetworkForensicCollector — Coleta forense de metadados de rede do processo capturado.
 *
 * Durante a captura do WhatsApp Desktop, coleta periodicamente (10s):
 * - Conexões ativas via lsof (macOS) ou netstat (Windows)
 * - Certificados TLS dos servidores conectados via tls.connect()
 * - DNS reverso dos IPs via dns.reverse()
 * - ASN lookup via ipinfo.io (verificação contra infraestrutura Meta)
 * - RDAP/WHOIS via ForensicEnrichmentCollector existente
 * - Geolocalização via ip-api.com
 *
 * Para cada IP:porta novo (deduplicação via Set), executa enriquecimento completo.
 * Timeout de 30s por ciclo. Falhas não bloqueiam a captura.
 *
 * @module network-forensic-collector
 * @see Requisitos 4.1–4.9, 10.4
 */

import * as dns from 'dns';
import * as tls from 'tls';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { createObservabilityLogger, type ObservabilityLogger } from './observability-logger';
import { extractNodeCertificateData } from './tls-certificate-collector';
import type { IForensicLogger, IHashWorker, DnsResolutionLog } from '../shared/types';
import type { NTPClient } from './ntp-client';
import type { TLSCertificateEntry, TLSCertificateData, ChainCertificate } from './tls-certificate-collector';

const execFileAsync = promisify(execFile);

/** Logger estruturado do módulo com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('NETWORK_FORENSIC');

// ─── Constantes ─────────────────────────────────────────────────

/** Intervalo de coleta de conexões em milissegundos (10 segundos) */
const COLLECT_INTERVAL_MS = 10_000;

/** Timeout por ciclo de coleta em milissegundos (30 segundos) */
const CYCLE_TIMEOUT_MS = 30_000;

/** Timeout para conexão TLS em milissegundos (5 segundos) */
const TLS_CONNECT_TIMEOUT_MS = 5_000;

/** Timeout para DNS reverso em milissegundos (3 segundos) */
const DNS_REVERSE_TIMEOUT_MS = 3_000;

/** Timeout para ASN lookup via ipinfo.io em milissegundos (5 segundos) */
const ASN_LOOKUP_TIMEOUT_MS = 5_000;

/** Timeout para geolocalização via ip-api.com em milissegundos (5 segundos) */
const GEO_LOOKUP_TIMEOUT_MS = 5_000;

/** Timeout para execução de lsof/netstat em milissegundos (5 segundos) */
const COMMAND_TIMEOUT_MS = 5_000;

/**
 * ASNs conhecidos da infraestrutura Meta (Facebook/WhatsApp/Instagram).
 * Usados para verificar se as conexões do WhatsApp são legítimas.
 *
 * @see Requisito 4.6
 */
const META_ASNS = new Set(['AS32934', 'AS63293', 'AS54115']);

// ─── Interfaces ─────────────────────────────────────────────────

/**
 * Conexão de rede detectada via lsof/netstat.
 *
 * @see Requisito 4.2
 */
export interface NetworkConnection {
  /** Endereço IP remoto do servidor */
  remoteIp: string;
  /** Porta remota do servidor */
  remotePort: number;
  /** Porta local da conexão */
  localPort: number;
  /** Protocolo de transporte */
  protocol: 'TCP' | 'UDP';
  /** Estado da conexão (ESTABLISHED, TIME_WAIT, etc.) */
  state: string;
  /** Timestamp UTC (NTP) da detecção */
  timestamp: string;
}

/**
 * Resultado do ASN lookup via ipinfo.io.
 *
 * @see Requisito 4.6
 */
export interface ASNInfo {
  /** Endereço IP consultado */
  ip: string;
  /** Número do ASN (ex: "AS32934") */
  asn: string;
  /** Nome da organização proprietária do ASN */
  organization: string;
  /** Código do país (ISO 3166-1 alpha-2) */
  country: string;
  /** true se o ASN pertence à infraestrutura Meta */
  isMetaInfrastructure: boolean;
}

/**
 * Resultado da geolocalização de um IP.
 */
export interface GeoLocationResult {
  /** Endereço IP consultado */
  ip: string;
  /** País */
  country: string;
  /** Código do país */
  countryCode: string;
  /** Região/estado */
  region: string;
  /** Cidade */
  city: string;
  /** Latitude */
  latitude: number;
  /** Longitude */
  longitude: number;
  /** ISP do IP */
  isp: string;
}

/**
 * Resultado consolidado da coleta forense de rede.
 *
 * @see Requisito 4.9
 */
export interface NetworkForensicResult {
  /** Todas as conexões detectadas durante a sessão */
  connections: NetworkConnection[];
  /** Número de servidores únicos (IP:porta) detectados */
  uniqueServers: number;
  /** Certificados TLS coletados dos servidores */
  tlsCertificates: TLSCertificateEntry[];
  /** Resoluções DNS reversas executadas */
  dnsResolutions: DnsResolutionLog[];
  /** Resultados de ASN lookup */
  asnResults: ASNInfo[];
  /** Resultados de geolocalização */
  geoResults: GeoLocationResult[];
  /** Número de servidores confirmados como infraestrutura Meta */
  metaServersConfirmed: number;
  /** Relatório Markdown gerado */
  reportMarkdown: string;
  /** Hash SHA-256 do relatório Markdown */
  reportHash: string;
}

/**
 * Dependências injetáveis do NetworkForensicCollector.
 * Segue o padrão de injeção de dependências do projeto.
 */
export interface NetworkForensicCollectorDeps {
  /** Cliente NTP para timestamps corrigidos */
  ntpClient: NTPClient;
  /** Logger forense da sessão ativa */
  forensicLogger: IForensicLogger;
  /** Worker de hash SHA-256 em thread separada */
  hashWorker: IHashWorker;
}


// ─── Parsers de conexões de rede ────────────────────────────────

/**
 * Parseia saída do comando `lsof -i -n -P -p <PID>` (macOS).
 *
 * Formato esperado:
 * ```
 * COMMAND   PID USER   FD   TYPE   DEVICE SIZE/OFF NODE NAME
 * WhatsApp 12345 user  34u  IPv4  0x...   0t0     TCP  192.168.1.1:54321->157.240.1.52:443 (ESTABLISHED)
 * ```
 *
 * @param stdout - Saída bruta do lsof
 * @param timestamp - Timestamp NTP para associar às conexões
 * @returns Lista de conexões parseadas
 * @see Requisito 4.2
 */
export function parseLsofOutput(stdout: string, timestamp: string): NetworkConnection[] {
  const connections: NetworkConnection[] = [];
  const lines = stdout.split('\n');

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('COMMAND')) continue;

    // Padrão: ... TCP localIp:localPort->remoteIp:remotePort (STATE)
    // Também aceita UDP sem estado
    const tcpMatch = trimmed.match(
      /\b(TCP|UDP)\s+\S+:(\d+)->(\d+\.\d+\.\d+\.\d+):(\d+)\s*(?:\((\w+)\))?/,
    );

    if (tcpMatch) {
      const protocol = tcpMatch[1] as 'TCP' | 'UDP';
      const localPort = parseInt(tcpMatch[2], 10);
      const remoteIp = tcpMatch[3];
      const remotePort = parseInt(tcpMatch[4], 10);
      const state = tcpMatch[5] ?? 'UNKNOWN';

      // Ignorar conexões locais (loopback)
      if (remoteIp === '127.0.0.1' || remoteIp === '0.0.0.0') continue;

      connections.push({
        remoteIp,
        remotePort,
        localPort,
        protocol,
        state,
        timestamp,
      });
    }
  }

  return connections;
}

/**
 * Parseia saída do comando `netstat -ano` filtrado por PID (Windows).
 *
 * Formato esperado:
 * ```
 *   TCP    192.168.1.1:54321    157.240.1.52:443     ESTABLISHED     12345
 *   UDP    192.168.1.1:54322    *:*                                   12345
 * ```
 *
 * @param stdout - Saída bruta do netstat filtrada por PID
 * @param pid - PID do processo para filtrar
 * @param timestamp - Timestamp NTP para associar às conexões
 * @returns Lista de conexões parseadas
 * @see Requisito 4.2
 */
export function parseNetstatOutput(stdout: string, pid: number, timestamp: string): NetworkConnection[] {
  const connections: NetworkConnection[] = [];
  const lines = stdout.split('\n');
  const pidStr = String(pid);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Filtrar apenas linhas do PID alvo
    if (!trimmed.endsWith(pidStr) && !trimmed.includes(`  ${pidStr}`)) continue;

    // Padrão TCP: TCP    local:port    remote:port    STATE    PID
    const tcpMatch = trimmed.match(
      /^\s*(TCP)\s+\S+:(\d+)\s+(\d+\.\d+\.\d+\.\d+):(\d+)\s+(\w+)\s+(\d+)/,
    );

    if (tcpMatch && tcpMatch[6] === pidStr) {
      const remoteIp = tcpMatch[3];
      const remotePort = parseInt(tcpMatch[4], 10);
      const localPort = parseInt(tcpMatch[2], 10);
      const state = tcpMatch[5];

      // Ignorar conexões locais
      if (remoteIp === '127.0.0.1' || remoteIp === '0.0.0.0') continue;

      connections.push({
        remoteIp,
        remotePort,
        localPort,
        protocol: 'TCP',
        state,
        timestamp,
      });
      continue;
    }

    // Padrão UDP: UDP    local:port    remote:port    PID
    const udpMatch = trimmed.match(
      /^\s*(UDP)\s+\S+:(\d+)\s+(\d+\.\d+\.\d+\.\d+):(\d+)\s+(\d+)/,
    );

    if (udpMatch && udpMatch[5] === pidStr) {
      const remoteIp = udpMatch[3];
      const remotePort = parseInt(udpMatch[4], 10);
      const localPort = parseInt(udpMatch[2], 10);

      if (remoteIp === '127.0.0.1' || remoteIp === '0.0.0.0' || remoteIp === '*') continue;

      connections.push({
        remoteIp,
        remotePort,
        localPort,
        protocol: 'UDP',
        state: 'STATELESS',
        timestamp,
      });
    }
  }

  return connections;
}

// ─── Funções auxiliares de enriquecimento ────────────────────────

/**
 * Coleta certificado TLS de um servidor via tls.connect().
 * Usa rejectUnauthorized: false para capturar certificados mesmo se inválidos.
 *
 * @param host - Endereço IP do servidor
 * @param port - Porta do servidor
 * @returns Dados do certificado e cadeia, ou null em caso de falha
 * @see Requisito 4.3
 */
function collectTlsCertificate(
  host: string,
  port: number,
): Promise<{ certificate: TLSCertificateData; chain: ChainCertificate[] } | null> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host,
        port,
        rejectUnauthorized: false,
        timeout: TLS_CONNECT_TIMEOUT_MS,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate(true);
          if (!cert || !cert.raw) {
            socket.destroy();
            resolve(null);
            return;
          }

          const certificate = extractNodeCertificateData(cert);

          // Extrair cadeia de certificados
          const chain: ChainCertificate[] = [];
          let current = cert.issuerCertificate;
          const visited = new Set<string>();
          let depth = 0;

          while (current && current.raw && depth < 10) {
            const fp = current.fingerprint256 ?? '';
            if (visited.has(fp)) break;
            visited.add(fp);

            const str = (v: string | string[] | undefined): string =>
              Array.isArray(v) ? v[0] ?? '' : v ?? '';

            chain.push({
              issuer: {
                commonName: str(current.issuer?.CN),
                organization: str(current.issuer?.O),
              },
              fingerprintSha256: fp,
              validFrom: current.valid_from ? new Date(current.valid_from).toISOString() : '',
              validTo: current.valid_to ? new Date(current.valid_to).toISOString() : '',
            });

            current = current.issuerCertificate;
            depth++;
          }

          socket.destroy();
          resolve({ certificate, chain });
        } catch {
          socket.destroy();
          resolve(null);
        }
      },
    );

    socket.on('error', () => {
      socket.destroy();
      resolve(null);
    });

    socket.on('timeout', () => {
      socket.destroy();
      resolve(null);
    });
  });
}

/**
 * Executa DNS reverso de um endereço IP com timeout.
 *
 * @param ip - Endereço IP para resolução reversa
 * @returns Lista de hostnames, ou array vazio em caso de falha
 * @see Requisito 4.4
 */
function reverseDns(ip: string): Promise<string[]> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve([]), DNS_REVERSE_TIMEOUT_MS);

    dns.reverse(ip, (err, hostnames) => {
      clearTimeout(timer);
      if (err) {
        resolve([]);
        return;
      }
      resolve(hostnames ?? []);
    });
  });
}

/**
 * Consulta ASN de um IP via ipinfo.io.
 * Parseia o campo `org` para extrair ASN e nome da organização.
 * Verifica se o ASN pertence à infraestrutura Meta.
 *
 * @param ip - Endereço IP para consulta
 * @returns Informações de ASN, ou null em caso de falha
 * @see Requisito 4.6
 */
async function lookupAsn(ip: string): Promise<ASNInfo | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ASN_LOOKUP_TIMEOUT_MS);

  try {
    const response = await fetch(`https://ipinfo.io/${ip}/json`, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Lexato-Desktop/1.0', Accept: 'application/json' },
    });
    clearTimeout(timeout);

    if (!response.ok) return null;

    const data = (await response.json()) as {
      ip?: string;
      org?: string;
      country?: string;
    };

    if (!data.org) return null;

    // Formato do campo org: "AS32934 Facebook, Inc."
    const orgMatch = data.org.match(/^(AS\d+)\s+(.+)$/);
    const asn = orgMatch?.[1] ?? '';
    const organization = orgMatch?.[2] ?? data.org;

    return {
      ip,
      asn,
      organization,
      country: data.country ?? '',
      isMetaInfrastructure: META_ASNS.has(asn),
    };
  } catch {
    clearTimeout(timeout);
    return null;
  }
}

/**
 * Consulta geolocalização de um IP via ip-api.com.
 *
 * @param ip - Endereço IP para consulta
 * @returns Dados de geolocalização, ou null em caso de falha
 * @see Requisito 4.7
 */
async function lookupGeoLocation(ip: string): Promise<GeoLocationResult | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEO_LOOKUP_TIMEOUT_MS);

  try {
    const response = await fetch(
      `http://ip-api.com/json/${ip}?fields=status,country,countryCode,regionName,city,lat,lon,isp`,
      { signal: controller.signal, headers: { 'User-Agent': 'Lexato-Desktop/1.0' } },
    );
    clearTimeout(timeout);

    if (!response.ok) return null;

    const data = (await response.json()) as {
      status: string;
      country?: string;
      countryCode?: string;
      regionName?: string;
      city?: string;
      lat?: number;
      lon?: number;
      isp?: string;
    };

    if (data.status !== 'success') return null;

    return {
      ip,
      country: data.country ?? '',
      countryCode: data.countryCode ?? '',
      region: data.regionName ?? '',
      city: data.city ?? '',
      latitude: data.lat ?? 0,
      longitude: data.lon ?? 0,
      isp: data.isp ?? '',
    };
  } catch {
    clearTimeout(timeout);
    return null;
  }
}


// ─── NetworkForensicCollector ───────────────────────────────────

/**
 * Coletor forense de metadados de rede do processo capturado.
 *
 * Coleta periodicamente (10s) conexões ativas do processo via lsof/netstat,
 * e para cada IP:porta novo executa enriquecimento completo:
 * TLS, DNS reverso, ASN, RDAP/WHOIS e geolocalização.
 *
 * Ciclo de vida:
 * 1. Instanciar com dependências
 * 2. start(pid) — inicia coleta periódica
 * 3. getCurrentConnectionCount() — contagem para UI
 * 4. stop() — consolida dados, gera relatório Markdown, calcula hash
 * 5. cleanup() — para timer, limpa estado
 *
 * @see Requisitos 4.1–4.9, 10.4
 */
export class NetworkForensicCollector {
  // ─── Estado interno ───────────────────────────────────────────

  /** Timer da coleta periódica (10s) */
  private collectTimer: ReturnType<typeof setInterval> | null = null;

  /** Set de IPs:porta já vistos (deduplicação de enriquecimento) */
  private seenEndpoints: Set<string> = new Set();

  /** PID do processo monitorado */
  private pid: number = 0;

  /** Todas as conexões detectadas durante a sessão */
  private connections: NetworkConnection[] = [];

  /** Certificados TLS coletados */
  private tlsCertificates: TLSCertificateEntry[] = [];

  /** Resoluções DNS reversas */
  private dnsResolutions: DnsResolutionLog[] = [];

  /** Resultados de ASN lookup */
  private asnResults: ASNInfo[] = [];

  /** Resultados de geolocalização */
  private geoResults: GeoLocationResult[] = [];

  /** Contagem de conexões no último ciclo (para UI) */
  private currentConnectionCount: number = 0;

  /** Timestamp de início da coleta */
  private startedAt: string = '';

  // ─── Dependências ─────────────────────────────────────────────

  private readonly ntpClient: NTPClient;
  private readonly forensicLogger: IForensicLogger;
  private readonly hashWorker: IHashWorker;

  /**
   * Cria uma instância do NetworkForensicCollector.
   *
   * @param deps - Dependências injetáveis (NTPClient, ForensicLogger, HashWorker)
   */
  constructor(deps: NetworkForensicCollectorDeps) {
    this.ntpClient = deps.ntpClient;
    this.forensicLogger = deps.forensicLogger;
    this.hashWorker = deps.hashWorker;
  }

  // ─── Controle de coleta ───────────────────────────────────────

  /**
   * Inicia coleta periódica de conexões de rede (a cada 10s).
   *
   * A cada ciclo:
   * 1. Executa lsof (macOS) ou netstat (Windows) para o PID
   * 2. Para cada IP:porta novo, executa enriquecimento em paralelo
   * 3. Registra eventos no ForensicLogger
   *
   * Timeout de 30s por ciclo. Falhas logadas mas não bloqueiam a captura.
   *
   * @param pid - PID do processo a monitorar
   * @see Requisitos 4.1, 4.2, 4.8
   */
  start(pid: number): void {
    if (this.collectTimer) {
      logger.warn('Coleta de rede já está ativa, ignorando chamada duplicada');
      return;
    }

    this.pid = pid;
    this.startedAt = this.ntpClient.getAdjustedTimestamp();

    logger.info(`Coleta forense de rede iniciada: PID=${pid}, intervalo=10s`);

    this.forensicLogger.logEvent('capture_event', {
      event: 'session_start',
      timestampUTC: this.startedAt,
      details: `Coleta forense de rede iniciada para PID ${pid}`,
    });

    // Executa primeira coleta imediatamente
    void this.executeCollectionCycle();

    // Agenda coletas periódicas
    this.collectTimer = setInterval(() => {
      void this.executeCollectionCycle();
    }, COLLECT_INTERVAL_MS);
  }

  /**
   * Executa um ciclo completo de coleta com timeout de 30s.
   * Falhas são logadas mas não propagadas (não bloqueiam a captura).
   */
  private async executeCollectionCycle(): Promise<void> {
    const cyclePromise = this.collectConnections();
    const timeoutPromise = new Promise<void>((resolve) => {
      setTimeout(() => {
        logger.warn('Timeout de 30s atingido no ciclo de coleta de rede');
        resolve();
      }, CYCLE_TIMEOUT_MS);
    });

    try {
      await Promise.race([cyclePromise, timeoutPromise]);
    } catch (err) {
      // Falha não bloqueia a captura (Requisito 10.4)
      logger.error('Erro no ciclo de coleta de rede', err as Error);
    }
  }

  /**
   * Coleta conexões ativas e executa enriquecimento para novos endpoints.
   */
  private async collectConnections(): Promise<void> {
    const timestamp = this.ntpClient.getAdjustedTimestamp();
    let newConnections: NetworkConnection[] = [];

    try {
      if (process.platform === 'darwin') {
        const { stdout } = await execFileAsync('lsof', ['-i', '-n', '-P', '-p', String(this.pid)], {
          timeout: COMMAND_TIMEOUT_MS,
        });
        newConnections = parseLsofOutput(stdout, timestamp);
      } else if (process.platform === 'win32') {
        const { stdout } = await execFileAsync('netstat', ['-ano'], {
          timeout: COMMAND_TIMEOUT_MS,
          windowsHide: true,
        });
        newConnections = parseNetstatOutput(stdout, this.pid, timestamp);
      }
    } catch (err) {
      logger.error('Erro ao executar lsof/netstat', err as Error);
      return;
    }

    // Atualizar contagem para UI
    this.currentConnectionCount = newConnections.length;

    // Registrar todas as conexões
    this.connections.push(...newConnections);

    // Identificar endpoints novos para enriquecimento
    const newEndpoints: Array<{ ip: string; port: number }> = [];

    for (const conn of newConnections) {
      const key = `${conn.remoteIp}:${conn.remotePort}`;
      if (!this.seenEndpoints.has(key)) {
        this.seenEndpoints.add(key);
        newEndpoints.push({ ip: conn.remoteIp, port: conn.remotePort });
      }
    }

    if (newEndpoints.length === 0) return;

    logger.info(`${newEndpoints.length} novos endpoints detectados, iniciando enriquecimento`);

    // Enriquecer novos endpoints em paralelo (com tolerância a falhas)
    await Promise.allSettled(
      newEndpoints.map((ep) => this.enrichEndpoint(ep.ip, ep.port, timestamp)),
    );
  }

  /**
   * Executa enriquecimento completo de um endpoint (IP:porta).
   *
   * Para cada endpoint novo:
   * 1. Coleta certificado TLS via tls.connect()
   * 2. DNS reverso via dns.reverse()
   * 3. ASN lookup via ipinfo.io
   * 4. RDAP/WHOIS via ForensicEnrichmentCollector
   * 5. Geolocalização via ip-api.com
   *
   * Cada etapa é independente — falha em uma não bloqueia as demais.
   *
   * @param ip - Endereço IP do servidor
   * @param port - Porta do servidor
   * @param timestamp - Timestamp NTP da detecção
   * @see Requisitos 4.3–4.7
   */
  private async enrichEndpoint(ip: string, port: number, timestamp: string): Promise<void> {
    const span = logger.startOperation('enrichEndpoint', { ip, port });

    // Executar todas as coletas em paralelo
    const [tlsResult, dnsResult, asnResult, geoResult] = await Promise.allSettled([
      collectTlsCertificate(ip, port),
      reverseDns(ip),
      lookupAsn(ip),
      lookupGeoLocation(ip),
    ]);

    // Processar certificado TLS
    if (tlsResult.status === 'fulfilled' && tlsResult.value) {
      const entry: TLSCertificateEntry = {
        hostname: ip,
        url: `${ip}:${port}`,
        collectedAt: timestamp,
        certificate: tlsResult.value.certificate,
        chain: tlsResult.value.chain,
      };
      this.tlsCertificates.push(entry);

      this.forensicLogger.logEvent('capture_event', {
        event: 'tls_certificate_collected',
        timestampUTC: timestamp,
        hostname: ip,
        fingerprintSha256: tlsResult.value.certificate.fingerprintSha256,
        chainLength: tlsResult.value.chain.length,
        details: `Certificado TLS coletado de ${ip}:${port}`,
      });
    }

    // Processar DNS reverso
    if (dnsResult.status === 'fulfilled' && dnsResult.value.length > 0) {
      const dnsLog: DnsResolutionLog = {
        timestampUTC: timestamp,
        hostname: ip,
        addresses: dnsResult.value,
        ttl: null,
        resolverUsed: 'system',
        resolvedAt: timestamp,
        status: 'resolved',
      };
      this.dnsResolutions.push(dnsLog);

      this.forensicLogger.logEvent('dns_resolution', {
        timestampUTC: timestamp,
        hostname: ip,
        addresses: dnsResult.value,
        ttl: null,
        resolverUsed: 'system',
        resolvedAt: timestamp,
        status: 'resolved',
      });
    }

    // Processar ASN
    if (asnResult.status === 'fulfilled' && asnResult.value) {
      this.asnResults.push(asnResult.value);

      this.forensicLogger.logEvent('capture_event', {
        event: 'domain_info',
        timestampUTC: timestamp,
        details: `ASN ${asnResult.value.asn} (${asnResult.value.organization}) para ${ip}` +
          (asnResult.value.isMetaInfrastructure ? ' — Infraestrutura Meta confirmada' : ''),
      });
    }

    // Processar geolocalização
    if (geoResult.status === 'fulfilled' && geoResult.value) {
      this.geoResults.push(geoResult.value);
    }

    logger.endOperation(span, 'success', {
      hasTls: tlsResult.status === 'fulfilled' && !!tlsResult.value,
      hasDns: dnsResult.status === 'fulfilled' && dnsResult.value.length > 0,
      hasAsn: asnResult.status === 'fulfilled' && !!asnResult.value,
      hasGeo: geoResult.status === 'fulfilled' && !!geoResult.value,
    });
  }

  // ─── Acessores ────────────────────────────────────────────────

  /**
   * Retorna a contagem de conexões ativas no último ciclo de coleta.
   * Usado pela CaptureControlWindow para exibir na UI.
   *
   * @returns Número de conexões ativas
   * @see Requisito 3A.4
   */
  getCurrentConnectionCount(): number {
    return this.currentConnectionCount;
  }

  // ─── Finalização ──────────────────────────────────────────────

  /**
   * Para a coleta, consolida dados e gera relatório Markdown com hash SHA-256.
   *
   * @returns Resultado consolidado com relatório e hash
   * @see Requisito 4.9
   */
  async stop(): Promise<NetworkForensicResult> {
    const span = logger.startOperation('stop');

    // Parar timer de coleta
    if (this.collectTimer) {
      clearInterval(this.collectTimer);
      this.collectTimer = null;
    }

    const endedAt = this.ntpClient.getAdjustedTimestamp();
    const metaServersConfirmed = this.asnResults.filter((a) => a.isMetaInfrastructure).length;

    // Gerar relatório Markdown
    const reportMarkdown = this.generateMarkdownReport(endedAt, metaServersConfirmed);

    // Calcular hash SHA-256 do relatório
    const reportHash = await this.hashWorker.hashString(reportMarkdown);

    this.forensicLogger.logEvent('capture_event', {
      event: 'recording_stopped',
      timestampUTC: endedAt,
      details: `Coleta forense de rede finalizada. ` +
        `Conexões: ${this.connections.length}, ` +
        `Servidores únicos: ${this.seenEndpoints.size}, ` +
        `Certificados TLS: ${this.tlsCertificates.length}, ` +
        `Servidores Meta: ${metaServersConfirmed}, ` +
        `Hash do relatório: ${reportHash}`,
    });

    const result: NetworkForensicResult = {
      connections: [...this.connections],
      uniqueServers: this.seenEndpoints.size,
      tlsCertificates: [...this.tlsCertificates],
      dnsResolutions: [...this.dnsResolutions],
      asnResults: [...this.asnResults],
      geoResults: [...this.geoResults],
      metaServersConfirmed,
      reportMarkdown,
      reportHash,
    };

    logger.endOperation(span, 'success', {
      connections: this.connections.length,
      uniqueServers: this.seenEndpoints.size,
      tlsCertificates: this.tlsCertificates.length,
      metaServersConfirmed,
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
    logger.info('Cleanup completo do NetworkForensicCollector');

    if (this.collectTimer) {
      clearInterval(this.collectTimer);
      this.collectTimer = null;
    }

    this.seenEndpoints.clear();
    this.connections = [];
    this.tlsCertificates = [];
    this.dnsResolutions = [];
    this.asnResults = [];
    this.geoResults = [];
    this.currentConnectionCount = 0;
    this.pid = 0;
    this.startedAt = '';
  }

  // ─── Geração de relatório Markdown ────────────────────────────

  /**
   * Gera relatório Markdown consolidado com todos os dados de rede coletados.
   * Formato similar ao tls-certificates.md existente.
   *
   * @param endedAt - Timestamp de finalização
   * @param metaServersConfirmed - Contagem de servidores Meta confirmados
   * @returns Conteúdo Markdown do relatório
   */
  private generateMarkdownReport(endedAt: string, metaServersConfirmed: number): string {
    const lines: string[] = [];

    lines.push('# Relatório Forense de Rede');
    lines.push('');
    lines.push('## Metadados da Coleta');
    lines.push('');
    lines.push(`| Campo | Valor |`);
    lines.push(`|-------|-------|`);
    lines.push(`| PID monitorado | ${this.pid} |`);
    lines.push(`| Início da coleta | ${this.startedAt} |`);
    lines.push(`| Fim da coleta | ${endedAt} |`);
    lines.push(`| Intervalo de coleta | ${COLLECT_INTERVAL_MS / 1000}s |`);
    lines.push(`| Total de conexões detectadas | ${this.connections.length} |`);
    lines.push(`| Servidores únicos (IP:porta) | ${this.seenEndpoints.size} |`);
    lines.push(`| Certificados TLS coletados | ${this.tlsCertificates.length} |`);
    lines.push(`| Resoluções DNS reversas | ${this.dnsResolutions.length} |`);
    lines.push(`| ASN lookups | ${this.asnResults.length} |`);
    lines.push(`| Servidores Meta confirmados | ${metaServersConfirmed} |`);
    lines.push('');

    // Seção de verificação Meta
    lines.push('## Verificação de Infraestrutura Meta');
    lines.push('');
    if (metaServersConfirmed > 0) {
      lines.push(`**${metaServersConfirmed} servidor(es) confirmado(s) como infraestrutura Meta.**`);
      lines.push('');
      const metaAsns = this.asnResults.filter((a) => a.isMetaInfrastructure);
      for (const asn of metaAsns) {
        lines.push(`- ${asn.ip}: ${asn.asn} (${asn.organization}) — ${asn.country}`);
      }
    } else {
      lines.push('Nenhum servidor Meta confirmado via ASN.');
    }
    lines.push('');

    // Seção de conexões
    lines.push('## Conexões Detectadas');
    lines.push('');
    if (this.connections.length > 0) {
      lines.push('| IP Remoto | Porta | Protocolo | Estado | Timestamp |');
      lines.push('|-----------|-------|-----------|--------|-----------|');
      // Deduplicar para exibição (mostrar apenas conexões únicas)
      const seen = new Set<string>();
      for (const conn of this.connections) {
        const key = `${conn.remoteIp}:${conn.remotePort}:${conn.protocol}:${conn.state}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(`| ${conn.remoteIp} | ${conn.remotePort} | ${conn.protocol} | ${conn.state} | ${conn.timestamp} |`);
      }
    } else {
      lines.push('Nenhuma conexão detectada.');
    }
    lines.push('');

    // Seção de certificados TLS
    lines.push('## Certificados TLS');
    lines.push('');
    if (this.tlsCertificates.length > 0) {
      for (const entry of this.tlsCertificates) {
        lines.push(`### ${entry.hostname}:${entry.url.split(':').pop()}`);
        lines.push('');
        lines.push(`| Campo | Valor |`);
        lines.push(`|-------|-------|`);
        lines.push(`| Subject CN | ${entry.certificate.subject.commonName} |`);
        lines.push(`| Organização | ${entry.certificate.subject.organization} |`);
        lines.push(`| Issuer CN | ${entry.certificate.issuer.commonName} |`);
        lines.push(`| Issuer Org | ${entry.certificate.issuer.organization} |`);
        lines.push(`| Serial | ${entry.certificate.serialNumber} |`);
        lines.push(`| Válido de | ${entry.certificate.validFrom} |`);
        lines.push(`| Válido até | ${entry.certificate.validTo} |`);
        lines.push(`| Fingerprint SHA-256 | ${entry.certificate.fingerprintSha256} |`);
        lines.push(`| Algoritmo | ${entry.certificate.signatureAlgorithm} |`);
        lines.push(`| Chave pública | ${entry.certificate.publicKeyInfo.type} ${entry.certificate.publicKeyInfo.bits} bits |`);
        lines.push(`| Coletado em | ${entry.collectedAt} |`);
        if (entry.chain.length > 0) {
          lines.push(`| Cadeia | ${entry.chain.map((c) => c.issuer.commonName).join(' -> ')} |`);
        }
        lines.push('');
      }
    } else {
      lines.push('Nenhum certificado TLS coletado.');
    }
    lines.push('');

    // Seção de ASN
    lines.push('## ASN Lookup');
    lines.push('');
    if (this.asnResults.length > 0) {
      lines.push('| IP | ASN | Organização | País | Meta |');
      lines.push('|----|-----|-------------|------|------|');
      for (const asn of this.asnResults) {
        const metaFlag = asn.isMetaInfrastructure ? 'Sim' : 'Não';
        lines.push(`| ${asn.ip} | ${asn.asn} | ${asn.organization} | ${asn.country} | ${metaFlag} |`);
      }
    } else {
      lines.push('Nenhum ASN consultado.');
    }
    lines.push('');

    // Seção de DNS reverso
    lines.push('## DNS Reverso');
    lines.push('');
    if (this.dnsResolutions.length > 0) {
      lines.push('| IP | Hostnames | Timestamp |');
      lines.push('|----|-----------|-----------|');
      for (const dns of this.dnsResolutions) {
        lines.push(`| ${dns.hostname} | ${dns.addresses.join(', ')} | ${dns.timestampUTC} |`);
      }
    } else {
      lines.push('Nenhuma resolução DNS reversa executada.');
    }
    lines.push('');

    // Seção de geolocalização
    lines.push('## Geolocalização');
    lines.push('');
    if (this.geoResults.length > 0) {
      lines.push('| IP | País | Região | Cidade | ISP |');
      lines.push('|----|------|--------|--------|-----|');
      for (const geo of this.geoResults) {
        lines.push(`| ${geo.ip} | ${geo.country} (${geo.countryCode}) | ${geo.region} | ${geo.city} | ${geo.isp} |`);
      }
    } else {
      lines.push('Nenhuma geolocalização consultada.');
    }
    lines.push('');

    // Rodapé
    lines.push('---');
    lines.push('');
    lines.push(`Relatório gerado automaticamente pelo Lexato Desktop.`);
    lines.push(`ASNs Meta verificados: ${Array.from(META_ASNS).join(', ')}`);
    lines.push('');

    return lines.join('\n');
  }
}