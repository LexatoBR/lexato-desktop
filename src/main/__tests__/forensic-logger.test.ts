/**
 * Testes unitários para ForensicLogger.
 *
 * Cobre os requisitos 17.1, 17.2, 17.3, 17.4:
 * - Registro de requisições HTTP com timestamp UTC e offset NTP (17.1)
 * - Registro de navegações do usuário (17.2)
 * - Registro de downloads de HTML (17.3)
 * - Registro de teclas do teclado virtual (17.4)
 * - Finalização do log com entradas em ordem cronológica (17.5)
 * - Hash SHA-256 consistente do log serializado
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sha256 } from 'hash-wasm';

// ─── Mocks de módulos externos ─────────────────────────────────

vi.mock('dgram', () => ({ createSocket: vi.fn() }));
vi.mock('dns', () => ({
  lookup: vi.fn((_h: string, _f: number, cb: (e: Error | null, a: string) => void) => cb(null, '127.0.0.1')),
}));

// Mock do NTPClient singleton
const mockGetAdjustedTimestamp = vi.fn();
const mockGetOffset = vi.fn();

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: () => ({
      getAdjustedTimestamp: mockGetAdjustedTimestamp,
      getOffset: mockGetOffset,
    }),
  },
}));

import { ForensicLogger } from '../forensic-logger';

// ─── Helpers ────────────────────────────────────────────────────

/** Configura NTPClient mock com timestamp e offset previsíveis */
function setupNTPMock(timestamp: string = '2025-01-15T10:30:00.000Z', offset: number = 150) {
  mockGetAdjustedTimestamp.mockReturnValue(timestamp);
  mockGetOffset.mockReturnValue(offset);
}

/** Dados de exemplo para requisição HTTP */
function sampleHttpData() {
  return {
    url: 'https://example.com/api/data',
    method: 'GET',
    statusCode: 200,
    redirectChain: [],
    contentType: 'application/json',
    responseSize: 1024,
  };
}

/** Dados de exemplo para navegação */
function sampleNavigationData() {
  return {
    actionType: 'link_click' as const,
    sourceUrl: 'https://example.com',
    destinationUrl: 'https://example.com/page2',
    pageTitle: 'Página 2',
  };
}

/** Dados de exemplo para download de HTML */
function sampleHtmlDownloadData() {
  return {
    url: 'https://example.com/page',
    sha256: 'abc123def456',
    fileSize: 8192,
  };
}

/** Dados de exemplo para tecla virtual */
function sampleKeypressData() {
  return {
    key: 'a',
    targetField: 'input#search',
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('ForensicLogger', () => {
  let logger: ForensicLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    setupNTPMock();
    logger = new ForensicLogger();
    logger.startSession('session-001');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── logHttpRequest (Requisito 17.1) ────────────────────────

  describe('logHttpRequest', () => {
    it('deve registrar evento HTTP com tipo correto e dados completos', () => {
      const data = sampleHttpData();
      logger.logHttpRequest(data);

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (ISO 27037 §6.5)
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('http_request');
      expect(entries[0].data).toMatchObject({
        url: data.url,
        method: data.method,
        statusCode: data.statusCode,
        redirectChain: data.redirectChain,
        contentType: data.contentType,
        responseSize: data.responseSize,
      });
    });

    it('deve incluir timestampUTC e ntpOffset do NTPClient', () => {
      setupNTPMock('2025-06-01T12:00:00.000Z', 250);
      logger.logHttpRequest(sampleHttpData());

      const entries = logger.finalize();
      const httpData = entries[0].data as { timestampUTC: string; ntpOffset: number };
      expect(httpData.timestampUTC).toBe('2025-06-01T12:00:00.000Z');
      expect(httpData.ntpOffset).toBe(250);
    });
  });

  // ─── logNavigation (Requisito 17.2) ─────────────────────────

  describe('logNavigation', () => {
    it('deve registrar evento de navegação com tipo correto e dados completos', () => {
      const data = sampleNavigationData();
      logger.logNavigation(data);

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (ISO 27037 §6.5)
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('navigation');
      expect(entries[0].data).toMatchObject({
        actionType: data.actionType,
        sourceUrl: data.sourceUrl,
        destinationUrl: data.destinationUrl,
        pageTitle: data.pageTitle,
      });
    });

    it('deve incluir timestampUTC do NTPClient', () => {
      setupNTPMock('2025-06-01T14:00:00.000Z');
      logger.logNavigation(sampleNavigationData());

      const entries = logger.finalize();
      const navData = entries[0].data as { timestampUTC: string };
      expect(navData.timestampUTC).toBe('2025-06-01T14:00:00.000Z');
    });
  });

  // ─── logHtmlDownload (Requisito 17.3) ───────────────────────

  describe('logHtmlDownload', () => {
    it('deve registrar evento de download HTML com tipo correto e dados completos', () => {
      const data = sampleHtmlDownloadData();
      logger.logHtmlDownload(data);

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (ISO 27037 §6.5)
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('html_download');
      expect(entries[0].data).toMatchObject({
        url: data.url,
        sha256: data.sha256,
        fileSize: data.fileSize,
      });
    });

    it('deve incluir timestampUTC do NTPClient', () => {
      setupNTPMock('2025-06-01T15:30:00.000Z');
      logger.logHtmlDownload(sampleHtmlDownloadData());

      const entries = logger.finalize();
      const dlData = entries[0].data as { timestampUTC: string };
      expect(dlData.timestampUTC).toBe('2025-06-01T15:30:00.000Z');
    });
  });

  // ─── logVirtualKeypress (Requisito 17.4) ────────────────────

  describe('logVirtualKeypress', () => {
    it('deve registrar evento de tecla virtual com tipo correto e dados completos', () => {
      const data = sampleKeypressData();
      logger.logVirtualKeypress(data);

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (ISO 27037 §6.5)
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('virtual_keypress');
      expect(entries[0].data).toMatchObject({
        key: data.key,
        targetField: data.targetField,
      });
    });

    it('deve incluir timestampUTC do NTPClient', () => {
      setupNTPMock('2025-06-01T16:00:00.000Z');
      logger.logVirtualKeypress(sampleKeypressData());

      const entries = logger.finalize();
      const kpData = entries[0].data as { timestampUTC: string };
      expect(kpData.timestampUTC).toBe('2025-06-01T16:00:00.000Z');
    });
  });

  // ─── logEvent (evento genérico) ─────────────────────────────

  describe('logEvent', () => {
    it('deve registrar evento genérico com tipo e dados fornecidos', () => {
      const data = {
        timestampUTC: '2025-06-01T17:00:00.000Z',
        event: 'activated' as const,
        details: 'Lockdown ativado',
      };
      logger.logEvent('lockdown_event', data);

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (ISO 27037 §6.5)
      expect(entries).toHaveLength(2);
      expect(entries[0].type).toBe('lockdown_event');
      expect(entries[0].data).toEqual(data);
    });

    it('deve registrar evento PISA step', () => {
      const data = {
        timestampUTC: '2025-06-01T17:05:00.000Z',
        step: 'checkConnectivity',
        status: 'ok' as const,
        hash: 'abc123',
      };
      logger.logEvent('pisa_step', data);

      const entries = logger.finalize();
      expect(entries[0].type).toBe('pisa_step');
      expect(entries[0].data).toEqual(data);
    });
  });

  // ─── finalize() (Requisito 17.5) ───────────────────────────

  describe('finalize', () => {
    it('deve retornar todas as entradas em ordem cronológica de inserção', () => {
      let callCount = 0;
      const timestamps = [
        '2025-06-01T10:00:00.000Z',
        '2025-06-01T10:01:00.000Z',
        '2025-06-01T10:02:00.000Z',
        '2025-06-01T10:03:00.000Z',
        '2025-06-01T10:04:00.000Z', // session_end adicionado por finalize()
      ];
      mockGetAdjustedTimestamp.mockImplementation(() => timestamps[callCount++] ?? timestamps[timestamps.length - 1]);

      logger.logHttpRequest(sampleHttpData());
      logger.logNavigation(sampleNavigationData());
      logger.logHtmlDownload(sampleHtmlDownloadData());
      logger.logVirtualKeypress(sampleKeypressData());

      const entries = logger.finalize();
      // finalize() adiciona session_end automaticamente (ISO 27037 §6.5)
      expect(entries).toHaveLength(5);
      expect(entries[0].type).toBe('http_request');
      expect(entries[1].type).toBe('navigation');
      expect(entries[2].type).toBe('html_download');
      expect(entries[3].type).toBe('virtual_keypress');
      expect(entries[4].type).toBe('capture_event');
    });

    it('deve impedir novas entradas após finalização', () => {
      logger.logHttpRequest(sampleHttpData());
      logger.finalize();

      // Tentativas de log após finalize devem ser ignoradas
      logger.logHttpRequest(sampleHttpData());
      logger.logNavigation(sampleNavigationData());
      logger.logHtmlDownload(sampleHtmlDownloadData());
      logger.logVirtualKeypress(sampleKeypressData());
      logger.logEvent('lockdown_event', {
        timestampUTC: '2025-06-01T18:00:00.000Z',
        event: 'activated' as const,
        details: 'teste',
      });

      // getEntryCount deve permanecer 2 (http_request + session_end adicionado por finalize)
      expect(logger.getEntryCount()).toBe(2);
    });

    it('deve retornar cópia das entradas (não referência interna)', () => {
      logger.logHttpRequest(sampleHttpData());
      const entries1 = logger.finalize();
      const entries2 = logger.finalize();

      expect(entries1).toEqual(entries2);
      expect(entries1).not.toBe(entries2);
    });
  });

  // ─── getLogHash() ──────────────────────────────────────────

  describe('getLogHash', () => {
    it('deve retornar hash SHA-256 hexadecimal válido (64 caracteres)', async () => {
      logger.logHttpRequest(sampleHttpData());
      const hash = await logger.getLogHash();

      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it('deve produzir hash consistente para as mesmas entradas (determinismo)', async () => {
      // Logger A
      const loggerA = new ForensicLogger();
      loggerA.startSession('session-a');
      loggerA.logHttpRequest(sampleHttpData());

      // Logger B — mesmos dados, mesma ordem
      const loggerB = new ForensicLogger();
      loggerB.startSession('session-b');
      loggerB.logHttpRequest(sampleHttpData());

      const hashA = await loggerA.getLogHash();
      const hashB = await loggerB.getLogHash();

      expect(hashA).toBe(hashB);
    });

    it('deve corresponder ao SHA-256 calculado manualmente sobre JSON.stringify(entries)', async () => {
      logger.logHttpRequest(sampleHttpData());

      // finalize() adiciona session_end, então chamamos primeiro para ter as entradas completas
      const entries = logger.finalize();
      const hash = await logger.getLogHash();

      // Calcula hash esperado manualmente via hash-wasm (mesma engine do ForensicLogger)
      const expected = await sha256(JSON.stringify(entries));

      expect(hash).toBe(expected);
    });
  });

  // ─── Timestamps NTP-adjusted ───────────────────────────────

  describe('Timestamps com ajuste NTP', () => {
    it('deve usar NTPClient.getAdjustedTimestamp() para cada entrada registrada', () => {
      logger.logHttpRequest(sampleHttpData());
      logger.logNavigation(sampleNavigationData());
      logger.logHtmlDownload(sampleHtmlDownloadData());
      logger.logVirtualKeypress(sampleKeypressData());

      // 4 chamadas de log que usam getTimestamp internamente
      // logHttpRequest chama getAdjustedTimestamp + getOffset
      // logNavigation, logHtmlDownload, logVirtualKeypress chamam getAdjustedTimestamp
      expect(mockGetAdjustedTimestamp).toHaveBeenCalledTimes(4);
    });

    it('deve usar NTPClient.getOffset() para entradas HTTP', () => {
      logger.logHttpRequest(sampleHttpData());

      expect(mockGetOffset).toHaveBeenCalledTimes(1);
    });
  });

  // ─── Métodos auxiliares ────────────────────────────────────

  describe('getSessionId / getEntryCount', () => {
    it('deve retornar o sessionId configurado', () => {
      expect(logger.getSessionId()).toBe('session-001');
    });

    it('deve retornar contagem correta de entradas', () => {
      expect(logger.getEntryCount()).toBe(0);

      logger.logHttpRequest(sampleHttpData());
      expect(logger.getEntryCount()).toBe(1);

      logger.logNavigation(sampleNavigationData());
      expect(logger.getEntryCount()).toBe(2);
    });
  });
});
