/**
 * Testes unitários para o NTPCrossValidator.
 *
 * Valida cenários específicos de consulta paralela, timeout,
 * descarte de outliers e bloqueio por offset excessivo.
 *
 * @see Requisitos 5.1, 5.7
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  NTPCrossValidator,
  type NTPQueryFn,
  type NTPServerInfo,
  OUTLIER_THRESHOLD_MS,
  TOTAL_VALIDATION_TIMEOUT_MS,
} from '../ntp-cross-validator';

/**
 * Cria lista de servidores NTP fictícios para testes.
 *
 * @param count - Número de servidores a gerar
 * @returns Array de NTPServerInfo com hosts e IPs sequenciais
 */
function createServers(count: number): NTPServerInfo[] {
  return Array.from({ length: count }, (_, i) => ({
    host: `server-${i}.ntp.org`,
    ip: `10.0.0.${i + 1}`,
    resolutionMethod: 'doh',
  }));
}

/**
 * Cria queryFn que retorna offsets pré-definidos por índice de IP.
 *
 * @param offsets - Array de offsets em ms, indexado pela ordem dos servidores
 * @param roundTripMs - Tempo de round-trip simulado (padrão: 50ms)
 * @returns NTPQueryFn mockada
 */
function createQueryFn(offsets: number[], roundTripMs = 50): NTPQueryFn {
  return async (ip: string, _timeoutMs: number) => {
    const index = parseInt(ip.split('.').pop()!, 10) - 1;
    return { offset: offsets[index], roundTripMs };
  };
}

describe('NTPCrossValidator — Testes Unitários', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ---------------------------------------------------------------
  // Req 5.1: Mínimo 3 servidores consultados em paralelo
  // ---------------------------------------------------------------
  describe('Consulta paralela de servidores (Req 5.1)', () => {
    it('deve consultar todos os servidores fornecidos em paralelo', async () => {
      const servers = createServers(4);
      const calledIPs: string[] = [];

      const queryFn: NTPQueryFn = async (ip, _timeout) => {
        calledIPs.push(ip);
        return { offset: 100, roundTripMs: 30 };
      };

      const validator = new NTPCrossValidator();
      const promise = validator.validate(servers, queryFn);
      await vi.advanceTimersByTimeAsync(100);
      await promise;

      // Verifica que todos os 4 servidores foram consultados
      expect(calledIPs).toHaveLength(4);
      expect(calledIPs).toContain('10.0.0.1');
      expect(calledIPs).toContain('10.0.0.2');
      expect(calledIPs).toContain('10.0.0.3');
      expect(calledIPs).toContain('10.0.0.4');
    });

    it('deve funcionar com exatamente 3 servidores', async () => {
      const servers = createServers(3);
      const offsets = [100, 120, 110];
      const queryFn = createQueryFn(offsets);

      const validator = new NTPCrossValidator();
      const promise = validator.validate(servers, queryFn);
      await vi.advanceTimersByTimeAsync(100);
      const result = await promise;

      expect(result.responses).toHaveLength(3);
      expect(result.reliable).toBe(true);
    });
  });

  // ---------------------------------------------------------------
  // Req 5.7: Timeout total de 5s
  // ---------------------------------------------------------------
  describe('Timeout total de 5s (Req 5.7)', () => {
    it('deve retornar antes do timeout total quando servidores demoram demais', async () => {
      const servers = createServers(3);

      // queryFn que nunca resolve (simula servidores travados)
      const queryFn: NTPQueryFn = () =>
        new Promise(() => {
          /* nunca resolve */
        });

      const validator = new NTPCrossValidator();
      const promise = validator.validate(servers, queryFn);

      // Avança o tempo além do timeout total (5s)
      await vi.advanceTimersByTimeAsync(TOTAL_VALIDATION_TIMEOUT_MS + 100);
      const result = await promise;

      // Deve retornar resultado não confiável (nenhuma resposta recebida)
      expect(result.reliable).toBe(false);
      expect(result.responses).toHaveLength(0);
      expect(result.medianOffset).toBe(0);
    });

    it('deve usar respostas recebidas antes do timeout total', async () => {
      const servers = createServers(3);
      let callCount = 0;

      // Primeiro servidor responde rápido, outros dois nunca respondem
      const queryFn: NTPQueryFn = (ip) => {
        callCount++;
        if (ip === '10.0.0.1') {
          return Promise.resolve({ offset: 200, roundTripMs: 30 });
        }
        return new Promise(() => {
          /* nunca resolve */
        });
      };

      const validator = new NTPCrossValidator();
      const promise = validator.validate(servers, queryFn);

      // Avança além do timeout total
      await vi.advanceTimersByTimeAsync(TOTAL_VALIDATION_TIMEOUT_MS + 100);
      const result = await promise;

      // Apenas 1 resposta — insuficiente para reliable=true (mínimo 2 concordantes)
      expect(callCount).toBe(3);
      expect(result.responses).toHaveLength(1);
      expect(result.responses[0].offset).toBe(200);
      expect(result.reliable).toBe(false);
    });
  });

  // ---------------------------------------------------------------
  // Edge case: Todas as consultas falhando
  // ---------------------------------------------------------------
  describe('Todas as consultas falhando (edge case)', () => {
    it('deve retornar reliable=false e medianOffset=0 quando todas falham', async () => {
      const servers = createServers(3);

      // queryFn que sempre rejeita
      const queryFn: NTPQueryFn = async () => {
        throw new Error('Conexão recusada');
      };

      const validator = new NTPCrossValidator();
      const promise = validator.validate(servers, queryFn);
      await vi.advanceTimersByTimeAsync(100);
      const result = await promise;

      expect(result.reliable).toBe(false);
      expect(result.medianOffset).toBe(0);
      expect(result.responses).toHaveLength(0);
      expect(result.outliers).toHaveLength(0);
      expect(result.concordantCount).toBe(0);
      expect(result.blocked).toBe(false);
    });
  });

  // ---------------------------------------------------------------
  // Outliers descartados corretamente
  // ---------------------------------------------------------------
  describe('Descarte de outliers', () => {
    it('deve descartar outlier quando desvio > 500ms da mediana', async () => {
      const servers = createServers(3);
      // Offsets: [100, 100, 5000] — mediana = 100, desvio do terceiro = 4900ms
      const offsets = [100, 100, 5000];
      const queryFn = createQueryFn(offsets);

      const validator = new NTPCrossValidator();
      const promise = validator.validate(servers, queryFn);
      await vi.advanceTimersByTimeAsync(100);
      const result = await promise;

      // O terceiro servidor (offset 5000) deve ser outlier
      expect(result.outliers).toHaveLength(1);
      expect(result.outliers[0].offset).toBe(5000);
      expect(result.concordantCount).toBe(2);
      expect(result.reliable).toBe(true);
      // Mediana dos 3 offsets [100, 100, 5000] = 100
      expect(result.medianOffset).toBe(100);
    });
  });

  // ---------------------------------------------------------------
  // Resultado blocked quando offset > 30s
  // ---------------------------------------------------------------
  describe('Bloqueio por offset excessivo (> 30s)', () => {
    it('deve retornar blocked=true quando mediana excede 30s', async () => {
      const servers = createServers(3);
      // Todos com offset de 35000ms (35s) — mediana = 35000
      const offsets = [35000, 35000, 35000];
      const queryFn = createQueryFn(offsets);

      const validator = new NTPCrossValidator();
      const promise = validator.validate(servers, queryFn);
      await vi.advanceTimersByTimeAsync(100);
      const result = await promise;

      expect(result.blocked).toBe(true);
      expect(result.medianOffset).toBe(35000);
      // Todos concordantes (desvio 0 entre si)
      expect(result.concordantCount).toBe(3);
      expect(result.reliable).toBe(true);
    });

    it('deve retornar blocked=false quando mediana está dentro de 30s', async () => {
      const servers = createServers(3);
      const offsets = [100, 150, 120];
      const queryFn = createQueryFn(offsets);

      const validator = new NTPCrossValidator();
      const promise = validator.validate(servers, queryFn);
      await vi.advanceTimersByTimeAsync(100);
      const result = await promise;

      expect(result.blocked).toBe(false);
      expect(result.reliable).toBe(true);
    });
  });
});
