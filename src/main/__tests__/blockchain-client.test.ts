/**
 * Testes unitários para BlockchainClient.
 *
 * Cobre os requisitos 9.1–9.6:
 * - Timestamp anchor na Optimism com validação de desvio NTP (9.1, 9.2)
 * - Registro de Merkle Root na Optimism (9.3)
 * - Replicação paralela em Polygon e Arbitrum (9.4)
 * - Resiliência: retry, backoff exponencial, congestionamento, fallback assíncrono (9.5, 9.6)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BlockchainClient,
  type IBlockchainForensicLogger,
  type IBlockchainNTPClient,
  type BlockchainClientConfig,
} from '../blockchain-client';

// ─── Setup global ───────────────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const mockForensicLogger: IBlockchainForensicLogger = { logEvent: vi.fn() };
const mockNTPClient: IBlockchainNTPClient = {
  getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
};
const config: BlockchainClientConfig = { apiBaseUrl: 'https://your-api-gateway.example.com' };

/** Mock do getAccessToken — retorna JWT simulado */
const mockGetAccessToken = vi.fn().mockResolvedValue('jwt-token-mock');

/** Cria resposta fetch simulada com status e corpo JSON */
function mockResponse(status: number, body: Record<string, unknown>) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/** Corpo padrão de resposta confirmada */
const confirmedBody = (overrides?: Record<string, unknown>) => ({
  txHash: '0x' + 'a'.repeat(64),
  status: 'confirmed',
  blockTimestamp: '2025-01-15T10:30:02.000Z',
  ...overrides,
});

let client: BlockchainClient;

beforeEach(() => {
  vi.clearAllMocks();
  client = new BlockchainClient({
    forensicLogger: mockForensicLogger,
    ntpClient: mockNTPClient,
    config,
    getAccessToken: mockGetAccessToken,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── Testes ─────────────────────────────────────────────────────

describe('BlockchainClient', () => {
  // ─── Timestamp Anchor ───────────────────────────────────────

  describe('registerTimestampAnchor', () => {
    it('deve registrar timestamp anchor com sucesso e retornar txHash e blockTimestamp', async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(200, confirmedBody()));

      const resultado = await client.registerTimestampAnchor('0xabc123', 'captura-001');

      expect(resultado.status).toBe('confirmed');
      expect(resultado.txHash).toBe('0x' + 'a'.repeat(64));
      expect(resultado.blockTimestamp).toBe('2025-01-15T10:30:02.000Z');
      expect(mockFetch).toHaveBeenCalledWith(
        'https://your-api-gateway.example.com/v1/evidence/timestamp-anchor',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            pisaInitHash: '0xabc123',
            captureId: 'captura-001',
            ntpTimestamp: '2025-01-15T10:30:00.000Z',
            network: 'optimism',
          }),
        }),
      );
    });

    it('deve retornar driftWarning = false quando desvio < 5s', async () => {
      // blockTimestamp 2s após NTP → desvio = 2000ms < 5000ms
      mockFetch.mockResolvedValueOnce(
        mockResponse(200, confirmedBody({ blockTimestamp: '2025-01-15T10:30:02.000Z' })),
      );

      const resultado = await client.registerTimestampAnchor('0xabc', 'cap-002');

      expect(resultado.driftWarning).toBe(false);
      expect(resultado.ntpBlockchainDriftMs).toBe(2000);
    });

    it('deve retornar driftWarning = true quando desvio > 5s (red flag forense)', async () => {
      // blockTimestamp 10s após NTP → desvio = 10000ms > 5000ms
      mockFetch.mockResolvedValueOnce(
        mockResponse(200, confirmedBody({ blockTimestamp: '2025-01-15T10:30:10.000Z' })),
      );

      const resultado = await client.registerTimestampAnchor('0xabc', 'cap-003');

      expect(resultado.driftWarning).toBe(true);
      expect(resultado.ntpBlockchainDriftMs).toBe(10000);
    });
  });

  // ─── Registro de Merkle Root ────────────────────────────────

  describe('registerMerkleRoot', () => {
    it('deve registrar Merkle Root na Optimism com status confirmed', async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(200, confirmedBody()));

      const resultado = await client.registerMerkleRoot('0xmerkle123', 'cap-004');

      expect(resultado.status).toBe('confirmed');
      expect(resultado.network).toBe('optimism');
      expect(resultado.txHash).toBe('0x' + 'a'.repeat(64));
      expect(mockFetch).toHaveBeenCalledWith(
        'https://your-api-gateway.example.com/v1/evidence/register',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            merkleRoot: '0xmerkle123',
            captureId: 'cap-004',
            network: 'optimism',
          }),
        }),
      );
    });
  });

  // ─── Replicação Multi-chain ─────────────────────────────────

  describe('replicateToSecondaryChains', () => {
    it('deve replicar em paralelo para Polygon e Arbitrum com sucesso', async () => {
      mockFetch
        .mockResolvedValueOnce(mockResponse(200, confirmedBody()))
        .mockResolvedValueOnce(mockResponse(200, confirmedBody()));

      const resultado = await client.replicateToSecondaryChains('0xmerkle', 'cap-005');

      expect(resultado.polygon.status).toBe('confirmed');
      expect(resultado.polygon.network).toBe('polygon');
      expect(resultado.arbitrum.status).toBe('confirmed');
      expect(resultado.arbitrum.network).toBe('arbitrum');
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('deve tratar falha em uma rede sem afetar a outra', async () => {
      mockFetch
        .mockResolvedValueOnce(mockResponse(200, confirmedBody()))
        .mockResolvedValueOnce(mockResponse(500, { error: 'Internal Server Error' }));

      const resultado = await client.replicateToSecondaryChains('0xmerkle', 'cap-006');

      // Uma rede confirmada, outra delegada ao assíncrono
      const redes = [resultado.polygon, resultado.arbitrum];
      const confirmada = redes.find((r) => r.status === 'confirmed');
      const delegada = redes.find((r) => r.status === 'async_delegated');

      expect(confirmada).toBeDefined();
      expect(delegada).toBeDefined();
    });
  });

  // ─── Resiliência ──────────────────────────────────────────────

  describe('resiliência', () => {
    it('deve retornar async_delegated quando backend retorna 5xx', async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(502, { error: 'Bad Gateway' }));

      const resultado = await client.registerMerkleRoot('0xmerkle', 'cap-007');

      expect(resultado.status).toBe('async_delegated');
    });

    it('deve retornar async_delegated quando fetch lança TypeError (erro de rede)', async () => {
      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      const resultado = await client.registerMerkleRoot('0xmerkle', 'cap-008');

      expect(resultado.status).toBe('async_delegated');
      expect(resultado.error).toContain('Failed to fetch');
    });

    it('deve fazer retry após erro 4xx e ter sucesso na segunda tentativa', async () => {
      mockFetch
        .mockResolvedValueOnce(mockResponse(400, { error: 'Bad Request' }))
        .mockResolvedValueOnce(mockResponse(200, confirmedBody()));

      // Acelera o backoff para não esperar 2s reais
      vi.useFakeTimers();
      const promise = client.registerMerkleRoot('0xmerkle', 'cap-009');
      // Avança o timer do backoff (2s para primeira tentativa)
      await vi.advanceTimersByTimeAsync(2000);
      const resultado = await promise;

      expect(resultado.status).toBe('confirmed');
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('deve tratar HTTP 429 (congestionamento) e ter sucesso após polling', async () => {
      vi.useFakeTimers();

      // Primeira chamada: 429 (congestionada)
      // Polling dentro do handleCongestion: sucesso
      mockFetch
        .mockResolvedValueOnce(mockResponse(429, {}))
        .mockResolvedValueOnce(mockResponse(200, confirmedBody()));

      const promise = client.registerMerkleRoot('0xmerkle', 'cap-010');

      // Avança 5s para o primeiro poll do handleCongestion
      await vi.advanceTimersByTimeAsync(5000);

      const resultado = await promise;

      expect(resultado.status).toBe('confirmed');
    });

    it('deve retornar status failed após 3 tentativas falharem', async () => {
      mockFetch
        .mockResolvedValueOnce(mockResponse(400, { error: 'Erro 1' }))
        .mockResolvedValueOnce(mockResponse(400, { error: 'Erro 2' }))
        .mockResolvedValueOnce(mockResponse(400, { error: 'Erro 3' }));

      vi.useFakeTimers();
      const promise = client.registerMerkleRoot('0xmerkle', 'cap-011');

      // Avança backoff: 2s (tentativa 1→2) + 4s (tentativa 2→3)
      await vi.advanceTimersByTimeAsync(2000);
      await vi.advanceTimersByTimeAsync(4000);

      const resultado = await promise;

      expect(resultado.status).toBe('failed');
      expect(resultado.error).toBeDefined();
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });
  });

  // ─── Timestamping Imediato (decisão dinâmica de custo) ──────

  describe('registerImmediateTimestamp', () => {
    /** Gas estimate padrão com Polygon como mais barata */
    const gasEstimateBarata = {
      cheapestNetwork: 'polygon',
      cheapestCostBRL: 0.05,
      networks: [
        { network: 'polygon', gasPriceGwei: 30, estimatedCostBRL: 0.05 },
        { network: 'optimism', gasPriceGwei: 0.01, estimatedCostBRL: 0.08 },
        { network: 'arbitrum', gasPriceGwei: 0.1, estimatedCostBRL: 0.07 },
      ],
      ethBrlRate: 15000,
      maticBrlRate: 3.5,
      timestamp: '2025-01-15T10:30:00.000Z',
    };

    /** Gas estimate com custo acima do limiar (R$0,11) */
    const gasEstimateCara = {
      cheapestNetwork: 'optimism',
      cheapestCostBRL: 0.25,
      networks: [
        { network: 'polygon', gasPriceGwei: 200, estimatedCostBRL: 0.35 },
        { network: 'optimism', gasPriceGwei: 0.5, estimatedCostBRL: 0.25 },
        { network: 'arbitrum', gasPriceGwei: 0.8, estimatedCostBRL: 0.30 },
      ],
      ethBrlRate: 15000,
      maticBrlRate: 3.5,
      timestamp: '2025-01-15T10:30:00.000Z',
    };

    it('deve usar blockchain quando gas <= R$0,10', async () => {
      // 1a chamada: gas-estimate (GET)
      // 2a chamada: timestamp blockchain (POST)
      mockFetch
        .mockResolvedValueOnce(mockResponse(200, gasEstimateBarata))
        .mockResolvedValueOnce(mockResponse(200, {
          txHash: '0x' + 'b'.repeat(64),
          status: 'confirmed',
          costBRL: 0.048,
        }));

      const resultado = await client.registerImmediateTimestamp('0xmerkle', 'cap-100');

      expect(resultado.provider).toBe('blockchain');
      expect(resultado.network).toBe('polygon');
      expect(resultado.status).toBe('confirmed');
      expect(resultado.txHash).toBe('0x' + 'b'.repeat(64));
      expect(resultado.strategy.provider).toBe('blockchain');
      expect(resultado.strategy.network).toBe('polygon');

      // Verifica que chamou gas-estimate e depois timestamp
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch).toHaveBeenNthCalledWith(1,
        'https://your-api-gateway.example.com/v1/evidence/gas-estimate',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(mockFetch).toHaveBeenNthCalledWith(2,
        'https://your-api-gateway.example.com/v1/evidence/timestamp',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"network":"polygon"'),
        }),
      );
    });

    it('deve usar SERPRO quando gas > R$0,10', async () => {
      // 1a chamada: gas-estimate (GET) — custo alto
      // 2a chamada: timestamp-serpro (POST)
      mockFetch
        .mockResolvedValueOnce(mockResponse(200, gasEstimateCara))
        .mockResolvedValueOnce(mockResponse(200, {
          timestampToken: 'MIIBxjCBrwIBAT...',
          status: 'confirmed',
          costBRL: 0,
        }));

      const resultado = await client.registerImmediateTimestamp('0xmerkle', 'cap-101');

      expect(resultado.provider).toBe('serpro');
      expect(resultado.network).toBeUndefined();
      expect(resultado.status).toBe('confirmed');
      expect(resultado.serproTimestampToken).toBe('MIIBxjCBrwIBAT...');
      expect(resultado.strategy.provider).toBe('serpro');

      expect(mockFetch).toHaveBeenNthCalledWith(2,
        'https://your-api-gateway.example.com/v1/evidence/timestamp-serpro',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('deve usar SERPRO como fallback quando gas-estimate falha', async () => {
      // 1a chamada: gas-estimate falha (500)
      // 2a chamada: timestamp-serpro (POST)
      mockFetch
        .mockResolvedValueOnce(mockResponse(500, { error: 'Internal Server Error' }))
        .mockResolvedValueOnce(mockResponse(200, {
          timestampToken: 'MIIBxjCBrwIBAT...',
          status: 'confirmed',
          costBRL: 0,
        }));

      const resultado = await client.registerImmediateTimestamp('0xmerkle', 'cap-102');

      expect(resultado.provider).toBe('serpro');
      expect(resultado.strategy.reason).toContain('indisponível');
    });

    it('deve usar SERPRO como fallback quando gas-estimate lança erro de rede', async () => {
      // 1a chamada: gas-estimate — erro de rede
      // 2a chamada: timestamp-serpro (POST)
      mockFetch
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(mockResponse(200, {
          timestampToken: 'token123',
          status: 'confirmed',
          costBRL: 0,
        }));

      const resultado = await client.registerImmediateTimestamp('0xmerkle', 'cap-103');

      expect(resultado.provider).toBe('serpro');
      expect(resultado.status).toBe('confirmed');
    });

    it('deve selecionar a rede mais barata entre as 3 opções', async () => {
      // Arbitrum é a mais barata neste cenário
      const gasEstimateArbitrum = {
        ...gasEstimateBarata,
        cheapestNetwork: 'arbitrum',
        cheapestCostBRL: 0.03,
        networks: [
          { network: 'polygon', gasPriceGwei: 50, estimatedCostBRL: 0.09 },
          { network: 'optimism', gasPriceGwei: 0.02, estimatedCostBRL: 0.07 },
          { network: 'arbitrum', gasPriceGwei: 0.01, estimatedCostBRL: 0.03 },
        ],
      };

      mockFetch
        .mockResolvedValueOnce(mockResponse(200, gasEstimateArbitrum))
        .mockResolvedValueOnce(mockResponse(200, {
          txHash: '0x' + 'c'.repeat(64),
          status: 'confirmed',
          costBRL: 0.03,
        }));

      const resultado = await client.registerImmediateTimestamp('0xmerkle', 'cap-104');

      expect(resultado.provider).toBe('blockchain');
      expect(resultado.network).toBe('arbitrum');
      expect(resultado.costBRL).toBe(0.03);
    });

    it('deve usar blockchain quando custo é exatamente R$0,10 (abaixo do limiar R$0,11)', async () => {
      const gasEstimateLimiar = {
        ...gasEstimateBarata,
        cheapestCostBRL: 0.10,
      };

      mockFetch
        .mockResolvedValueOnce(mockResponse(200, gasEstimateLimiar))
        .mockResolvedValueOnce(mockResponse(200, {
          txHash: '0x' + 'd'.repeat(64),
          status: 'confirmed',
          costBRL: 0.10,
        }));

      const resultado = await client.registerImmediateTimestamp('0xmerkle', 'cap-105');

      expect(resultado.provider).toBe('blockchain');
    });

    it('deve usar SERPRO quando custo é R$0,11 (acima do limiar)', async () => {
      const gasEstimateAcimaLimiar = {
        ...gasEstimateBarata,
        cheapestCostBRL: 0.11,
      };

      mockFetch
        .mockResolvedValueOnce(mockResponse(200, gasEstimateAcimaLimiar))
        .mockResolvedValueOnce(mockResponse(200, {
          timestampToken: 'token-serpro',
          status: 'confirmed',
          costBRL: 0,
        }));

      const resultado = await client.registerImmediateTimestamp('0xmerkle', 'cap-106');

      expect(resultado.provider).toBe('serpro');
    });

    it('deve registrar estratégia completa no resultado para auditoria', async () => {
      mockFetch
        .mockResolvedValueOnce(mockResponse(200, gasEstimateBarata))
        .mockResolvedValueOnce(mockResponse(200, {
          txHash: '0x' + 'e'.repeat(64),
          status: 'confirmed',
          costBRL: 0.05,
        }));

      const resultado = await client.registerImmediateTimestamp('0xmerkle', 'cap-107');

      expect(resultado.strategy).toBeDefined();
      expect(resultado.strategy.provider).toBe('blockchain');
      expect(resultado.strategy.network).toBe('polygon');
      expect(resultado.strategy.estimatedCostBRL).toBe(0.05);
      expect(resultado.strategy.reason).toContain('polygon');
      expect(resultado.strategy.reason).toContain('R$');
    });
  });

  // ─── getGasEstimate ─────────────────────────────────────────

  describe('getGasEstimate', () => {
    it('deve retornar estimativa de gas válida', async () => {
      const gasData = {
        cheapestNetwork: 'polygon',
        cheapestCostBRL: 0.05,
        networks: [
          { network: 'polygon', gasPriceGwei: 30, estimatedCostBRL: 0.05 },
        ],
        ethBrlRate: 15000,
        maticBrlRate: 3.5,
        timestamp: '2025-01-15T10:30:00.000Z',
      };

      mockFetch.mockResolvedValueOnce(mockResponse(200, gasData));

      const resultado = await client.getGasEstimate();

      expect(resultado.cheapestNetwork).toBe('polygon');
      expect(resultado.cheapestCostBRL).toBe(0.05);
      expect(resultado.networks).toHaveLength(1);
    });

    it('deve lançar erro quando backend retorna resposta inválida', async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(200, { invalid: true }));

      await expect(client.getGasEstimate()).rejects.toThrow('Resposta inválida');
    });

    it('deve lançar erro quando backend retorna HTTP erro', async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(503, { error: 'Service Unavailable' }));

      await expect(client.getGasEstimate()).rejects.toThrow('HTTP 503');
    });
  });

  // ─── Autenticação JWT ─────────────────────────────────────────

  describe('autenticação JWT', () => {
    it('deve enviar header Authorization com Bearer token em todas as requisições', async () => {
      mockFetch.mockResolvedValueOnce(mockResponse(200, confirmedBody()));

      await client.registerMerkleRoot('0xmerkle', 'cap-auth-1');

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            'Authorization': 'Bearer jwt-token-mock',
            'Content-Type': 'application/json',
          }),
        }),
      );
    });

    it('deve enviar header Authorization no GET de gas-estimate', async () => {
      const gasData = {
        cheapestNetwork: 'polygon',
        cheapestCostBRL: 0.05,
        networks: [{ network: 'polygon', gasPriceGwei: 30, estimatedCostBRL: 0.05 }],
        ethBrlRate: 15000,
        maticBrlRate: 3.5,
        timestamp: '2025-01-15T10:30:00.000Z',
      };

      mockFetch.mockResolvedValueOnce(mockResponse(200, gasData));

      await client.getGasEstimate();

      expect(mockFetch).toHaveBeenCalledWith(
        'https://your-api-gateway.example.com/v1/evidence/gas-estimate',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            'Authorization': 'Bearer jwt-token-mock',
          }),
        }),
      );
    });

    it('deve enviar requisição sem Authorization quando token é null', async () => {
      mockGetAccessToken.mockResolvedValueOnce(null);
      mockFetch.mockResolvedValueOnce(mockResponse(200, confirmedBody()));

      await client.registerMerkleRoot('0xmerkle', 'cap-auth-2');

      const callHeaders = mockFetch.mock.calls[0][1].headers;
      expect(callHeaders).not.toHaveProperty('Authorization');
      expect(callHeaders).toHaveProperty('Content-Type', 'application/json');
    });
  });
});
