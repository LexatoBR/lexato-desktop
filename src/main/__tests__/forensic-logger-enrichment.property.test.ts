/**
 * Testes de propriedade — Enriquecimento do ForensicLogger.
 *
 * Usa fast-check para verificar propriedades universais do enriquecimento
 * forense conforme ISO 27037 e design do Forensic Log Enrichment.
 *
 * Feature: forensic-log-enrichment
 * Valida: Requisitos 1.1, 1.2, 1.3, 2.1, 2.2, 3.1, 3.2, 3.3, 3.4
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as crypto from 'crypto';
import fc from 'fast-check';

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
import type { ChainedForensicLogEntry } from '../forensic-logger';
import type {
  EnrichedSessionContext,
  EnrichedSessionEndContext,
  CaptureEventLog,
  HttpRequestLog,
  NavigationLog,
  DomainInfoLog,
  DnsResolutionLog,
} from '../../shared/types';

// ─── Arbitrários ────────────────────────────────────────────────

/** Gera string hexadecimal de comprimento fixo */
const hexArb = (len: number) =>
  fc.stringMatching(new RegExp(`^[0-9a-f]{${len}}$`));

/** Gera string não-vazia */
const nonEmptyStringArb = fc.string({ minLength: 1, maxLength: 80 }).filter(s => s.trim().length > 0);

/** Gera email simples */
const emailArb = fc.tuple(
  fc.stringMatching(/^[a-z]{2,10}$/),
  fc.stringMatching(/^[a-z]{2,8}$/),
  fc.constantFrom('com', 'org', 'net', 'io'),
).map(([user, domain, tld]) => `${user}@${domain}.${tld}`);

/** Gera timestamp ISO 8601 */
const isoTimestampArb = fc.integer({
  min: new Date('2020-01-01').getTime(),
  max: new Date('2030-12-31').getTime(),
}).map(ts => new Date(ts).toISOString());

/** Gera objeto author */
const authorArb = fc.record({
  userId: fc.uuid(),
  fullName: nonEmptyStringArb,
  email: emailArb,
});

/** Gera objeto device */
const deviceArb = fc.record({
  hostname: nonEmptyStringArb,
  platform: fc.constantFrom('darwin', 'win32', 'linux'),
  arch: fc.constantFrom('arm64', 'x64', 'ia32'),
  osVersion: nonEmptyStringArb,
  totalMemoryMB: fc.integer({ min: 512, max: 131072 }),
  cpuModel: nonEmptyStringArb,
  cpuCores: fc.integer({ min: 1, max: 128 }),
  screenResolution: fc.tuple(
    fc.integer({ min: 320, max: 7680 }),
    fc.integer({ min: 240, max: 4320 }),
  ).map(([w, h]) => `${w}x${h}`),
});

/** Gera objeto locale */
const localeArb = fc.record({
  language: fc.constantFrom('pt-BR', 'en-US', 'es-ES', 'fr-FR', 'de-DE'),
  timezone: fc.constantFrom(
    'America/Sao_Paulo', 'America/New_York', 'Europe/London',
    'Asia/Tokyo', 'UTC',
  ),
  timezoneOffset: fc.integer({ min: -720, max: 840 }),
});

/** Gera objeto network */
const networkArb = fc.record({
  publicIp: fc.oneof(
    fc.ipV4(),
    fc.constant('unavailable'),
  ),
  localIp: fc.ipV4(),
  isp: nonEmptyStringArb,
  connectionType: fc.constantFrom('wifi' as const, 'ethernet' as const, 'cellular' as const, 'unknown' as const),
  networkInterfaces: fc.array(
    fc.record({
      name: fc.constantFrom('en0', 'eth0', 'wlan0', 'lo0'),
      family: fc.constantFrom('IPv4' as const, 'IPv6' as const),
    }),
    { minLength: 1, maxLength: 5 },
  ),
});

/** Gera objeto geoLocation (ou null) */
const geoLocationArb = fc.oneof(
  fc.constant(null),
  fc.record({
    country: nonEmptyStringArb,
    countryCode: fc.stringMatching(/^[A-Z]{2}$/),
    region: nonEmptyStringArb,
    city: nonEmptyStringArb,
    latitude: fc.double({ min: -90, max: 90, noNaN: true }),
    longitude: fc.double({ min: -180, max: 180, noNaN: true }),
    source: fc.constant('ip-geolocation' as const),
  }),
);

/** Gera objeto ntp */
const ntpArb = fc.record({
  offsetMs: fc.integer({ min: -5000, max: 5000 }),
  servers: fc.array(
    fc.constantFrom('a.ntp.br', 'b.ntp.br', 'pool.ntp.org', 'time.google.com'),
    { minLength: 1, maxLength: 4 },
  ),
  syncStatus: fc.constantFrom('synced' as const, 'failed' as const),
  medianOffsetMs: fc.integer({ min: -5000, max: 5000 }),
});

/** Gera objeto capture */
const captureArb = fc.record({
  captureId: fc.uuid(),
  targetUrl: fc.webUrl(),
  captureType: fc.constantFrom('screenshot' as const, 'video' as const),
  requestedAt: isoTimestampArb,
});

/** Gera objeto integrity */
const integrityArb = fc.record({
  appBinaryHash: hexArb(64),
  pisaResult: fc.record({
    status: fc.constantFrom('PISA_OK' as const, 'PISA_FALHA' as const),
    initHash: hexArb(64),
    stepsExecuted: fc.integer({ min: 0, max: 20 }),
    durationMs: fc.integer({ min: 0, max: 30000 }),
  }),
  isPackaged: fc.boolean(),
});

/** Gera EnrichedSessionContext completo */
const enrichedSessionContextArb: fc.Arbitrary<EnrichedSessionContext> = fc.record({
  author: authorArb,
  device: deviceArb,
  locale: localeArb,
  network: networkArb,
  geoLocation: geoLocationArb,
  ntp: ntpArb,
  capture: captureArb,
  integrity: integrityArb,
});

// ─── Testes de Propriedade ──────────────────────────────────────

describe('ForensicLogger — Testes de Propriedade (fast-check)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAdjustedTimestamp.mockReturnValue('2025-06-01T12:00:00.000Z');
    mockGetOffset.mockReturnValue(150);
  });

  /**
   * Feature: forensic-log-enrichment, Property 1: Enriquecimento completo do session_start
   *
   * Para qualquer contexto enriquecido válido (author, device, locale, network,
   * geoLocation, ntp, capture, integrity), quando logSessionStart(context) é chamado,
   * a entrada session_start resultante deve conter todos os campos fornecidos no
   * contexto com os mesmos valores, além do campo tool_versions atualizado.
   *
   * Validates: Requirements 1.1, 1.2, 1.3, 2.1, 2.2, 3.1, 3.2, 3.3, 3.4
   */
  describe('Property 1: Enriquecimento completo do session_start', () => {
    it('todos os campos do contexto enriquecido aparecem na entrada session_start com os mesmos valores', () => {
      fc.assert(
        fc.property(
          enrichedSessionContextArb,
          (context) => {
            // Arrange
            const logger = new ForensicLogger();
            logger.startSession('test-session');

            // Act
            logger.logSessionStart(context);

            // Assert — obter a entrada session_start
            const entries = logger.getEntries();
            expect(entries).toHaveLength(1);

            const entry = entries[0];
            expect(entry.type).toBe('capture_event');

            const data = entry.data as CaptureEventLog;
            expect(data.event).toBe('session_start');

            // Verifica campo author (Requisito 1.1)
            expect(data.author).toEqual(context.author);

            // Verifica campo device (Requisito 1.2)
            expect(data.device).toEqual(context.device);

            // Verifica campo locale (Requisito 1.3)
            expect(data.locale).toEqual(context.locale);

            // Verifica campo network (Requisito 2.1)
            expect(data.network).toEqual(context.network);

            // Verifica campo geoLocation (Requisito 2.2)
            expect(data.geoLocation).toEqual(context.geoLocation);

            // Verifica campo ntp (Requisito 3.1)
            expect(data.ntp).toEqual(context.ntp);

            // Verifica campo capture (Requisito 3.2)
            expect(data.capture).toEqual(context.capture);

            // Verifica campo integrity (Requisito 3.3)
            expect(data.integrity).toEqual(context.integrity);

            // Verifica que tool_versions está presente e atualizado (Requisito 3.4)
            expect(data.tool_versions).toBeDefined();
            expect(data.tool_versions!.electron).toBeDefined();
            expect(data.tool_versions!.chromium).toBeDefined();
            expect(data.tool_versions!.node).toBeDefined();
            expect(data.tool_versions!.hashWasm).toBeDefined();
            expect(data.tool_versions!.os).toBeDefined();
            expect(data.tool_versions!.app).toBeDefined();

            // Verifica que timestampUTC está presente
            expect(data.timestampUTC).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  /**
   * Feature: forensic-log-enrichment, Property 2: Enriquecimento completo do session_end
   *
   * Para qualquer sessão com N entradas de tipos variados (http_request, navigation,
   * domain_info, dns_resolution, capture_event), quando logSessionEnd(context) é chamado,
   * a entrada session_end resultante deve conter:
   * - summary.totalLogEntries igual ao número de entradas registradas
   * - chainIntegrity.totalEntries consistente
   * - chainIntegrity.verified igual a true
   * - merkleRoot como string hexadecimal de 64 caracteres
   * - timestamps.sessionStartUTC anterior a timestamps.sessionEndUTC
   *
   * Validates: Requirements 6.1, 6.2, 6.3, 6.4
   */
  describe('Property 2: Enriquecimento completo do session_end', () => {
    /** Gera uma entrada http_request válida */
    const httpRequestEntryArb = fc.record({
      url: fc.webUrl(),
      method: fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH'),
      statusCode: fc.constantFrom(200, 301, 302, 404, 500),
      redirectChain: fc.array(fc.webUrl(), { minLength: 0, maxLength: 3 }),
      contentType: fc.constantFrom('text/html', 'application/json', 'image/png'),
      responseSize: fc.integer({ min: 0, max: 10_000_000 }),
    });

    /** Gera uma entrada navigation válida */
    const navigationEntryArb = fc.record({
      actionType: fc.constantFrom(
        'link_click' as const,
        'address_bar' as const,
        'forward' as const,
        'back' as const,
        'reload' as const,
      ),
      sourceUrl: fc.webUrl(),
      destinationUrl: fc.webUrl(),
      pageTitle: nonEmptyStringArb,
    });

    /** Gera uma entrada domain_info válida */
    const domainInfoEntryArb: fc.Arbitrary<DomainInfoLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      registrar: nonEmptyStringArb,
      registrantOrganization: nonEmptyStringArb,
      creationDate: isoTimestampArb,
      expirationDate: isoTimestampArb,
      nameServers: fc.array(nonEmptyStringArb, { minLength: 1, maxLength: 4 }),
      dnssec: fc.constantFrom('signed' as const, 'unsigned' as const),
      source: fc.constantFrom('rdap' as const, 'whois' as const),
      status: fc.constantFrom('available' as const, 'unavailable' as const),
    });

    /** Gera uma entrada dns_resolution válida */
    const dnsResolutionEntryArb: fc.Arbitrary<DnsResolutionLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      addresses: fc.array(fc.ipV4(), { minLength: 1, maxLength: 4 }),
      ttl: fc.oneof(fc.constant(null), fc.integer({ min: 30, max: 86400 })),
      resolverUsed: fc.constantFrom('system' as const, 'doh-cloudflare' as const, 'doh-google' as const),
      resolvedAt: isoTimestampArb,
      status: fc.constantFrom('resolved' as const, 'failed' as const),
    });

    /** Gera ação de adicionar entrada ao logger (discriminated union) */
    const logActionArb = fc.oneof(
      httpRequestEntryArb.map(data => ({ kind: 'http_request' as const, data })),
      navigationEntryArb.map(data => ({ kind: 'navigation' as const, data })),
      domainInfoEntryArb.map(data => ({ kind: 'domain_info' as const, data })),
      dnsResolutionEntryArb.map(data => ({ kind: 'dns_resolution' as const, data })),
      fc.record({
        event: fc.constantFrom('dom_modification', 'screenshot_taken', 'video_started'),
        timestampUTC: isoTimestampArb,
      }).map(data => ({ kind: 'capture_event' as const, data })),
    );

    /** Gera par de timestamps onde start < end */
    const orderedTimestampsArb = fc.tuple(
      fc.integer({ min: new Date('2020-01-01').getTime(), max: new Date('2028-12-31').getTime() }),
      fc.integer({ min: 1000, max: 3_600_000 }), // duração entre 1s e 1h
    ).map(([startMs, durationMs]) => ({
      sessionStartUTC: new Date(startMs).toISOString(),
      sessionEndUTC: new Date(startMs + durationMs).toISOString(),
      durationMs,
    }));

    /** Gera EnrichedSessionEndContext com timestamps ordenados */
    const enrichedSessionEndContextArb = fc.tuple(
      orderedTimestampsArb,
      fc.record({
        totalArtifacts: fc.integer({ min: 0, max: 50 }),
        totalBytes: fc.integer({ min: 0, max: 100_000_000 }),
        captureHashes: fc.dictionary(
          fc.constantFrom('screenshot', 'mhtml', 'forensic-log', 'thumbnail', 'favicon', 'tls-certificates'),
          hexArb(64),
          { minKeys: 0, maxKeys: 6 },
        ),
        sessionDurationMs: fc.integer({ min: 0, max: 3_600_000 }),
        totalHttpRequests: fc.integer({ min: 0, max: 1000 }),
        totalDomModifications: fc.integer({ min: 0, max: 500 }),
        totalLogEntries: fc.integer({ min: 0, max: 1000 }),
      }),
      hexArb(64),
      fc.integer({ min: 0, max: 20 }),
      fc.integer({ min: -5000, max: 5000 }),
    ).map(([ts, summary, merkleRoot, ntpSyncCount, lastNtpOffsetMs]) => ({
      summary: { ...summary, sessionDurationMs: ts.durationMs },
      merkleRoot,
      chainIntegrity: {
        totalEntries: 0, // será sobrescrito pelo logger
        firstHash: '0'.repeat(64),
        lastHash: '0'.repeat(64),
        verified: true,
      },
      timestamps: {
        sessionStartUTC: ts.sessionStartUTC,
        sessionEndUTC: ts.sessionEndUTC,
        ntpSyncCount,
        lastNtpOffsetMs,
      },
    } satisfies EnrichedSessionEndContext));

    it('session_end contém summary, chainIntegrity, merkleRoot e timestamps consistentes', () => {
      fc.assert(
        fc.property(
          fc.array(logActionArb, { minLength: 0, maxLength: 20 }),
          enrichedSessionEndContextArb,
          (actions, endContext) => {
            // Arrange
            const logger = new ForensicLogger();
            logger.startSession('test-session-end');

            // Registra session_start (conta como 1 entrada)
            logger.logSessionStart();

            // Act — adiciona N entradas de tipos variados
            for (const action of actions) {
              switch (action.kind) {
                case 'http_request':
                  logger.logHttpRequest(action.data);
                  break;
                case 'navigation':
                  logger.logNavigation(action.data);
                  break;
                case 'domain_info':
                  logger.logDomainInfo(action.data);
                  break;
                case 'dns_resolution':
                  logger.logDnsResolution(action.data);
                  break;
                case 'capture_event':
                  logger.logEvent('capture_event', action.data);
                  break;
              }
            }

            // Número de entradas ANTES do session_end
            const entriesBeforeEnd = logger.getEntryCount();
            // Deve ser 1 (session_start) + N (ações adicionadas)
            expect(entriesBeforeEnd).toBe(1 + actions.length);

            // Act — registra session_end com contexto enriquecido
            logger.logSessionEnd(endContext);

            // Assert — obter a última entrada (session_end)
            const allEntries = logger.getEntries();
            const lastEntry = allEntries[allEntries.length - 1];
            expect(lastEntry.type).toBe('capture_event');

            const data = lastEntry.data as CaptureEventLog;
            expect(data.event).toBe('session_end');

            // Requisito 6.1: summary.totalLogEntries igual ao número de entradas antes do session_end
            expect(data.summary).toBeDefined();
            expect(data.summary!.totalLogEntries).toBe(entriesBeforeEnd);

            // Requisito 6.1: summary.totalHttpRequests contado corretamente
            const expectedHttpRequests = actions.filter(a => a.kind === 'http_request').length;
            expect(data.summary!.totalHttpRequests).toBe(expectedHttpRequests);

            // Requisito 6.3: chainIntegrity.totalEntries consistente com entradas antes do session_end
            expect(data.chainIntegrity).toBeDefined();
            expect(data.chainIntegrity!.totalEntries).toBe(entriesBeforeEnd);

            // Requisito 6.3: chainIntegrity.verified deve ser true (cadeia íntegra)
            expect(data.chainIntegrity!.verified).toBe(true);

            // Requisito 6.3: chainIntegrity.firstHash e lastHash devem ser hex de 64 caracteres
            expect(data.chainIntegrity!.firstHash).toMatch(/^[0-9a-f]{64}$/);
            expect(data.chainIntegrity!.lastHash).toMatch(/^[0-9a-f]{64}$/);

            // Requisito 6.2: merkleRoot deve ser string hexadecimal de 64 caracteres
            expect(data.merkleRoot).toBeDefined();
            expect(data.merkleRoot).toMatch(/^[0-9a-f]{64}$/);

            // Requisito 6.4: timestamps.sessionStartUTC anterior a timestamps.sessionEndUTC
            expect(data.timestamps).toBeDefined();
            const startTime = new Date(data.timestamps!.sessionStartUTC).getTime();
            const endTime = new Date(data.timestamps!.sessionEndUTC).getTime();
            expect(startTime).toBeLessThan(endTime);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  /**
   * Feature: forensic-log-enrichment, Property 3: Eventos domain_info e dns_resolution preservam dados
   *
   * Para qualquer dado de domínio (hostname, registrar, nameServers, etc.) e dado DNS
   * (hostname, addresses, ttl, etc.), quando logDomainInfo(data) e logDnsResolution(data)
   * são chamados, as entradas resultantes devem conter todos os campos fornecidos com os
   * mesmos valores, e os campos timestampUTC e status devem estar presentes.
   *
   * Validates: Requirements 4.1, 5.1
   */
  describe('Property 3: Eventos domain_info e dns_resolution preservam dados', () => {
    /** Gera uma entrada domain_info válida */
    const domainInfoArb: fc.Arbitrary<DomainInfoLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      registrar: nonEmptyStringArb,
      registrantOrganization: nonEmptyStringArb,
      creationDate: isoTimestampArb,
      expirationDate: isoTimestampArb,
      nameServers: fc.array(nonEmptyStringArb, { minLength: 1, maxLength: 4 }),
      dnssec: fc.constantFrom('signed' as const, 'unsigned' as const),
      source: fc.constantFrom('rdap' as const, 'whois' as const),
      status: fc.constantFrom('available' as const, 'unavailable' as const),
    });

    /** Gera uma entrada dns_resolution válida */
    const dnsResolutionArb: fc.Arbitrary<DnsResolutionLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      addresses: fc.array(fc.ipV4(), { minLength: 1, maxLength: 4 }),
      ttl: fc.oneof(fc.constant(null), fc.integer({ min: 30, max: 86400 })),
      resolverUsed: fc.constantFrom('system' as const, 'doh-cloudflare' as const, 'doh-google' as const),
      resolvedAt: isoTimestampArb,
      status: fc.constantFrom('resolved' as const, 'failed' as const),
    });

    it('logDomainInfo preserva todos os campos fornecidos na entrada domain_info', () => {
      fc.assert(
        fc.property(
          domainInfoArb,
          (domainData) => {
            // Arrange
            const logger = new ForensicLogger();
            logger.startSession('test-domain-info');

            // Act
            logger.logDomainInfo(domainData);

            // Assert — obter a entrada domain_info
            const entries = logger.getEntries();
            const domainEntry = entries.find(e => e.type === 'domain_info');
            expect(domainEntry).toBeDefined();
            expect(domainEntry!.type).toBe('domain_info');

            const data = domainEntry!.data as DomainInfoLog;

            // Requisito 4.1: todos os campos fornecidos devem estar presentes com mesmos valores
            expect(data.hostname).toBe(domainData.hostname);
            expect(data.registrar).toBe(domainData.registrar);
            expect(data.registrantOrganization).toBe(domainData.registrantOrganization);
            expect(data.creationDate).toBe(domainData.creationDate);
            expect(data.expirationDate).toBe(domainData.expirationDate);
            expect(data.nameServers).toEqual(domainData.nameServers);
            expect(data.dnssec).toBe(domainData.dnssec);
            expect(data.source).toBe(domainData.source);

            // Campos obrigatórios: timestampUTC e status devem estar presentes
            expect(data.timestampUTC).toBe(domainData.timestampUTC);
            expect(data.status).toBe(domainData.status);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('logDnsResolution preserva todos os campos fornecidos na entrada dns_resolution', () => {
      fc.assert(
        fc.property(
          dnsResolutionArb,
          (dnsData) => {
            // Arrange
            const logger = new ForensicLogger();
            logger.startSession('test-dns-resolution');

            // Act
            logger.logDnsResolution(dnsData);

            // Assert — obter a entrada dns_resolution
            const entries = logger.getEntries();
            const dnsEntry = entries.find(e => e.type === 'dns_resolution');
            expect(dnsEntry).toBeDefined();
            expect(dnsEntry!.type).toBe('dns_resolution');

            const data = dnsEntry!.data as DnsResolutionLog;

            // Requisito 5.1: todos os campos fornecidos devem estar presentes com mesmos valores
            expect(data.hostname).toBe(dnsData.hostname);
            expect(data.addresses).toEqual(dnsData.addresses);
            expect(data.ttl).toBe(dnsData.ttl);
            expect(data.resolverUsed).toBe(dnsData.resolverUsed);
            expect(data.resolvedAt).toBe(dnsData.resolvedAt);

            // Campos obrigatórios: timestampUTC e status devem estar presentes
            expect(data.timestampUTC).toBe(dnsData.timestampUTC);
            expect(data.status).toBe(dnsData.status);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  /**
   * Feature: forensic-log-enrichment, Property 6: Integridade da cadeia de hashes com entradas enriquecidas
   *
   * Para qualquer sequência de entradas do forensic log (incluindo session_start enriquecido,
   * domain_info, dns_resolution, http_request, navigation e session_end enriquecido), cada
   * entrada na posição `i > 0` deve ter `previousHash` igual ao `entryHash` da entrada na
   * posição `i - 1`, e `chainIntegrity.verified` no session_end deve ser `true`. Se qualquer
   * entrada for adulterada após registro, a verificação sequencial deve falhar.
   *
   * Validates: Requirements 13.1, 13.5
   */
  describe('Property 6: Integridade da cadeia de hashes com entradas enriquecidas', () => {
    /** Gera uma entrada http_request válida */
    const httpRequestArb = fc.record({
      url: fc.webUrl(),
      method: fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH'),
      statusCode: fc.constantFrom(200, 301, 302, 404, 500),
      redirectChain: fc.array(fc.webUrl(), { minLength: 0, maxLength: 3 }),
      contentType: fc.constantFrom('text/html', 'application/json', 'image/png'),
      responseSize: fc.integer({ min: 0, max: 10_000_000 }),
    });

    /** Gera uma entrada navigation válida */
    const navigationArb = fc.record({
      actionType: fc.constantFrom(
        'link_click' as const,
        'address_bar' as const,
        'forward' as const,
        'back' as const,
        'reload' as const,
      ),
      sourceUrl: fc.webUrl(),
      destinationUrl: fc.webUrl(),
      pageTitle: nonEmptyStringArb,
    });

    /** Gera uma entrada domain_info válida */
    const domainInfoArb: fc.Arbitrary<DomainInfoLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      registrar: nonEmptyStringArb,
      registrantOrganization: nonEmptyStringArb,
      creationDate: isoTimestampArb,
      expirationDate: isoTimestampArb,
      nameServers: fc.array(nonEmptyStringArb, { minLength: 1, maxLength: 4 }),
      dnssec: fc.constantFrom('signed' as const, 'unsigned' as const),
      source: fc.constantFrom('rdap' as const, 'whois' as const),
      status: fc.constantFrom('available' as const, 'unavailable' as const),
    });

    /** Gera uma entrada dns_resolution válida */
    const dnsResolutionArb: fc.Arbitrary<DnsResolutionLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      addresses: fc.array(fc.ipV4(), { minLength: 1, maxLength: 4 }),
      ttl: fc.oneof(fc.constant(null), fc.integer({ min: 30, max: 86400 })),
      resolverUsed: fc.constantFrom('system' as const, 'doh-cloudflare' as const, 'doh-google' as const),
      resolvedAt: isoTimestampArb,
      status: fc.constantFrom('resolved' as const, 'failed' as const),
    });

    /** Gera ação de adicionar entrada ao logger (discriminated union) */
    const logActionArb = fc.oneof(
      httpRequestArb.map(data => ({ kind: 'http_request' as const, data })),
      navigationArb.map(data => ({ kind: 'navigation' as const, data })),
      domainInfoArb.map(data => ({ kind: 'domain_info' as const, data })),
      dnsResolutionArb.map(data => ({ kind: 'dns_resolution' as const, data })),
    );

    /** Gera par de timestamps onde start < end */
    const orderedTimestampsArb = fc.tuple(
      fc.integer({ min: new Date('2020-01-01').getTime(), max: new Date('2028-12-31').getTime() }),
      fc.integer({ min: 1000, max: 3_600_000 }),
    ).map(([startMs, durationMs]) => ({
      sessionStartUTC: new Date(startMs).toISOString(),
      sessionEndUTC: new Date(startMs + durationMs).toISOString(),
      durationMs,
    }));

    /** Gera EnrichedSessionEndContext */
    const sessionEndContextArb = fc.tuple(
      orderedTimestampsArb,
      hexArb(64),
      fc.integer({ min: 0, max: 20 }),
      fc.integer({ min: -5000, max: 5000 }),
    ).map(([ts, merkleRoot, ntpSyncCount, lastNtpOffsetMs]) => ({
      summary: {
        totalArtifacts: 0,
        totalBytes: 0,
        captureHashes: {},
        sessionDurationMs: ts.durationMs,
        totalHttpRequests: 0,
        totalDomModifications: 0,
        totalLogEntries: 0,
      },
      merkleRoot,
      chainIntegrity: {
        totalEntries: 0,
        firstHash: '0'.repeat(64),
        lastHash: '0'.repeat(64),
        verified: true,
      },
      timestamps: {
        sessionStartUTC: ts.sessionStartUTC,
        sessionEndUTC: ts.sessionEndUTC,
        ntpSyncCount,
        lastNtpOffsetMs,
      },
    } satisfies EnrichedSessionEndContext));

    /**
     * Executa ações no logger e retorna as entradas encadeadas.
     */
    function buildSession(
      actions: Array<{ kind: string; data: unknown }>,
      endContext: EnrichedSessionEndContext,
      startContext?: EnrichedSessionContext,
    ): ChainedForensicLogEntry[] {
      const logger = new ForensicLogger();
      logger.startSession(`chain-test-${Date.now()}`);
      logger.logSessionStart(startContext);

      for (const action of actions) {
        switch (action.kind) {
          case 'http_request':
            logger.logHttpRequest(action.data as Parameters<ForensicLogger['logHttpRequest']>[0]);
            break;
          case 'navigation':
            logger.logNavigation(action.data as Parameters<ForensicLogger['logNavigation']>[0]);
            break;
          case 'domain_info':
            logger.logDomainInfo(action.data as DomainInfoLog);
            break;
          case 'dns_resolution':
            logger.logDnsResolution(action.data as DnsResolutionLog);
            break;
        }
      }

      logger.logSessionEnd(endContext);
      return logger.getChainedEntries();
    }

    /**
     * Recalcula o entryHash de uma entrada encadeada (sem o campo entryHash).
     */
    function recalcEntryHash(entry: ChainedForensicLogEntry): string {
      const { entryHash: _, ...withoutHash } = entry;
      const serialized = JSON.stringify(withoutHash);
      return crypto.createHash('sha256').update(serialized).digest('hex');
    }

    it('encadeamento: entry[i].previousHash === entry[i-1].entryHash para todas as entradas', () => {
      fc.assert(
        fc.property(
          fc.array(logActionArb, { minLength: 1, maxLength: 15 }),
          enrichedSessionContextArb,
          sessionEndContextArb,
          (actions, startCtx, endCtx) => {
            const entries = buildSession(actions, endCtx, startCtx);

            // Deve ter pelo menos 3 entradas: session_start + N ações + session_end
            expect(entries.length).toBeGreaterThanOrEqual(3);

            // Requisito 13.1: primeira entrada aponta para genesis hash (64 zeros)
            expect(entries[0].previousHash).toBe('0'.repeat(64));

            // Requisito 13.1: cada entrada subsequente encadeia com a anterior
            for (let i = 1; i < entries.length; i++) {
              expect(entries[i].previousHash).toBe(entries[i - 1].entryHash);
            }

            // Verifica que cada entryHash é consistente com o conteúdo serializado
            for (const entry of entries) {
              const recalculated = recalcEntryHash(entry);
              expect(entry.entryHash).toBe(recalculated);
            }

            // Requisito 13.5: chainIntegrity.verified no session_end deve ser true
            const lastEntry = entries[entries.length - 1];
            expect(lastEntry.type).toBe('capture_event');
            const sessionEndData = lastEntry.data as CaptureEventLog;
            expect(sessionEndData.event).toBe('session_end');
            expect(sessionEndData.chainIntegrity).toBeDefined();
            expect(sessionEndData.chainIntegrity!.verified).toBe(true);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('adulteração de qualquer entrada invalida a cadeia de hashes', () => {
      fc.assert(
        fc.property(
          fc.array(logActionArb, { minLength: 1, maxLength: 10 }),
          sessionEndContextArb,
          (actions, endCtx) => {
            const entries = buildSession(actions, endCtx);
            const totalEntries = entries.length;

            // Escolhe um índice aleatório para adulterar (exceto session_end para simplificar)
            const tamperIndex = Math.floor(Math.random() * (totalEntries - 1));

            // Cria cópia profunda das entradas e adultera o campo data
            const tampered = entries.map(e => ({
              ...e,
              data: JSON.parse(JSON.stringify(e.data)),
            }));
            // Injeta campo espúrio para simular adulteração
            (tampered[tamperIndex].data as Record<string, unknown>).__tampered = true;

            // Após adulteração, o entryHash recalculado da entrada adulterada
            // não deve mais coincidir com o entryHash original
            const recalculated = recalcEntryHash(tampered[tamperIndex]);
            expect(recalculated).not.toBe(entries[tamperIndex].entryHash);

            // Verificação sequencial: se recalcularmos os hashes da cadeia adulterada,
            // a cadeia se rompe a partir do ponto de adulteração
            let chainBroken = false;
            for (let i = 0; i < tampered.length; i++) {
              const expectedPrevHash = i === 0 ? '0'.repeat(64) : entries[i - 1].entryHash;
              // O previousHash armazenado ainda aponta para o hash original da entrada anterior
              // Mas se recalcularmos o hash da entrada adulterada, ele diverge
              const currentRecalc = recalcEntryHash(tampered[i]);
              if (currentRecalc !== tampered[i].entryHash) {
                chainBroken = true;
                break;
              }
            }
            expect(chainBroken).toBe(true);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  /**
   * Feature: forensic-log-enrichment, Property 7: Round-trip de serialização do forensic log
   *
   * Para qualquer forensic log válido com entradas enriquecidas,
   * `SHA256(JSON.stringify(entries))` deve produzir o mesmo hash que
   * `SHA256(JSON.stringify(JSON.parse(JSON.stringify(entries))))` — ou seja,
   * serializar, deserializar e re-serializar preserva o hash.
   *
   * Validates: Requirements 13.4
   */
  describe('Property 7: Round-trip de serialização do forensic log', () => {
    /** Gera uma entrada http_request válida */
    const httpRequestArb = fc.record({
      url: fc.webUrl(),
      method: fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH'),
      statusCode: fc.constantFrom(200, 301, 302, 404, 500),
      redirectChain: fc.array(fc.webUrl(), { minLength: 0, maxLength: 3 }),
      contentType: fc.constantFrom('text/html', 'application/json', 'image/png'),
      responseSize: fc.integer({ min: 0, max: 10_000_000 }),
    });

    /** Gera uma entrada navigation válida */
    const navigationArb = fc.record({
      actionType: fc.constantFrom(
        'link_click' as const,
        'address_bar' as const,
        'forward' as const,
        'back' as const,
        'reload' as const,
      ),
      sourceUrl: fc.webUrl(),
      destinationUrl: fc.webUrl(),
      pageTitle: nonEmptyStringArb,
    });

    /** Gera uma entrada domain_info válida */
    const domainInfoArb: fc.Arbitrary<DomainInfoLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      registrar: nonEmptyStringArb,
      registrantOrganization: nonEmptyStringArb,
      creationDate: isoTimestampArb,
      expirationDate: isoTimestampArb,
      nameServers: fc.array(nonEmptyStringArb, { minLength: 1, maxLength: 4 }),
      dnssec: fc.constantFrom('signed' as const, 'unsigned' as const),
      source: fc.constantFrom('rdap' as const, 'whois' as const),
      status: fc.constantFrom('available' as const, 'unavailable' as const),
    });

    /** Gera uma entrada dns_resolution válida */
    const dnsResolutionArb: fc.Arbitrary<DnsResolutionLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      addresses: fc.array(fc.ipV4(), { minLength: 1, maxLength: 4 }),
      ttl: fc.oneof(fc.constant(null), fc.integer({ min: 30, max: 86400 })),
      resolverUsed: fc.constantFrom('system' as const, 'doh-cloudflare' as const, 'doh-google' as const),
      resolvedAt: isoTimestampArb,
      status: fc.constantFrom('resolved' as const, 'failed' as const),
    });

    /** Gera ação de adicionar entrada ao logger */
    const logActionArb = fc.oneof(
      httpRequestArb.map(data => ({ kind: 'http_request' as const, data })),
      navigationArb.map(data => ({ kind: 'navigation' as const, data })),
      domainInfoArb.map(data => ({ kind: 'domain_info' as const, data })),
      dnsResolutionArb.map(data => ({ kind: 'dns_resolution' as const, data })),
    );

    /** Gera par de timestamps onde start < end */
    const orderedTimestampsArb = fc.tuple(
      fc.integer({ min: new Date('2020-01-01').getTime(), max: new Date('2028-12-31').getTime() }),
      fc.integer({ min: 1000, max: 3_600_000 }),
    ).map(([startMs, durationMs]) => ({
      sessionStartUTC: new Date(startMs).toISOString(),
      sessionEndUTC: new Date(startMs + durationMs).toISOString(),
      durationMs,
    }));

    /** Gera EnrichedSessionEndContext */
    const sessionEndContextArb = fc.tuple(
      orderedTimestampsArb,
      hexArb(64),
      fc.integer({ min: 0, max: 20 }),
      fc.integer({ min: -5000, max: 5000 }),
    ).map(([ts, merkleRoot, ntpSyncCount, lastNtpOffsetMs]) => ({
      summary: {
        totalArtifacts: 0,
        totalBytes: 0,
        captureHashes: {},
        sessionDurationMs: ts.durationMs,
        totalHttpRequests: 0,
        totalDomModifications: 0,
        totalLogEntries: 0,
      },
      merkleRoot,
      chainIntegrity: {
        totalEntries: 0,
        firstHash: '0'.repeat(64),
        lastHash: '0'.repeat(64),
        verified: true,
      },
      timestamps: {
        sessionStartUTC: ts.sessionStartUTC,
        sessionEndUTC: ts.sessionEndUTC,
        ntpSyncCount,
        lastNtpOffsetMs,
      },
    } satisfies EnrichedSessionEndContext));

    /** Calcula SHA-256 de uma string */
    function sha256(input: string): string {
      return crypto.createHash('sha256').update(input).digest('hex');
    }

    it('SHA256(stringify(entries)) === SHA256(stringify(parse(stringify(entries))))', () => {
      fc.assert(
        fc.property(
          fc.array(logActionArb, { minLength: 0, maxLength: 15 }),
          enrichedSessionContextArb,
          sessionEndContextArb,
          (actions, startCtx, endCtx) => {
            // Arrange — cria sessão completa com entradas enriquecidas
            const logger = new ForensicLogger();
            logger.startSession(`roundtrip-${Date.now()}`);
            logger.logSessionStart(startCtx);

            for (const action of actions) {
              switch (action.kind) {
                case 'http_request':
                  logger.logHttpRequest(action.data);
                  break;
                case 'navigation':
                  logger.logNavigation(action.data);
                  break;
                case 'domain_info':
                  logger.logDomainInfo(action.data);
                  break;
                case 'dns_resolution':
                  logger.logDnsResolution(action.data);
                  break;
              }
            }

            logger.logSessionEnd(endCtx);

            // Act — obtém entradas e faz round-trip de serialização
            const entries = logger.getEntries();
            const serialized = JSON.stringify(entries);
            const roundTripped = JSON.stringify(JSON.parse(serialized));

            // Assert — Requisito 13.4: hashes devem ser idênticos
            const hashOriginal = sha256(serialized);
            const hashRoundTripped = sha256(roundTripped);
            expect(hashOriginal).toBe(hashRoundTripped);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  /**
   * Feature: forensic-log-enrichment, Property 9: Hash do forensic log como folha da Merkle Tree
   *
   * Para qualquer sessão de captura completa, o `forensicLogHash` no `CapturePackage`
   * deve ser igual ao resultado de `getLogHash()` calculado sobre o log completo
   * (incluindo campos enriquecidos), garantindo que qualquer modificação posterior
   * ao log invalide a Merkle Tree.
   *
   * Validates: Requirements 13.2, 13.3
   */
  describe('Property 9: Hash do forensic log como folha da Merkle Tree', () => {
    /** Gera uma entrada http_request válida */
    const httpRequestArb = fc.record({
      url: fc.webUrl(),
      method: fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH'),
      statusCode: fc.constantFrom(200, 301, 302, 404, 500),
      redirectChain: fc.array(fc.webUrl(), { minLength: 0, maxLength: 3 }),
      contentType: fc.constantFrom('text/html', 'application/json', 'image/png'),
      responseSize: fc.integer({ min: 0, max: 10_000_000 }),
    });

    /** Gera uma entrada navigation válida */
    const navigationArb = fc.record({
      actionType: fc.constantFrom(
        'link_click' as const,
        'address_bar' as const,
        'forward' as const,
        'back' as const,
        'reload' as const,
      ),
      sourceUrl: fc.webUrl(),
      destinationUrl: fc.webUrl(),
      pageTitle: nonEmptyStringArb,
    });

    /** Gera uma entrada domain_info válida */
    const domainInfoArb: fc.Arbitrary<DomainInfoLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      registrar: nonEmptyStringArb,
      registrantOrganization: nonEmptyStringArb,
      creationDate: isoTimestampArb,
      expirationDate: isoTimestampArb,
      nameServers: fc.array(nonEmptyStringArb, { minLength: 1, maxLength: 4 }),
      dnssec: fc.constantFrom('signed' as const, 'unsigned' as const),
      source: fc.constantFrom('rdap' as const, 'whois' as const),
      status: fc.constantFrom('available' as const, 'unavailable' as const),
    });

    /** Gera uma entrada dns_resolution válida */
    const dnsResolutionArb: fc.Arbitrary<DnsResolutionLog> = fc.record({
      timestampUTC: isoTimestampArb,
      hostname: nonEmptyStringArb,
      addresses: fc.array(fc.ipV4(), { minLength: 1, maxLength: 4 }),
      ttl: fc.oneof(fc.constant(null), fc.integer({ min: 30, max: 86400 })),
      resolverUsed: fc.constantFrom('system' as const, 'doh-cloudflare' as const, 'doh-google' as const),
      resolvedAt: isoTimestampArb,
      status: fc.constantFrom('resolved' as const, 'failed' as const),
    });

    /** Gera ação de adicionar entrada ao logger */
    const logActionArb = fc.oneof(
      httpRequestArb.map(data => ({ kind: 'http_request' as const, data })),
      navigationArb.map(data => ({ kind: 'navigation' as const, data })),
      domainInfoArb.map(data => ({ kind: 'domain_info' as const, data })),
      dnsResolutionArb.map(data => ({ kind: 'dns_resolution' as const, data })),
    );

    /** Gera par de timestamps onde start < end */
    const orderedTimestampsArb = fc.tuple(
      fc.integer({ min: new Date('2020-01-01').getTime(), max: new Date('2028-12-31').getTime() }),
      fc.integer({ min: 1000, max: 3_600_000 }),
    ).map(([startMs, durationMs]) => ({
      sessionStartUTC: new Date(startMs).toISOString(),
      sessionEndUTC: new Date(startMs + durationMs).toISOString(),
      durationMs,
    }));

    /** Gera EnrichedSessionEndContext */
    const sessionEndContextArb = fc.tuple(
      orderedTimestampsArb,
      hexArb(64),
      fc.integer({ min: 0, max: 20 }),
      fc.integer({ min: -5000, max: 5000 }),
    ).map(([ts, merkleRoot, ntpSyncCount, lastNtpOffsetMs]) => ({
      summary: {
        totalArtifacts: 0,
        totalBytes: 0,
        captureHashes: {},
        sessionDurationMs: ts.durationMs,
        totalHttpRequests: 0,
        totalDomModifications: 0,
        totalLogEntries: 0,
      },
      merkleRoot,
      chainIntegrity: {
        totalEntries: 0,
        firstHash: '0'.repeat(64),
        lastHash: '0'.repeat(64),
        verified: true,
      },
      timestamps: {
        sessionStartUTC: ts.sessionStartUTC,
        sessionEndUTC: ts.sessionEndUTC,
        ntpSyncCount,
        lastNtpOffsetMs,
      },
    } satisfies EnrichedSessionEndContext));

    /**
     * Constroi sessão completa com entradas enriquecidas e retorna o logger.
     */
    function buildSessionLogger(
      sessionId: string,
      actions: Array<{ kind: string; data: unknown }>,
      startContext: EnrichedSessionContext,
      endContext: EnrichedSessionEndContext,
    ): ForensicLogger {
      const logger = new ForensicLogger();
      logger.startSession(sessionId);
      logger.logSessionStart(startContext);

      for (const action of actions) {
        switch (action.kind) {
          case 'http_request':
            logger.logHttpRequest(action.data as Parameters<ForensicLogger['logHttpRequest']>[0]);
            break;
          case 'navigation':
            logger.logNavigation(action.data as Parameters<ForensicLogger['logNavigation']>[0]);
            break;
          case 'domain_info':
            logger.logDomainInfo(action.data as DomainInfoLog);
            break;
          case 'dns_resolution':
            logger.logDnsResolution(action.data as DnsResolutionLog);
            break;
        }
      }

      logger.logSessionEnd(endContext);
      return logger;
    }

    it('getLogHash() é determinístico: duas chamadas na mesma sessão retornam o mesmo hash', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(logActionArb, { minLength: 1, maxLength: 10 }),
          enrichedSessionContextArb,
          sessionEndContextArb,
          async (actions, startCtx, endCtx) => {
            const logger = buildSessionLogger('determinism-test', actions, startCtx, endCtx);

            // Requisito 13.2: getLogHash() deve ser determinístico
            const hash1 = await logger.getLogHash();
            const hash2 = await logger.getLogHash();

            expect(hash1).toBe(hash2);
            expect(hash1).toMatch(/^[0-9a-f]{64}$/);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('sessões com entradas diferentes produzem hashes diferentes', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(logActionArb, { minLength: 1, maxLength: 10 }),
          fc.array(logActionArb, { minLength: 1, maxLength: 10 }),
          enrichedSessionContextArb,
          sessionEndContextArb,
          async (actions1, actions2, startCtx, endCtx) => {
            // Garante que as ações são diferentes (pelo menos em quantidade)
            fc.pre(JSON.stringify(actions1) !== JSON.stringify(actions2));

            const logger1 = buildSessionLogger('session-a', actions1, startCtx, endCtx);
            const logger2 = buildSessionLogger('session-b', actions2, startCtx, endCtx);

            const hash1 = await logger1.getLogHash();
            const hash2 = await logger2.getLogHash();

            // Requisito 13.3: logs diferentes devem produzir hashes diferentes
            expect(hash1).not.toBe(hash2);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('modificação de qualquer entrada altera o hash do log', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(logActionArb, { minLength: 1, maxLength: 10 }),
          enrichedSessionContextArb,
          sessionEndContextArb,
          async (actions, startCtx, endCtx) => {
            const logger = buildSessionLogger('tamper-test', actions, startCtx, endCtx);

            // Hash original
            const originalHash = await logger.getLogHash();

            // Simula modificação: serializa, adultera, recalcula hash
            const entries = logger.getChainedEntries();
            const tamperIndex = Math.floor(Math.random() * entries.length);

            // Cria cópia adulterada
            const tampered = JSON.parse(JSON.stringify(entries));
            (tampered[tamperIndex].data as Record<string, unknown>).__tampered = true;

            // Recalcula hash sobre entradas adulteradas
            const tamperedSerialized = JSON.stringify(tampered);
            const tamperedHash = crypto.createHash('sha256').update(tamperedSerialized).digest('hex');

            // Requisito 13.2, 13.3: qualquer modificação invalida o hash
            expect(tamperedHash).not.toBe(originalHash);
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
