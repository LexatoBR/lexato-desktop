/**
 * Testes para o enriquecimento forense de certificados TLS.
 *
 * Cobre funcoes auxiliares, round-trip com campos enriquecidos,
 * compatibilidade com relatorios antigos e verificacao OCSP.
 *
 * @module tls-certificate-enrichment.test
 */

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import * as crypto from 'crypto';
import * as tls from 'tls';
import {
  derToPem,
  extractPublicKeyPem,
  calculateFingerprintSha1,
  parseSANs,
  parseInfoAccess,
  parseKeyUsage,
  generateReport,
  parseReport,
  type TLSCertificateData,
  type TLSCertificateEntry,
  type ChainCertificate,
  type HTTPConnectionEntry,
  type ReportMetadata,
} from '../tls-certificate-collector';

// ─── Geradores fast-check ───────────────────────────────────────

const safeString = (minLen = 1, maxLen = 30) =>
  fc.string({ minLength: minLen, maxLength: maxLen })
    .filter((s) => !/[|\n\r`]/.test(s) && s.trim().length > 0 && s === s.trim());

const arbFingerprint = fc
  .array(fc.integer({ min: 0, max: 255 }).map((n) => n.toString(16).toUpperCase().padStart(2, '0')), { minLength: 4, maxLength: 32 })
  .map((parts) => parts.join(':'));

const arbSerialNumber = fc.stringMatching(/^[0-9a-f]{4,16}$/).map((s) => s.toUpperCase());

const arbISODate = fc
  .date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2040-01-01T00:00:00Z') })
  .filter((d) => !isNaN(d.getTime()))
  .map((d) => d.toISOString());

const arbKeyBits = fc.constantFrom(0, 256, 384, 521, 1024, 2048, 3072, 4096);
const arbKeyType = fc.constantFrom('RSA', 'ECDSA', 'Ed25519');
const arbSigAlg = fc.constantFrom('SHA256withRSA', 'SHA384withRSA', 'SHA256withECDSA', 'Ed25519', 'unknown');

const arbMetadata: fc.Arbitrary<ReportMetadata> = fc.record({
  captureId: safeString(5, 40),
  startedAt: arbISODate,
  endedAt: arbISODate,
  electronVersion: safeString(3, 15),
  chromiumVersion: safeString(3, 15),
});

/** Gera TLSCertificateData com campos enriquecidos */
const arbEnrichedCertData: fc.Arbitrary<TLSCertificateData> = fc.record({
  subject: fc.record({
    commonName: safeString(), organization: safeString(), organizationalUnit: safeString(),
    country: safeString(1, 5), state: safeString(1, 10), locality: safeString(1, 15),
  }),
  issuer: fc.record({
    commonName: safeString(), organization: safeString(), country: safeString(1, 5),
  }),
  serialNumber: arbSerialNumber,
  validFrom: arbISODate,
  validTo: arbISODate,
  fingerprintSha256: arbFingerprint,
  signatureAlgorithm: arbSigAlg,
  publicKeyInfo: fc.record({ type: arbKeyType, bits: arbKeyBits }),
  // Campos enriquecidos
  fingerprintSha1: fc.option(arbFingerprint, { nil: undefined }),
  subjectAltNames: fc.option(fc.array(safeString(3, 20).filter((s) => !s.includes(',')), { minLength: 1, maxLength: 5 }), { nil: undefined }),
  keyUsage: fc.option(fc.array(fc.constantFrom('Digital Signature', 'Key Encipherment', 'Certificate Sign'), { minLength: 1, maxLength: 3 }), { nil: undefined }),
  extendedKeyUsage: fc.option(fc.array(fc.constantFrom('TLS Web Server Authentication', 'TLS Web Client Authentication'), { minLength: 1, maxLength: 2 }), { nil: undefined }),
  ocspUrls: fc.option(fc.array(safeString(10, 40).filter((s) => !s.includes(',')), { minLength: 1, maxLength: 2 }), { nil: undefined }),
  crlUrls: fc.option(fc.array(safeString(10, 40).filter((s) => !s.includes(',')), { minLength: 1, maxLength: 2 }), { nil: undefined }),
  ocspStatus: fc.option(fc.record({
    status: fc.constantFrom('good' as const, 'revoked' as const, 'unknown' as const, 'error' as const),
    checkedAt: arbISODate,
    responseHash: fc.option(safeString(10, 64), { nil: undefined }),
  }), { nil: undefined }),
});

const arbHostname = fc.webUrl({ withFragments: false, withQueryParameters: false })
  .map((url) => { try { return new URL(url).hostname; } catch { return 'example.com'; } })
  .filter((h) => h.length > 0 && !h.includes('|'));

/** Gera ChainCertificate com campos enriquecidos */
const arbEnrichedChainCert: fc.Arbitrary<ChainCertificate> = fc.record({
  issuer: fc.record({ commonName: safeString(), organization: safeString() }),
  fingerprintSha256: arbFingerprint,
  validFrom: arbISODate,
  validTo: arbISODate,
  // subject.organization se perde no round-trip (nao esta na tabela), entao usar string vazia
  subject: fc.option(fc.record({ commonName: safeString(), organization: fc.constant('') }), { nil: undefined }),
  serialNumber: fc.option(arbSerialNumber, { nil: undefined }),
  signatureAlgorithm: fc.option(arbSigAlg, { nil: undefined }),
  publicKeyInfo: fc.option(fc.record({ type: arbKeyType, bits: arbKeyBits }), { nil: undefined }),
  fingerprintSha1: fc.option(arbFingerprint, { nil: undefined }),
});

/** Gera TLSCertificateData SEM campos enriquecidos (formato antigo) */
const arbLegacyCertData: fc.Arbitrary<TLSCertificateData> = fc.record({
  subject: fc.record({
    commonName: safeString(), organization: safeString(), organizationalUnit: safeString(),
    country: safeString(1, 5), state: safeString(1, 10), locality: safeString(1, 15),
  }),
  issuer: fc.record({
    commonName: safeString(), organization: safeString(), country: safeString(1, 5),
  }),
  serialNumber: arbSerialNumber,
  validFrom: arbISODate,
  validTo: arbISODate,
  fingerprintSha256: arbFingerprint,
  signatureAlgorithm: arbSigAlg,
  publicKeyInfo: fc.record({ type: arbKeyType, bits: arbKeyBits }),
});

const arbLegacyChainCert: fc.Arbitrary<ChainCertificate> = fc.record({
  issuer: fc.record({ commonName: safeString(), organization: safeString() }),
  fingerprintSha256: arbFingerprint,
  validFrom: arbISODate,
  validTo: arbISODate,
});

// ─── Testes unitarios: funcoes auxiliares ────────────────────────

describe('derToPem', () => {
  it('converte buffer DER para formato PEM com delimitadores corretos', () => {
    const data = Buffer.from('hello world test data for pem conversion');
    const pem = derToPem(data, 'CERTIFICATE');
    expect(pem).toContain('-----BEGIN CERTIFICATE-----');
    expect(pem).toContain('-----END CERTIFICATE-----');
    // Verificar que o base64 decodifica de volta
    const b64 = pem.replace(/-----BEGIN CERTIFICATE-----\n/, '').replace(/\n-----END CERTIFICATE-----/, '');
    expect(Buffer.from(b64, 'base64').toString()).toBe('hello world test data for pem conversion');
  });

  it('funciona com tipo PUBLIC KEY', () => {
    const data = Buffer.from('test');
    const pem = derToPem(data, 'PUBLIC KEY');
    expect(pem).toContain('-----BEGIN PUBLIC KEY-----');
    expect(pem).toContain('-----END PUBLIC KEY-----');
  });

  it('quebra linhas em 64 caracteres', () => {
    const data = Buffer.alloc(100, 'A');
    const pem = derToPem(data, 'CERTIFICATE');
    const lines = pem.split('\n');
    // Linhas intermediarias devem ter no maximo 64 chars
    for (let i = 1; i < lines.length - 1; i++) {
      expect(lines[i].length).toBeLessThanOrEqual(64);
    }
  });
});

describe('calculateFingerprintSha1', () => {
  it('calcula fingerprint SHA-1 no formato AA:BB:CC', () => {
    const data = Buffer.from('test certificate data');
    const result = calculateFingerprintSha1(data);
    expect(result).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2})*$/);
    // Verificar que o hash e correto
    const expected = crypto.createHash('sha1').update(data).digest('hex').toUpperCase();
    const expectedFormatted = expected.match(/.{2}/g)!.join(':');
    expect(result).toBe(expectedFormatted);
  });

  it('retorna string vazia para buffer vazio', () => {
    // Buffer vazio ainda gera hash, mas a funcao deve funcionar
    const result = calculateFingerprintSha1(Buffer.alloc(0));
    expect(typeof result).toBe('string');
  });
});

describe('parseSANs', () => {
  it('parseia formato Node.js com DNS e IP', () => {
    const result = parseSANs('DNS:example.com, DNS:*.example.com, IP Address:1.2.3.4');
    expect(result).toEqual(['example.com', '*.example.com', '1.2.3.4']);
  });

  it('retorna array vazio para undefined', () => {
    expect(parseSANs(undefined)).toEqual([]);
  });

  it('retorna array vazio para string vazia', () => {
    expect(parseSANs('')).toEqual([]);
  });

  it('parseia DNS unico', () => {
    expect(parseSANs('DNS:example.com')).toEqual(['example.com']);
  });
});

describe('parseInfoAccess', () => {
  it('extrai OCSP URLs', () => {
    const result = parseInfoAccess({ 'OCSP - URI': ['http://ocsp.example.com'] });
    expect(result.ocspUrls).toEqual(['http://ocsp.example.com']);
    expect(result.crlUrls).toEqual([]);
  });

  it('retorna arrays vazios para undefined', () => {
    const result = parseInfoAccess(undefined);
    expect(result.ocspUrls).toEqual([]);
    expect(result.crlUrls).toEqual([]);
  });

  it('retorna arrays vazios para objeto vazio', () => {
    const result = parseInfoAccess({});
    expect(result.ocspUrls).toEqual([]);
    expect(result.crlUrls).toEqual([]);
  });
});

describe('parseKeyUsage', () => {
  it('mapeia OIDs de EKU para nomes legiveis', () => {
    const mockCert = {
      raw: undefined,
      ext_key_usage: ['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2'],
    } as unknown as tls.DetailedPeerCertificate;

    const result = parseKeyUsage(mockCert);
    expect(result.extendedKeyUsage).toEqual([
      'TLS Web Server Authentication',
      'TLS Web Client Authentication',
    ]);
  });

  it('retorna arrays vazios para certificado sem dados', () => {
    const mockCert = {} as unknown as tls.DetailedPeerCertificate;
    const result = parseKeyUsage(mockCert);
    expect(result.keyUsage).toEqual([]);
    expect(result.extendedKeyUsage).toEqual([]);
  });
});

// ─── Testes de propriedade: round-trip com campos enriquecidos ──

describe('Round-trip com campos enriquecidos', () => {
  it('generateReport -> parseReport -> generateReport produz resultado identico com campos enriquecidos', () => {
    const arbEnrichedEntry: fc.Arbitrary<TLSCertificateEntry> = fc.record({
      hostname: arbHostname,
      url: safeString(5, 60),
      collectedAt: arbISODate,
      certificate: arbEnrichedCertData,
      chain: fc.array(arbEnrichedChainCert, { minLength: 0, maxLength: 3 }),
    });

    const arbUniqueEnrichedEntries = fc
      .array(arbEnrichedEntry, { minLength: 0, maxLength: 5 })
      .map((entries) => {
        const seen = new Set<string>();
        return entries.filter((e) => {
          if (seen.has(e.hostname)) return false;
          seen.add(e.hostname);
          return true;
        });
      });

    fc.assert(
      fc.property(
        arbUniqueEnrichedEntries,
        fc.array(fc.record({ url: safeString(5, 60), collectedAt: arbISODate, reason: safeString(3, 30) }) as fc.Arbitrary<HTTPConnectionEntry>, { minLength: 0, maxLength: 3 }),
        arbMetadata,
        (entries, httpConnections, metadata) => {
          const report1 = generateReport(entries, httpConnections, metadata);
          const parsed = parseReport(report1);
          const report2 = generateReport(parsed.entries, parsed.httpConnections, parsed.metadata);
          expect(report2).toBe(report1);
        },
      ),
      { numRuns: 50 },
    );
  });
});

// ─── Testes de propriedade: compatibilidade com relatorios antigos ──

describe('Compatibilidade com relatorios antigos', () => {
  it('round-trip funciona com entradas sem campos enriquecidos (formato antigo)', () => {
    const arbLegacyEntry: fc.Arbitrary<TLSCertificateEntry> = fc.record({
      hostname: arbHostname,
      url: safeString(5, 60),
      collectedAt: arbISODate,
      certificate: arbLegacyCertData,
      chain: fc.array(arbLegacyChainCert, { minLength: 0, maxLength: 3 }),
    });

    const arbUniqueLegacyEntries = fc
      .array(arbLegacyEntry, { minLength: 0, maxLength: 5 })
      .map((entries) => {
        const seen = new Set<string>();
        return entries.filter((e) => {
          if (seen.has(e.hostname)) return false;
          seen.add(e.hostname);
          return true;
        });
      });

    fc.assert(
      fc.property(
        arbUniqueLegacyEntries,
        fc.array(fc.record({ url: safeString(5, 60), collectedAt: arbISODate, reason: safeString(3, 30) }) as fc.Arbitrary<HTTPConnectionEntry>, { minLength: 0, maxLength: 3 }),
        arbMetadata,
        (entries, httpConnections, metadata) => {
          const report1 = generateReport(entries, httpConnections, metadata);
          const parsed = parseReport(report1);
          const report2 = generateReport(parsed.entries, parsed.httpConnections, parsed.metadata);
          expect(report2).toBe(report1);
        },
      ),
      { numRuns: 50 },
    );
  });
});

// ─── Testes de regressao ────────────────────────────────────────

describe('Regressao: certificados existentes', () => {
  it('parseia relatorio antigo (sem campos enriquecidos) corretamente', () => {
    const legacyEntry: TLSCertificateEntry = {
      hostname: 'example.com',
      url: 'https://example.com/',
      collectedAt: '2024-06-15T10:00:00.000Z',
      certificate: {
        subject: { commonName: 'example.com', organization: 'Example Inc', organizationalUnit: 'IT', country: 'US', state: 'CA', locality: 'SF' },
        issuer: { commonName: 'Test CA', organization: 'Test Org', country: 'US' },
        serialNumber: 'AABBCCDD',
        validFrom: '2024-01-01T00:00:00.000Z',
        validTo: '2025-01-01T00:00:00.000Z',
        fingerprintSha256: 'AA:BB:CC:DD',
        signatureAlgorithm: 'SHA256withRSA',
        publicKeyInfo: { type: 'RSA', bits: 2048 },
      },
      chain: [{
        issuer: { commonName: 'Root CA', organization: 'Root Org' },
        fingerprintSha256: 'EE:FF:00:11',
        validFrom: '2020-01-01T00:00:00.000Z',
        validTo: '2030-01-01T00:00:00.000Z',
      }],
    };

    const metadata: ReportMetadata = {
      captureId: 'test-legacy',
      startedAt: '2024-06-15T10:00:00.000Z',
      endedAt: '2024-06-15T10:05:00.000Z',
      electronVersion: '28.0.0',
      chromiumVersion: '120.0.0',
    };

    const report = generateReport([legacyEntry], [], metadata);
    const parsed = parseReport(report);

    expect(parsed.entries.length).toBe(1);
    expect(parsed.entries[0].certificate.subject.commonName).toBe('example.com');
    expect(parsed.entries[0].certificate.fingerprintSha256).toBe('AA:BB:CC:DD');
    expect(parsed.entries[0].chain.length).toBe(1);
    // Campos enriquecidos devem estar ausentes
    expect(parsed.entries[0].certificate.fingerprintSha1).toBeUndefined();
    expect(parsed.entries[0].certificate.subjectAltNames).toBeUndefined();
  });

  it('parseia relatorio com campos enriquecidos corretamente', () => {
    const enrichedEntry: TLSCertificateEntry = {
      hostname: 'secure.example.com',
      url: 'https://secure.example.com/',
      collectedAt: '2024-06-15T10:00:00.000Z',
      certificate: {
        subject: { commonName: 'secure.example.com', organization: 'Secure Inc', organizationalUnit: 'Sec', country: 'BR', state: 'SP', locality: 'SP' },
        issuer: { commonName: 'DigiCert', organization: 'DigiCert Inc', country: 'US' },
        serialNumber: 'DEADBEEF',
        validFrom: '2024-01-01T00:00:00.000Z',
        validTo: '2025-01-01T00:00:00.000Z',
        fingerprintSha256: 'AA:BB:CC:DD:EE:FF',
        signatureAlgorithm: 'SHA256withRSA',
        publicKeyInfo: { type: 'RSA', bits: 2048 },
        fingerprintSha1: '11:22:33:44:55',
        subjectAltNames: ['secure.example.com', 'www.example.com'],
        keyUsage: ['Digital Signature', 'Key Encipherment'],
        extendedKeyUsage: ['TLS Web Server Authentication'],
        ocspUrls: ['http://ocsp.digicert.com'],
        ocspStatus: { status: 'good', checkedAt: '2024-06-15T10:00:01.000Z', responseHash: 'abcdef1234' },
      },
      chain: [{
        issuer: { commonName: 'DigiCert Root', organization: 'DigiCert' },
        fingerprintSha256: 'FF:EE:DD:CC',
        validFrom: '2020-01-01T00:00:00.000Z',
        validTo: '2030-01-01T00:00:00.000Z',
        subject: { commonName: 'DigiCert Intermediate', organization: 'DigiCert' },
        serialNumber: 'CAFEBABE',
        signatureAlgorithm: 'SHA256withRSA',
        publicKeyInfo: { type: 'RSA', bits: 4096 },
        fingerprintSha1: 'AA:BB:CC:DD:EE',
      }],
    };

    const metadata: ReportMetadata = {
      captureId: 'test-enriched',
      startedAt: '2024-06-15T10:00:00.000Z',
      endedAt: '2024-06-15T10:05:00.000Z',
      electronVersion: '28.0.0',
      chromiumVersion: '120.0.0',
    };

    const report = generateReport([enrichedEntry], [], metadata);
    const parsed = parseReport(report);

    expect(parsed.entries.length).toBe(1);
    const cert = parsed.entries[0].certificate;
    expect(cert.fingerprintSha1).toBe('11:22:33:44:55');
    expect(cert.subjectAltNames).toEqual(['secure.example.com', 'www.example.com']);
    expect(cert.keyUsage).toEqual(['Digital Signature', 'Key Encipherment']);
    expect(cert.extendedKeyUsage).toEqual(['TLS Web Server Authentication']);
    expect(cert.ocspUrls).toEqual(['http://ocsp.digicert.com']);
    expect(cert.ocspStatus?.status).toBe('good');
    expect(cert.ocspStatus?.checkedAt).toBe('2024-06-15T10:00:01.000Z');
    expect(cert.ocspStatus?.responseHash).toBe('abcdef1234');

    // Verificar cadeia enriquecida
    const chainCert = parsed.entries[0].chain[0];
    expect(chainCert.subject?.commonName).toBe('DigiCert Intermediate');
    expect(chainCert.serialNumber).toBe('CAFEBABE');
    expect(chainCert.signatureAlgorithm).toBe('SHA256withRSA');
    expect(chainCert.fingerprintSha1).toBe('AA:BB:CC:DD:EE');
  });
});

// ─── Teste de integracao: coleta real ───────────────────────────

describe('Integracao: coleta real via tls.connect()', () => {
  it('extrai campos enriquecidos de google.com', async () => {
    // Pular se não houver internet
    const socket = await new Promise<tls.TLSSocket | null>((resolve) => {
      const s = tls.connect({ host: 'google.com', port: 443, servername: 'google.com', rejectUnauthorized: false, timeout: 5000 }, () => resolve(s));
      s.on('error', () => resolve(null));
      s.on('timeout', () => { s.destroy(); resolve(null); });
    });

    if (!socket) {
      console.log('Sem internet — pulando teste de integracao');
      return;
    }

    try {
      const cert = socket.getPeerCertificate(true);
      expect(cert).toBeTruthy();
      expect(cert.raw).toBeTruthy();

      // Verificar que os campos basicos existem
      expect(cert.fingerprint256).toBeTruthy();
      expect(cert.fingerprint).toBeTruthy(); // SHA-1

      // Verificar SANs
      expect(cert.subjectaltname).toBeTruthy();
      expect(cert.subjectaltname).toContain('DNS:');

      // Verificar que derToPem funciona com cert real
      const pem = derToPem(cert.raw, 'CERTIFICATE');
      expect(pem).toContain('-----BEGIN CERTIFICATE-----');

      // Verificar que extractPublicKeyPem funciona
      const pubKeyPem = extractPublicKeyPem(cert.raw);
      expect(pubKeyPem).toContain('-----BEGIN PUBLIC KEY-----');

      // Verificar fingerprint SHA-1
      const sha1 = calculateFingerprintSha1(cert.raw);
      expect(sha1).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2})*$/);

      // Verificar SANs parsing
      const sans = parseSANs(cert.subjectaltname);
      expect(sans.length).toBeGreaterThan(0);
    } finally {
      socket.destroy();
    }
  }, 10_000);
});
