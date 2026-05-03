/**
 * Teste de propriedade para o DoHResolver.
 *
 * Property 1: Parsing de resposta DoH extrai IP e TTL corretamente
 * Para qualquer resposta JSON DoH válida contendo um campo `Answer`
 * com registros tipo A, o DoH Resolver deve extrair corretamente
 * o endereço IPv4 do campo `data` e o TTL inteiro do campo `TTL`,
 * retornando um DoHResult com os valores correspondentes.
 *
 * **Valida: Requisito 1.2**
 *
 * @see design.md — DoH Resolver interface
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';
import { EventEmitter } from 'events';

// Feature: dns-security-hardening, Property 1: Parsing de resposta DoH extrai IP e TTL corretamente
// Validates: Requirements 1.2

/**
 * Mock do módulo `https` nativo.
 * Simula respostas HTTP para que o DoHResolver não faça requisições reais.
 */
vi.mock('https', () => ({
  get: vi.fn(),
}));

import * as https from 'https';
import { DoHResolver } from '../doh-resolver';

/** Gerador de endereço IPv4 aleatório válido */
const arbIPv4 = () =>
  fc.tuple(
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
  ).map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`);

/** Gerador de resposta DoH JSON válida com registros tipo A */
const arbDoHResponse = fc.record({
  Answer: fc.array(
    fc.record({
      type: fc.constant(1),
      data: arbIPv4(),
      TTL: fc.integer({ min: 1, max: 86400 }),
    }),
    { minLength: 1, maxLength: 5 },
  ),
});

/**
 * Cria um mock de IncomingMessage que emite os dados JSON e finaliza.
 * Simula o comportamento do `https.get()` retornando uma resposta HTTP 200
 * com o corpo JSON fornecido.
 *
 * @param jsonBody - Objeto a ser serializado como corpo da resposta
 * @returns Objeto simulando IncomingMessage com eventos 'data' e 'end'
 */
function createMockResponse(jsonBody: unknown): EventEmitter & { statusCode: number; resume: () => void } {
  const res = new EventEmitter() as EventEmitter & { statusCode: number; resume: () => void };
  res.statusCode = 200;
  res.resume = () => {};

  // Emite dados de forma assíncrona para simular comportamento real do stream
  process.nextTick(() => {
    res.emit('data', Buffer.from(JSON.stringify(jsonBody)));
    res.emit('end');
  });

  return res;
}

/**
 * Cria um mock de ClientRequest retornado por `https.get()`.
 * Implementa os handlers de 'timeout' e 'error' necessários.
 */
function createMockRequest(): EventEmitter & { destroy: () => void } {
  const req = new EventEmitter() as EventEmitter & { destroy: () => void };
  req.destroy = () => {};
  return req;
}

describe('DoHResolver — Teste de Propriedade', () => {
  let resolver: DoHResolver;

  beforeEach(() => {
    resolver = new DoHResolver();
    resolver.clearCache();
    vi.restoreAllMocks();
  });

  /**
   * Property 1: Parsing de resposta DoH extrai IP e TTL corretamente
   *
   * Para qualquer resposta JSON DoH válida contendo registros tipo A,
   * o DoHResolver.resolve() deve extrair o IP do campo `data` e o TTL
   * do campo `TTL` do primeiro registro, retornando um DoHResult com
   * os valores correspondentes e o provedor correto.
   *
   * **Valida: Requisito 1.2**
   */
  it('resolve() deve extrair IP e TTL corretamente de qualquer resposta DoH válida', async () => {
    await fc.assert(
      fc.asyncProperty(arbDoHResponse, async (dohResponse) => {
        // Limpa cache para forçar nova consulta HTTPS
        resolver.clearCache();

        const mockReq = createMockRequest();

        // Configura o mock de https.get para retornar a resposta gerada
        vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
          const cb = callback as (res: unknown) => void;
          const mockRes = createMockResponse(dohResponse);
          cb(mockRes);
          return mockReq as unknown as ReturnType<typeof https.get>;
        });

        const result = await resolver.resolve('test.example.com');

        // O primeiro registro tipo A da resposta gerada
        const expectedRecord = dohResponse.Answer.find((r) => r.type === 1)!;

        // O resultado não deve ser null para respostas válidas com registros tipo A
        expect(result).not.toBeNull();
        expect(result!.ip).toBe(expectedRecord.data);
        expect(result!.ttl).toBe(expectedRecord.TTL);
        // Cloudflare é o provedor primário (primeiro na lista)
        expect(result!.provider).toBe('cloudflare');
      }),
      { numRuns: 100 },
    );
  });

  // Feature: dns-security-hardening, Property 2: DNS Cache round-trip
  // Validates: Requirements 2.1, 2.2

  /**
   * Property 2: DNS Cache round-trip
   *
   * Para qualquer hostname e IP armazenados no DNS Cache com TTL válido
   * (não expirado), uma consulta subsequente pelo mesmo hostname deve
   * retornar exatamente o mesmo IP sem realizar nova consulta HTTPS
   * ao DoH Provider.
   *
   * **Valida: Requisitos 2.1, 2.2**
   */
  it('resolve() deve retornar IP do cache sem nova consulta HTTPS (round-trip)', async () => {
    const arbHostname = fc.stringMatching(/^[a-z][a-z0-9.-]{2,50}\.[a-z]{2,6}$/);

    await fc.assert(
      fc.asyncProperty(arbHostname, arbIPv4(), fc.integer({ min: 30, max: 3600 }), async (hostname, ip, ttl) => {
        // Limpa cache para estado inicial limpo
        resolver.clearCache();
        vi.mocked(https.get).mockReset();

        const mockReq = createMockRequest();

        // Primeira chamada: mock retorna o IP gerado (popula o cache)
        const dohResponse = { Answer: [{ type: 1, data: ip, TTL: ttl }] };
        vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
          const cb = callback as (res: unknown) => void;
          cb(createMockResponse(dohResponse));
          return mockReq as unknown as ReturnType<typeof https.get>;
        });

        const firstResult = await resolver.resolve(hostname);
        expect(firstResult).not.toBeNull();
        expect(firstResult!.ip).toBe(ip);

        // Reseta contagem de chamadas do mock para verificar cache hit
        vi.mocked(https.get).mockClear();

        // Segunda chamada: deve retornar do cache sem chamar https.get
        const secondResult = await resolver.resolve(hostname);

        // Mesmo IP retornado (round-trip)
        expect(secondResult).not.toBeNull();
        expect(secondResult!.ip).toBe(ip);

        // https.get NÃO deve ter sido chamado (cache hit)
        expect(https.get).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });

  // Feature: dns-security-hardening, Property 3: DNS Cache expira entradas com TTL vencido
  // Validates: Requirements 2.3

  /**
   * Property 3: DNS Cache expira entradas com TTL vencido
   *
   * Para qualquer entrada no DNS Cache cujo TTL tenha expirado
   * (tempo atual > expiresAt), uma consulta pelo hostname deve
   * retornar null (cache miss), forçando nova resolução via DoH Provider.
   *
   * **Validates: Requirements 2.3**
   */
  it('getCachedEntry() deve retornar null após expiração do TTL', async () => {
    vi.useFakeTimers();

    try {
      const arbHostname = fc.stringMatching(/^[a-z][a-z0-9.-]{2,50}\.[a-z]{2,6}$/);

      await fc.assert(
        fc.asyncProperty(
          arbHostname,
          arbIPv4(),
          fc.integer({ min: 30, max: 3600 }),
          async (hostname, ip, ttl) => {
            // Limpa cache para estado inicial limpo
            resolver.clearCache();
            vi.mocked(https.get).mockReset();

            const mockReq = createMockRequest();

            // Mock retorna o IP gerado com o TTL gerado (popula o cache)
            const dohResponse = { Answer: [{ type: 1, data: ip, TTL: ttl }] };
            vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
              const cb = callback as (res: unknown) => void;
              cb(createMockResponse(dohResponse));
              return mockReq as unknown as ReturnType<typeof https.get>;
            });

            // Resolve para popular o cache
            const result = await resolver.resolve(hostname);
            expect(result).not.toBeNull();
            expect(result!.ip).toBe(ip);

            // Verifica que o cache contém a entrada antes da expiração
            const cachedBefore = resolver.getCachedEntry(hostname);
            expect(cachedBefore).not.toBeNull();
            expect(cachedBefore!.ip).toBe(ip);

            // O TTL é clamped entre 30s e 3600s pelo resolver
            const clampedTTL = Math.max(30, Math.min(3600, ttl));

            // Avança o tempo para além do TTL (expiresAt = Date.now() + clampedTTL * 1000)
            vi.advanceTimersByTime(clampedTTL * 1000 + 1);

            // Após expiração, getCachedEntry() deve retornar null (cache miss)
            const cachedAfter = resolver.getCachedEntry(hostname);
            expect(cachedAfter).toBeNull();
          },
        ),
        { numRuns: 100 },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  // Feature: dns-security-hardening, Property 4: TTL é clamped entre mínimo e máximo
  // Validates: Requirements 2.4, 2.5

  /**
   * Property 4: TTL é clamped entre mínimo e máximo
   *
   * Para qualquer TTL retornado por um DoH Provider, o TTL efetivo
   * armazenado no DNS Cache deve ser `clamp(ttl, 30, 3600)` — ou seja,
   * no mínimo 30 segundos e no máximo 3600 segundos.
   *
   * **Validates: Requirements 2.4, 2.5**
   */
  it('clampTTL() deve retornar clamp(ttl, 30, 3600) para qualquer TTL', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100000 }), (ttl) => {
        const result = resolver.clampTTL(ttl);
        const expected = Math.max(30, Math.min(3600, ttl));

        expect(result).toBe(expected);

        // Invariantes explícitas: resultado nunca abaixo do mínimo nem acima do máximo
        expect(result).toBeGreaterThanOrEqual(30);
        expect(result).toBeLessThanOrEqual(3600);
      }),
      { numRuns: 100 },
    );
  });
});
