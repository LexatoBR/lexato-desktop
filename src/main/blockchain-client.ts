/**
 * BlockchainClient — Registra hashes em múltiplas blockchains via Backend Lexato.
 *
 * Arquitetura multi-chain:
 * 1. Início da captura: timestamp anchor na Optimism (mais barata)
 *    - Compara block.timestamp com NTP para validação forense
 * 2. Fim da captura: Merkle Root na Optimism (prova primária)
 * 3. Pós-aprovação: replicação em Polygon e Arbitrum One (redundância)
 *
 * O desktop NÃO interage diretamente com as blockchains. Toda comunicação
 * é feita via Backend Lexato, que assina as transações com chave privada
 * armazenada no AWS Secrets Manager.
 *
 * Estratégia de resiliência:
 * - Retry com até 3 tentativas e backoff exponencial
 * - Espera de até 60s se blockchain congestionada (HTTP 429)
 * - Fallback para processamento assíncrono se backend indisponível
 * - Se falhar após 3 tentativas, prossegue com upload e registra falha
 *
 * @module blockchain-client
 * @see Requisitos 9.1, 9.2, 9.3, 9.4, 9.5, 9.6
 */

// ─── Tipos e interfaces ─────────────────────────────────────────

/** Redes blockchain suportadas */
export type BlockchainNetwork = 'optimism' | 'polygon' | 'arbitrum';

/** Interface do ForensicLogger utilizada pelo BlockchainClient */
export interface IBlockchainForensicLogger {
  logEvent(type: string, data: Record<string, unknown>): void;
}

/** Interface do NTPClient utilizada pelo BlockchainClient */
export interface IBlockchainNTPClient {
  getAdjustedTimestamp(): string;
}

/** Configuração do BlockchainClient */
export interface BlockchainClientConfig {
  /** URL base da API do Backend Lexato */
  apiBaseUrl: string;
  /** Timeout padrão para requisições em milissegundos (padrão: 30000) */
  timeout?: number;
}

/** Dependências injetáveis do BlockchainClient */
export interface BlockchainClientDeps {
  forensicLogger: IBlockchainForensicLogger;
  ntpClient: IBlockchainNTPClient;
  config: BlockchainClientConfig;
  /** Função para obter token JWT de autenticação (retorna null se não autenticado) */
  getAccessToken?: () => Promise<string | null>;
}

/** Resultado do timestamp anchor (início da captura) */
export interface TimestampAnchorResult {
  /** Hash da transação na Optimism */
  txHash?: string;
  /** Timestamp do bloco na blockchain (ISO 8601) */
  blockTimestamp?: string;
  /** Desvio em milissegundos entre NTP e block.timestamp */
  ntpBlockchainDriftMs?: number;
  /** true se desvio > 5s (red flag forense) */
  driftWarning: boolean;
  /** Status do registro */
  status: 'confirmed' | 'pending' | 'async_delegated' | 'failed';
  /** Mensagem de erro, se houver */
  error?: string;
}

/** Resultado do registro de Merkle Root (prova primária) */
export interface RegistrationResult {
  /** Hash da transação na blockchain */
  txHash?: string;
  /** Rede onde foi registrado */
  network: BlockchainNetwork;
  /** Status do registro */
  status: 'confirmed' | 'pending' | 'async_delegated' | 'failed';
  /** Mensagem de erro, se houver */
  error?: string;
}

/** Resultado da replicação pós-aprovação */
export interface ReplicationResult {
  polygon: RegistrationResult;
  arbitrum: RegistrationResult;
}

/** Estimativa de gas para uma rede específica */
export interface NetworkGasEstimate {
  network: string;
  gasPriceGwei: number;
  estimatedCostBRL: number;
}

/** Resultado da estimativa de gas multi-chain */
export interface GasEstimateResult {
  cheapestNetwork: string;
  cheapestCostBRL: number;
  networks: NetworkGasEstimate[];
  ethBrlRate: number;
  maticBrlRate: number;
  timestamp: string;
}

/** Estratégia de timestamping escolhida */
export interface TimestampStrategy {
  provider: 'blockchain' | 'serpro';
  network?: string;
  estimatedCostBRL?: number;
  reason: string;
}

/** Resultado do timestamping imediato (decisão dinâmica blockchain vs SERPRO) */
export interface ImmediateTimestampResult {
  provider: 'blockchain' | 'serpro';
  network?: string;
  status: 'confirmed' | 'pending' | 'async_delegated' | 'failed';
  txHash?: string;
  serproTimestampToken?: string;
  costBRL?: number;
  strategy: TimestampStrategy;
  error?: string;
}

/** Interface pública do BlockchainClient */
export interface IBlockchainClient {
  /** Registra timestamp anchor na Optimism no início da captura */
  registerTimestampAnchor(pisaInitHash: string, captureId: string): Promise<TimestampAnchorResult>;
  /** Registra Merkle Root na Optimism (prova primária) */
  registerMerkleRoot(merkleRoot: string, captureId: string): Promise<RegistrationResult>;
  /** Replica Merkle Root em Polygon e Arbitrum (pós-aprovação) */
  replicateToSecondaryChains(merkleRoot: string, captureId: string): Promise<ReplicationResult>;
  /** Consulta estimativa de gas nas redes suportadas */
  getGasEstimate(): Promise<GasEstimateResult>;
  /** Registra timestamp imediato com decisão dinâmica de custo (blockchain vs SERPRO) */
  registerImmediateTimestamp(merkleRoot: string, captureId: string): Promise<ImmediateTimestampResult>;
}

// ─── Constantes ─────────────────────────────────────────────────

const MAX_RETRIES = 3;
const CONGESTION_WAIT_MS = 60_000;
const CONGESTION_POLL_INTERVAL_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const RETRY_BACKOFF_BASE_MS = 2_000;
/** Limiar de desvio NTP vs blockchain para red flag forense (5 segundos) */
const DRIFT_WARNING_THRESHOLD_MS = 5_000;
/** Limiar de custo em BRL para decisão blockchain vs SERPRO (abaixo desse valor usa blockchain, a partir dele usa SERPRO) */
const GAS_COST_THRESHOLD_BRL = 0.11;

// ─── Funções auxiliares ─────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ─── Implementação ──────────────────────────────────────────────

/**
 * Cliente multi-chain para registro de hashes via Backend Lexato.
 *
 * @see Requisitos 9.1, 9.2, 9.3, 9.4, 9.5, 9.6
 */
export class BlockchainClient implements IBlockchainClient {
  private readonly forensicLogger: IBlockchainForensicLogger;
  private readonly ntpClient: IBlockchainNTPClient;
  private readonly apiBaseUrl: string;
  private readonly timeout: number;
  private readonly getAccessToken?: () => Promise<string | null>;

  constructor(deps: BlockchainClientDeps) {
    this.forensicLogger = deps.forensicLogger;
    this.ntpClient = deps.ntpClient;
    this.apiBaseUrl = deps.config.apiBaseUrl.replace(/\/+$/, '');
    this.timeout = deps.config.timeout ?? DEFAULT_TIMEOUT_MS;
    this.getAccessToken = deps.getAccessToken;
  }

  /**
   * Registra timestamp anchor na Optimism no início da captura.
   *
   * Envia hash do PISA init + timestamp NTP ao backend, que registra na Optimism.
   * Compara block.timestamp retornado com o timestamp NTP local para validação forense.
   * Desvio > 5s é registrado como red flag.
   *
   * @param pisaInitHash - Hash de inicialização do PISA (SHA-256 hex)
   * @param captureId - Identificador único da captura (UUID)
   */
  async registerTimestampAnchor(
    pisaInitHash: string,
    captureId: string,
  ): Promise<TimestampAnchorResult> {
    const ntpTimestamp = this.ntpClient.getAdjustedTimestamp();
    const url = `${this.apiBaseUrl}/v1/evidence/timestamp-anchor`;

    this.logEvent('blockchain_anchor', 'Iniciando timestamp anchor na Optimism', captureId);

    const result = await this.executeWithRetry<{
      txHash?: string;
      blockTimestamp?: string;
      status?: string;
      error?: string;
    }>(url, { pisaInitHash, captureId, ntpTimestamp, network: 'optimism' });

    if (result.status === 'failed' || result.status === 'async_delegated') {
      return {
        driftWarning: false,
        status: result.status as TimestampAnchorResult['status'],
        error: result.error,
        txHash: result.txHash,
      };
    }

    // Calcula desvio entre NTP e block.timestamp
    let ntpBlockchainDriftMs = 0;
    let driftWarning = false;

    if (result.blockTimestamp) {
      const ntpMs = new Date(ntpTimestamp).getTime();
      const blockMs = new Date(result.blockTimestamp).getTime();
      ntpBlockchainDriftMs = Math.abs(ntpMs - blockMs);
      driftWarning = ntpBlockchainDriftMs > DRIFT_WARNING_THRESHOLD_MS;

      if (driftWarning) {
        this.logEvent(
          'blockchain_anchor',
          `RED FLAG: Desvio NTP vs blockchain = ${ntpBlockchainDriftMs}ms (limiar: ${DRIFT_WARNING_THRESHOLD_MS}ms)`,
          captureId,
        );
      }
    }

    this.logEvent(
      'blockchain_anchor',
      `Timestamp anchor ${result.status}: txHash=${result.txHash}, desvio=${ntpBlockchainDriftMs}ms`,
      captureId,
    );

    return {
      txHash: result.txHash,
      blockTimestamp: result.blockTimestamp,
      ntpBlockchainDriftMs,
      driftWarning,
      status: (result.status === 'pending' ? 'pending' : 'confirmed') as TimestampAnchorResult['status'],
    };
  }

  /**
   * Registra Merkle Root na Optimism (prova primária, fim da captura).
   *
   * @param merkleRoot - Hash raiz da Merkle Tree (SHA-256 hex)
   * @param captureId - Identificador único da captura (UUID)
   */
  async registerMerkleRoot(
    merkleRoot: string,
    captureId: string,
  ): Promise<RegistrationResult> {
    const url = `${this.apiBaseUrl}/v1/evidence/register`;

    this.logEvent('blockchain_registered', 'Registrando Merkle Root na Optimism', captureId);

    const result = await this.executeWithRetry<{
      txHash?: string;
      status?: string;
      error?: string;
    }>(url, { merkleRoot, captureId, network: 'optimism' });

    const status = this.normalizeStatus(result.status);

    this.logEvent('blockchain_registered', `Registro Optimism ${status}: txHash=${result.txHash}`, captureId);

    return { txHash: result.txHash, network: 'optimism', status, error: result.error };
  }

  /**
   * Replica Merkle Root em Polygon e Arbitrum One (pós-aprovação).
   * Execução paralela e independente — falha em uma rede não afeta a outra.
   *
   * @param merkleRoot - Hash raiz da Merkle Tree (SHA-256 hex)
   * @param captureId - Identificador único da captura (UUID)
   */
  async replicateToSecondaryChains(
    merkleRoot: string,
    captureId: string,
  ): Promise<ReplicationResult> {
    const url = `${this.apiBaseUrl}/v1/evidence/replicate`;

    this.logEvent('blockchain_replicated', 'Replicando Merkle Root em Polygon e Arbitrum', captureId);

    const [polygon, arbitrum] = await Promise.all([
      this.registerOnNetwork(url, merkleRoot, captureId, 'polygon'),
      this.registerOnNetwork(url, merkleRoot, captureId, 'arbitrum'),
    ]);

    return { polygon, arbitrum };
  }

  /**
   * Consulta estimativa de gas nas redes suportadas via backend.
   *
   * @returns Estimativa com rede mais barata, custos por rede e taxas de câmbio
   * @throws Error se resposta inválida ou backend indisponível
   */
  async getGasEstimate(): Promise<GasEstimateResult> {
    const url = `${this.apiBaseUrl}/v1/evidence/gas-estimate`;
    const headers = await this.buildHeaders();

    const response = await fetchWithTimeout(
      url,
      { method: 'GET', headers },
      this.timeout,
    );

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await this.safeParseJson(response);
    if (!data || !data.cheapestNetwork || !data.networks) {
      throw new Error('Resposta inválida do backend');
    }

    return data as unknown as GasEstimateResult;
  }

  /**
   * Registra timestamp imediato com decisão dinâmica de custo.
   *
   * Consulta gas-estimate para determinar a rede mais barata.
   * Se custo <= R$0,10: usa blockchain na rede mais barata.
   * Se custo > R$0,10 ou gas-estimate indisponível: usa SERPRO (TSA RFC 3161).
   *
   * @param merkleRoot - Hash raiz da Merkle Tree (SHA-256 hex)
   * @param captureId - Identificador único da captura (UUID)
   */
  async registerImmediateTimestamp(
    merkleRoot: string,
    captureId: string,
  ): Promise<ImmediateTimestampResult> {
    // Tenta obter estimativa de gas para decisão de custo
    let gasEstimate: GasEstimateResult | null = null;
    try {
      gasEstimate = await this.getGasEstimate();
    } catch {
      // Gas-estimate indisponível — fallback para SERPRO
      this.logEvent('timestamp_strategy', 'Gas-estimate indisponível, usando SERPRO como fallback', captureId);
    }

    // Decide provedor com base no custo: abaixo de R$0,11 usa blockchain, a partir de R$0,11 usa SERPRO
    if (gasEstimate && gasEstimate.cheapestCostBRL < GAS_COST_THRESHOLD_BRL) {
      return this.executeBlockchainTimestamp(merkleRoot, captureId, gasEstimate);
    }

    // Custo acima do limiar ou gas-estimate indisponível — usa SERPRO
    const reason = gasEstimate
      ? `Custo blockchain R$${gasEstimate.cheapestCostBRL.toFixed(2)} acima do limiar R$${GAS_COST_THRESHOLD_BRL.toFixed(2)}`
      : 'Gas-estimate indisponível, SERPRO como fallback';

    return this.executeSerproTimestamp(merkleRoot, captureId, reason);
  }

  // ─── Métodos privados ───────────────────────────────────────

  /** Registra em uma rede específica */
  private async registerOnNetwork(
    url: string,
    merkleRoot: string,
    captureId: string,
    network: BlockchainNetwork,
  ): Promise<RegistrationResult> {
    const result = await this.executeWithRetry<{
      txHash?: string;
      status?: string;
      error?: string;
    }>(url, { merkleRoot, captureId, network });

    const status = this.normalizeStatus(result.status);

    this.logEvent('blockchain_replicated', `Replicação ${network} ${status}: txHash=${result.txHash}`, captureId);

    return { txHash: result.txHash, network, status, error: result.error };
  }

  /**
   * Executa timestamp via blockchain na rede mais barata.
   * Chamado quando custo estimado <= limiar (R$0,10).
   */
  private async executeBlockchainTimestamp(
    merkleRoot: string,
    captureId: string,
    gasEstimate: GasEstimateResult,
  ): Promise<ImmediateTimestampResult> {
    const network = gasEstimate.cheapestNetwork;
    const url = `${this.apiBaseUrl}/v1/evidence/timestamp`;
    const headers = await this.buildHeaders();

    this.logEvent('timestamp_strategy', `Usando blockchain (${network}) — custo estimado R$${gasEstimate.cheapestCostBRL.toFixed(2)}`, captureId);

    try {
      const response = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ merkleRoot, captureId, network }),
        },
        this.timeout,
      );

      if (response.ok) {
        const data = await this.safeParseJson(response);
        return {
          provider: 'blockchain',
          network,
          status: (data?.status as ImmediateTimestampResult['status']) ?? 'confirmed',
          txHash: data?.txHash as string | undefined,
          costBRL: (data?.costBRL as number | undefined) ?? gasEstimate.cheapestCostBRL,
          strategy: {
            provider: 'blockchain',
            network,
            estimatedCostBRL: gasEstimate.cheapestCostBRL,
            reason: `Rede ${network} selecionada — custo R$${gasEstimate.cheapestCostBRL.toFixed(2)}`,
          },
        };
      }

      // Falha no blockchain — fallback para SERPRO
      return this.executeSerproTimestamp(merkleRoot, captureId, `Blockchain ${network} retornou HTTP ${response.status}`);
    } catch {
      return this.executeSerproTimestamp(merkleRoot, captureId, 'Erro de rede ao registrar na blockchain');
    }
  }

  /**
   * Executa timestamp via SERPRO (TSA RFC 3161).
   * Usado quando custo blockchain excede limiar ou como fallback.
   */
  private async executeSerproTimestamp(
    merkleRoot: string,
    captureId: string,
    reason: string,
  ): Promise<ImmediateTimestampResult> {
    const url = `${this.apiBaseUrl}/v1/evidence/timestamp-serpro`;
    const headers = await this.buildHeaders();

    this.logEvent('timestamp_serpro', `Usando SERPRO — motivo: ${reason}`, captureId);

    try {
      const response = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ merkleRoot, captureId }),
        },
        this.timeout,
      );

      if (response.ok) {
        const data = await this.safeParseJson(response);
        return {
          provider: 'serpro',
          status: (data?.status as ImmediateTimestampResult['status']) ?? 'confirmed',
          serproTimestampToken: data?.timestampToken as string | undefined,
          costBRL: (data?.costBRL as number | undefined) ?? 0,
          strategy: {
            provider: 'serpro',
            reason,
          },
        };
      }

      return {
        provider: 'serpro',
        status: 'failed',
        error: `SERPRO retornou HTTP ${response.status}`,
        strategy: { provider: 'serpro', reason },
      };
    } catch (err) {
      return {
        provider: 'serpro',
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
        strategy: { provider: 'serpro', reason },
      };
    }
  }

  /**
   * Constrói headers HTTP com autenticação JWT quando disponível.
   * Se getAccessToken não foi fornecido ou retorna null, omite Authorization.
   */
  private async buildHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };

    if (this.getAccessToken) {
      const token = await this.getAccessToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }

    return headers;
  }

  /**
   * Executa requisição com retry, backoff exponencial e tratamento de congestionamento.
   * Retorna resultado parcial em caso de falha (nunca lança exceção).
   */
  private async executeWithRetry<T extends Record<string, unknown>>(
    url: string,
    body: Record<string, unknown>,
  ): Promise<T & { status: string; error?: string }> {
    let lastError: string | undefined;
    const headers = await this.buildHeaders();

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          },
          this.timeout,
        );

        // Blockchain congestionada — aguarda até 60s
        if (response.status === 429) {
          const congestionResult = await this.handleCongestion<T>(url, body);
          if (congestionResult) return congestionResult;
          lastError = 'Timeout de 60s aguardando blockchain descongestionada';
          continue;
        }

        // Backend indisponível (5xx) — delega ao assíncrono
        if (response.status >= 500) {
          return { status: 'async_delegated', error: `Backend retornou HTTP ${response.status}` } as T & { status: string; error: string };
        }

        // Erro do cliente (4xx exceto 429)
        if (response.status >= 400) {
          const errorBody = await this.safeParseJson(response);
          lastError = String(errorBody?.error ?? `HTTP ${response.status}`);
          continue;
        }

        // Sucesso
        const data = await this.safeParseJson(response);
        if (!data) {
          lastError = 'Resposta inválida do backend';
          continue;
        }

        return data as T & { status: string };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);

        if (this.isNetworkError(err)) {
          return { status: 'async_delegated', error: lastError } as T & { status: string; error: string };
        }
      }

      // Backoff exponencial entre tentativas
      if (attempt < MAX_RETRIES) {
        await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
      }
    }

    // Falhou após todas as tentativas
    this.logEvent('blockchain_registered', `Falhou após ${MAX_RETRIES} tentativas: ${lastError}`, '');

    return { status: 'failed', error: lastError } as T & { status: string; error: string };
  }

  /** Trata blockchain congestionada: polling até 60s */
  private async handleCongestion<T extends Record<string, unknown>>(
    url: string,
    body: Record<string, unknown>,
  ): Promise<(T & { status: string }) | null> {
    this.logEvent('blockchain_registered', 'Blockchain congestionada (429). Aguardando até 60s...', '');

    const deadline = Date.now() + CONGESTION_WAIT_MS;
    const headers = await this.buildHeaders();

    while (Date.now() < deadline) {
      await sleep(CONGESTION_POLL_INTERVAL_MS);

      try {
        const response = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          },
          this.timeout,
        );

        if (response.status === 429) continue;

        if (response.status >= 500) {
          return { status: 'async_delegated', error: `HTTP ${response.status}` } as unknown as T & { status: string };
        }

        if (response.ok) {
          const data = await this.safeParseJson(response);
          if (data) return data as T & { status: string };
        }
      } catch {
        return { status: 'async_delegated', error: 'Erro de rede durante espera de congestionamento' } as unknown as T & { status: string };
      }
    }

    return null; // Timeout — caller continua retry loop
  }

  /** Normaliza status retornado pelo backend */
  private normalizeStatus(status?: string): RegistrationResult['status'] {
    if (status === 'confirmed') return 'confirmed';
    if (status === 'pending') return 'pending';
    if (status === 'async_delegated') return 'async_delegated';
    if (status === 'failed') return 'failed';
    return 'confirmed';
  }

  /** Verifica se o erro é de rede */
  private isNetworkError(err: unknown): boolean {
    if (err instanceof TypeError) return true;
    if (err instanceof DOMException && err.name === 'AbortError') return true;
    if (err instanceof Error && err.message.includes('fetch')) return true;
    return false;
  }

  /** Parse seguro do JSON da resposta */
  private async safeParseJson(response: Response): Promise<Record<string, unknown> | null> {
    try {
      return (await response.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  /**
   * Registra evento no ForensicLogger com nome de evento dinâmico.
   *
   * @param eventName - Nome do evento real (ex: 'blockchain_anchor', 'blockchain_registered',
   *                    'blockchain_replicated', 'timestamp_serpro')
   * @param details - Detalhes descritivos da operação
   * @param captureId - Identificador da captura (UUID)
   */
  private logEvent(eventName: string, details: string, captureId: string): void {
    this.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.ntpClient.getAdjustedTimestamp(),
      event: eventName,
      details: captureId ? `[${captureId}] ${details}` : details,
    });
  }
}
