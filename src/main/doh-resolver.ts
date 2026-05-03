/**
 * DoH Resolver — Resolução DNS via HTTPS (RFC 8484 JSON API).
 *
 * Resolve consultas DNS tipo A usando provedores DoH confiáveis
 * (Cloudflare primário, Google secundário), bypassando o resolver
 * DNS local do SO para proteção contra DNS spoofing.
 *
 * Características:
 * - Zero dependências externas: usa exclusivamente módulo `https` nativo
 * - Cache DNS com TTL clamped entre 30s e 3600s
 * - Fallback automático entre provedores
 * - Degradação graciosa: retorna null se ambos falharem
 *
 * @module doh-resolver
 * @see Requisitos 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 2.1, 2.2, 2.3, 2.4, 2.5
 */

import * as https from 'https';

/** Provedor DoH configurado */
export interface DoHProvider {
  /** Nome identificador do provedor */
  name: 'cloudflare' | 'google';
  /** URL base do endpoint DoH (JSON API) */
  url: string;
  /** Timeout em milissegundos para a requisição HTTPS */
  timeoutMs: number;
}

/** Resultado de uma resolução DoH */
export interface DoHResult {
  /** Endereço IP resolvido (IPv4) */
  ip: string;
  /** TTL do registro DNS em segundos */
  ttl: number;
  /** Provedor que respondeu com sucesso */
  provider: 'cloudflare' | 'google';
}

/** Entrada no cache DNS */
export interface DNSCacheEntry {
  /** Endereço IP resolvido */
  ip: string;
  /** Timestamp de expiração (Date.now() + TTL * 1000) */
  expiresAt: number;
  /** Provedor que originou a entrada */
  provider: 'cloudflare' | 'google';
}

/** Configuração do DoH Resolver */
export interface DoHResolverConfig {
  /** TTL mínimo em segundos (padrão: 30) */
  minTTL: number;
  /** TTL máximo em segundos (padrão: 3600) */
  maxTTL: number;
  /** Provedores DoH em ordem de prioridade */
  providers: DoHProvider[];
}

/** Estrutura da resposta JSON do DoH Provider (campos relevantes) */
interface DoHJSONResponse {
  Answer?: Array<{
    type: number;
    data: string;
    TTL: number;
  }>;
}

/** Provedores DoH em ordem de prioridade: Cloudflare primário, Google secundário */
export const DOH_PROVIDERS: DoHProvider[] = [
  { name: 'cloudflare', url: 'https://cloudflare-dns.com/dns-query', timeoutMs: 3000 },
  { name: 'google', url: 'https://dns.google/dns-query', timeoutMs: 3000 },
];

/** TTL mínimo do cache DNS em segundos */
export const MIN_CACHE_TTL = 30;

/** TTL máximo do cache DNS em segundos */
export const MAX_CACHE_TTL = 3600;

/**
 * Resolve consultas DNS tipo A via HTTPS (RFC 8484 JSON API).
 *
 * Usa exclusivamente o módulo `https` nativo do Node.js, sem dependências externas.
 * Implementa cache DNS com TTL clamped e fallback automático entre provedores.
 *
 * Uso:
 * ```typescript
 * const resolver = new DoHResolver();
 * const result = await resolver.resolve('time.google.com');
 * if (result) {
 *   console.log(`IP: ${result.ip}, TTL: ${result.ttl}, Provider: ${result.provider}`);
 * }
 * ```
 *
 * @see Requisitos 1.1–1.6, 2.1–2.5
 */
export class DoHResolver {
  private cache: Map<string, DNSCacheEntry>;
  private config: DoHResolverConfig;

  constructor(config?: Partial<DoHResolverConfig>) {
    this.cache = new Map();
    this.config = {
      minTTL: config?.minTTL ?? MIN_CACHE_TTL,
      maxTTL: config?.maxTTL ?? MAX_CACHE_TTL,
      providers: config?.providers ?? DOH_PROVIDERS,
    };
  }

  /**
   * Resolve hostname para IP via DoH com cache.
   *
   * Fluxo:
   * 1. Verifica cache (retorna imediatamente se hit válido)
   * 2. Tenta Cloudflare (provedor primário)
   * 3. Tenta Google (provedor secundário) se Cloudflare falhar
   * 4. Retorna null se ambos falharem
   *
   * @param hostname - Nome de domínio a resolver (ex: "time.google.com")
   * @returns DoHResult com IP, TTL e provedor, ou null se ambos falharem
   * @see Requisitos 1.3, 1.4, 1.5, 2.1, 2.2
   */
  async resolve(hostname: string): Promise<DoHResult | null> {
    // 1. Cache lookup
    const cached = this.getCachedEntry(hostname);
    if (cached) {
      return {
        ip: cached.ip,
        ttl: Math.max(0, Math.floor((cached.expiresAt - Date.now()) / 1000)),
        provider: cached.provider,
      };
    }

    // 2. Tentar cada provedor em ordem de prioridade
    for (const provider of this.config.providers) {
      const result = await this.queryProvider(hostname, provider);
      if (result) {
        // Armazenar no cache com TTL clamped
        const clampedTTL = this.clampTTL(result.ttl);
        this.cache.set(hostname, {
          ip: result.ip,
          expiresAt: Date.now() + clampedTTL * 1000,
          provider: result.provider,
        });
        return result;
      }
    }

    // 3. Ambos falharam
    return null;
  }

  /**
   * Consulta um provedor DoH específico via HTTPS GET.
   *
   * Faz GET para `{provider.url}?name={hostname}&type=A` com header
   * `Accept: application/dns-json`. Parseia a resposta JSON e extrai
   * o primeiro registro tipo A (IPv4).
   *
   * @param hostname - Nome de domínio a resolver
   * @param provider - Provedor DoH a consultar
   * @returns DoHResult ou null se a consulta falhar
   */
  private queryProvider(hostname: string, provider: DoHProvider): Promise<DoHResult | null> {
    return new Promise((resolve) => {
      const url = `${provider.url}?name=${encodeURIComponent(hostname)}&type=A`;

      const req = https.get(url, { headers: { Accept: 'application/dns-json' }, timeout: provider.timeoutMs }, (res) => {
        // Rejeitar respostas HTTP não-200
        if (res.statusCode !== 200) {
          res.resume(); // Consumir dados para liberar memória
          resolve(null);
          return;
        }

        let data = '';
        res.on('data', (chunk: Buffer) => {
          data += chunk.toString();
        });

        res.on('end', () => {
          try {
            const json = JSON.parse(data) as DoHJSONResponse;

            // Buscar primeiro registro tipo A no Answer
            if (!json.Answer || json.Answer.length === 0) {
              resolve(null);
              return;
            }

            const aRecord = json.Answer.find((r) => r.type === 1);
            if (!aRecord || !aRecord.data) {
              resolve(null);
              return;
            }

            resolve({
              ip: aRecord.data,
              ttl: aRecord.TTL,
              provider: provider.name,
            });
          } catch {
            // JSON inválido
            resolve(null);
          }
        });

        res.on('error', () => {
          resolve(null);
        });
      });

      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });

      req.on('error', () => {
        resolve(null);
      });
    });
  }

  /**
   * Busca entrada no cache DNS.
   *
   * Retorna a entrada se existir e o TTL ainda for válido.
   * Remove automaticamente entradas expiradas.
   *
   * @param hostname - Nome de domínio a buscar no cache
   * @returns DNSCacheEntry se válida, ou null se expirada/inexistente
   * @see Requisitos 2.2, 2.3
   */
  getCachedEntry(hostname: string): DNSCacheEntry | null {
    const entry = this.cache.get(hostname);
    if (!entry) {
      return null;
    }

    if (Date.now() >= entry.expiresAt) {
      this.cache.delete(hostname);
      return null;
    }

    return entry;
  }

  /**
   * Remove todas as entradas expiradas do cache.
   *
   * Útil para manutenção periódica do cache em sessões longas.
   */
  pruneExpired(): void {
    const now = Date.now();
    for (const [hostname, entry] of this.cache) {
      if (now >= entry.expiresAt) {
        this.cache.delete(hostname);
      }
    }
  }

  /**
   * Retorna o número de entradas no cache (para testes/diagnóstico).
   *
   * @returns Número de entradas atualmente no cache
   */
  getCacheSize(): number {
    return this.cache.size;
  }

  /**
   * Limpa todo o cache DNS.
   *
   * Útil para testes ou quando se deseja forçar novas resoluções.
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Aplica clamping no TTL entre os limites configurados.
   *
   * Garante que o TTL efetivo nunca seja menor que minTTL (30s)
   * nem maior que maxTTL (3600s), evitando consultas excessivas
   * ou cache obsoleto.
   *
   * @param ttl - TTL original retornado pelo provedor DoH
   * @returns TTL clamped entre minTTL e maxTTL
   * @see Requisitos 2.4, 2.5
   */
  clampTTL(ttl: number): number {
    return Math.max(this.config.minTTL, Math.min(this.config.maxTTL, ttl));
  }
}
