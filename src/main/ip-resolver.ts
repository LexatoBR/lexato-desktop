/**
 * IPResolver — Resolve o IP público do usuário com fallbacks múltiplos.
 *
 * Executa no main process (sem restrições de CSP) e cacheia o resultado
 * para a sessão inteira. O IP é incluído nos metadados forenses da captura.
 *
 * Fallbacks em ordem:
 * 1. api.ipify.org (mais rápido, texto puro)
 * 2. icanhazip.com (Cloudflare, texto puro)
 * 3. ifconfig.me/ip (texto puro)
 *
 * Também coleta IPs locais via os.networkInterfaces() para registro forense.
 *
 * @module ip-resolver
 */

import * as os from 'os';
import { createObservabilityLogger } from './observability-logger';

const logger = createObservabilityLogger('IP_RESOLVER');

/** Resultado da resolução de IP */
export interface IPInfo {
  /** IP público (externo) */
  publicIp: string;
  /** IPs locais (interfaces de rede ativas) */
  localIps: string[];
  /** Timestamp da resolução */
  resolvedAt: string;
  /** Fonte que retornou o IP público */
  source: string;
}

/** Serviços de resolução de IP público, em ordem de prioridade */
const IP_SERVICES = [
  { url: 'https://api.ipify.org?format=text', name: 'ipify' },
  { url: 'https://icanhazip.com', name: 'icanhazip' },
  { url: 'https://ifconfig.me/ip', name: 'ifconfig.me' },
];

/** Timeout por requisição (ms) */
const REQUEST_TIMEOUT_MS = 5_000;

/** Cache do resultado — válido por toda a sessão do app */
let cachedResult: IPInfo | null = null;

/**
 * Obtém IPs locais das interfaces de rede ativas (não-loopback).
 */
function getLocalIps(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];

  for (const [, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (!addr.internal && addr.family === 'IPv4') {
        ips.push(addr.address);
      }
    }
  }

  return ips;
}

/**
 * Tenta obter o IP público de um serviço específico.
 */
async function fetchFromService(service: { url: string; name: string }): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    const response = await fetch(service.url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Lexato-Desktop/1.0' },
    });
    clearTimeout(timeout);

    if (!response.ok) return null;

    const text = await response.text();
    const ip = text.trim();

    // Validação básica de formato IPv4/IPv6
    if (/^[\d.]+$/.test(ip) || /^[a-fA-F0-9:]+$/.test(ip)) {
      return ip;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve o IP público do usuário com fallbacks múltiplos.
 * Cacheia o resultado para chamadas subsequentes.
 *
 * @returns Informações de IP (público + locais)
 */
export async function resolveIP(): Promise<IPInfo> {
  if (cachedResult) {
    logger.debug('IP já resolvido (cache)', JSON.stringify({ publicIp: cachedResult.publicIp }));
    return cachedResult;
  }

  const localIps = getLocalIps();
  let publicIp = 'Indisponível';
  let source = 'none';

  for (const service of IP_SERVICES) {
    const ip = await fetchFromService(service);
    if (ip) {
      publicIp = ip;
      source = service.name;
      logger.info('IP público resolvido', JSON.stringify({ publicIp: ip, source: service.name }));
      break;
    }
    logger.debug(`Falha no serviço ${service.name}, tentando próximo...`);
  }

  if (publicIp === 'Indisponível') {
    logger.warn('Nenhum serviço de IP respondeu — IP público indisponível');
  }

  cachedResult = {
    publicIp,
    localIps,
    resolvedAt: new Date().toISOString(),
    source,
  };

  return cachedResult;
}

/**
 * Retorna o resultado cacheado sem fazer nova requisição.
 * Retorna null se ainda não foi resolvido.
 */
export function getCachedIP(): IPInfo | null {
  return cachedResult;
}

/**
 * Limpa o cache (útil para testes).
 */
export function clearIPCache(): void {
  cachedResult = null;
}
