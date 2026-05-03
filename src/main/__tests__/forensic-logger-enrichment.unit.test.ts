/**
 * Testes unitários — ForensicLogger enriquecido.
 *
 * Verifica comportamentos específicos do enriquecimento forense:
 * - Fallback de campos indisponíveis para "unavailable" (Req 1.4, 2.3)
 * - finalize() registra session_end automaticamente (Req 6.5)
 * - Compatibilidade: logSessionStart() sem contexto mantém comportamento atual
 * - logSessionStart() com contexto parcial funciona corretamente
 *
 * @module forensic-logger-enrichment.unit.test
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks de módulos externos ─────────────────────────────────

vi.mock('dgram', () => ({ createSocket: vi.fn() }));
vi.mock('dns', () => ({
  lookup: vi.fn((_h: string, _f: number, cb: (e: Error | null, a: string) => void) => cb(null, '127.0.0.1')),
}));

const mockGetAdjustedTimestamp = vi.fn().mockReturnValue('2025-06-01T12:00:00.000Z');
const mockGetOffset = vi.fn().mockReturnValue(150);

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: () => ({
      getAdjustedTimestamp: mockGetAdjustedTimestamp,
      getOffset: mockGetOffset,
    }),
  },
}));

import { ForensicLogger } from '../forensic-logger';
import type {
  EnrichedSessionContext,
  CaptureEventLog,
} from '../../shared/types';

// ─── Helpers ────────────────────────────────────────────────────

/** Cria um EnrichedSessionContext completo para testes */
function createFullContext(overrides?: Partial<EnrichedSessionContext>): EnrichedSessionContext {
  return {
    author: {
      userId: '550e8400-e29b-41d4-a716-446655440000',
      fullName: 'Maria Silva',
      email: 'maria@example.com',
    },
    device: {
      hostname: 'macbook-pro',
      platform: 'darwin',
      arch: 'arm64',
      osVersion: '23.1.0',
      totalMemoryMB: 16384,
      cpuModel: 'Apple M2',
      cpuCores: 8,
      screenResolution: '2560x1600',
    },
    locale: {
      language: 'pt-BR',
      timezone: 'America/Sao_Paulo',
      timezoneOffset: -180,
    },
    network: {
      publicIp: '203.0.113.42',
      localIp: '192.168.1.100',
      isp: 'Vivo Fibra',
      connectionType: 'wifi',
      networkInterfaces: [{ name: 'en0', family: 'IPv4' }],
    },
    geoLocation: {
      country: 'Brasil',
      countryCode: 'BR',
      region: 'Sao Paulo',
      city: 'Sao Paulo',
      latitude: -23.5505,
      longitude: -46.6333,
      source: 'ip-geolocation',
    },
    ntp: {
      offsetMs: 150,
      servers: ['a.ntp.br', 'b.ntp.br'],
      syncStatus: 'synced',
      medianOffsetMs: 145,
    },
    capture: {
      captureId: 'cap-001',
      targetUrl: 'https://example.com',
      captureType: 'screenshot',
      requestedAt: '2025-06-01T11:59:00.000Z',
    },
    integrity: {
      appBinaryHash: 'a'.repeat(64),
      pisaResult: {
        status: 'PISA_OK',
        initHash: 'b'.repeat(64),
        stepsExecuted: 12,
        durationMs: 450,
      },
      isPackaged: true,
    },
    ...overrides,
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('ForensicLogger — Testes Unitários de Enriquecimento', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAdjustedTimestamp.mockReturnValue('2025-06-01T12:00:00.000Z');
    mockGetOffset.mockReturnValue(150);
  });

  // ─── 1. Fallback de campos indisponíveis para "unavailable" (Req 1.4, 2.3) ───

  describe('Fallback de campos indisponíveis para "unavailable"', () => {
    it('preserva campos "unavailable" no session_start quando IP público falhou', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-unavailable-ip');

      const context = createFullContext({
        network: {
          publicIp: 'unavailable',
          localIp: '192.168.1.100',
          isp: 'unavailable',
          connectionType: 'unknown',
          networkInterfaces: [{ name: 'en0', family: 'IPv4' }],
        },
        geoLocation: null,
      });

      logger.logSessionStart(context);

      const entries = logger.getEntries();
      expect(entries).toHaveLength(1);

      const data = entries[0].data as CaptureEventLog;
      expect(data.event).toBe('session_start');
      expect(data.network!.publicIp).toBe('unavailable');
      expect(data.network!.isp).toBe('unavailable');
      expect(data.geoLocation).toBeNull();
    });

    it('preserva campos "unavailable" no device quando coleta falhou', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-unavailable-device');

      const context = createFullContext({
        device: {
          hostname: 'unavailable',
          platform: 'darwin',
          arch: 'arm64',
          osVersion: 'unavailable',
          totalMemoryMB: 0,
          cpuModel: 'unavailable',
          cpuCores: 0,
          screenResolution: 'unavailable',
        },
      });

      logger.logSessionStart(context);

      const entries = logger.getEntries();
      const data = entries[0].data as CaptureEventLog;
      expect(data.device!.hostname).toBe('unavailable');
      expect(data.device!.osVersion).toBe('unavailable');
      expect(data.device!.cpuModel).toBe('unavailable');
      expect(data.device!.screenResolution).toBe('unavailable');
    });

    it('preserva campos "unavailable" no author quando AuthManager sem sessão', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-unavailable-author');

      const context = createFullContext({
        author: {
          userId: 'unavailable',
          fullName: 'unavailable',
          email: 'unavailable',
        },
      });

      logger.logSessionStart(context);

      const entries = logger.getEntries();
      const data = entries[0].data as CaptureEventLog;
      expect(data.author!.userId).toBe('unavailable');
      expect(data.author!.fullName).toBe('unavailable');
      expect(data.author!.email).toBe('unavailable');
    });

    it('preserva campos "unavailable" no NTP quando sincronização falhou', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-unavailable-ntp');

      const context = createFullContext({
        ntp: {
          offsetMs: 0,
          servers: [],
          syncStatus: 'failed',
          medianOffsetMs: 0,
        },
      });

      logger.logSessionStart(context);

      const entries = logger.getEntries();
      const data = entries[0].data as CaptureEventLog;
      expect(data.ntp!.syncStatus).toBe('failed');
      expect(data.ntp!.servers).toEqual([]);
    });
  });

  // ─── 2. finalize() registra session_end automaticamente (Req 6.5) ───

  describe('finalize() registra session_end automaticamente', () => {
    it('finalize() adiciona session_end quando logSessionEnd() não foi chamado', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-auto-session-end');
      logger.logSessionStart();

      // Adiciona algumas entradas
      logger.logHttpRequest({
        url: 'https://example.com',
        method: 'GET',
        statusCode: 200,
        redirectChain: [],
        contentType: 'text/html',
        responseSize: 1024,
      });

      // Não chama logSessionEnd() explicitamente
      const entries = logger.finalize();

      // Deve ter 3 entradas: session_start + http_request + session_end (auto)
      expect(entries).toHaveLength(3);

      const lastEntry = entries[entries.length - 1];
      const data = lastEntry.data as CaptureEventLog;
      expect(data.event).toBe('session_end');
    });

    it('finalize() não duplica session_end quando logSessionEnd() já foi chamado', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-no-duplicate-session-end');
      logger.logSessionStart();

      // Chama logSessionEnd() explicitamente
      logger.logSessionEnd();

      const entries = logger.finalize();

      // Deve ter 2 entradas: session_start + session_end (sem duplicação)
      expect(entries).toHaveLength(2);

      const sessionEndEntries = entries.filter(e => {
        const data = e.data as CaptureEventLog;
        return data.event === 'session_end';
      });
      expect(sessionEndEntries).toHaveLength(1);
    });

    it('finalize() com session_end automático inclui totalEntries e lastEntryHash', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-auto-end-fields');
      logger.logSessionStart();

      logger.logNavigation({
        actionType: 'address_bar',
        sourceUrl: 'about:blank',
        destinationUrl: 'https://example.com',
        pageTitle: 'Example',
      });

      const entries = logger.finalize();
      const lastEntry = entries[entries.length - 1];
      const data = lastEntry.data as CaptureEventLog;

      expect(data.event).toBe('session_end');
      expect(data.totalEntries).toBeDefined();
      expect(data.lastEntryHash).toBeDefined();
    });
  });

  // ─── 3. Compatibilidade: logSessionStart() sem contexto (retrocompatibilidade) ───

  describe('logSessionStart() sem contexto mantém comportamento atual', () => {
    it('registra session_start com tool_versions sem campos enriquecidos', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-no-context');

      logger.logSessionStart();

      const entries = logger.getEntries();
      expect(entries).toHaveLength(1);

      const data = entries[0].data as CaptureEventLog;
      expect(data.event).toBe('session_start');
      expect(data.timestampUTC).toBeDefined();

      // tool_versions deve estar presente
      expect(data.tool_versions).toBeDefined();
      expect(data.tool_versions!.electron).toBeDefined();
      expect(data.tool_versions!.node).toBeDefined();
      expect(data.tool_versions!.os).toBeDefined();

      // Campos enriquecidos NÃO devem estar presentes
      expect(data.author).toBeUndefined();
      expect(data.device).toBeUndefined();
      expect(data.locale).toBeUndefined();
      expect(data.network).toBeUndefined();
      expect(data.geoLocation).toBeUndefined();
      expect(data.ntp).toBeUndefined();
      expect(data.capture).toBeUndefined();
      expect(data.integrity).toBeUndefined();
    });

    it('encadeamento de hashes funciona sem contexto enriquecido', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-chain-no-context');

      logger.logSessionStart();
      logger.logHttpRequest({
        url: 'https://example.com',
        method: 'GET',
        statusCode: 200,
        redirectChain: [],
        contentType: 'text/html',
        responseSize: 512,
      });

      const chainedEntries = logger.getChainedEntries();
      expect(chainedEntries).toHaveLength(2);

      // Primeira entrada aponta para genesis hash
      expect(chainedEntries[0].previousHash).toBe('0'.repeat(64));

      // Segunda entrada aponta para hash da primeira
      expect(chainedEntries[1].previousHash).toBe(chainedEntries[0].entryHash);
    });
  });

  // ─── 4. logSessionStart() com contexto parcial ───

  describe('logSessionStart() com contexto parcial', () => {
    it('inclui todos os campos fornecidos mesmo com geoLocation null', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-partial-geo-null');

      const context = createFullContext({ geoLocation: null });
      logger.logSessionStart(context);

      const entries = logger.getEntries();
      const data = entries[0].data as CaptureEventLog;

      expect(data.author).toEqual(context.author);
      expect(data.device).toEqual(context.device);
      expect(data.geoLocation).toBeNull();
      expect(data.network).toEqual(context.network);
    });

    it('inclui contexto completo com todos os campos preenchidos', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-full-context');

      const context = createFullContext();
      logger.logSessionStart(context);

      const entries = logger.getEntries();
      const data = entries[0].data as CaptureEventLog;

      // Verifica cada campo do contexto
      expect(data.author).toEqual(context.author);
      expect(data.device).toEqual(context.device);
      expect(data.locale).toEqual(context.locale);
      expect(data.network).toEqual(context.network);
      expect(data.geoLocation).toEqual(context.geoLocation);
      expect(data.ntp).toEqual(context.ntp);
      expect(data.capture).toEqual(context.capture);
      expect(data.integrity).toEqual(context.integrity);
    });

    it('campos de integridade com PISA_FALHA são preservados corretamente', () => {
      const logger = new ForensicLogger();
      logger.startSession('test-pisa-falha');

      const context = createFullContext({
        integrity: {
          appBinaryHash: 'c'.repeat(64),
          pisaResult: {
            status: 'PISA_FALHA',
            initHash: 'd'.repeat(64),
            stepsExecuted: 3,
            durationMs: 120,
          },
          isPackaged: false,
        },
      });

      logger.logSessionStart(context);

      const entries = logger.getEntries();
      const data = entries[0].data as CaptureEventLog;

      expect(data.integrity!.pisaResult.status).toBe('PISA_FALHA');
      expect(data.integrity!.isPackaged).toBe(false);
    });
  });
});
