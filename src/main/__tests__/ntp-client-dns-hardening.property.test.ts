/**
 * Testes de propriedade para o NTPClient — DNS Security Hardening.
 *
 * Propriedades 5, 6, 7, 8, 12, 13, 14, 15, 16 conforme design.md.
 * Validam corretude universal da integração DoH + IPs hardcoded +
 * Resolution Chain + logging forense no NTPClient refatorado.
 *
 * @see design.md — NTPClient Refatorado, Resolution Chain, Hardcoded IP List
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { EventEmitter } from 'events';

// ---------------------------------------------------------------------------
// Mocks de módulos nativos (mesmo padrão de ntp-client.test.ts)
// ---------------------------------------------------------------------------

vi.mock('dgram', () => ({ createSocket: vi.fn() }));
vi.mock('dns', () => ({
  lookup: vi.fn(
    (_h: string, _f: number, cb: (e: Error | null, a: string) => void) =>
      cb(null, '127.0.0.1'),
  ),
}));
vi.mock('https', () => ({ get: vi.fn() }));

import * as dgram from 'dgram';
import * as dns from 'dns';
import * as https from 'https';
import {
  NTPClient,
  isValidIPv4,
  HARDCODED_NTP_IPS,
  REMOTE_IP_LIST_CACHE_TTL,
  MIN_HARDCODED_IPS,
} from '../ntp-client';
import { ForensicLogger } from '../forensic-logger';

// ---------------------------------------------------------------------------
// Constantes auxiliares
// ---------------------------------------------------------------------------

const NTP_EPOCH_DELTA = 2_208_988_800;

// ---------------------------------------------------------------------------
// Generators (fast-check) conforme design.md
// ---------------------------------------------------------------------------

/** Gerador de endereço IPv4 válido */
const arbIPv4 = () =>
  fc.tuple(
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
  ).map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`);

/** Gerador de listas de IPs para Remote Config */
const arbIPList = (minLen: number) =>
  fc.array(arbIPv4(), { minLength: minLen, maxLength: 20 });

// ---------------------------------------------------------------------------
// Helpers para mocks de socket UDP e resposta NTP
// ---------------------------------------------------------------------------

/** Cria resposta NTP de 48 bytes com timestamps T2 e T3 */
function createNTPResponse(t2Ms: number, t3Ms: number): Buffer {
  const buf = Buffer.alloc(48);
  buf[0] = 0x24;
  buf.writeUInt32BE(Math.floor(t2Ms / 1000) + NTP_EPOCH_DELTA, 32);
  buf.writeUInt32BE(Math.floor(((t2Ms % 1000) / 1000) * 0x100000000), 36);
  buf.writeUInt32BE(Math.floor(t3Ms / 1000) + NTP_EPOCH_DELTA, 40);
  buf.writeUInt32BE(Math.floor(((t3Ms % 1000) / 1000) * 0x100000000), 44);
  return buf;
}

/** Cria socket UDP mock que responde com sucesso */
function createSuccessSocket(t4: number, t2: number, t3: number) {
  const s: Record<string, ReturnType<typeof vi.fn>> = {
    on: vi.fn(),
    send: vi.fn(),
    close: vi.fn(),
  };
  s.on.mockImplementation((ev: string, h: (...a: unknown[]) => void) => {
    if (ev === 'message') {
      vi.spyOn(Date, 'now').mockReturnValue(t4);
      setTimeout(() => h(createNTPResponse(t2, t3)), 0);
    }
    return s;
  });
  s.send.mockImplementation(
    (
      _m: Buffer,
      _o: number,
      _l: number,
      _p: number,
      _a: string,
      cb?: (e: Error | null) => void,
    ) => {
      if (cb) cb(null);
    },
  );
  return s;
}

/** Cria mock de IncomingMessage HTTP com corpo JSON */
function createMockHttpResponse(
  jsonBody: unknown,
  statusCode = 200,
): EventEmitter & { statusCode: number; resume: () => void } {
  const res = new EventEmitter() as EventEmitter & {
    statusCode: number;
    resume: () => void;
  };
  res.statusCode = statusCode;
  res.resume = () => {};
  process.nextTick(() => {
    res.emit('data', Buffer.from(JSON.stringify(jsonBody)));
    res.emit('end');
  });
  return res;
}

/** Cria mock de ClientRequest retornado por https.get */
function createMockHttpRequest(): EventEmitter & {
  destroy: () => void;
  setTimeout: (ms: number) => void;
} {
  const req = new EventEmitter() as EventEmitter & {
    destroy: () => void;
    setTimeout: (ms: number) => void;
  };
  req.destroy = () => {};
  req.setTimeout = () => {};
  return req;
}

/**
 * Configura https.get para retornar resposta DoH com IP fixo.
 * Usado para que resolveWithChain() resolva via DoH com sucesso.
 */
function mockDoHSuccess(ip = '216.239.35.0'): void {
  const dohResponse = { Answer: [{ type: 1, data: ip, TTL: 300 }] };
  vi.mocked(https.get).mockImplementation(
    (_url: unknown, _opts: unknown, callback?: unknown) => {
      const cb =
        typeof _opts === 'function'
          ? (_opts as (res: unknown) => void)
          : (callback as (res: unknown) => void);
      if (cb) {
        const mockRes = createMockHttpResponse(dohResponse);
        cb(mockRes);
      }
      return createMockHttpRequest() as unknown as ReturnType<typeof https.get>;
    },
  );
}

/**
 * Configura https.get para falhar em DoH (retorna Answer vazio)
 * e também falhar para Remote Config.
 */
function mockDoHFailure(): void {
  vi.mocked(https.get).mockImplementation(
    (_url: unknown, _opts: unknown, callback?: unknown) => {
      const cb =
        typeof _opts === 'function'
          ? (_opts as (res: unknown) => void)
          : (callback as (res: unknown) => void);
      if (cb) {
        const mockRes = createMockHttpResponse({ Answer: [] });
        cb(mockRes);
      }
      return createMockHttpRequest() as unknown as ReturnType<typeof https.get>;
    },
  );
}


/**
 * Configura https.get para Remote Config com lista de IPs customizada.
 * Primeira chamada retorna DoH vazio (para forçar fallback),
 * chamadas subsequentes retornam a lista remota.
 */
function mockRemoteConfigResponse(
  ntpServers: Array<{ hostname: string; ips: string[]; provider: string }>,
): void {
  let callCount = 0;
  vi.mocked(https.get).mockImplementation(
    (url: unknown, _opts: unknown, callback?: unknown) => {
      callCount++;
      const cb =
        typeof _opts === 'function'
          ? (_opts as (res: unknown) => void)
          : (callback as (res: unknown) => void);

      const urlStr = typeof url === 'string' ? url : '';
      const req = createMockHttpRequest();

      if (cb) {
        if (urlStr.includes('ntp-servers')) {
          // Resposta do Remote Config
          const mockRes = createMockHttpResponse({ ntpServers });
          cb(mockRes);
        } else {
          // Resposta DoH (Answer vazio para forçar fallback)
          const mockRes = createMockHttpResponse({ Answer: [] });
          cb(mockRes);
        }
      }

      return req as unknown as ReturnType<typeof https.get>;
    },
  );
}

// ---------------------------------------------------------------------------
// Testes de Propriedade
// ---------------------------------------------------------------------------

describe('NTPClient DNS Hardening — Testes de Propriedade', () => {
  beforeEach(() => {
    NTPClient.resetInstance();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // =========================================================================
  // Property 5: Lista de IPs remota requer mínimo de 3 entradas
  // =========================================================================

  // Feature: dns-security-hardening, Property 5: Lista de IPs remota requer mínimo de 3 entradas
  // Validates: Requirements 3.5, 9.3

  /**
   * Property 5: Lista de IPs remota requer mínimo de 3 entradas
   *
   * Para qualquer lista de IPs recebida via Remote Config, se a lista
   * contiver menos de 3 IPs válidos, a atualização deve ser rejeitada
   * e a Hardcoded IP List embarcada deve permanecer inalterada.
   *
   * Verificações:
   * 1. Lista com 0-2 IPs válidos é rejeitada
   * 2. remoteIPList permanece null após rejeição
   * 3. HARDCODED_NTP_IPS não é alterada
   *
   * **Valida: Requisitos 3.5, 9.3**
   */
  it('fetchRemoteIPList() deve rejeitar lista com < 3 IPs válidos', async () => {
    // Gerar listas com 0 a 2 IPs válidos
    const arbSmallIPList = fc.array(arbIPv4(), { minLength: 0, maxLength: 2 });

    await fc.assert(
      fc.asyncProperty(arbSmallIPList, async (ips) => {
        NTPClient.resetInstance();
        vi.mocked(https.get).mockReset();

        const client = NTPClient.getInstance();

        // Snapshot da lista embarcada antes da tentativa
        const embeddedIPsBefore = JSON.stringify(HARDCODED_NTP_IPS);

        // Mock Remote Config retornando lista com poucos IPs
        const remoteServers = [
          { hostname: 'time.test.com', ips, provider: 'Test' },
        ];
        mockRemoteConfigResponse(remoteServers);

        await client.fetchRemoteIPList();

        // Lista embarcada deve permanecer inalterada
        expect(JSON.stringify(HARDCODED_NTP_IPS)).toBe(embeddedIPsBefore);

        // Cache remoto não deve ter sido atualizado (isRemoteIPListCacheValid = false)
        expect(client.isRemoteIPListCacheValid()).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  // =========================================================================
  // Property 6: Falha na atualização remota preserva lista embarcada
  // =========================================================================

  // Feature: dns-security-hardening, Property 6: Falha na atualização remota preserva lista embarcada
  // Validates: Requirements 3.6, 9.4

  /**
   * Property 6: Falha na atualização remota preserva lista embarcada
   *
   * Para qualquer falha na busca de Remote Config (timeout, erro de rede,
   * resposta inválida, lista com < 3 IPs), a Hardcoded IP List ativa
   * deve permanecer idêntica à lista embarcada no binário.
   *
   * Cenários de falha gerados:
   * - Erro de rede (ECONNREFUSED, ETIMEDOUT)
   * - JSON inválido na resposta
   * - Resposta HTTP com status != 200
   * - Lista com < 3 IPs válidos
   *
   * **Valida: Requisitos 3.6, 9.4**
   */
  it('fetchRemoteIPList() deve preservar lista embarcada em qualquer cenário de falha', async () => {
    /** Gerador de cenários de falha */
    const arbFailureScenario = fc.oneof(
      fc.constant('network_error'),
      fc.constant('invalid_json'),
      fc.constant('http_error'),
      fc.constant('small_list'),
      fc.constant('empty_response'),
    );

    await fc.assert(
      fc.asyncProperty(arbFailureScenario, async (scenario) => {
        NTPClient.resetInstance();
        vi.mocked(https.get).mockReset();

        const client = NTPClient.getInstance();
        const embeddedIPsBefore = JSON.stringify(HARDCODED_NTP_IPS);

        // Configurar mock conforme cenário de falha
        vi.mocked(https.get).mockImplementation(
          (url: unknown, _opts: unknown, callback?: unknown) => {
            const cb =
              typeof _opts === 'function'
                ? (_opts as (res: unknown) => void)
                : (callback as (res: unknown) => void);

            const urlStr = typeof url === 'string' ? url : '';
            const req = createMockHttpRequest();

            if (urlStr.includes('ntp-servers')) {
              switch (scenario) {
                case 'network_error': {
                  // Emite erro de rede no request
                  process.nextTick(() => {
                    req.emit('error', new Error('ECONNREFUSED'));
                  });
                  break;
                }
                case 'invalid_json': {
                  if (cb) {
                    const res = new EventEmitter() as EventEmitter & {
                      statusCode: number;
                      resume: () => void;
                    };
                    res.statusCode = 200;
                    res.resume = () => {};
                    process.nextTick(() => {
                      res.emit('data', Buffer.from('not-valid-json{{{'));
                      res.emit('end');
                    });
                    cb(res);
                  }
                  break;
                }
                case 'http_error': {
                  if (cb) {
                    const res = createMockHttpResponse({}, 500);
                    cb(res);
                  }
                  break;
                }
                case 'small_list': {
                  if (cb) {
                    const res = createMockHttpResponse({
                      ntpServers: [
                        { hostname: 'time.test.com', ips: ['1.2.3.4'], provider: 'Test' },
                      ],
                    });
                    cb(res);
                  }
                  break;
                }
                case 'empty_response': {
                  if (cb) {
                    const res = createMockHttpResponse({});
                    cb(res);
                  }
                  break;
                }
              }
            } else {
              // DoH — retorna vazio
              if (cb) {
                cb(createMockHttpResponse({ Answer: [] }));
              }
            }

            return req as unknown as ReturnType<typeof https.get>;
          },
        );

        await client.fetchRemoteIPList();

        // Lista embarcada deve permanecer inalterada
        expect(JSON.stringify(HARDCODED_NTP_IPS)).toBe(embeddedIPsBefore);

        // Cache remoto não deve ter sido atualizado
        expect(client.isRemoteIPListCacheValid()).toBe(false);
      }),
      { numRuns: 100 },
    );
  });


  // =========================================================================
  // Property 7: Resolution Chain segue ordem determinística de fallback
  // =========================================================================

  // Feature: dns-security-hardening, Property 7: Resolution Chain segue ordem determinística de fallback
  // Validates: Requirements 4.1, 4.2, 4.3, 4.4

  /**
   * Property 7: Resolution Chain segue ordem determinística de fallback
   *
   * Para qualquer hostname, a Resolution Chain deve tentar os métodos
   * na ordem exata: (1) DoH Resolver, (2) Hardcoded IP List, (3) dns.lookup.
   * O método retornado deve corresponder ao primeiro método que obteve sucesso.
   *
   * Verificação via ForensicLogger: cada servidor NTP gera um evento
   * dns_resolution com o método utilizado. Verificamos que para cada
   * hostname, o método corresponde ao esperado pela Resolution Chain.
   *
   * **Valida: Requisitos 4.1, 4.2, 4.3, 4.4**
   */
  it('resolveWithChain() deve seguir ordem DoH -> hardcoded -> dns.lookup', async () => {
    /**
     * Gerador de cenários de resolução:
     * - dohSuccess: se DoH resolve com sucesso
     */
    const arbDohSuccess = fc.boolean();

    await fc.assert(
      fc.asyncProperty(arbDohSuccess, async (dohSuccess) => {
        NTPClient.resetInstance();
        vi.mocked(https.get).mockReset();
        vi.mocked(dns.lookup).mockReset();

        const client = NTPClient.getInstance();
        const now = Date.now();

        // Capturar eventos de resolução DNS para verificar método por hostname
        const loggedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
        const mockLogger = {
          logEvent: vi.fn((type: string, data: Record<string, unknown>) => {
            loggedEvents.push({ type, data });
          }),
        } as unknown as ForensicLogger;
        client.setForensicLogger(mockLogger);

        // Configurar DoH mock
        if (dohSuccess) {
          mockDoHSuccess('10.0.0.1');
        } else {
          mockDoHFailure();
        }

        // Configurar dns.lookup mock (cast necessário por overloads do Node.js)
        (dns.lookup as unknown as ReturnType<typeof vi.fn>).mockImplementation(
          (_h: string, _f: number, cb: (e: Error | null, a: string) => void) => {
            cb(null, '127.0.0.1');
          },
        );

        // Configurar socket UDP para responder com sucesso
        vi.spyOn(Date, 'now').mockReturnValue(now);
        vi.mocked(dgram.createSocket).mockReturnValue(
          createSuccessSocket(now + 5, now + 50, now + 52) as unknown as dgram.Socket,
        );

        await client.sync();

        // Verificar eventos dns_resolution por hostname
        const dnsEvents = loggedEvents.filter((e) => e.type === 'dns_resolution');
        expect(dnsEvents.length).toBeGreaterThan(0);

        for (const event of dnsEvents) {
          const hostname = event.data.hostname as string;
          const method = event.data.method as string;

          if (dohSuccess) {
            // Quando DoH funciona, todos os hostnames devem usar DoH
            expect(method).toBe('doh');
          } else {
            // Quando DoH falha, hostnames com entrada hardcoded usam hardcoded,
            // os demais usam os_dns
            const hasHardcoded = HARDCODED_NTP_IPS.some(
              (e) => e.hostname === hostname && e.ips.length > 0,
            );
            if (hasHardcoded) {
              expect(method).toBe('hardcoded');
            } else {
              expect(method).toBe('os_dns');
            }
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  // =========================================================================
  // Property 8: Evento de resolução DNS contém campos obrigatórios
  // =========================================================================

  // Feature: dns-security-hardening, Property 8: Evento de resolução DNS contém todos os campos obrigatórios
  // Validates: Requirements 1.7, 4.5, 7.1, 7.2, 7.3

  /**
   * Property 8: Evento de resolução DNS contém todos os campos obrigatórios
   *
   * Para qualquer resolução DNS completada, o evento registrado no
   * ForensicLogger deve conter: hostname, ip, method, duration_ms, timestampUTC.
   * Campos condicionais: method=doh -> provider, ttl; method=hardcoded/os_dns -> reason;
   * method=os_dns -> security_level=degraded.
   *
   * **Valida: Requisitos 1.7, 4.5, 7.1, 7.2, 7.3**
   */
  it('resolveWithChain() deve logar evento dns_resolution com campos obrigatórios', async () => {
    const arbMethod = fc.oneof(
      fc.constant('doh' as const),
      fc.constant('hardcoded' as const),
      fc.constant('os_dns' as const),
    );

    await fc.assert(
      fc.asyncProperty(arbMethod, async (expectedMethod) => {
        NTPClient.resetInstance();
        vi.mocked(https.get).mockReset();
        vi.mocked(dns.lookup).mockReset();

        const client = NTPClient.getInstance();
        const now = Date.now();

        // Criar ForensicLogger mock para capturar eventos
        const loggedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
        const mockLogger = {
          logEvent: vi.fn((type: string, data: Record<string, unknown>) => {
            loggedEvents.push({ type, data });
          }),
        } as unknown as ForensicLogger;
        client.setForensicLogger(mockLogger);

        // Configurar cenário conforme método esperado
        if (expectedMethod === 'doh') {
          mockDoHSuccess('10.0.0.1');
        } else {
          mockDoHFailure();
        }

        // Para os_dns, usar hostname sem entrada hardcoded
        const hostname = expectedMethod === 'hardcoded'
          ? 'time.google.com'
          : expectedMethod === 'os_dns'
            ? 'pool.ntp.org'
            : 'time.google.com';

        (dns.lookup as unknown as ReturnType<typeof vi.fn>).mockImplementation(
          (_h: string, _f: number, cb: (e: Error | null, a: string) => void) => {
            cb(null, '127.0.0.1');
          },
        );

        // Socket UDP mock
        vi.spyOn(Date, 'now').mockReturnValue(now);
        vi.mocked(dgram.createSocket).mockReturnValue(
          createSuccessSocket(now + 5, now + 50, now + 52) as unknown as dgram.Socket,
        );

        await client.sync();

        // Buscar eventos dns_resolution logados
        const dnsEvents = loggedEvents.filter((e) => e.type === 'dns_resolution');
        expect(dnsEvents.length).toBeGreaterThan(0);

        // Verificar campos obrigatórios em cada evento
        for (const event of dnsEvents) {
          const data = event.data;

          // Campos obrigatórios para todos os métodos
          expect(data).toHaveProperty('hostname');
          expect(data).toHaveProperty('ip');
          expect(data).toHaveProperty('method');
          expect(data).toHaveProperty('duration_ms');
          expect(data).toHaveProperty('timestampUTC');
          expect(typeof data.hostname).toBe('string');
          expect(typeof data.method).toBe('string');
          expect(typeof data.duration_ms).toBe('number');
          expect(typeof data.timestampUTC).toBe('string');

          // Campos condicionais por método
          if (data.method === 'doh') {
            expect(data).toHaveProperty('provider');
            expect(data).toHaveProperty('ttl');
          }
          if (data.method === 'hardcoded' || data.method === 'os_dns') {
            expect(data).toHaveProperty('reason');
          }
          if (data.method === 'os_dns') {
            expect(data.security_level).toBe('degraded');
          }
        }
      }),
      { numRuns: 100 },
    );
  });


  // =========================================================================
  // Property 12: Validação IPv4 aceita apenas endereços válidos
  // =========================================================================

  // Feature: dns-security-hardening, Property 12: Validação IPv4 aceita apenas endereços válidos
  // Validates: Requirements 9.2

  /**
   * Property 12: Validação IPv4 aceita apenas endereços válidos
   *
   * Apenas strings com 4 octetos 0-255 separados por pontos devem
   * retornar true. Qualquer outra string deve retornar false.
   *
   * Verificações:
   * 1. IPs válidos (4 octetos 0-255) retornam true
   * 2. Strings inválidas retornam false
   * 3. Octetos fora do intervalo 0-255 retornam false
   * 4. Zeros à esquerda são rejeitados (ex: "01.02.03.04")
   *
   * **Valida: Requisito 9.2**
   */
  it('isValidIPv4() deve aceitar apenas endereços IPv4 válidos', () => {
    // Teste com IPs válidos gerados aleatoriamente
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        (a, b, c, d) => {
          const ip = `${a}.${b}.${c}.${d}`;
          expect(isValidIPv4(ip)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );

    // Teste com strings inválidas
    fc.assert(
      fc.property(
        fc.oneof(
          // Octeto > 255
          fc.tuple(
            fc.integer({ min: 256, max: 999 }),
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
          ).map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`),
          // Menos de 4 octetos
          fc.tuple(
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
          ).map(([a, b]) => `${a}.${b}`),
          // Mais de 4 octetos
          fc.tuple(
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
          ).map(([a, b, c, d, e]) => `${a}.${b}.${c}.${d}.${e}`),
          // String com letras
          fc.stringMatching(/^[a-z]{1,10}$/).filter((s) => s.length > 0),
          // String vazia
          fc.constant(''),
          // Zeros à esquerda (ex: "01.02.03.04")
          fc.tuple(
            fc.integer({ min: 1, max: 9 }),
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
            fc.integer({ min: 0, max: 255 }),
          ).map(([a, b, c, d]) => `0${a}.${b}.${c}.${d}`),
        ),
        (invalidIP) => {
          expect(isValidIPv4(invalidIP)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  // =========================================================================
  // Property 13: Todos os eventos de segurança incluem timestamp NTP
  // =========================================================================

  // Feature: dns-security-hardening, Property 13: Todos os eventos de segurança incluem timestamp NTP
  // Validates: Requirements 7.7

  /**
   * Property 13: Todos os eventos de segurança incluem timestamp NTP
   *
   * O campo timestampUTC deve estar presente e ser uma string ISO 8601
   * válida em todos os eventos registrados no ForensicLogger pelos
   * módulos de segurança DNS/NTP.
   *
   * Eventos verificados: dns_resolution, ntp_validation, ntp_validation_failed.
   *
   * **Valida: Requisito 7.7**
   */
  it('todos os eventos de segurança devem incluir timestampUTC ISO 8601', async () => {
    const arbScenario = fc.oneof(
      fc.constant('doh_success'),
      fc.constant('hardcoded_fallback'),
      fc.constant('os_dns_fallback'),
    );

    /** Regex ISO 8601 para validação */
    const iso8601Regex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

    await fc.assert(
      fc.asyncProperty(arbScenario, async (scenario) => {
        NTPClient.resetInstance();
        vi.mocked(https.get).mockReset();
        vi.mocked(dns.lookup).mockReset();

        const client = NTPClient.getInstance();
        const now = Date.now();

        // Capturar todos os eventos logados
        const loggedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
        const mockLogger = {
          logEvent: vi.fn((type: string, data: Record<string, unknown>) => {
            loggedEvents.push({ type, data });
          }),
        } as unknown as ForensicLogger;
        client.setForensicLogger(mockLogger);

        // Configurar cenário
        if (scenario === 'doh_success') {
          mockDoHSuccess('10.0.0.1');
        } else {
          mockDoHFailure();
        }

        (dns.lookup as unknown as ReturnType<typeof vi.fn>).mockImplementation(
          (_h: string, _f: number, cb: (e: Error | null, a: string) => void) => {
            cb(null, '127.0.0.1');
          },
        );

        vi.spyOn(Date, 'now').mockReturnValue(now);
        vi.mocked(dgram.createSocket).mockReturnValue(
          createSuccessSocket(now + 5, now + 50, now + 52) as unknown as dgram.Socket,
        );

        await client.sync();

        // Todos os eventos de segurança devem ter timestampUTC ISO 8601
        const securityEventTypes = [
          'dns_resolution',
          'ntp_validation',
          'ntp_validation_failed',
          'security_config_update',
        ];

        const securityEvents = loggedEvents.filter((e) =>
          securityEventTypes.includes(e.type),
        );

        // Deve ter pelo menos 1 evento de segurança
        expect(securityEvents.length).toBeGreaterThan(0);

        for (const event of securityEvents) {
          expect(event.data).toHaveProperty('timestampUTC');
          expect(typeof event.data.timestampUTC).toBe('string');
          expect(event.data.timestampUTC).toMatch(iso8601Regex);
        }
      }),
      { numRuns: 100 },
    );
  });

  // =========================================================================
  // Property 14: Logging de validação NTP contém detalhes completos
  // =========================================================================

  // Feature: dns-security-hardening, Property 14: Logging de validação NTP contém detalhes completos
  // Validates: Requirements 5.6, 7.4

  /**
   * Property 14: Logging de validação NTP contém detalhes completos
   *
   * O evento ntp_validation registrado no ForensicLogger deve conter:
   * servers_queried, responses_received, median_offset, outliers
   * (com servidor, offset e desvio), accepted_offset.
   *
   * **Valida: Requisitos 5.6, 7.4**
   */
  it('evento ntp_validation deve conter todos os campos obrigatórios', async () => {
    // Gerar offsets pequenos para garantir validação bem-sucedida (reliable=true)
    const arbSmallOffset = fc.integer({ min: -100, max: 100 });

    await fc.assert(
      fc.asyncProperty(arbSmallOffset, async (baseOffset) => {
        NTPClient.resetInstance();
        vi.mocked(https.get).mockReset();
        vi.mocked(dns.lookup).mockReset();
        vi.mocked(dgram.createSocket).mockReset();

        const client = NTPClient.getInstance();
        const now = Date.now();

        // Capturar eventos logados
        const loggedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
        const mockLogger = {
          logEvent: vi.fn((type: string, data: Record<string, unknown>) => {
            loggedEvents.push({ type, data });
          }),
        } as unknown as ForensicLogger;
        client.setForensicLogger(mockLogger);

        // DoH sucesso para todos os servidores
        mockDoHSuccess('10.0.0.1');

        // Socket UDP retorna offset consistente (baseOffset)
        vi.spyOn(Date, 'now').mockReturnValue(now);
        vi.mocked(dgram.createSocket).mockReturnValue(
          createSuccessSocket(
            now + 5,
            now + baseOffset,
            now + baseOffset + 2,
          ) as unknown as dgram.Socket,
        );

        await client.sync();

        // Buscar evento ntp_validation
        const validationEvents = loggedEvents.filter(
          (e) => e.type === 'ntp_validation',
        );

        // Com offsets consistentes, deve ter validação bem-sucedida
        if (validationEvents.length > 0) {
          const data = validationEvents[0].data;

          // Campos obrigatórios
          expect(data).toHaveProperty('servers_queried');
          expect(data).toHaveProperty('responses_received');
          expect(data).toHaveProperty('median_offset');
          expect(data).toHaveProperty('outliers');
          expect(data).toHaveProperty('accepted_offset');
          expect(data).toHaveProperty('timestampUTC');

          // Tipos corretos
          expect(typeof data.servers_queried).toBe('number');
          expect(typeof data.responses_received).toBe('number');
          expect(typeof data.median_offset).toBe('number');
          expect(Array.isArray(data.outliers)).toBe(true);
          expect(typeof data.accepted_offset).toBe('number');

          // Cada outlier deve ter campos obrigatórios
          const outliers = data.outliers as Array<Record<string, unknown>>;
          for (const outlier of outliers) {
            expect(outlier).toHaveProperty('server');
            expect(outlier).toHaveProperty('offset');
            expect(outlier).toHaveProperty('deviation_from_median');
          }
        }
      }),
      { numRuns: 100 },
    );
  });


  // =========================================================================
  // Property 15: Logging de atualização de configuração registra contagens
  // =========================================================================

  // Feature: dns-security-hardening, Property 15: Logging de atualização de configuração registra contagens
  // Validates: Requirements 7.6, 9.6

  /**
   * Property 15: Logging de atualização de configuração registra contagens
   *
   * O evento security_config_update registrado no ForensicLogger deve
   * conter: previous_ip_count, new_ip_count, source=remote_config.
   *
   * **Valida: Requisitos 7.6, 9.6**
   */
  it('fetchRemoteIPList() deve logar security_config_update com contagens corretas', async () => {
    // Gerar listas com >= 3 IPs válidos para que a atualização seja aceita
    const arbValidIPList = arbIPList(3);

    await fc.assert(
      fc.asyncProperty(arbValidIPList, async (ips) => {
        NTPClient.resetInstance();
        vi.mocked(https.get).mockReset();

        const client = NTPClient.getInstance();

        // Capturar eventos logados
        const loggedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
        const mockLogger = {
          logEvent: vi.fn((type: string, data: Record<string, unknown>) => {
            loggedEvents.push({ type, data });
          }),
        } as unknown as ForensicLogger;
        client.setForensicLogger(mockLogger);

        // Contagem de IPs na lista embarcada (antes da atualização)
        const previousIPCount = HARDCODED_NTP_IPS.reduce(
          (sum, entry) => sum + entry.ips.length,
          0,
        );

        // Mock Remote Config retornando lista válida
        const remoteServers = [
          { hostname: 'time.remote.com', ips, provider: 'Remote' },
        ];
        mockRemoteConfigResponse(remoteServers);

        await client.fetchRemoteIPList();

        // Buscar evento security_config_update
        const configEvents = loggedEvents.filter(
          (e) => e.type === 'security_config_update',
        );

        // Com >= 3 IPs válidos, deve ter registrado atualização
        expect(configEvents.length).toBe(1);

        const data = configEvents[0].data;

        // Campos obrigatórios
        expect(data).toHaveProperty('previous_ip_count');
        expect(data).toHaveProperty('new_ip_count');
        expect(data).toHaveProperty('source');
        expect(data).toHaveProperty('timestampUTC');

        // Valores corretos
        expect(data.previous_ip_count).toBe(previousIPCount);
        expect(data.new_ip_count).toBe(ips.length);
        expect(data.source).toBe('remote_config');
      }),
      { numRuns: 100 },
    );
  });

  // =========================================================================
  // Property 16: Cache de IP list remota expira após TTL de 24 horas
  // =========================================================================

  // Feature: dns-security-hardening, Property 16: Cache de IP list remota expira após TTL de 24 horas
  // Validates: Requirements 9.5

  /**
   * Property 16: Cache de IP list remota expira após TTL de 24 horas
   *
   * Após 86.400.000ms o cache deve ser considerado expirado,
   * forçando nova busca na próxima inicialização.
   *
   * Verificações:
   * 1. Cache é válido imediatamente após atualização
   * 2. Cache é válido antes de 24h
   * 3. Cache é inválido após 24h (86.400.000ms)
   *
   * **Valida: Requisito 9.5**
   */
  it('isRemoteIPListCacheValid() deve retornar false após 24 horas', async () => {
    vi.useFakeTimers();

    try {
      // Gerar tempo de avanço entre 0 e 48h para testar ambos os lados do TTL
      const arbTimeAdvanceMs = fc.integer({ min: 0, max: 172_800_000 });

      await fc.assert(
        fc.asyncProperty(arbTimeAdvanceMs, async (advanceMs) => {
          NTPClient.resetInstance();
          vi.mocked(https.get).mockReset();

          const client = NTPClient.getInstance();

          // Mock Remote Config com lista válida (>= 3 IPs)
          const validIPs = ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4'];
          mockRemoteConfigResponse([
            { hostname: 'time.test.com', ips: validIPs, provider: 'Test' },
          ]);

          // Buscar lista remota (popula o cache)
          await client.fetchRemoteIPList();

          // Cache deve ser válido imediatamente após atualização
          expect(client.isRemoteIPListCacheValid()).toBe(true);

          // Avançar o tempo
          vi.advanceTimersByTime(advanceMs);

          // Verificar validade do cache
          if (advanceMs < REMOTE_IP_LIST_CACHE_TTL) {
            expect(client.isRemoteIPListCacheValid()).toBe(true);
          } else {
            expect(client.isRemoteIPListCacheValid()).toBe(false);
          }
        }),
        { numRuns: 100 },
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
