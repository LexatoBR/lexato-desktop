/**
 * NTP Cross Validator — Validação cruzada de respostas NTP.
 *
 * Consulta múltiplos servidores NTP em paralelo, calcula a mediana
 * dos offsets e rejeita outliers (desvio > 500ms da mediana).
 * Exige mínimo de 2 respostas concordantes para considerar o
 * resultado confiável.
 *
 * A queryFn é injetada para permitir testes sem dependência de dgram/UDP.
 *
 * Limiares:
 * - Outlier: desvio > 500ms da mediana
 * - Concordantes mínimos: 2
 * - Timeout por servidor: 3s
 * - Timeout total: 5s
 * - Bloqueio: |medianOffset| > 30s
 *
 * @module ntp-cross-validator
 * @see Requisitos 5.1, 5.2, 5.3, 5.4, 5.5, 5.7
 */

/** Resultado de uma consulta NTP individual */
export interface NTPServerResponse {
  /** Hostname ou IP do servidor consultado */
  server: string;
  /** Offset calculado em milissegundos */
  offset: number;
  /** Tempo de resposta em milissegundos */
  roundTripMs: number;
  /** Método de resolução DNS utilizado */
  resolutionMethod: 'doh' | 'hardcoded' | 'os_dns';
}

/** Resultado da validação cruzada */
export interface CrossValidationResult {
  /** Offset mediana aceito (em milissegundos) */
  medianOffset: number;
  /** Respostas individuais de cada servidor */
  responses: NTPServerResponse[];
  /** Respostas descartadas como outliers */
  outliers: NTPServerResponse[];
  /** Número de respostas concordantes (dentro do threshold) */
  concordantCount: number;
  /** Se o resultado é confiável (>= 2 concordantes) */
  reliable: boolean;
  /** Se o offset excede o limiar de bloqueio (30s) */
  blocked: boolean;
}

/** Detalhes da última validação (exposto pelo NTPClient) */
export interface ValidationDetails {
  /** Offsets individuais de cada servidor */
  serverOffsets: Array<{ server: string; offset: number }>;
  /** Offset mediana calculado */
  medianOffset: number;
  /** Servidores descartados como outliers */
  outliers: Array<{ server: string; offset: number; deviationFromMedian: number }>;
  /** Timestamp da validação */
  timestamp: string;
}

/** Configuração do NTP Cross Validator */
export interface CrossValidatorConfig {
  /** Limiar de outlier em milissegundos (padrão: 500) */
  outlierThresholdMs: number;
  /** Mínimo de respostas concordantes (padrão: 2) */
  minConcordant: number;
  /** Timeout individual por servidor em milissegundos (padrão: 3000) */
  serverTimeoutMs: number;
  /** Timeout total da validação em milissegundos (padrão: 5000) */
  totalTimeoutMs: number;
}

/** Informações de um servidor NTP para consulta */
export interface NTPServerInfo {
  /** Hostname do servidor */
  host: string;
  /** Endereço IP resolvido */
  ip: string;
  /** Método de resolução DNS utilizado */
  resolutionMethod: string;
}

/**
 * Função de consulta NTP injetável.
 * Recebe IP do servidor e timeout em ms, retorna offset e roundTripMs.
 * Injetada para permitir testes sem dependência de dgram/UDP.
 */
export type NTPQueryFn = (
  ip: string,
  timeoutMs: number,
) => Promise<{ offset: number; roundTripMs: number }>;

/** Limiar de outlier: desvio > 500ms da mediana */
export const OUTLIER_THRESHOLD_MS = 500;

/** Mínimo de respostas concordantes para resultado confiável */
export const MIN_CONCORDANT = 2;

/** Timeout individual por servidor em milissegundos */
export const SERVER_TIMEOUT_MS = 3000;

/** Timeout total da validação em milissegundos */
export const TOTAL_VALIDATION_TIMEOUT_MS = 5000;

/** Limiar de bloqueio: |medianOffset| > 30s */
const BLOCK_THRESHOLD_MS = 30_000;

/**
 * Valida respostas NTP cruzando múltiplos servidores.
 *
 * Consulta servidores em paralelo via `Promise.allSettled()`, calcula
 * a mediana dos offsets e rejeita outliers para resistir a servidores
 * comprometidos. Implementa timeout total via `Promise.race()`.
 *
 * Uso:
 * ```typescript
 * const validator = new NTPCrossValidator();
 * const result = await validator.validate(servers, queryFn);
 * if (result.reliable) {
 *   console.log(`Offset confiável: ${result.medianOffset}ms`);
 * }
 * ```
 *
 * @see Requisitos 5.1, 5.2, 5.3, 5.4, 5.5, 5.7
 */
export class NTPCrossValidator {
  private config: CrossValidatorConfig;

  constructor(config?: Partial<CrossValidatorConfig>) {
    this.config = {
      outlierThresholdMs: config?.outlierThresholdMs ?? OUTLIER_THRESHOLD_MS,
      minConcordant: config?.minConcordant ?? MIN_CONCORDANT,
      serverTimeoutMs: config?.serverTimeoutMs ?? SERVER_TIMEOUT_MS,
      totalTimeoutMs: config?.totalTimeoutMs ?? TOTAL_VALIDATION_TIMEOUT_MS,
    };
  }

  /**
   * Consulta múltiplos servidores NTP em paralelo e valida cruzando respostas.
   *
   * Fluxo:
   * 1. Consulta todos os servidores em paralelo via Promise.allSettled()
   * 2. Aplica timeout total via Promise.race() com setTimeout
   * 3. Calcula mediana dos offsets recebidos
   * 4. Identifica e descarta outliers (desvio > threshold da mediana)
   * 5. Verifica se há mínimo de concordantes para resultado confiável
   *
   * @param servers - Lista de servidores NTP com host, IP e método de resolução
   * @param queryFn - Função injetável para consultar cada servidor NTP
   * @returns Resultado da validação cruzada com mediana, outliers e confiabilidade
   * @see Requisitos 5.1, 5.2, 5.3, 5.4, 5.5, 5.7
   */
  async validate(
    servers: NTPServerInfo[],
    queryFn: NTPQueryFn,
  ): Promise<CrossValidationResult> {
    // Consultar todos os servidores em paralelo com timeout total
    const responses = await this.queryAllServers(servers, queryFn);

    // Sem respostas: retorna resultado não confiável
    if (responses.length === 0) {
      return {
        medianOffset: 0,
        responses: [],
        outliers: [],
        concordantCount: 0,
        reliable: false,
        blocked: false,
      };
    }

    // Calcular mediana dos offsets
    const offsets = responses.map((r) => r.offset);
    const medianOffset = NTPCrossValidator.calculateMedian(offsets);

    // Identificar outliers
    const serverOffsets = responses.map((r) => ({ server: r.server, offset: r.offset }));
    const outlierDetails = NTPCrossValidator.identifyOutliers(
      serverOffsets,
      medianOffset,
      this.config.outlierThresholdMs,
    );

    // Separar outliers das respostas concordantes
    const outlierServers = new Set(outlierDetails.map((o) => o.server));
    const outlierResponses = responses.filter((r) => outlierServers.has(r.server));
    const concordantResponses = responses.filter((r) => !outlierServers.has(r.server));
    const concordantCount = concordantResponses.length;

    // Determinar confiabilidade e bloqueio
    const reliable = concordantCount >= this.config.minConcordant;
    const blocked = Math.abs(medianOffset) > BLOCK_THRESHOLD_MS;

    return {
      medianOffset,
      responses,
      outliers: outlierResponses,
      concordantCount,
      reliable,
      blocked,
    };
  }

  /**
   * Consulta todos os servidores em paralelo com timeout total.
   *
   * Usa Promise.allSettled() para consultar cada servidor individualmente
   * e Promise.race() para impor o timeout total da validação.
   *
   * @param servers - Lista de servidores NTP
   * @param queryFn - Função de consulta NTP injetável
   * @returns Array de respostas bem-sucedidas (servidores que falharam são ignorados)
   */
  private async queryAllServers(
    servers: NTPServerInfo[],
    queryFn: NTPQueryFn,
  ): Promise<NTPServerResponse[]> {
    // Criar promise individual para cada servidor com timeout individual
    const serverPromises = servers.map((server) =>
      this.queryWithTimeout(server, queryFn),
    );

    // Aplicar timeout total via Promise.race()
    const settled = await Promise.race([
      Promise.allSettled(serverPromises),
      this.createTotalTimeout(servers.length),
    ]);

    // Extrair respostas bem-sucedidas
    const responses: NTPServerResponse[] = [];
    for (const result of settled) {
      if (result.status === 'fulfilled' && result.value !== null) {
        responses.push(result.value);
      }
    }

    return responses;
  }

  /**
   * Consulta um servidor NTP individual com timeout.
   *
   * Envolve a queryFn com um timeout individual por servidor.
   * Se o timeout expirar, retorna null (servidor ignorado).
   *
   * @param server - Informações do servidor NTP
   * @param queryFn - Função de consulta NTP injetável
   * @returns NTPServerResponse ou null se timeout/erro
   */
  private queryWithTimeout(
    server: NTPServerInfo,
    queryFn: NTPQueryFn,
  ): Promise<NTPServerResponse | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve(null);
      }, this.config.serverTimeoutMs);

      queryFn(server.ip, this.config.serverTimeoutMs)
        .then((result) => {
          clearTimeout(timer);
          resolve({
            server: server.host,
            offset: result.offset,
            roundTripMs: result.roundTripMs,
            resolutionMethod: server.resolutionMethod as 'doh' | 'hardcoded' | 'os_dns',
          });
        })
        .catch(() => {
          clearTimeout(timer);
          resolve(null);
        });
    });
  }

  /**
   * Cria promise de timeout total que resolve com array de resultados "rejeitados".
   *
   * Quando o timeout total expira, retorna um array de PromiseSettledResult
   * com status 'rejected' para cada servidor pendente, permitindo que
   * Promise.race() retorne as respostas já recebidas.
   *
   * @param serverCount - Número de servidores para gerar resultados de timeout
   * @returns Promise que resolve após totalTimeoutMs com resultados vazios
   */
  private createTotalTimeout(
    serverCount: number,
  ): Promise<PromiseSettledResult<NTPServerResponse | null>[]> {
    return new Promise((resolve) => {
      setTimeout(() => {
        // Retorna array de resultados "fulfilled" com null para cada servidor
        // que não respondeu a tempo — serão filtrados na extração
        const timeoutResults: PromiseSettledResult<NTPServerResponse | null>[] =
          Array.from({ length: serverCount }, () => ({
            status: 'fulfilled' as const,
            value: null,
          }));
        resolve(timeoutResults);
      }, this.config.totalTimeoutMs);
    });
  }

  /**
   * Calcula a mediana de um array de números.
   *
   * Para arrays com número ímpar de elementos, retorna o valor central.
   * Para arrays com número par, retorna a média dos dois valores centrais.
   * Função pura, sem efeitos colaterais.
   *
   * @param values - Array de números (deve ter pelo menos 1 elemento)
   * @returns Valor da mediana
   * @throws Error se o array estiver vazio
   * @see Requisito 5.2
   */
  static calculateMedian(values: number[]): number {
    if (values.length === 0) {
      throw new Error('Não é possível calcular mediana de array vazio');
    }

    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);

    if (sorted.length % 2 === 0) {
      // Par: média dos dois valores centrais
      return (sorted[mid - 1] + sorted[mid]) / 2;
    }

    // Ímpar: valor central
    return sorted[mid];
  }

  /**
   * Identifica outliers dado um array de offsets e a mediana.
   *
   * Um offset é considerado outlier se seu desvio absoluto em relação
   * à mediana exceder o threshold configurado (padrão: 500ms).
   *
   * @param offsets - Array de objetos com servidor e offset
   * @param median - Valor da mediana calculada
   * @param thresholdMs - Limiar de desvio em milissegundos
   * @returns Array de outliers com servidor, offset e desvio da mediana
   * @see Requisito 5.3
   */
  static identifyOutliers(
    offsets: Array<{ server: string; offset: number }>,
    median: number,
    thresholdMs: number,
  ): Array<{ server: string; offset: number; deviationFromMedian: number }> {
    return offsets
      .map((entry) => ({
        server: entry.server,
        offset: entry.offset,
        deviationFromMedian: Math.abs(entry.offset - median),
      }))
      .filter((entry) => entry.deviationFromMedian > thresholdMs);
  }
}
