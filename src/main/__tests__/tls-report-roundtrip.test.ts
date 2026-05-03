/**
 * Testes de smoke para generateReport e parseReport.
 *
 * Verifica a propriedade round-trip e casos de borda básicos.
 *
 * @see Requisitos 8.1, 8.2, 8.3
 */

import { describe, it, expect } from 'vitest';
import {
  generateReport,
  parseReport,
  type TLSCertificateEntry,
  type HTTPConnectionEntry,
  type ReportMetadata,
} from '../tls-certificate-collector';

/** Helper: cria metadata de teste */
function makeMetadata(overrides: Partial<ReportMetadata> = {}): ReportMetadata {
  return {
    captureId: 'test-capture-123',
    startedAt: '2024-06-15T10:00:00.000Z',
    endedAt: '2024-06-15T11:00:00.000Z',
    electronVersion: '40.8.0',
    chromiumVersion: '128.0.0',
    ...overrides,
  };
}

/** Helper: cria uma entrada de certificado TLS de teste */
function makeEntry(overrides: Partial<TLSCertificateEntry> = {}): TLSCertificateEntry {
  return {
    hostname: 'example.com',
    url: 'https://example.com/page',
    collectedAt: '2024-06-15T10:30:00.000Z',
    certificate: {
      subject: {
        commonName: 'example.com',
        organization: 'Example Inc',
        organizationalUnit: 'IT',
        country: 'US',
        state: 'CA',
        locality: 'San Francisco',
      },
      issuer: {
        commonName: 'DigiCert CA',
        organization: 'DigiCert',
        country: 'US',
      },
      serialNumber: 'AABBCCDD',
      validFrom: '2024-01-01T00:00:00.000Z',
      validTo: '2025-01-01T00:00:00.000Z',
      fingerprintSha256: 'AA:BB:CC:DD:EE:FF:00:11',
      signatureAlgorithm: 'SHA256withRSA',
      publicKeyInfo: { type: 'RSA', bits: 2048 },
    },
    chain: [
      {
        issuer: { commonName: 'Root CA', organization: 'Root Org' },
        fingerprintSha256: '11:22:33:44',
        validFrom: '2020-01-01T00:00:00.000Z',
        validTo: '2030-01-01T00:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

describe('generateReport', () => {
  it('gera relatório com cabeçalho correto', () => {
    const report = generateReport([], [], makeMetadata());
    expect(report).toContain('# Relatório de Certificados TLS');
    expect(report).toContain('| ID da Captura | test-capture-123 |');
    expect(report).toContain('| Início da Coleta | 2024-06-15T10:00:00.000Z |');
    expect(report).toContain('| Fim da Coleta | 2024-06-15T11:00:00.000Z |');
  });

  it('gera seção vazia quando não há certificados', () => {
    const report = generateReport([], [], makeMetadata());
    expect(report).toContain('## Nenhum certificado TLS coletado — todas as conexões foram HTTP');
  });

  it('gera seção de certificados quando há entradas', () => {
    const report = generateReport([makeEntry()], [], makeMetadata());
    expect(report).toContain('## Certificados Coletados');
    expect(report).toContain('### 1. example.com');
    expect(report).toContain('**URL:** https://example.com/page');
    expect(report).toContain('| Subject (CN) | example.com |');
  });

  it('gera seção de conexões HTTP quando há conexões', () => {
    const httpConns: HTTPConnectionEntry[] = [
      { url: 'http://insecure.com', collectedAt: '2024-06-15T10:31:00.000Z', reason: 'conexão sem TLS' },
    ];
    const report = generateReport([], httpConns, makeMetadata());
    expect(report).toContain('## Conexões HTTP (sem TLS)');
    expect(report).toContain('| 1 | http://insecure.com |');
  });

  it('não gera seção HTTP quando não há conexões', () => {
    const report = generateReport([makeEntry()], [], makeMetadata());
    expect(report).not.toContain('## Conexões HTTP (sem TLS)');
  });

  it('gera rodapé com hash e versões', () => {
    const report = generateReport([], [], makeMetadata());
    expect(report).toContain('## Rodapé');
    expect(report).toContain('| Hash de Conteúdo (SHA-256) |');
    expect(report).toContain('| Versão Electron | 40.8.0 |');
    expect(report).toContain('| Versão Chromium | 128.0.0 |');
    expect(report).toContain('| Gerado em | 2024-06-15T11:00:00.000Z |');
  });

  it('ordena entradas cronologicamente por collectedAt', () => {
    const entries = [
      makeEntry({ hostname: 'b.com', url: 'https://b.com', collectedAt: '2024-06-15T10:35:00.000Z' }),
      makeEntry({ hostname: 'a.com', url: 'https://a.com', collectedAt: '2024-06-15T10:25:00.000Z' }),
    ];
    const report = generateReport(entries, [], makeMetadata());
    const idxA = report.indexOf('### 1. a.com');
    const idxB = report.indexOf('### 2. b.com');
    expect(idxA).toBeLessThan(idxB);
  });

  it('é determinístico: mesmas entradas produzem mesmo output', () => {
    const entries = [makeEntry()];
    const meta = makeMetadata();
    const r1 = generateReport(entries, [], meta);
    const r2 = generateReport(entries, [], meta);
    expect(r1).toBe(r2);
  });
});

describe('parseReport', () => {
  it('parseia metadata do cabeçalho', () => {
    const report = generateReport([], [], makeMetadata());
    const parsed = parseReport(report);
    expect(parsed.metadata.captureId).toBe('test-capture-123');
    expect(parsed.metadata.startedAt).toBe('2024-06-15T10:00:00.000Z');
    expect(parsed.metadata.endedAt).toBe('2024-06-15T11:00:00.000Z');
  });

  it('parseia versões do rodapé', () => {
    const report = generateReport([], [], makeMetadata());
    const parsed = parseReport(report);
    expect(parsed.metadata.electronVersion).toBe('40.8.0');
    expect(parsed.metadata.chromiumVersion).toBe('128.0.0');
  });

  it('parseia relatório vazio corretamente', () => {
    const report = generateReport([], [], makeMetadata());
    const parsed = parseReport(report);
    expect(parsed.entries).toHaveLength(0);
    expect(parsed.httpConnections).toHaveLength(0);
  });

  it('parseia entradas de certificados', () => {
    const report = generateReport([makeEntry()], [], makeMetadata());
    const parsed = parseReport(report);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0].hostname).toBe('example.com');
    expect(parsed.entries[0].certificate.subject.commonName).toBe('example.com');
    expect(parsed.entries[0].chain).toHaveLength(1);
  });

  it('parseia conexões HTTP', () => {
    const httpConns: HTTPConnectionEntry[] = [
      { url: 'http://insecure.com', collectedAt: '2024-06-15T10:31:00.000Z', reason: 'conexão sem TLS' },
    ];
    const report = generateReport([], httpConns, makeMetadata());
    const parsed = parseReport(report);
    expect(parsed.httpConnections).toHaveLength(1);
    expect(parsed.httpConnections[0].url).toBe('http://insecure.com');
    expect(parsed.httpConnections[0].reason).toBe('conexão sem TLS');
  });
});

describe('round-trip generateReport -> parseReport -> generateReport', () => {
  it('round-trip com certificados e HTTP connections', () => {
    const entries = [makeEntry()];
    const httpConns: HTTPConnectionEntry[] = [
      { url: 'http://insecure.com', collectedAt: '2024-06-15T10:31:00.000Z', reason: 'conexão sem TLS' },
    ];
    const meta = makeMetadata();

    const report1 = generateReport(entries, httpConns, meta);
    const parsed = parseReport(report1);
    const report2 = generateReport(parsed.entries, parsed.httpConnections, parsed.metadata);

    expect(report2).toBe(report1);
  });

  it('round-trip com relatório vazio', () => {
    const meta = makeMetadata();
    const report1 = generateReport([], [], meta);
    const parsed = parseReport(report1);
    const report2 = generateReport(parsed.entries, parsed.httpConnections, parsed.metadata);
    expect(report2).toBe(report1);
  });

  it('round-trip com apenas HTTP connections', () => {
    const httpConns: HTTPConnectionEntry[] = [
      { url: 'http://insecure.com', collectedAt: '2024-06-15T10:31:00.000Z', reason: 'conexão sem TLS' },
    ];
    const meta = makeMetadata();
    const report1 = generateReport([], httpConns, meta);
    const parsed = parseReport(report1);
    const report2 = generateReport(parsed.entries, parsed.httpConnections, parsed.metadata);
    expect(report2).toBe(report1);
  });

  it('round-trip com múltiplas entradas (verifica ordenação)', () => {
    const entries = [
      makeEntry({ hostname: 'b.com', url: 'https://b.com', collectedAt: '2024-06-15T10:35:00.000Z' }),
      makeEntry({ hostname: 'a.com', url: 'https://a.com', collectedAt: '2024-06-15T10:25:00.000Z' }),
    ];
    const meta = makeMetadata();
    const report1 = generateReport(entries, [], meta);
    const parsed = parseReport(report1);
    const report2 = generateReport(parsed.entries, parsed.httpConnections, parsed.metadata);
    expect(report2).toBe(report1);
  });

  it('round-trip com cadeia vazia', () => {
    const entry = makeEntry();
    entry.chain = [];
    const meta = makeMetadata();
    const report1 = generateReport([entry], [], meta);
    const parsed = parseReport(report1);
    const report2 = generateReport(parsed.entries, parsed.httpConnections, parsed.metadata);
    expect(report2).toBe(report1);
  });

  it('round-trip com múltiplos certificados na cadeia', () => {
    const entry = makeEntry();
    entry.chain = [
      { issuer: { commonName: 'Intermediate CA', organization: 'Inter Org' }, fingerprintSha256: '11:22:33', validFrom: '2022-01-01T00:00:00.000Z', validTo: '2028-01-01T00:00:00.000Z' },
      { issuer: { commonName: 'Root CA', organization: 'Root Org' }, fingerprintSha256: '44:55:66', validFrom: '2020-01-01T00:00:00.000Z', validTo: '2035-01-01T00:00:00.000Z' },
    ];
    const meta = makeMetadata();
    const report1 = generateReport([entry], [], meta);
    const parsed = parseReport(report1);
    const report2 = generateReport(parsed.entries, parsed.httpConnections, parsed.metadata);
    expect(report2).toBe(report1);
  });
});
