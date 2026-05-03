/**
 * Testes unitários — Coletores de enriquecimento forense.
 *
 * Verifica comportamentos dos coletores em `forensic-enrichment-collector.ts`:
 * - RDAP preferencial com fallback WHOIS (Req 4.2)
 * - Timeout de 5s na consulta RDAP/WHOIS (Req 4.3)
 * - DNS falha registra `status: "failed"` (Req 5.2)
 * - IP resolver falha registra `"unavailable"` (Req 2.3)
 *
 * @module forensic-enrichment-collector.unit.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos externos ─────────────────────────────────

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getLocale: () => 'pt-BR',
  },
  screen: {
    getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }),
  },
}));

const mockResolve4 = vi.fn();
const mockResolve6 = vi.fn();
const mockResolveMx = vi.fn();
const mockResolveTxt = vi.fn();
const mockResolveNs = vi.fn();
const mockResolveSoa = vi.fn();
const mockResolveCaa = vi.fn();

vi.mock('dns', () => ({
  promises: {
    resolve4: (...args: unknown[]) => mockResolve4(...args),
    resolve6: (...args: unknown[]) => mockResolve6(...args),
    resolveMx: (...args: unknown[]) => mockResolveMx(...args),
    resolveTxt: (...args: unknown[]) => mockResolveTxt(...args),
    resolveNs: (...args: unknown[]) => mockResolveNs(...args),
    resolveSoa: (...args: unknown[]) => mockResolveSoa(...args),
    resolveCaa: (...args: unknown[]) => mockResolveCaa(...args),
  },
  lookup: vi.fn(),
}));

/** Comportamento configurável do Socket mock por teste */
let socketBehavior: 'error' | 'hang' | 'default' = 'default';

vi.mock('net', async () => {
  const { EventEmitter } = await vi.importActual<typeof import('events')>('events');

  class MockSocket extends EventEmitter {
    connect(_port: number, _host: string, cb?: () => void) {
      if (socketBehavior === 'error') {
        setTimeout(() => this.emit('error', new Error('ECONNREFUSED')), 5);
      } else if (socketBehavior === 'hang') {
        // Nunca emite nada — simula timeout
      } else if (cb) {
        setTimeout(() => cb(), 5);
      }
      return this;
    }
    write() { return true; }
    destroy() { this.removeAllListeners(); }
  }

  return { Socket: MockSocket };
});

const mockGetAdjustedTimestamp = vi.fn().mockReturnValue('2025-06-01T12:00:00.000Z');
const mockGetOffset = vi.fn().mockReturnValue(150);
const mockIsSynced = vi.fn().mockReturnValue(true);

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: () => ({
      getAdjustedTimestamp: mockGetAdjustedTimestamp,
      getOffset: mockGetOffset,
      isSynced: mockIsSynced,
      getLastValidationDetails: () => ({
        serverOffsets: [{ server: 'a.ntp.br' }],
        medianOffset: 145,
      }),
    }),
  },
}));

const mockGetToken = vi.fn();
const mockGetUserProfile = vi.fn();

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: () => ({
      getToken: mockGetToken,
      getUserProfile: mockGetUserProfile,
    }),
  },
}));

const mockResolveIP = vi.fn();

vi.mock('../ip-resolver', () => ({
  resolveIP: (...args: unknown[]) => mockResolveIP(...args),
}));

vi.mock('../observability-logger', () => ({
  createObservabilityLogger: vi.fn().mockReturnValue({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue('mock-span'),
    endOperation: vi.fn(),
  }),
}));

// ─── Import após mocks ─────────────────────────────────────────

import {
  collectDomainInfo,
  collectDnsResolution,
  collectEnrichmentData,
  _resetRdapBootstrapCache,
} from '../forensic-enrichment-collector';

// ─── Helpers ────────────────────────────────────────────────────

const originalFetch = globalThis.fetch;

function mockFetchResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
    headers: new Headers(),
  } as unknown as Response;
}

// ─── Testes ─────────────────────────────────────────────────────

describe('Coletores de Enriquecimento — Testes Unitários', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockGetAdjustedTimestamp.mockReturnValue('2025-06-01T12:00:00.000Z');
    mockIsSynced.mockReturnValue(true);
    socketBehavior = 'default';
    _resetRdapBootstrapCache();
    // Padrão: tipos adicionais rejeitam com ENODATA (não bloqueia A/AAAA)
    mockResolveMx.mockRejectedValue(new Error('ENODATA'));
    mockResolveTxt.mockRejectedValue(new Error('ENODATA'));
    mockResolveNs.mockRejectedValue(new Error('ENODATA'));
    mockResolveSoa.mockRejectedValue(new Error('ENODATA'));
    mockResolveCaa.mockRejectedValue(new Error('ENODATA'));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  // ─── 1. collectDomainInfo: RDAP preferencial com fallback WHOIS (Req 4.2) ───

  describe('collectDomainInfo — RDAP preferencial com fallback WHOIS', () => {
    it('RDAP sucesso retorna dados com source: "rdap"', async () => {
      vi.useRealTimers();

      const rdapResponse = {
        ldhName: 'example.com',
        events: [
          { eventAction: 'registration', eventDate: '2010-01-01T00:00:00Z' },
          { eventAction: 'expiration', eventDate: '2030-01-01T00:00:00Z' },
        ],
        nameservers: [
          { ldhName: 'ns1.example.com' },
          { ldhName: 'ns2.example.com' },
        ],
        entities: [
          {
            roles: ['registrar'],
            vcardArray: ['vcard', [['fn', {}, 'text', 'GoDaddy']]],
          },
        ],
        secureDNS: { delegationSigned: true },
      };

      // Primeiro fetch: bootstrap IANA (retorna vazio para cair no fallback rdap.org)
      // Segundo fetch: rdap.org com resposta RDAP válida
      globalThis.fetch = vi.fn()
        .mockResolvedValueOnce(mockFetchResponse({ services: [] }))
        .mockResolvedValueOnce(mockFetchResponse(rdapResponse));

      const result = await collectDomainInfo('example.com');

      expect(result.source).toBe('rdap');
      expect(result.status).toBe('available');
      expect(result.hostname).toBe('example.com');
      expect(result.registrar).toBe('GoDaddy');
      expect(result.creationDate).toBe('2010-01-01T00:00:00Z');
      expect(result.expirationDate).toBe('2030-01-01T00:00:00Z');
      expect(result.nameServers).toContain('ns1.example.com');
      expect(result.nameServers).toContain('ns2.example.com');
      expect(result.dnssec).toBe('signed');
    });

    it('RDAP falha faz fallback para WHOIS', async () => {
      vi.useRealTimers();
      socketBehavior = 'error';

      // Bootstrap IANA (vazio) + RDAP falha (404)
      globalThis.fetch = vi.fn()
        .mockResolvedValueOnce(mockFetchResponse({ services: [] }))
        .mockResolvedValueOnce(mockFetchResponse({}, false, 404));

      const result = await collectDomainInfo('example.com');

      // RDAP falhou com 404, WHOIS falhou com ECONNREFUSED
      expect(result.hostname).toBe('example.com');
      // Verifica que o sistema tentou — resultado é unavailable pois ambos falharam
      expect(result.status).toBe('unavailable');
    });

    it('ambos RDAP e WHOIS falham retorna status: "unavailable"', async () => {
      vi.useRealTimers();
      socketBehavior = 'error';

      // Bootstrap IANA falha + RDAP rejeita com erro de rede
      globalThis.fetch = vi.fn()
        .mockRejectedValueOnce(new Error('Network error'))
        .mockRejectedValueOnce(new Error('Network error'));

      const result = await collectDomainInfo('nonexistent-domain-xyz.invalid');

      expect(result.status).toBe('unavailable');
      expect(result.hostname).toBe('nonexistent-domain-xyz.invalid');
      expect(result.error).toBeDefined();
      expect(result.error!.length).toBeGreaterThan(0);
    });

    it('hostname vazio retorna status: "unavailable"', async () => {
      vi.useRealTimers();

      const result = await collectDomainInfo('');

      expect(result.status).toBe('unavailable');
      expect(result.error).toContain('inválido');
    });

    it('timeout de 5s retorna status: "unavailable"', async () => {
      vi.useRealTimers();
      socketBehavior = 'hang';

      // Fetch que respeita AbortSignal — simula RDAP lento
      globalThis.fetch = vi.fn().mockImplementation(
        (_url: string, options?: { signal?: AbortSignal }) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(mockFetchResponse({})), 30_000);
            if (options?.signal) {
              options.signal.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(new DOMException('The operation was aborted', 'AbortError'));
              });
            }
          }),
      );

      const start = Date.now();
      const result = await collectDomainInfo('slow-domain.com');
      const elapsed = Date.now() - start;

      expect(result.hostname).toBe('slow-domain.com');
      // Deve completar em ~5s (DOMAIN_TIMEOUT_MS) — não mais que 7s
      expect(elapsed).toBeLessThan(7_000);
      expect(result.status).toBe('unavailable');
    }, 10_000);
  });

  // ─── 2. collectDnsResolution (Req 5.1, 5.2) ───

  describe('collectDnsResolution — Resolução DNS', () => {
    it('sucesso retorna endereços resolvidos com status: "resolved"', async () => {
      vi.useRealTimers();

      mockResolve4.mockResolvedValueOnce([
        { address: '93.184.216.34', ttl: 300 },
        { address: '93.184.216.35', ttl: 300 },
      ]);
      mockResolve6.mockResolvedValueOnce([
        { address: '2606:2800:220:1:248:1893:25c8:1946', ttl: 300 },
      ]);

      const result = await collectDnsResolution('example.com');

      expect(result.status).toBe('resolved');
      expect(result.hostname).toBe('example.com');
      expect(result.addresses).toContain('93.184.216.34');
      expect(result.addresses).toContain('93.184.216.35');
      expect(result.addresses).toContain('2606:2800:220:1:248:1893:25c8:1946');
      expect(result.resolverUsed).toBe('system');
      expect(result.resolvedAt).toBeDefined();
      expect(result.timestampUTC).toBeDefined();
    });

    it('apenas IPv4 resolvido retorna sucesso parcial', async () => {
      vi.useRealTimers();

      mockResolve4.mockResolvedValueOnce([{ address: '93.184.216.34', ttl: 120 }]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));

      const result = await collectDnsResolution('example.com');

      expect(result.status).toBe('resolved');
      expect(result.addresses).toEqual(['93.184.216.34']);
    });

    it('DNS falha total registra status: "failed" (Req 5.2)', async () => {
      vi.useRealTimers();

      mockResolve4.mockRejectedValueOnce(new Error('ENOTFOUND'));
      mockResolve6.mockRejectedValueOnce(new Error('ENOTFOUND'));

      const result = await collectDnsResolution('nonexistent.invalid');

      expect(result.status).toBe('failed');
      expect(result.hostname).toBe('nonexistent.invalid');
      expect(result.addresses).toEqual([]);
      expect(result.error).toBeDefined();
      expect(result.error!.length).toBeGreaterThan(0);
    });

    it('hostname vazio retorna status: "failed"', async () => {
      vi.useRealTimers();

      const result = await collectDnsResolution('');

      expect(result.status).toBe('failed');
      expect(result.error).toContain('inválido');
    });

    it('hostname com espaços é normalizado', async () => {
      vi.useRealTimers();

      mockResolve4.mockResolvedValueOnce([{ address: '1.2.3.4', ttl: 60 }]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));

      const result = await collectDnsResolution('  Example.COM  ');

      expect(result.status).toBe('resolved');
      expect(result.hostname).toBe('example.com');
    });
  });

  // ─── 3. collectEnrichmentData — IP resolver falha (Req 2.3) ───

  describe('collectEnrichmentData — Tolerância a falhas', () => {
    it('IP resolver falha registra publicIp: "unavailable" e geoLocation: null (Req 2.3)', async () => {
      vi.useRealTimers();

      mockResolveIP.mockResolvedValueOnce({
        publicIp: 'Indisponível',
        localIps: ['192.168.1.100'],
        resolvedAt: '2025-06-01T12:00:00.000Z',
        source: 'none',
      });

      mockGetToken.mockResolvedValueOnce({
        userId: 'user-123',
        accessToken: 'token',
      });
      mockGetUserProfile.mockResolvedValueOnce({
        fullName: 'Test User',
        email: 'test@example.com',
      });

      const result = await collectEnrichmentData({
        captureId: 'cap-test-001',
        targetUrl: 'https://example.com',
        captureType: 'screenshot',
        pisaResult: {
          status: 'PISA_OK',
          initHash: 'a'.repeat(64),
          stepHashes: { executableHash: 'b'.repeat(64) },
        },
      });

      expect(result.network.publicIp).toBe('unavailable');
      expect(result.geoLocation).toBeNull();
    });

    it('timeout global de 8s não bloqueia — retorna dados parciais', async () => {
      // Simula resolveIP que nunca resolve (vai estourar o timeout global)
      mockResolveIP.mockImplementation(
        () => new Promise((resolve) => {
          setTimeout(() => resolve({
            publicIp: '1.2.3.4',
            localIps: [],
            resolvedAt: '',
            source: 'ipify',
          }), 15_000);
        }),
      );

      mockGetToken.mockImplementation(
        () => new Promise((resolve) => {
          setTimeout(() => resolve({ userId: 'u1', accessToken: 't' }), 15_000);
        }),
      );

      const resultPromise = collectEnrichmentData({
        captureId: 'cap-timeout',
        targetUrl: 'https://example.com',
        captureType: 'screenshot',
        pisaResult: {
          status: 'PISA_OK',
          initHash: 'a'.repeat(64),
          stepHashes: {},
        },
      });

      // Avança 8.1s para disparar o timeout global
      await vi.advanceTimersByTimeAsync(8_100);

      const result = await resultPromise;

      // Deve retornar com dados parciais — IP e author ficam "unavailable"
      expect(result.network.publicIp).toBe('unavailable');
      expect(result.author.userId).toBe('unavailable');
      expect(result.geoLocation).toBeNull();

      // Dados síncronos (device, locale, ntp) devem estar presentes
      expect(result.device).toBeDefined();
      expect(result.device.platform).toBeDefined();
      expect(result.locale).toBeDefined();
      expect(result.ntp).toBeDefined();
      expect(result.capture.captureId).toBe('cap-timeout');
    });
  });
});
