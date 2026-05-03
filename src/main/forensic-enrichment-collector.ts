/**
 * ForensicEnrichmentCollector — Orquestra coleta paralela de dados de enriquecimento
 * para o forensic log (session_start).
 *
 * Coleta em paralelo via `Promise.allSettled` com timeout global de 8 segundos:
 * - IP público (via IPResolver existente)
 * - Geolocalização (via ip-api.com usando IP público)
 * - IP local (via os.networkInterfaces)
 * - Dados de dispositivo (via os.* APIs)
 * - Locale (via app.getLocale e Intl.DateTimeFormat)
 * - Dados NTP (via NTPClient singleton)
 * - Dados de autor (via AuthManager singleton)
 * - Integridade (appBinaryHash, pisaResult, isPackaged)
 *
 * Campos indisponíveis retornam "unavailable" sem bloquear a sessão.
 *
 * @module forensic-enrichment-collector
 * @see Requisitos 1.1–1.4, 2.1–2.4, 3.1–3.4
 */

import * as os from 'os';
import * as net from 'net';
import * as dns from 'dns';
import { app, screen } from 'electron';
import { NTPClient } from './ntp-client';
import { AuthManager } from './auth-manager';
import { resolveIP } from './ip-resolver';
import { createObservabilityLogger } from './observability-logger';
import type { DnsResolutionLogV2, DomainInfoLog, EnrichedSessionContext, PISAResult } from '../shared/types';

const logger = createObservabilityLogger('ENRICHMENT_COLLECTOR');

/** Timeout global para coleta de enriquecimento (ms) */
const GLOBAL_TIMEOUT_MS = 8_000;

/** Timeout para requisição de geolocalização (ms) */
const GEO_TIMEOUT_MS = 5_000;

/** Timeout para consulta RDAP/WHOIS conforme Requisito 4.3 (ms) */
const DOMAIN_TIMEOUT_MS = 5_000;

/** Porta padrão do protocolo WHOIS (RFC 3912) */
const WHOIS_PORT = 43;

/** Servidor WHOIS padrão para consultas genéricas */
const WHOIS_SERVER = 'whois.iana.org';

/** Timeout para carregamento do bootstrap RDAP da IANA (ms) */
const RDAP_BOOTSTRAP_TIMEOUT_MS = 5_000;

/** URL do bootstrap RDAP da IANA — mapeia TLDs para servidores RDAP */
const RDAP_BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';

/**
 * Cache em memória: TLD -> URL do servidor RDAP.
 * Carregado uma vez via `loadRdapBootstrap()` e mantido durante a sessão do app.
 * null indica que o bootstrap ainda não foi carregado.
 *
 * @see Requisito 2.4 — cache em memória durante a sessão
 */
let rdapBootstrapCache: Map<string, string> | null = null;

/**
 * Carrega e cacheia o bootstrap RDAP da IANA.
 *
 * O bootstrap (`https://data.iana.org/rdap/dns.json`) mapeia TLDs para
 * servidores RDAP. O formato é:
 * ```json
 * { "services": [[ ["tld1", "tld2"], ["https://rdap-server-url/"] ]] }
 * ```
 *
 * O cache é mantido em memória durante a sessão do aplicativo (Requisito 2.4).
 * Em caso de falha (timeout, JSON inválido, erro de rede), retorna Map vazio
 * e o fallback para rdap.org será utilizado.
 *
 * @returns Map de TLD para URL do servidor RDAP
 * @see Requisitos 2.1, 2.3, 2.4
 */
export async function loadRdapBootstrap(): Promise<Map<string, string>> {
  // Retorna cache se já carregado
  if (rdapBootstrapCache !== null) {
    return rdapBootstrapCache;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RDAP_BOOTSTRAP_TIMEOUT_MS);

  try {
    const response = await fetch(RDAP_BOOTSTRAP_URL, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Lexato-Desktop/1.0', Accept: 'application/json' },
    });
    clearTimeout(timeout);

    if (!response.ok) {
      logger.warn('Bootstrap RDAP retornou status HTTP não-OK', JSON.stringify({
        status: response.status,
        statusText: response.statusText,
      }));
      rdapBootstrapCache = new Map();
      return rdapBootstrapCache;
    }

    const data = (await response.json()) as { services?: unknown[][] };

    if (!data.services || !Array.isArray(data.services)) {
      logger.warn('Bootstrap RDAP com formato inválido — campo services ausente ou não é array');
      rdapBootstrapCache = new Map();
      return rdapBootstrapCache;
    }

    const cache = new Map<string, string>();

    for (const service of data.services) {
      if (!Array.isArray(service) || service.length < 2) continue;

      const tlds = service[0];
      const urls = service[1];

      if (!Array.isArray(tlds) || !Array.isArray(urls) || urls.length === 0) continue;

      // Usa a primeira URL do array de servidores RDAP
      const serverUrl = urls[0];
      if (typeof serverUrl !== 'string') continue;

      // Normaliza a URL — garante que termina com "/"
      const normalizedUrl = serverUrl.endsWith('/') ? serverUrl : `${serverUrl}/`;

      for (const tld of tlds) {
        if (typeof tld === 'string' && tld.length > 0) {
          cache.set(tld.toLowerCase(), normalizedUrl);
        }
      }
    }

    rdapBootstrapCache = cache;

    logger.info('Bootstrap RDAP carregado com sucesso', JSON.stringify({
      totalTlds: cache.size,
    }));

    return rdapBootstrapCache;
  } catch (error) {
    clearTimeout(timeout);
    const errorMessage = error instanceof Error ? error.message : 'Erro desconhecido';
    logger.warn('Falha ao carregar bootstrap RDAP da IANA', JSON.stringify({
      error: errorMessage,
    }));
    rdapBootstrapCache = new Map();
    return rdapBootstrapCache;
  }
}

/**
 * Descobre o servidor RDAP para um TLD específico a partir do cache do bootstrap.
 *
 * Extrai o TLD do hostname e busca no cache carregado via `loadRdapBootstrap()`.
 * Se o cache não foi carregado (null), retorna null.
 *
 * @param tld - TLD a consultar (ex: "com", "br", "uk")
 * @returns URL do servidor RDAP ou null se TLD não registrado no bootstrap
 * @see Requisitos 2.1, 2.2
 */
export function getRdapServerForTld(tld: string): string | null {
  if (rdapBootstrapCache === null || rdapBootstrapCache.size === 0) {
    return null;
  }

  const normalizedTld = tld.toLowerCase().trim();
  return rdapBootstrapCache.get(normalizedTld) ?? null;
}

/**
 * Reseta o cache do bootstrap RDAP (apenas para testes).
 * @internal
 */
export function _resetRdapBootstrapCache(): void {
  rdapBootstrapCache = null;
}

// ─── Extração de Domínio Raiz ──────────────────────────────────

/**
 * Lista de ccTLDs compostos (country-code TLDs com dois níveis).
 * Hardcoded para evitar dependência externa — cobre os ccTLDs mais comuns
 * em uso forense e jurídico.
 *
 * @see Design — Componente 1: extractRootDomain
 */
const COMPOUND_TLDS = new Set([
  'com.br', 'org.br', 'net.br', 'gov.br', 'edu.br', 'mil.br', 'art.br',
  'co.uk', 'org.uk', 'me.uk', 'ac.uk', 'gov.uk',
  'com.au', 'org.au', 'net.au', 'edu.au', 'gov.au',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'go.jp',
  'co.kr', 'or.kr', 'go.kr',
  'com.ar', 'org.ar', 'gov.ar',
  'com.mx', 'org.mx', 'gob.mx',
  'co.za', 'org.za', 'gov.za',
  'com.pt', 'org.pt', 'gov.pt',
  'co.in', 'org.in', 'gov.in',
  'com.cn', 'org.cn', 'gov.cn',
  'co.nz', 'org.nz', 'govt.nz',
  'com.tw', 'org.tw', 'gov.tw',
  'co.il', 'org.il', 'gov.il',
  'com.tr', 'org.tr', 'gov.tr',
  'com.sg', 'org.sg', 'gov.sg',
  'com.hk', 'org.hk', 'gov.hk',
]);

/** Regex para detecção de endereço IPv4 */
const IPV4_REGEX = /^(\d{1,3}\.){3}\d{1,3}$/;

/** Regex para detecção de endereço IPv6 (inclui formato com colchetes) */
const IPV6_REGEX = /^(\[?[0-9a-fA-F:]+\]?)$/;

/**
 * Resultado da extração de domínio raiz.
 * Contém o domínio raiz extraído, hostname original e flags de classificação.
 *
 * @see Design — Componente 1: extractRootDomain
 * @see Requisitos 1.1, 1.2, 1.3, 1.4, 1.5, 12.1, 12.2, 12.3, 12.5
 */
export interface RootDomainResult {
  /** Domínio raiz extraído (ex: "google.com" a partir de "www.google.com") */
  rootDomain: string;
  /** Hostname original antes da extração */
  originalHostname: string;
  /** true se o hostname é um endereço IP (IPv4 ou IPv6) */
  isIp: boolean;
  /** true se o hostname é localhost, .local ou .internal */
  isLocalhost: boolean;
  /** true se subdomínio foi removido ou IDN convertido para Punycode */
  wasConverted: boolean;
}

/**
 * Extrai o domínio raiz (domínio registrável) de um hostname.
 *
 * Algoritmo:
 * 1. Remove porta se presente (ex: `example.com:8080` -> `example.com`)
 * 2. Converte para minúsculas e aplica trim
 * 3. Se for IP (IPv4 ou IPv6), retorna diretamente com `isIp: true`
 * 4. Se for `localhost`, `.local` ou `.internal`, retorna com `isLocalhost: true`
 * 5. Se for IDN (caracteres não-ASCII), converte para Punycode via URL constructor
 * 6. Consulta lista de ccTLDs compostos para determinar o nível do TLD
 * 7. Extrai domínio raiz preservando o TLD completo
 *
 * @param hostname - Hostname a processar (ex: "www.exemplo.com.br", "192.168.1.1")
 * @returns Resultado com domínio raiz extraído e metadados de classificação
 * @see Requisitos 1.1, 1.2, 1.3, 1.4, 1.5, 12.1, 12.2, 12.3, 12.5
 */
export function extractRootDomain(hostname: string): RootDomainResult {
  const originalHostname = hostname;

  // Trim e normalização básica
  let cleaned = hostname.trim().toLowerCase();

  // Remover porta se presente (ex: example.com:8080 -> example.com)
  // Para IPv6 com colchetes: [::1]:8080 -> [::1]
  const bracketEnd = cleaned.indexOf(']');
  if (bracketEnd !== -1) {
    // IPv6 com colchetes — remover porta após ']'
    const afterBracket = cleaned.substring(bracketEnd + 1);
    if (afterBracket.startsWith(':')) {
      cleaned = cleaned.substring(0, bracketEnd + 1);
    }
  } else if (cleaned.includes(':') && !cleaned.includes('::') && cleaned.split(':').length === 2) {
    // hostname:porta (não IPv6 — IPv6 tem múltiplos ':' ou '::')
    cleaned = cleaned.split(':')[0];
  }

  // Remover colchetes de IPv6 (ex: [::1] -> ::1)
  if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
    cleaned = cleaned.substring(1, cleaned.length - 1);
  }

  // Detecção de IP
  if (IPV4_REGEX.test(cleaned)) {
    return {
      rootDomain: cleaned,
      originalHostname,
      isIp: true,
      isLocalhost: false,
      wasConverted: cleaned !== originalHostname.trim().toLowerCase(),
    };
  }

  // IPv6 — verificar se contém apenas hex e ':'
  if (cleaned.includes(':') && IPV6_REGEX.test(cleaned)) {
    return {
      rootDomain: cleaned,
      originalHostname,
      isIp: true,
      isLocalhost: false,
      wasConverted: cleaned !== originalHostname.trim().toLowerCase(),
    };
  }

  // Detecção de localhost e domínios locais
  if (
    cleaned === 'localhost' ||
    cleaned.endsWith('.local') ||
    cleaned.endsWith('.internal') ||
    cleaned === 'local' ||
    cleaned === 'internal'
  ) {
    return {
      rootDomain: cleaned,
      originalHostname,
      isIp: false,
      isLocalhost: true,
      wasConverted: cleaned !== originalHostname.trim().toLowerCase(),
    };
  }

  // Conversão IDN para Punycode via URL constructor
  let punycoded = cleaned;
  let idnConverted = false;
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7F]/.test(cleaned)) {
    try {
      const url = new URL(`http://${cleaned}`);
      punycoded = url.hostname;
      idnConverted = punycoded !== cleaned;
    } catch {
      // Se falhar a conversão, usa o hostname original limpo
      punycoded = cleaned;
    }
  }

  // Separar partes do hostname
  const parts = punycoded.split('.');

  // Hostname com apenas uma parte (sem TLD) — retorna como está
  if (parts.length <= 1) {
    return {
      rootDomain: punycoded,
      originalHostname,
      isIp: false,
      isLocalhost: false,
      wasConverted: idnConverted || punycoded !== originalHostname.trim().toLowerCase(),
    };
  }

  // Verificar se as duas últimas partes formam um ccTLD composto
  if (parts.length >= 3) {
    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (COMPOUND_TLDS.has(lastTwo)) {
      // ccTLD composto: domínio raiz = parte antes do ccTLD + ccTLD
      // Ex: www.exemplo.com.br -> exemplo.com.br
      const rootDomain = `${parts[parts.length - 3]}.${lastTwo}`;
      return {
        rootDomain,
        originalHostname,
        isIp: false,
        isLocalhost: false,
        wasConverted: idnConverted || rootDomain !== punycoded,
      };
    }
  }

  // TLD simples: domínio raiz = penúltima parte + última parte
  // Ex: www.google.com -> google.com, a.b.c.example.net -> example.net
  if (parts.length >= 2) {
    const rootDomain = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    return {
      rootDomain,
      originalHostname,
      isIp: false,
      isLocalhost: false,
      wasConverted: idnConverted || rootDomain !== punycoded,
    };
  }

  return {
    rootDomain: punycoded,
    originalHostname,
    isIp: false,
    isLocalhost: false,
    wasConverted: idnConverted,
  };
}

/** Parâmetros de entrada para coleta de enriquecimento */
export interface EnrichmentCollectorParams {
  captureId: string;
  targetUrl: string;
  captureType: 'screenshot' | 'video';
  pisaResult: PISAResult;
}

/** Resultado da consulta de geolocalização incluindo ISP */
interface GeoLocationResult {
  geoLocation: EnrichedSessionContext['geoLocation'];
  isp: string;
}

/**
 * Coleta geolocalização aproximada e ISP via ip-api.com usando o IP público.
 * Retorna geoLocation null e isp "unavailable" se a requisição falhar.
 *
 * @param publicIp - IP público já resolvido
 * @returns Dados de geolocalização e ISP
 */
async function fetchGeoLocationAndIsp(publicIp: string): Promise<GeoLocationResult> {
  const fallback: GeoLocationResult = { geoLocation: null, isp: 'unavailable' };

  if (!publicIp || publicIp === 'unavailable' || publicIp === 'Indisponível') {
    return fallback;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEO_TIMEOUT_MS);

  try {
    const response = await fetch(
      `http://ip-api.com/json/${publicIp}?fields=status,country,countryCode,regionName,city,lat,lon,isp`,
      { signal: controller.signal, headers: { 'User-Agent': 'Lexato-Desktop/1.0' } },
    );
    clearTimeout(timeout);

    if (!response.ok) return fallback;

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
    if (data.status !== 'success') return fallback;

    return {
      geoLocation: {
        country: data.country ?? 'unavailable',
        countryCode: data.countryCode ?? 'unavailable',
        region: data.regionName ?? 'unavailable',
        city: data.city ?? 'unavailable',
        latitude: data.lat ?? 0,
        longitude: data.lon ?? 0,
        source: 'ip-geolocation' as const,
      },
      isp: data.isp ?? 'unavailable',
    };
  } catch {
    clearTimeout(timeout);
    return fallback;
  }
}

/**
 * Obtém o IP local da primeira interface de rede ativa (não-loopback, IPv4).
 *
 * @returns Endereço IP local ou "unavailable"
 */
function getLocalIp(): string {
  try {
    const interfaces = os.networkInterfaces();
    for (const [, addrs] of Object.entries(interfaces)) {
      if (!addrs) continue;
      for (const addr of addrs) {
        if (!addr.internal && addr.family === 'IPv4') {
          return addr.address;
        }
      }
    }
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * Detecta o tipo de conexão de rede ativa (Wi-Fi, Ethernet, celular).
 *
 * Heurística por plataforma baseada nos nomes das interfaces de rede:
 * - macOS: `en0` é tipicamente Wi-Fi, `en1+` são Ethernet/Thunderbolt
 * - Windows: nomes contêm "Wi-Fi"/"Wireless" ou "Ethernet"
 * - Linux: `wlan*`/`wlp*` são Wi-Fi, `eth*`/`enp*` são Ethernet
 *
 * Considera apenas interfaces com IPv4 ativo e não-loopback.
 *
 * @returns Tipo de conexão detectado ou 'unknown' se indeterminado
 */
function detectConnectionType(): 'wifi' | 'ethernet' | 'cellular' | 'unknown' {
  try {
    const interfaces = os.networkInterfaces();
    const platform = os.platform();

    for (const [name, addrs] of Object.entries(interfaces)) {
      if (!addrs) continue;
      const hasActiveIPv4 = addrs.some(a => !a.internal && a.family === 'IPv4');
      if (!hasActiveIPv4) continue;

      const lowerName = name.toLowerCase();

      if (platform === 'darwin') {
        // macOS: en0 é a interface Wi-Fi primária
        if (lowerName === 'en0') return 'wifi';
        if (lowerName.startsWith('en')) return 'ethernet';
      } else if (platform === 'win32') {
        // Windows: nomes descritivos das interfaces
        if (lowerName.includes('wi-fi') || lowerName.includes('wireless')) return 'wifi';
        if (lowerName.includes('ethernet')) return 'ethernet';
      } else {
        // Linux: convenção de nomes do kernel
        if (lowerName.startsWith('wlan') || lowerName.startsWith('wlp')) return 'wifi';
        if (lowerName.startsWith('eth') || lowerName.startsWith('enp')) return 'ethernet';
      }
    }

    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Lista interfaces de rede ativas (não-loopback) com nome e família.
 *
 * @returns Array de interfaces com nome e família IPv4/IPv6
 */
function getNetworkInterfacesList(): Array<{ name: string; family: 'IPv4' | 'IPv6' }> {
  try {
    const interfaces = os.networkInterfaces();
    const result: Array<{ name: string; family: 'IPv4' | 'IPv6' }> = [];

    for (const [name, addrs] of Object.entries(interfaces)) {
      if (!addrs) continue;
      for (const addr of addrs) {
        if (!addr.internal) {
          result.push({ name, family: addr.family as 'IPv4' | 'IPv6' });
        }
      }
    }
    return result;
  } catch {
    return [];
  }
}

/**
 * Coleta dados de dispositivo via APIs do Node.js `os.*`.
 *
 * @returns Objeto device com metadados do hardware
 */
function collectDeviceData(): EnrichedSessionContext['device'] {
  try {
    const cpus = os.cpus();
    let screenResolution = 'unavailable';

    try {
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width, height } = primaryDisplay.size;
      screenResolution = `${width}x${height}`;
    } catch {
      // screen pode não estar disponível em testes ou antes de app.whenReady()
    }

    return {
      hostname: os.hostname() || 'unavailable',
      platform: os.platform() || 'unavailable',
      arch: os.arch() || 'unavailable',
      osVersion: os.release() || 'unavailable',
      totalMemoryMB: Math.round(os.totalmem() / (1024 * 1024)),
      cpuModel: cpus[0]?.model || 'unavailable',
      cpuCores: cpus.length || 0,
      screenResolution,
    };
  } catch {
    return {
      hostname: 'unavailable',
      platform: 'unavailable',
      arch: 'unavailable',
      osVersion: 'unavailable',
      totalMemoryMB: 0,
      cpuModel: 'unavailable',
      cpuCores: 0,
      screenResolution: 'unavailable',
    };
  }
}

/**
 * Coleta dados de locale via `app.getLocale()` e `Intl.DateTimeFormat`.
 *
 * @returns Objeto locale com idioma, timezone e offset
 */
function collectLocaleData(): EnrichedSessionContext['locale'] {
  try {
    let language = 'unavailable';
    try {
      language = app.getLocale() || 'unavailable';
    } catch {
      // app pode não estar disponível em testes
    }

    const resolved = Intl.DateTimeFormat().resolvedOptions();

    return {
      language,
      timezone: resolved.timeZone || 'unavailable',
      timezoneOffset: new Date().getTimezoneOffset(),
    };
  } catch {
    return {
      language: 'unavailable',
      timezone: 'unavailable',
      timezoneOffset: 0,
    };
  }
}

/**
 * Coleta dados NTP via singleton NTPClient.
 *
 * @returns Objeto ntp com offset, servidores, status e mediana
 */
function collectNtpData(): EnrichedSessionContext['ntp'] {
  try {
    const ntpClient = NTPClient.getInstance();
    const validationDetails = ntpClient.getLastValidationDetails();

    return {
      offsetMs: ntpClient.getOffset(),
      servers: validationDetails?.serverOffsets.map((s) => s.server) ?? [],
      syncStatus: ntpClient.isSynced() ? 'synced' : 'failed',
      medianOffsetMs: validationDetails?.medianOffset ?? ntpClient.getOffset(),
    };
  } catch {
    return {
      offsetMs: 0,
      servers: [],
      syncStatus: 'failed',
      medianOffsetMs: 0,
    };
  }
}

/**
 * Coleta dados de autor via singleton AuthManager.
 *
 * @returns Objeto author com userId, fullName e email
 */
async function collectAuthorData(): Promise<EnrichedSessionContext['author']> {
  try {
    const authManager = AuthManager.getInstance();
    const token = await authManager.getToken();

    if (!token) {
      return { userId: 'unavailable', fullName: 'unavailable', email: 'unavailable' };
    }

    const profile = await authManager.getUserProfile(token.userId);

    return {
      userId: token.userId || 'unavailable',
      fullName: profile?.fullName || 'unavailable',
      email: profile?.email || 'unavailable',
    };
  } catch {
    return { userId: 'unavailable', fullName: 'unavailable', email: 'unavailable' };
  }
}

/**
 * Coleta dados de integridade do ambiente (PISA, hash do binário, isPackaged).
 *
 * @param pisaResult - Resultado do PISA já executado
 * @returns Objeto integrity com hash, resultado PISA e flag de empacotamento
 */
function collectIntegrityData(pisaResult: PISAResult): EnrichedSessionContext['integrity'] {
  try {
    const isPackaged = (() => {
      try {
        return app.isPackaged;
      } catch {
        return false;
      }
    })();

    return {
      appBinaryHash: pisaResult.stepHashes?.['executableHash'] || 'unavailable',
      pisaResult: {
        status: pisaResult.status,
        initHash: pisaResult.initHash || 'unavailable',
        stepsExecuted: Object.keys(pisaResult.stepHashes || {}).length,
        durationMs: 0, // Duração não disponível no PISAResult — preenchido pelo caller se necessário
      },
      isPackaged,
    };
  } catch {
    return {
      appBinaryHash: 'unavailable',
      pisaResult: {
        status: 'PISA_FALHA',
        initHash: 'unavailable',
        stepsExecuted: 0,
        durationMs: 0,
      },
      isPackaged: false,
    };
  }
}

/**
 * Coleta todos os dados de enriquecimento para o session_start.
 *
 * Usa `Promise.allSettled` para tolerância a falhas individuais.
 * Timeout global de 8 segundos para não atrasar a captura.
 * Campos indisponíveis retornam "unavailable" sem bloquear.
 *
 * @param params - Parâmetros da captura (captureId, targetUrl, captureType, pisaResult)
 * @returns Contexto enriquecido completo para session_start
 * @see Requisitos 1.1–1.4, 2.1–2.4, 3.1–3.4
 */
export async function collectEnrichmentData(
  params: EnrichmentCollectorParams,
): Promise<EnrichedSessionContext> {
  const span = logger.startOperation('collectEnrichmentData', {
    captureId: params.captureId,
    captureType: params.captureType,
  });

  // Coleta síncrona (sem I/O) — executada imediatamente
  const device = collectDeviceData();
  const locale = collectLocaleData();
  const ntpData = collectNtpData();
  const integrity = collectIntegrityData(params.pisaResult);

  // Coleta assíncrona com timeout global via Promise.race
  const asyncCollection = Promise.allSettled([
    resolveIP(),           // [0] IP público
    collectAuthorData(),   // [1] Dados do autor
  ]);

  const timeoutPromise = new Promise<'timeout'>((resolve) => {
    setTimeout(() => resolve('timeout'), GLOBAL_TIMEOUT_MS);
  });

  const raceResult = await Promise.race([asyncCollection, timeoutPromise]);

  let publicIp = 'unavailable';
  let isp = 'unavailable';
  let author: EnrichedSessionContext['author'] = {
    userId: 'unavailable',
    fullName: 'unavailable',
    email: 'unavailable',
  };

  if (raceResult === 'timeout') {
    logger.warn('Timeout global de coleta de enriquecimento (8s) atingido');
  } else {
    const [ipResult, authorResult] = raceResult;

    if (ipResult.status === 'fulfilled') {
      publicIp = ipResult.value.publicIp === 'Indisponível'
        ? 'unavailable'
        : ipResult.value.publicIp;
    }

    if (authorResult.status === 'fulfilled') {
      author = authorResult.value;
    }
  }

  // Geolocalização + ISP dependem do IP público — coleta em chamada única
  let geoLocation: EnrichedSessionContext['geoLocation'] = null;
  if (publicIp !== 'unavailable') {
    try {
      const geoResult = await Promise.race([
        fetchGeoLocationAndIsp(publicIp),
        new Promise<GeoLocationResult>((resolve) =>
          setTimeout(() => resolve({ geoLocation: null, isp: 'unavailable' }), GEO_TIMEOUT_MS),
        ),
      ]);
      geoLocation = geoResult.geoLocation;
      isp = geoResult.isp;
    } catch {
      // Geolocalização indisponível — mantém null e isp "unavailable"
    }
  }

  const localIp = getLocalIp();
  const networkInterfaces = getNetworkInterfacesList();

  const ntpClient = NTPClient.getInstance();
  const requestedAt = ntpClient.isSynced()
    ? ntpClient.getAdjustedTimestamp()
    : new Date().toISOString();

  const enrichedContext: EnrichedSessionContext = {
    author,
    device,
    locale,
    network: {
      publicIp,
      localIp,
      isp,
      connectionType: detectConnectionType(),
      networkInterfaces,
    },
    geoLocation,
    ntp: ntpData,
    capture: {
      captureId: params.captureId,
      targetUrl: params.targetUrl,
      captureType: params.captureType,
      requestedAt,
    },
    integrity,
  };

  logger.info('Coleta de enriquecimento concluída', JSON.stringify({
    captureId: params.captureId,
    hasPublicIp: publicIp !== 'unavailable',
    hasGeoLocation: geoLocation !== null,
    hasAuthor: author.userId !== 'unavailable',
    ntpSynced: ntpData.syncStatus === 'synced',
  }));

  logger.endOperation(span, 'success', {
    captureId: params.captureId,
  });

  return enrichedContext;
}

// ─── Coleta de Dados de Domínio (RDAP/WHOIS) ───────────────────

/**
 * Cria um `DomainInfoLog` com status "unavailable" para cenários de falha.
 *
 * @param hostname - Hostname consultado
 * @param error - Mensagem de erro descritiva
 * @returns DomainInfoLog com campos vazios e status "unavailable"
 */
function createUnavailableDomainInfo(hostname: string, error: string): DomainInfoLog {
  const ntpClient = NTPClient.getInstance();
  const timestampUTC = ntpClient.isSynced()
    ? ntpClient.getAdjustedTimestamp()
    : new Date().toISOString();

  return {
    timestampUTC,
    hostname,
    registrar: '',
    registrantOrganization: '',
    creationDate: '',
    expirationDate: '',
    nameServers: [],
    dnssec: 'unsigned',
    source: 'rdap',
    status: 'unavailable',
    error,
  };
}

/**
 * Extrai o valor de um evento RDAP pelo tipo de ação.
 * Eventos RDAP seguem o formato `{ eventAction: string, eventDate: string }`.
 *
 * @param events - Array de eventos RDAP
 * @param action - Tipo de ação a buscar (ex: "registration", "expiration")
 * @returns Data do evento em ISO 8601 ou string vazia
 */
function extractRdapEventDate(events: unknown[], action: string): string {
  if (!Array.isArray(events)) return '';
  const event = events.find(
    (e: unknown) => typeof e === 'object' && e !== null && (e as Record<string, unknown>).eventAction === action,
  );
  if (!event || typeof event !== 'object') return '';
  const date = (event as Record<string, unknown>).eventDate;
  return typeof date === 'string' ? date : '';
}

/**
 * Extrai nameservers da resposta RDAP.
 * Nameservers RDAP ficam em `nameservers[].ldhName`.
 *
 * @param nameservers - Array de objetos nameserver RDAP
 * @returns Lista de hostnames dos nameservers
 */
function extractRdapNameServers(nameservers: unknown): string[] {
  if (!Array.isArray(nameservers)) return [];
  return nameservers
    .map((ns: unknown) => {
      if (typeof ns === 'object' && ns !== null) {
        const ldhName = (ns as Record<string, unknown>).ldhName;
        return typeof ldhName === 'string' ? ldhName.toLowerCase() : null;
      }
      return null;
    })
    .filter((ns): ns is string => ns !== null);
}

/**
 * Extrai o nome do registrar da resposta RDAP.
 * O registrar pode estar em `entities` com role "registrar".
 *
 * @param data - Resposta RDAP parseada
 * @returns Nome do registrar ou string vazia
 */
function extractRdapRegistrar(data: Record<string, unknown>): string {
  const entities = data.entities;
  if (!Array.isArray(entities)) return '';

  for (const entity of entities) {
    if (typeof entity !== 'object' || entity === null) continue;
    const roles = (entity as Record<string, unknown>).roles;
    if (!Array.isArray(roles) || !roles.includes('registrar')) continue;

    // Tenta vcardArray primeiro (formato jCard)
    const vcardArray = (entity as Record<string, unknown>).vcardArray;
    if (Array.isArray(vcardArray) && Array.isArray(vcardArray[1])) {
      for (const prop of vcardArray[1]) {
        if (Array.isArray(prop) && prop[0] === 'fn' && typeof prop[3] === 'string') {
          return prop[3];
        }
      }
    }

    // Fallback para handle ou ldhName
    const handle = (entity as Record<string, unknown>).handle;
    if (typeof handle === 'string') return handle;
  }

  return '';
}

/**
 * Extrai a organização registrante da resposta RDAP.
 * O registrante pode estar em `entities` com role "registrant".
 *
 * @param data - Resposta RDAP parseada
 * @returns Nome da organização registrante ou string vazia
 */
function extractRdapRegistrantOrganization(data: Record<string, unknown>): string {
  const entities = data.entities;
  if (!Array.isArray(entities)) return '';

  for (const entity of entities) {
    if (typeof entity !== 'object' || entity === null) continue;
    const roles = (entity as Record<string, unknown>).roles;
    if (!Array.isArray(roles) || !roles.includes('registrant')) continue;

    const vcardArray = (entity as Record<string, unknown>).vcardArray;
    if (Array.isArray(vcardArray) && Array.isArray(vcardArray[1])) {
      // Busca campo "org" no vCard
      for (const prop of vcardArray[1]) {
        if (Array.isArray(prop) && prop[0] === 'org' && typeof prop[3] === 'string') {
          return prop[3];
        }
      }
      // Fallback para "fn" (formatted name)
      for (const prop of vcardArray[1]) {
        if (Array.isArray(prop) && prop[0] === 'fn' && typeof prop[3] === 'string') {
          return prop[3];
        }
      }
    }
  }

  return '';
}

/**
 * Detecta status DNSSEC a partir da resposta RDAP.
 *
 * @param data - Resposta RDAP parseada
 * @returns 'signed' se DNSSEC ativo, 'unsigned' caso contrário
 */
function extractRdapDnssec(data: Record<string, unknown>): 'signed' | 'unsigned' {
  // secureDNS.delegationSigned é o campo padrão RDAP para DNSSEC
  const secureDNS = data.secureDNS;
  if (typeof secureDNS === 'object' && secureDNS !== null) {
    const delegationSigned = (secureDNS as Record<string, unknown>).delegationSigned;
    if (delegationSigned === true) return 'signed';
  }
  return 'unsigned';
}

/**
 * Extrai o TLD de um hostname para consulta no bootstrap RDAP.
 * Retorna a última parte do hostname (ex: "com" de "google.com", "br" de "exemplo.com.br").
 *
 * @param hostname - Hostname a processar
 * @returns TLD extraído ou string vazia se inválido
 */
function extractTldForBootstrap(hostname: string): string {
  const parts = hostname.split('.');
  if (parts.length < 2) return '';
  return parts[parts.length - 1].toLowerCase();
}

/**
 * Consulta dados do domínio via RDAP (Registration Data Access Protocol).
 * RDAP é o protocolo preferencial conforme Requisito 4.2.
 *
 * Cadeia de fallback RDAP:
 * 1. Bootstrap IANA -> servidor RDAP direto do TLD (ex: `https://rdap.verisign.com/com/v1/domain/`)
 * 2. Redirecionador `https://rdap.org/domain/` (fallback se bootstrap falhar)
 *
 * O fallback final para WHOIS TCP é tratado pelo caller (`collectDomainInfo`).
 *
 * @param hostname - Hostname a consultar
 * @param signal - AbortSignal para cancelamento por timeout
 * @returns DomainInfoLog com dados RDAP ou null se falhar
 * @see Requisitos 2.1, 2.2, 2.3, 4.1, 4.2
 */
async function queryRdap(hostname: string, signal: AbortSignal): Promise<DomainInfoLog | null> {
  const ntpClient = NTPClient.getInstance();
  const timestampUTC = ntpClient.isSynced()
    ? ntpClient.getAdjustedTimestamp()
    : new Date().toISOString();

  // 1. Tentar via bootstrap IANA — servidor RDAP direto do TLD
  try {
    await loadRdapBootstrap();
    const tld = extractTldForBootstrap(hostname);

    if (tld) {
      const serverUrl = getRdapServerForTld(tld);

      if (serverUrl) {
        try {
          const directUrl = `${serverUrl}domain/${hostname}`;
          const directResponse = await fetch(directUrl, {
            signal,
            headers: { Accept: 'application/rdap+json', 'User-Agent': 'Lexato-Desktop/1.0' },
          });

          if (directResponse.ok) {
            const data = (await directResponse.json()) as Record<string, unknown>;
            const result = parseRdapResponse(data, hostname, timestampUTC);
            if (result) {
              logger.info('RDAP via bootstrap IANA bem-sucedido', JSON.stringify({
                hostname,
                tld,
                serverUrl,
              }));
              return result;
            }
          }
        } catch {
          // Falha no servidor direto — segue para fallback rdap.org
          logger.info('RDAP via bootstrap IANA falhou, tentando rdap.org', JSON.stringify({
            hostname,
            tld,
          }));
        }
      }
    }
  } catch {
    // Falha ao carregar bootstrap — segue para fallback rdap.org
    logger.info('Bootstrap RDAP indisponível, tentando rdap.org', JSON.stringify({ hostname }));
  }

  // 2. Fallback para rdap.org (redirecionador)
  // Verifica se o signal já foi abortado (ex: timeout do caller expirou durante bootstrap)
  if (signal.aborted) {
    throw new DOMException('The operation was aborted', 'AbortError');
  }

  const response = await fetch(`https://rdap.org/domain/${hostname}`, {
    signal,
    headers: { Accept: 'application/rdap+json', 'User-Agent': 'Lexato-Desktop/1.0' },
  });

  if (!response.ok) return null;

  const data = (await response.json()) as Record<string, unknown>;
  return parseRdapResponse(data, hostname, timestampUTC);
}

/**
 * Parseia uma resposta RDAP JSON e extrai os campos relevantes para o ForensicLog.
 *
 * @param data - Resposta RDAP parseada
 * @param hostname - Hostname consultado
 * @param timestampUTC - Timestamp da consulta
 * @returns DomainInfoLog com dados extraídos ou null se dados insuficientes
 */
function parseRdapResponse(
  data: Record<string, unknown>,
  hostname: string,
  timestampUTC: string,
): DomainInfoLog | null {
  const events = data.events as unknown[] | undefined;
  const creationDate = extractRdapEventDate(events ?? [], 'registration');
  const expirationDate = extractRdapEventDate(events ?? [], 'expiration');
  const nameServers = extractRdapNameServers(data.nameservers);
  const registrar = extractRdapRegistrar(data);
  const registrantOrganization = extractRdapRegistrantOrganization(data);
  const dnssec = extractRdapDnssec(data);

  return {
    timestampUTC,
    hostname,
    registrar,
    registrantOrganization,
    creationDate,
    expirationDate,
    nameServers,
    dnssec,
    source: 'rdap',
    status: 'available',
  };
}

/**
 * Consulta dados do domínio via WHOIS (fallback quando RDAP falha).
 * Conecta ao servidor WHOIS na porta 43 via TCP (RFC 3912).
 *
 * @param hostname - Hostname a consultar
 * @param remainingMs - Tempo restante em ms para respeitar o timeout de 5s
 * @returns DomainInfoLog com dados WHOIS ou null se falhar
 */
async function queryWhois(hostname: string, remainingMs: number): Promise<DomainInfoLog | null> {
  if (remainingMs <= 0) return null;

  const ntpClient = NTPClient.getInstance();
  const timestampUTC = ntpClient.isSynced()
    ? ntpClient.getAdjustedTimestamp()
    : new Date().toISOString();

  return new Promise<DomainInfoLog | null>((resolve) => {
    let rawData = '';
    const socket = new net.Socket();

    const timeout = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, remainingMs);

    socket.connect(WHOIS_PORT, WHOIS_SERVER, () => {
      socket.write(`${hostname}\r\n`);
    });

    socket.on('data', (chunk: Buffer) => {
      rawData += chunk.toString('utf-8');
    });

    socket.on('end', () => {
      clearTimeout(timeout);

      // Verifica se o IANA retornou um refer (servidor WHOIS específico do TLD)
      const referMatch = rawData.match(/refer:\s*(.+)/i);
      if (referMatch) {
        const tldWhoisServer = referMatch[1].trim();
        // Consulta o servidor WHOIS específico do TLD
        queryWhoisServer(hostname, tldWhoisServer, remainingMs - (DOMAIN_TIMEOUT_MS - remainingMs), timestampUTC)
          .then(resolve)
          .catch(() => {
            // Se falhar no servidor específico, tenta parsear a resposta do IANA
            resolve(parseWhoisResponse(rawData, hostname, timestampUTC));
          });
        return;
      }

      resolve(parseWhoisResponse(rawData, hostname, timestampUTC));
    });

    socket.on('error', () => {
      clearTimeout(timeout);
      resolve(null);
    });
  });
}

/**
 * Consulta um servidor WHOIS específico do TLD (obtido via refer do IANA).
 *
 * @param hostname - Hostname a consultar
 * @param server - Servidor WHOIS do TLD
 * @param remainingMs - Tempo restante em ms
 * @param timestampUTC - Timestamp da consulta
 * @returns DomainInfoLog com dados WHOIS ou null se falhar
 */
function queryWhoisServer(
  hostname: string,
  server: string,
  remainingMs: number,
  timestampUTC: string,
): Promise<DomainInfoLog | null> {
  if (remainingMs <= 0) return Promise.resolve(null);

  return new Promise<DomainInfoLog | null>((resolve) => {
    let rawData = '';
    const socket = new net.Socket();

    const timeout = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, remainingMs);

    socket.connect(WHOIS_PORT, server, () => {
      socket.write(`${hostname}\r\n`);
    });

    socket.on('data', (chunk: Buffer) => {
      rawData += chunk.toString('utf-8');
    });

    socket.on('end', () => {
      clearTimeout(timeout);
      resolve(parseWhoisResponse(rawData, hostname, timestampUTC));
    });

    socket.on('error', () => {
      clearTimeout(timeout);
      resolve(null);
    });
  });
}

/**
 * Parseia resposta WHOIS em texto bruto para extrair campos relevantes.
 * Campos WHOIS não possuem formato padronizado — usa regex para padrões comuns.
 *
 * @param raw - Texto bruto da resposta WHOIS
 * @param hostname - Hostname consultado
 * @param timestampUTC - Timestamp da consulta
 * @returns DomainInfoLog com dados extraídos ou null se resposta vazia
 */
function parseWhoisResponse(raw: string, hostname: string, timestampUTC: string): DomainInfoLog | null {
  if (!raw || raw.trim().length === 0) return null;

  const getField = (patterns: RegExp[]): string => {
    for (const pattern of patterns) {
      const match = raw.match(pattern);
      if (match?.[1]) return match[1].trim();
    }
    return '';
  };

  const registrar = getField([
    /Registrar:\s*(.+)/i,
    /Sponsoring Registrar:\s*(.+)/i,
    /registrar:\s*(.+)/i,
  ]);

  const registrantOrganization = getField([
    /Registrant Organization:\s*(.+)/i,
    /Registrant:\s*(.+)/i,
    /owner:\s*(.+)/i,
  ]);

  const creationDate = getField([
    /Creation Date:\s*(.+)/i,
    /Created Date:\s*(.+)/i,
    /created:\s*(.+)/i,
    /Registration Date:\s*(.+)/i,
  ]);

  const expirationDate = getField([
    /Registry Expiry Date:\s*(.+)/i,
    /Expiration Date:\s*(.+)/i,
    /expires:\s*(.+)/i,
    /Expiry Date:\s*(.+)/i,
  ]);

  const nameServers: string[] = [];
  const nsRegex = /Name Server:\s*(.+)/gi;
  let nsMatch: RegExpExecArray | null;
  while ((nsMatch = nsRegex.exec(raw)) !== null) {
    const ns = nsMatch[1].trim().toLowerCase();
    if (ns && !nameServers.includes(ns)) {
      nameServers.push(ns);
    }
  }

  // Fallback para formato "nserver:" (usado por alguns registrars)
  if (nameServers.length === 0) {
    const nserverRegex = /nserver:\s*(.+)/gi;
    while ((nsMatch = nserverRegex.exec(raw)) !== null) {
      const ns = nsMatch[1].trim().toLowerCase().split(/\s+/)[0];
      if (ns && !nameServers.includes(ns)) {
        nameServers.push(ns);
      }
    }
  }

  const dnssecRaw = getField([/DNSSEC:\s*(.+)/i, /dnssec:\s*(.+)/i]);
  const dnssec: 'signed' | 'unsigned' =
    dnssecRaw.toLowerCase().includes('signed') && !dnssecRaw.toLowerCase().includes('unsigned')
      ? 'signed'
      : 'unsigned';

  return {
    timestampUTC,
    hostname,
    registrar,
    registrantOrganization,
    creationDate,
    expirationDate,
    nameServers,
    dnssec,
    source: 'whois',
    status: 'available',
  };
}

/**
 * Coleta dados de domínio (RDAP com fallback WHOIS) para enriquecimento forense.
 *
 * Estratégia de consulta:
 * 1. Tenta RDAP via `https://rdap.org/domain/{hostname}` (protocolo preferencial)
 * 2. Se RDAP falhar, faz fallback para WHOIS via TCP na porta 43
 * 3. Se ambos falharem, retorna DomainInfoLog com `status: "unavailable"`
 *
 * Timeout total de 5 segundos conforme Requisito 4.3.
 * Execução assíncrona sem bloquear a captura (Requisito 4.4).
 *
 * @param hostname - Hostname do domínio a consultar (ex: "example.com")
 * @returns DomainInfoLog com dados do domínio ou status "unavailable" em caso de falha
 * @see Requisitos 4.1, 4.2, 4.3, 4.4
 */
export async function collectDomainInfo(hostname: string): Promise<DomainInfoLog> {
  const span = logger.startOperation('collectDomainInfo', { hostname });
  const startTime = Date.now();

  try {
    // Validação básica do hostname
    if (!hostname || typeof hostname !== 'string' || hostname.trim().length === 0) {
      logger.warn('Hostname inválido para consulta de domínio', JSON.stringify({ hostname }));
      logger.endOperation(span, 'failure', { hostname, reason: 'invalid_hostname' });
      return createUnavailableDomainInfo(hostname || '', 'Hostname inválido');
    }

    // Extrair domínio raiz para consulta RDAP/WHOIS (Requisito 1.1)
    const rootDomainResult = extractRootDomain(hostname);
    const queryHostname = rootDomainResult.rootDomain;

    logger.info('Domínio raiz extraído para consulta', JSON.stringify({
      originalHostname: hostname,
      rootDomain: queryHostname,
      isIp: rootDomainResult.isIp,
      isLocalhost: rootDomainResult.isLocalhost,
      wasConverted: rootDomainResult.wasConverted,
    }));

    // Localhost e domínios locais não precisam de consulta RDAP/WHOIS (Requisito 12.3)
    if (rootDomainResult.isLocalhost) {
      logger.info('Hostname local detectado, pulando consulta RDAP/WHOIS', JSON.stringify({ hostname: queryHostname }));
      logger.endOperation(span, 'success', { hostname: queryHostname, reason: 'localhost' });
      return {
        ...createUnavailableDomainInfo(queryHostname, 'Hostname local — consulta não aplicável'),
        originalHostname: hostname,
        status: 'unavailable',
      };
    }

    // 1. Tenta RDAP (protocolo preferencial)
    const rdapController = new AbortController();
    const rdapTimeout = setTimeout(() => rdapController.abort(), DOMAIN_TIMEOUT_MS);

    try {
      const rdapResult = await queryRdap(queryHostname, rdapController.signal);
      clearTimeout(rdapTimeout);

      if (rdapResult) {
        logger.info('Consulta RDAP bem-sucedida', JSON.stringify({
          hostname: queryHostname,
          originalHostname: hostname,
          registrar: rdapResult.registrar,
          durationMs: Date.now() - startTime,
        }));
        logger.endOperation(span, 'success', { hostname: queryHostname, source: 'rdap' });
        return { ...rdapResult, originalHostname: hostname };
      }
    } catch {
      clearTimeout(rdapTimeout);
      logger.info('RDAP falhou, tentando fallback WHOIS', JSON.stringify({
        hostname: queryHostname,
        originalHostname: hostname,
        rdapDurationMs: Date.now() - startTime,
      }));
    }

    // 2. Fallback para WHOIS — usa tempo restante do timeout de 5s
    const elapsed = Date.now() - startTime;
    const remainingMs = DOMAIN_TIMEOUT_MS - elapsed;

    if (remainingMs > 0) {
      try {
        const whoisResult = await queryWhois(queryHostname, remainingMs);

        if (whoisResult) {
          logger.info('Consulta WHOIS bem-sucedida (fallback)', JSON.stringify({
            hostname: queryHostname,
            originalHostname: hostname,
            registrar: whoisResult.registrar,
            durationMs: Date.now() - startTime,
          }));
          logger.endOperation(span, 'success', { hostname: queryHostname, source: 'whois' });
          return { ...whoisResult, originalHostname: hostname };
        }
      } catch {
        // WHOIS também falhou — segue para retorno "unavailable"
      }
    }

    // 3. Ambos falharam — retorna "unavailable"
    logger.warn('RDAP e WHOIS falharam para domínio', JSON.stringify({
      hostname: queryHostname,
      originalHostname: hostname,
      totalDurationMs: Date.now() - startTime,
    }));
    logger.endOperation(span, 'failure', { hostname: queryHostname, reason: 'both_failed' });
    return { ...createUnavailableDomainInfo(queryHostname, 'RDAP e WHOIS indisponíveis'), originalHostname: hostname };
  } catch (error) {
    // Erro inesperado — garante que nunca lança exceção
    const errorMessage = error instanceof Error ? error.message : 'Erro desconhecido';
    logger.error('Erro inesperado na coleta de domínio', JSON.stringify({
      hostname,
      error: errorMessage,
      durationMs: Date.now() - startTime,
    }));
    logger.endOperation(span, 'failure', { hostname, reason: 'unexpected_error' });
    return { ...createUnavailableDomainInfo(hostname, errorMessage), originalHostname: hostname };
  }
}


// ─── Resolução DNS do Domínio Alvo ─────────────────────────────

/**
 * Resolve DNS do hostname alvo com TTL e registros adicionais (MX, TXT, NS, SOA, CAA).
 *
 * Consulta registros A e AAAA com `ttl: true` para obter TTL individual.
 * Registros MX, TXT, NS, SOA e CAA são consultados no domínio raiz
 * (via `extractRootDomain`) pois são registros do domínio registrável.
 *
 * Todas as consultas executam em paralelo via `Promise.allSettled` dentro
 * do timeout global de 8s. Tipos que falharam individualmente são registrados
 * em `failedTypes` sem bloquear os demais (Requisito 3.5).
 *
 * @param hostname - Hostname do domínio a resolver (ex: "www.example.com")
 * @returns DnsResolutionLogV2 com registros ampliados ou status "failed" em caso de falha total
 * @see Requisitos 3.1, 3.2, 3.3, 3.4, 3.5, 3.6
 */
export async function collectDnsResolution(hostname: string): Promise<DnsResolutionLogV2> {
  const span = logger.startOperation('collectDnsResolution', { hostname });
  const ntpClient = NTPClient.getInstance();

  const getTimestamp = (): string =>
    ntpClient.isSynced() ? ntpClient.getAdjustedTimestamp() : new Date().toISOString();

  // Validação de entrada
  if (!hostname || typeof hostname !== 'string' || hostname.trim().length === 0) {
    logger.warn('Hostname inválido para resolução DNS', JSON.stringify({ hostname }));
    logger.endOperation(span, 'failure', { hostname, reason: 'invalid_hostname' });

    const now = getTimestamp();
    return {
      timestampUTC: now,
      hostname: hostname || '',
      addresses: [],
      ttl: null,
      resolverUsed: 'system',
      resolvedAt: now,
      status: 'failed',
      error: 'Hostname inválido',
    };
  }

  const cleanHostname = hostname.trim().toLowerCase();
  const timestampUTC = getTimestamp();

  // Extrair domínio raiz para consultas MX, TXT, NS, SOA, CAA (Requisito 3.2)
  const rootDomainResult = extractRootDomain(cleanHostname);
  const rootDomain = rootDomainResult.rootDomain;

  try {
    // Todas as consultas DNS em paralelo via Promise.allSettled (Requisito 3.4)
    // A/AAAA usam hostname completo com ttl: true (Requisito 3.1)
    // MX, TXT, NS, SOA, CAA usam domínio raiz (Requisito 3.2, 3.3)
    const [
      aResult,
      aaaaResult,
      mxResult,
      txtResult,
      nsResult,
      soaResult,
      caaResult,
    ] = await Promise.allSettled([
      dns.promises.resolve4(cleanHostname, { ttl: true }),
      dns.promises.resolve6(cleanHostname, { ttl: true }),
      dns.promises.resolveMx(rootDomain),
      dns.promises.resolveTxt(rootDomain),
      dns.promises.resolveNs(rootDomain),
      dns.promises.resolveSoa(rootDomain),
      dns.promises.resolveCaa(rootDomain),
    ]);

    // Processar registros A com TTL
    const addresses: string[] = [];
    let aRecords: Array<{ address: string; ttl: number }> | undefined;
    let aaaaRecords: Array<{ address: string; ttl: number }> | undefined;
    const failedTypes: Array<{ type: string; error: string }> = [];

    if (aResult.status === 'fulfilled') {
      aRecords = aResult.value.map((r) => ({ address: r.address, ttl: r.ttl }));
      addresses.push(...aRecords.map((r) => r.address));
    } else {
      failedTypes.push({ type: 'A', error: (aResult.reason as Error).message });
    }

    if (aaaaResult.status === 'fulfilled') {
      aaaaRecords = aaaaResult.value.map((r) => ({ address: r.address, ttl: r.ttl }));
      addresses.push(...aaaaRecords.map((r) => r.address));
    } else {
      failedTypes.push({ type: 'AAAA', error: (aaaaResult.reason as Error).message });
    }

    // Processar registros MX do domínio raiz
    let mxRecords: Array<{ exchange: string; priority: number }> | undefined;
    if (mxResult.status === 'fulfilled') {
      mxRecords = mxResult.value.map((r) => ({ exchange: r.exchange, priority: r.priority }));
    } else {
      failedTypes.push({ type: 'MX', error: (mxResult.reason as Error).message });
    }

    // Processar registros TXT do domínio raiz
    let txtRecords: string[] | undefined;
    if (txtResult.status === 'fulfilled') {
      // dns.resolveTxt retorna string[][] — cada registro TXT é um array de chunks
      txtRecords = txtResult.value.map((chunks) => chunks.join(''));
    } else {
      failedTypes.push({ type: 'TXT', error: (txtResult.reason as Error).message });
    }

    // Processar registros NS do domínio raiz
    let nsRecords: string[] | undefined;
    if (nsResult.status === 'fulfilled') {
      nsRecords = nsResult.value;
    } else {
      failedTypes.push({ type: 'NS', error: (nsResult.reason as Error).message });
    }

    // Processar registro SOA do domínio raiz
    let soaRecord: DnsResolutionLogV2['soaRecord'] | undefined;
    if (soaResult.status === 'fulfilled') {
      const soa = soaResult.value;
      soaRecord = {
        nsname: soa.nsname,
        hostmaster: soa.hostmaster,
        serial: soa.serial,
        refresh: soa.refresh,
        retry: soa.retry,
        expire: soa.expire,
        minttl: soa.minttl,
      };
    } else {
      failedTypes.push({ type: 'SOA', error: (soaResult.reason as Error).message });
    }

    // Processar registros CAA do domínio raiz (Requisito 3.3)
    let caaRecords: Array<{ critical: number; iodef?: string; issue?: string; issuewild?: string }> | undefined;
    if (caaResult.status === 'fulfilled') {
      caaRecords = caaResult.value.map((r) => {
        const record: { critical: number; iodef?: string; issue?: string; issuewild?: string } = {
          critical: r.critical,
        };
        // O campo tag do CAA indica o tipo: "issue", "issuewild" ou "iodef"
        if (r.iodef) record.iodef = r.iodef;
        if (r.issue) record.issue = r.issue;
        if (r.issuewild) record.issuewild = r.issuewild;
        return record;
      });
    } else {
      failedTypes.push({ type: 'CAA', error: (caaResult.reason as Error).message });
    }

    // Se nenhum endereço A/AAAA foi resolvido, considera falha
    if (addresses.length === 0) {
      const errorMsg = aResult.status === 'rejected'
        ? (aResult.reason as Error).message
        : 'Nenhum endereço resolvido';

      logger.warn('Resolução DNS sem resultados A/AAAA', JSON.stringify({
        hostname: cleanHostname,
        rootDomain,
        aError: aResult.status === 'rejected' ? (aResult.reason as Error).message : null,
        aaaaError: aaaaResult.status === 'rejected' ? (aaaaResult.reason as Error).message : null,
        failedTypes: failedTypes.map((f) => f.type),
      }));
      logger.endOperation(span, 'failure', { hostname: cleanHostname, reason: 'no_addresses' });

      const resolvedAt = getTimestamp();
      return {
        timestampUTC,
        hostname: cleanHostname,
        addresses: [],
        ttl: null,
        resolverUsed: 'system',
        resolvedAt,
        status: 'failed',
        error: errorMsg,
        ...(mxRecords && { mxRecords }),
        ...(txtRecords && { txtRecords }),
        ...(nsRecords && { nsRecords }),
        ...(soaRecord && { soaRecord }),
        ...(caaRecords && { caaRecords }),
        ...(failedTypes.length > 0 && { failedTypes }),
      };
    }

    const resolvedAt = getTimestamp();

    // TTL do primeiro registro A como TTL principal (retrocompatibilidade)
    const primaryTtl = aRecords?.[0]?.ttl ?? aaaaRecords?.[0]?.ttl ?? null;

    logger.info('Resolução DNS ampliada concluída', JSON.stringify({
      hostname: cleanHostname,
      rootDomain,
      aCount: aRecords?.length ?? 0,
      aaaaCount: aaaaRecords?.length ?? 0,
      hasMx: !!mxRecords,
      hasTxt: !!txtRecords,
      hasNs: !!nsRecords,
      hasSoa: !!soaRecord,
      hasCaa: !!caaRecords,
      failedTypes: failedTypes.map((f) => f.type),
    }));
    logger.endOperation(span, 'success', { hostname: cleanHostname });

    return {
      timestampUTC,
      hostname: cleanHostname,
      addresses,
      ttl: primaryTtl,
      resolverUsed: 'system',
      resolvedAt,
      status: 'resolved',
      ...(aRecords && { aRecords }),
      ...(aaaaRecords && { aaaaRecords }),
      ...(mxRecords && { mxRecords }),
      ...(txtRecords && { txtRecords }),
      ...(nsRecords && { nsRecords }),
      ...(soaRecord && { soaRecord }),
      ...(caaRecords && { caaRecords }),
      ...(failedTypes.length > 0 && { failedTypes }),
    };
  } catch (error) {
    // Erro inesperado — garante que nunca lança exceção
    const errorMessage = error instanceof Error ? error.message : 'Erro desconhecido';

    logger.error('Erro inesperado na resolução DNS', JSON.stringify({
      hostname: cleanHostname,
      error: errorMessage,
    }));
    logger.endOperation(span, 'failure', { hostname: cleanHostname, reason: 'unexpected_error' });

    const resolvedAt = getTimestamp();
    return {
      timestampUTC,
      hostname: cleanHostname,
      addresses: [],
      ttl: null,
      resolverUsed: 'system',
      resolvedAt,
      status: 'failed',
      error: errorMessage,
    };
  }
}
