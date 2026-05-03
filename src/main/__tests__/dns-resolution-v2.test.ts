/**
 * Testes unitários — Resolução DNS ampliada (collectDnsResolution v2).
 *
 * Verifica comportamentos da resolução DNS com TTL e registros adicionais
 * (MX, TXT, NS, SOA, CAA) conforme Requisitos 3.1–3.6.
 *
 * @module dns-resolution-v2.test
 * @see Requisitos 3.1, 3.2, 3.3, 3.4, 3.5, 3.6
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

// ─── Testes ─────────────────────────────────────────────────────

describe('collectDnsResolution — DNS ampliado (Requisitos 3.1–3.6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAdjustedTimestamp.mockReturnValue('2025-06-01T12:00:00.000Z');
    mockIsSynced.mockReturnValue(true);

    // Padrão: todos os tipos adicionais rejeitam (cenário base)
    mockResolveMx.mockRejectedValue(new Error('ENODATA'));
    mockResolveTxt.mockRejectedValue(new Error('ENODATA'));
    mockResolveNs.mockRejectedValue(new Error('ENODATA'));
    mockResolveSoa.mockRejectedValue(new Error('ENODATA'));
    mockResolveCaa.mockRejectedValue(new Error('ENODATA'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });


  // ─── 1. TTL presente em registros A e AAAA (Req 3.1) ───

  describe('TTL presente em registros A e AAAA (Req 3.1)', () => {
    it('registros A incluem TTL individual', async () => {
      mockResolve4.mockResolvedValueOnce([
        { address: '93.184.216.34', ttl: 300 },
        { address: '93.184.216.35', ttl: 120 },
      ]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.aRecords).toBeDefined();
      expect(result.aRecords).toHaveLength(2);
      expect(result.aRecords![0]).toEqual({ address: '93.184.216.34', ttl: 300 });
      expect(result.aRecords![1]).toEqual({ address: '93.184.216.35', ttl: 120 });
      // TTL principal retrocompatível com primeiro registro A
      expect(result.ttl).toBe(300);
    });

    it('registros AAAA incluem TTL individual', async () => {
      mockResolve4.mockRejectedValueOnce(new Error('ENODATA'));
      mockResolve6.mockResolvedValueOnce([
        { address: '2606:2800:220:1:248:1893:25c8:1946', ttl: 600 },
      ]);

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      // Sem registros A, mas AAAA resolvido — status resolved
      expect(result.status).toBe('resolved');
      expect(result.aaaaRecords).toBeDefined();
      expect(result.aaaaRecords).toHaveLength(1);
      expect(result.aaaaRecords![0]).toEqual({
        address: '2606:2800:220:1:248:1893:25c8:1946',
        ttl: 600,
      });
      // TTL principal vem do AAAA quando A falha
      expect(result.ttl).toBe(600);
    });

    it('A e AAAA presentes — ambos com TTL', async () => {
      mockResolve4.mockResolvedValueOnce([
        { address: '1.2.3.4', ttl: 200 },
      ]);
      mockResolve6.mockResolvedValueOnce([
        { address: '::1', ttl: 400 },
      ]);

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.aRecords).toEqual([{ address: '1.2.3.4', ttl: 200 }]);
      expect(result.aaaaRecords).toEqual([{ address: '::1', ttl: 400 }]);
      expect(result.addresses).toContain('1.2.3.4');
      expect(result.addresses).toContain('::1');
      // TTL principal vem do primeiro registro A
      expect(result.ttl).toBe(200);
    });
  });

  // ─── 2. Registros MX com exchange e priority (Req 3.2) ───

  describe('Registros MX com exchange e priority (Req 3.2)', () => {
    it('registros MX retornam exchange e priority', async () => {
      mockResolve4.mockResolvedValueOnce([{ address: '1.2.3.4', ttl: 60 }]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));
      mockResolveMx.mockResolvedValueOnce([
        { exchange: 'mx1.example.com', priority: 10 },
        { exchange: 'mx2.example.com', priority: 20 },
      ]);

      const result = await collectDnsResolution('www.example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.mxRecords).toBeDefined();
      expect(result.mxRecords).toHaveLength(2);
      expect(result.mxRecords![0]).toEqual({ exchange: 'mx1.example.com', priority: 10 });
      expect(result.mxRecords![1]).toEqual({ exchange: 'mx2.example.com', priority: 20 });
    });
  });

  // ─── 3. Registros TXT como strings concatenadas (Req 3.2) ───

  describe('Registros TXT como strings concatenadas (Req 3.2)', () => {
    it('registros TXT concatenam chunks em strings únicas', async () => {
      mockResolve4.mockResolvedValueOnce([{ address: '1.2.3.4', ttl: 60 }]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));
      mockResolveTxt.mockResolvedValueOnce([
        ['v=spf1 include:_spf.google.com', ' ~all'],
        ['google-site-verification=abc123'],
      ]);

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.txtRecords).toBeDefined();
      expect(result.txtRecords).toHaveLength(2);
      // Chunks concatenados sem separador
      expect(result.txtRecords![0]).toBe('v=spf1 include:_spf.google.com ~all');
      expect(result.txtRecords![1]).toBe('google-site-verification=abc123');
    });
  });

  // ─── 4. Registros NS como array de strings (Req 3.2) ───

  describe('Registros NS como array de strings (Req 3.2)', () => {
    it('registros NS retornam array de hostnames', async () => {
      mockResolve4.mockResolvedValueOnce([{ address: '1.2.3.4', ttl: 60 }]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));
      mockResolveNs.mockResolvedValueOnce([
        'ns1.example.com',
        'ns2.example.com',
        'ns3.example.com',
      ]);

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.nsRecords).toBeDefined();
      expect(result.nsRecords).toHaveLength(3);
      expect(result.nsRecords).toEqual([
        'ns1.example.com',
        'ns2.example.com',
        'ns3.example.com',
      ]);
    });
  });

  // ─── 5. Registro SOA com todos os campos (Req 3.2) ───

  describe('Registro SOA com todos os campos (Req 3.2)', () => {
    it('registro SOA retorna todos os campos obrigatórios', async () => {
      mockResolve4.mockResolvedValueOnce([{ address: '1.2.3.4', ttl: 60 }]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));
      mockResolveSoa.mockResolvedValueOnce({
        nsname: 'ns1.example.com',
        hostmaster: 'admin.example.com',
        serial: 2025060101,
        refresh: 3600,
        retry: 900,
        expire: 604800,
        minttl: 86400,
      });

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.soaRecord).toBeDefined();
      expect(result.soaRecord).toEqual({
        nsname: 'ns1.example.com',
        hostmaster: 'admin.example.com',
        serial: 2025060101,
        refresh: 3600,
        retry: 900,
        expire: 604800,
        minttl: 86400,
      });
    });
  });


  // ─── 6. Registros CAA com critical, issue, issuewild, iodef (Req 3.3) ───

  describe('Registros CAA com critical, issue, issuewild, iodef (Req 3.3)', () => {
    it('registros CAA retornam campos critical, issue, issuewild e iodef', async () => {
      mockResolve4.mockResolvedValueOnce([{ address: '1.2.3.4', ttl: 60 }]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));
      mockResolveCaa.mockResolvedValueOnce([
        { critical: 0, issue: 'letsencrypt.org' },
        { critical: 0, issuewild: 'digicert.com' },
        { critical: 128, iodef: 'mailto:security@example.com' },
      ]);

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.caaRecords).toBeDefined();
      expect(result.caaRecords).toHaveLength(3);
      expect(result.caaRecords![0]).toEqual({ critical: 0, issue: 'letsencrypt.org' });
      expect(result.caaRecords![1]).toEqual({ critical: 0, issuewild: 'digicert.com' });
      expect(result.caaRecords![2]).toEqual({ critical: 128, iodef: 'mailto:security@example.com' });
    });
  });

  // ─── 7. Falha parcial: A falha mas AAAA e MX/TXT/NS/SOA/CAA funcionam (Req 3.5) ───

  describe('Falha parcial: A falha mas demais tipos funcionam (Req 3.5)', () => {
    it('A falha, AAAA resolve — registros adicionais presentes', async () => {
      mockResolve4.mockRejectedValueOnce(new Error('ENOTFOUND'));
      mockResolve6.mockResolvedValueOnce([
        { address: '2001:db8::1', ttl: 300 },
      ]);
      mockResolveMx.mockResolvedValueOnce([
        { exchange: 'mx.example.com', priority: 10 },
      ]);
      mockResolveTxt.mockResolvedValueOnce([['v=spf1 ~all']]);
      mockResolveNs.mockResolvedValueOnce(['ns1.example.com']);
      mockResolveSoa.mockResolvedValueOnce({
        nsname: 'ns1.example.com',
        hostmaster: 'admin.example.com',
        serial: 1,
        refresh: 3600,
        retry: 900,
        expire: 604800,
        minttl: 86400,
      });
      mockResolveCaa.mockResolvedValueOnce([
        { critical: 0, issue: 'letsencrypt.org' },
      ]);

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      // AAAA resolveu — status resolved
      expect(result.status).toBe('resolved');
      expect(result.addresses).toContain('2001:db8::1');

      // A falhou — registrado em failedTypes
      expect(result.failedTypes).toBeDefined();
      expect(result.failedTypes!.some((f) => f.type === 'A')).toBe(true);
      expect(result.failedTypes!.find((f) => f.type === 'A')!.error).toBe('ENOTFOUND');

      // Registros adicionais presentes
      expect(result.mxRecords).toHaveLength(1);
      expect(result.txtRecords).toHaveLength(1);
      expect(result.nsRecords).toHaveLength(1);
      expect(result.soaRecord).toBeDefined();
      expect(result.caaRecords).toHaveLength(1);
    });
  });

  // ─── 8. Falha parcial: MX e CAA falham mas A/AAAA/TXT/NS/SOA funcionam (Req 3.5) ───

  describe('Falha parcial: MX e CAA falham mas demais tipos funcionam (Req 3.5)', () => {
    it('MX e CAA falham — A/AAAA/TXT/NS/SOA presentes, failedTypes registra MX e CAA', async () => {
      mockResolve4.mockResolvedValueOnce([
        { address: '93.184.216.34', ttl: 300 },
      ]);
      mockResolve6.mockResolvedValueOnce([
        { address: '2606:2800:220:1:248:1893:25c8:1946', ttl: 600 },
      ]);
      mockResolveMx.mockRejectedValueOnce(new Error('SERVFAIL'));
      mockResolveTxt.mockResolvedValueOnce([['v=spf1 ~all']]);
      mockResolveNs.mockResolvedValueOnce(['ns1.example.com', 'ns2.example.com']);
      mockResolveSoa.mockResolvedValueOnce({
        nsname: 'ns1.example.com',
        hostmaster: 'admin.example.com',
        serial: 2025060101,
        refresh: 3600,
        retry: 900,
        expire: 604800,
        minttl: 86400,
      });
      mockResolveCaa.mockRejectedValueOnce(new Error('ENODATA'));

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.aRecords).toHaveLength(1);
      expect(result.aaaaRecords).toHaveLength(1);
      expect(result.txtRecords).toHaveLength(1);
      expect(result.nsRecords).toHaveLength(2);
      expect(result.soaRecord).toBeDefined();

      // MX e CAA falharam
      expect(result.mxRecords).toBeUndefined();
      expect(result.caaRecords).toBeUndefined();

      // failedTypes registra MX e CAA
      expect(result.failedTypes).toBeDefined();
      const failedTypeNames = result.failedTypes!.map((f) => f.type);
      expect(failedTypeNames).toContain('MX');
      expect(failedTypeNames).toContain('CAA');
      expect(result.failedTypes!.find((f) => f.type === 'MX')!.error).toBe('SERVFAIL');
      expect(result.failedTypes!.find((f) => f.type === 'CAA')!.error).toBe('ENODATA');
    });
  });

  // ─── 9. Todas as consultas executam em paralelo (Req 3.4) ───

  describe('Todas as consultas executam em paralelo (Req 3.4)', () => {
    it('consultas DNS executam via Promise.allSettled — tempo total menor que soma individual', async () => {
      const DELAY_MS = 50;

      // Cada mock demora DELAY_MS para resolver
      mockResolve4.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([{ address: '1.2.3.4', ttl: 60 }]), DELAY_MS)),
      );
      mockResolve6.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([{ address: '::1', ttl: 60 }]), DELAY_MS)),
      );
      mockResolveMx.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([{ exchange: 'mx.test.com', priority: 10 }]), DELAY_MS)),
      );
      mockResolveTxt.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([['txt-record']]), DELAY_MS)),
      );
      mockResolveNs.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(['ns1.test.com']), DELAY_MS)),
      );
      mockResolveSoa.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve({
          nsname: 'ns1.test.com', hostmaster: 'admin.test.com',
          serial: 1, refresh: 3600, retry: 900, expire: 604800, minttl: 86400,
        }), DELAY_MS)),
      );
      mockResolveCaa.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([{ critical: 0, issue: 'ca.com' }]), DELAY_MS)),
      );

      const start = Date.now();
      const result = await collectDnsResolution('test.com') as DnsResolutionLogV2;
      const elapsed = Date.now() - start;

      expect(result.status).toBe('resolved');

      // 7 consultas de DELAY_MS cada — se sequenciais seriam 7*DELAY_MS=350ms
      // Em paralelo devem completar em ~DELAY_MS + overhead
      // Usamos margem generosa para evitar flakiness em CI
      expect(elapsed).toBeLessThan(DELAY_MS * 4);

      // Todos os tipos presentes
      expect(result.aRecords).toBeDefined();
      expect(result.aaaaRecords).toBeDefined();
      expect(result.mxRecords).toBeDefined();
      expect(result.txtRecords).toBeDefined();
      expect(result.nsRecords).toBeDefined();
      expect(result.soaRecord).toBeDefined();
      expect(result.caaRecords).toBeDefined();
    });
  });

  // ─── 10. failedTypes registra tipos que falharam com mensagem de erro (Req 3.5) ───

  describe('failedTypes registra tipos que falharam com mensagem de erro (Req 3.5)', () => {
    it('todos os tipos adicionais falham — failedTypes contém todos com mensagens', async () => {
      mockResolve4.mockResolvedValueOnce([{ address: '1.2.3.4', ttl: 60 }]);
      mockResolve6.mockRejectedValueOnce(new Error('ENODATA'));
      mockResolveMx.mockRejectedValueOnce(new Error('SERVFAIL'));
      mockResolveTxt.mockRejectedValueOnce(new Error('ETIMEOUT'));
      mockResolveNs.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      mockResolveSoa.mockRejectedValueOnce(new Error('ENOTFOUND'));
      mockResolveCaa.mockRejectedValueOnce(new Error('ENODATA'));

      const result = await collectDnsResolution('example.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.failedTypes).toBeDefined();

      // AAAA + MX + TXT + NS + SOA + CAA = 6 tipos falhados
      expect(result.failedTypes!.length).toBe(6);

      const failedMap = new Map(result.failedTypes!.map((f) => [f.type, f.error]));
      expect(failedMap.get('AAAA')).toBe('ENODATA');
      expect(failedMap.get('MX')).toBe('SERVFAIL');
      expect(failedMap.get('TXT')).toBe('ETIMEOUT');
      expect(failedMap.get('NS')).toBe('ECONNREFUSED');
      expect(failedMap.get('SOA')).toBe('ENOTFOUND');
      expect(failedMap.get('CAA')).toBe('ENODATA');
    });

    it('nenhum tipo falha — failedTypes ausente no resultado', async () => {
      mockResolve4.mockResolvedValueOnce([{ address: '1.2.3.4', ttl: 60 }]);
      mockResolve6.mockResolvedValueOnce([{ address: '::1', ttl: 120 }]);
      mockResolveMx.mockResolvedValueOnce([{ exchange: 'mx.test.com', priority: 10 }]);
      mockResolveTxt.mockResolvedValueOnce([['spf-record']]);
      mockResolveNs.mockResolvedValueOnce(['ns1.test.com']);
      mockResolveSoa.mockResolvedValueOnce({
        nsname: 'ns1.test.com', hostmaster: 'admin.test.com',
        serial: 1, refresh: 3600, retry: 900, expire: 604800, minttl: 86400,
      });
      mockResolveCaa.mockResolvedValueOnce([{ critical: 0, issue: 'ca.com' }]);

      const result = await collectDnsResolution('test.com') as DnsResolutionLogV2;

      expect(result.status).toBe('resolved');
      expect(result.failedTypes).toBeUndefined();
    });
  });
});
