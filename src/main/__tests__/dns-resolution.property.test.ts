/**
 * Testes property-based — Resolução DNS ampliada (collectDnsResolution).
 *
 * Usa fast-check para verificar que falhas individuais de tipos DNS
 * não bloqueiam os demais tipos.
 *
 * Feature: certification-pipeline-enrichment, Property 3: Falha individual de tipo DNS não bloqueia demais
 *
 * Validates: Requirements 3.5
 *
 * @module dns-resolution.property.test
 * @see Design — Property 3
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';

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

vi.mock('net', async () => {
  const { EventEmitter } = await vi.importActual<typeof import('events')>('events');
  class MockSocket extends EventEmitter {
    connect(_port: number, _host: string, cb?: () => void) {
      if (cb) setTimeout(() => cb(), 5);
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

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: () => ({
      getToken: vi.fn().mockResolvedValue(null),
      getUserProfile: vi.fn().mockResolvedValue(null),
    }),
  },
}));

vi.mock('../ip-resolver', () => ({
  resolveIP: vi.fn().mockResolvedValue({
    publicIp: 'Indisponível',
    localIps: [],
    resolvedAt: '',
    source: 'none',
  }),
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

import { collectDnsResolution } from '../forensic-enrichment-collector';
import type { DnsResolutionLogV2 } from '../../shared/types';


// ─── Tipos DNS e dados de mock ──────────────────────────────────

/**
 * Todos os tipos DNS consultados por collectDnsResolution.
 * A e AAAA são consultados no hostname completo.
 * MX, TXT, NS, SOA, CAA são consultados no domínio raiz.
 */
const ALL_DNS_TYPES = ['A', 'AAAA', 'MX', 'TXT', 'NS', 'SOA', 'CAA'] as const;
type DnsType = (typeof ALL_DNS_TYPES)[number];

/** Dados de mock para cada tipo DNS quando bem-sucedido */
const MOCK_SUCCESS_DATA: Record<DnsType, unknown> = {
  A: [{ address: '93.184.216.34', ttl: 300 }],
  AAAA: [{ address: '2606:2800:220:1:248:1893:25c8:1946', ttl: 600 }],
  MX: [{ exchange: 'mx1.example.com', priority: 10 }],
  TXT: [['v=spf1 include:_spf.example.com ~all']],
  NS: ['ns1.example.com', 'ns2.example.com'],
  SOA: {
    nsname: 'ns1.example.com',
    hostmaster: 'admin.example.com',
    serial: 2025060101,
    refresh: 3600,
    retry: 900,
    expire: 604800,
    minttl: 86400,
  },
  CAA: [{ critical: 0, issue: 'letsencrypt.org' }],
};

/** Erros DNS comuns para simular falhas */
const DNS_ERRORS = ['ENODATA', 'ENOTFOUND', 'SERVFAIL', 'ETIMEOUT', 'ECONNREFUSED'];

/** Mapeamento de tipo DNS para mock correspondente */
const TYPE_TO_MOCK: Record<DnsType, ReturnType<typeof vi.fn>> = {
  A: mockResolve4,
  AAAA: mockResolve6,
  MX: mockResolveMx,
  TXT: mockResolveTxt,
  NS: mockResolveNs,
  SOA: mockResolveSoa,
  CAA: mockResolveCaa,
};

/**
 * Configura mocks DNS: tipos no conjunto `failingTypes` rejeitam,
 * os demais resolvem com dados válidos.
 */
function configureMocks(failingTypes: Set<DnsType>, errorCode: string): void {
  for (const type of ALL_DNS_TYPES) {
    const mock = TYPE_TO_MOCK[type];
    if (failingTypes.has(type)) {
      mock.mockRejectedValue(new Error(errorCode));
    } else {
      mock.mockResolvedValue(MOCK_SUCCESS_DATA[type]);
    }
  }
}

// ─── Arbitrários fast-check ─────────────────────────────────────

/**
 * Gera um subconjunto aleatório de tipos DNS que falham,
 * garantindo que pelo menos A ou AAAA tenha sucesso
 * (para que o resultado tenha status 'resolved').
 */
const failingTypesWithAtLeastOneAddressArb = fc
  .subarray([...ALL_DNS_TYPES] as DnsType[], { minLength: 0, maxLength: ALL_DNS_TYPES.length })
  .filter((subset) => {
    // Pelo menos A ou AAAA deve ter sucesso (não estar no subset de falhas)
    const failSet = new Set(subset);
    return !failSet.has('A') || !failSet.has('AAAA');
  });

/** Gera um código de erro DNS aleatório */
const dnsErrorArb = fc.constantFrom(...DNS_ERRORS);

// ─── Testes de Propriedade ──────────────────────────────────────

describe('collectDnsResolution — Testes de Propriedade (fast-check)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAdjustedTimestamp.mockReturnValue('2025-06-01T12:00:00.000Z');
    mockIsSynced.mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Feature: certification-pipeline-enrichment, Property 3: Falha individual de tipo DNS não bloqueia demais
   *
   * Para qualquer subconjunto de tipos de registro DNS (A, AAAA, MX, TXT, NS, SOA, CAA)
   * que falham durante a resolução, os tipos bem-sucedidos devem estar presentes no
   * resultado com dados corretos, e os tipos falhados devem estar listados em
   * `failedTypes` com mensagem de erro.
   *
   * Pré-condição: pelo menos A ou AAAA deve ter sucesso para que o resultado
   * tenha status 'resolved' (caso contrário é falha total de endereços).
   *
   * Validates: Requirements 3.5
   */
  describe('Property 3: Falha individual de tipo DNS não bloqueia demais', () => {
    it('tipos bem-sucedidos presentes com dados corretos, tipos falhados listados em failedTypes', async () => {
      await fc.assert(
        fc.asyncProperty(
          failingTypesWithAtLeastOneAddressArb,
          dnsErrorArb,
          async (failingTypes, errorCode) => {
            vi.clearAllMocks();

            const failSet = new Set(failingTypes);
            configureMocks(failSet, errorCode);

            const result = await collectDnsResolution('www.example.com') as DnsResolutionLogV2;

            // ── Status deve ser 'resolved' (pelo menos A ou AAAA teve sucesso) ──
            expect(result.status).toBe('resolved');
            expect(result.hostname).toBe('www.example.com');

            // ── Verificar tipos bem-sucedidos presentes com dados corretos ──

            if (!failSet.has('A')) {
              expect(result.aRecords).toBeDefined();
              expect(result.aRecords).toHaveLength(1);
              expect(result.aRecords![0].address).toBe('93.184.216.34');
              expect(result.aRecords![0].ttl).toBe(300);
              expect(result.addresses).toContain('93.184.216.34');
            }

            if (!failSet.has('AAAA')) {
              expect(result.aaaaRecords).toBeDefined();
              expect(result.aaaaRecords).toHaveLength(1);
              expect(result.aaaaRecords![0].address).toBe('2606:2800:220:1:248:1893:25c8:1946');
              expect(result.aaaaRecords![0].ttl).toBe(600);
              expect(result.addresses).toContain('2606:2800:220:1:248:1893:25c8:1946');
            }

            if (!failSet.has('MX')) {
              expect(result.mxRecords).toBeDefined();
              expect(result.mxRecords).toHaveLength(1);
              expect(result.mxRecords![0]).toEqual({ exchange: 'mx1.example.com', priority: 10 });
            }

            if (!failSet.has('TXT')) {
              expect(result.txtRecords).toBeDefined();
              expect(result.txtRecords).toHaveLength(1);
              expect(result.txtRecords![0]).toBe('v=spf1 include:_spf.example.com ~all');
            }

            if (!failSet.has('NS')) {
              expect(result.nsRecords).toBeDefined();
              expect(result.nsRecords).toEqual(['ns1.example.com', 'ns2.example.com']);
            }

            if (!failSet.has('SOA')) {
              expect(result.soaRecord).toBeDefined();
              expect(result.soaRecord!.nsname).toBe('ns1.example.com');
              expect(result.soaRecord!.hostmaster).toBe('admin.example.com');
              expect(result.soaRecord!.serial).toBe(2025060101);
            }

            if (!failSet.has('CAA')) {
              expect(result.caaRecords).toBeDefined();
              expect(result.caaRecords).toHaveLength(1);
              expect(result.caaRecords![0]).toEqual({ critical: 0, issue: 'letsencrypt.org' });
            }

            // ── Verificar tipos falhados listados em failedTypes ──

            if (failSet.size > 0) {
              expect(result.failedTypes).toBeDefined();
              expect(result.failedTypes!.length).toBe(failSet.size);

              for (const failedType of failSet) {
                const entry = result.failedTypes!.find((f) => f.type === failedType);
                expect(entry).toBeDefined();
                expect(entry!.error).toBe(errorCode);
              }
            } else {
              // Nenhum tipo falhou — failedTypes deve estar ausente
              expect(result.failedTypes).toBeUndefined();
            }

            // ── Verificar que tipos bem-sucedidos NÃO estão em failedTypes ──

            if (result.failedTypes) {
              const failedTypeNames = new Set(result.failedTypes.map((f) => f.type));
              for (const type of ALL_DNS_TYPES) {
                if (!failSet.has(type)) {
                  expect(failedTypeNames.has(type)).toBe(false);
                }
              }
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
