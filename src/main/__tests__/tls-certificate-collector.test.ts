/**
 * Testes unitários para extractCertificateData.
 *
 * Valida a extração e mapeamento de campos do Electron.Certificate
 * para a estrutura TLSCertificateData utilizada no relatório forense.
 *
 * @see Requisitos 1.1, 1.2
 */

import { describe, it, expect, vi } from 'vitest';
import {
  extractCertificateData,
  extractCertificateChain,
  generateReport,
  TLSCertificateCollector,
  type TLSCertificateCollectorDeps,
} from '../tls-certificate-collector';

/** Helper: cria um CertificatePrincipal mínimo do Electron */
function makePrincipal(overrides: Partial<Electron.CertificatePrincipal> = {}): Electron.CertificatePrincipal {
  return {
    commonName: '',
    organizations: [],
    organizationUnits: [],
    locality: '',
    state: '',
    country: '',
    ...overrides,
  };
}

/** Helper: cria um Electron.Certificate mínimo para testes */
function makeCert(overrides: Partial<Electron.Certificate> = {}): Electron.Certificate {
  const base: Electron.Certificate = {
    data: '',
    fingerprint: 'sha256/AA:BB:CC:DD:EE:FF',
    issuer: makePrincipal({ commonName: 'Test CA', organizations: ['Test Org'], country: 'BR' }),
    issuerCert: undefined as unknown as Electron.Certificate,
    issuerName: 'Test CA',
    serialNumber: 'AABBCCDD',
    subject: makePrincipal({
      commonName: 'example.com',
      organizations: ['Example Inc'],
      organizationUnits: ['IT'],
      locality: 'Sao Paulo',
      state: 'SP',
      country: 'BR',
    }),
    subjectName: 'example.com',
    validExpiry: 1735689600, // 2025-01-01T00:00:00Z
    validStart: 1704067200,  // 2024-01-01T00:00:00Z
  };
  return { ...base, ...overrides };
}

describe('extractCertificateData', () => {
  it('mapeia subject do CertificatePrincipal corretamente', () => {
    const cert = makeCert();
    const result = extractCertificateData(cert);

    expect(result.subject).toEqual({
      commonName: 'example.com',
      organization: 'Example Inc',
      organizationalUnit: 'IT',
      country: 'BR',
      state: 'SP',
      locality: 'Sao Paulo',
    });
  });

  it('mapeia issuer do CertificatePrincipal corretamente', () => {
    const cert = makeCert();
    const result = extractCertificateData(cert);

    expect(result.issuer).toEqual({
      commonName: 'Test CA',
      organization: 'Test Org',
      country: 'BR',
    });
  });

  it('remove prefixo sha256/ do fingerprint', () => {
    const cert = makeCert({ fingerprint: 'sha256/AA:BB:CC:DD:EE:FF' });
    const result = extractCertificateData(cert);

    expect(result.fingerprintSha256).toBe('AA:BB:CC:DD:EE:FF');
  });

  it('mantém fingerprint sem prefixo sha256/ inalterado', () => {
    const cert = makeCert({ fingerprint: 'AA:BB:CC:DD' });
    const result = extractCertificateData(cert);

    expect(result.fingerprintSha256).toBe('AA:BB:CC:DD');
  });

  it('converte validStart e validExpiry (epoch seconds) para ISO 8601 UTC', () => {
    const cert = makeCert({
      validStart: 1704067200,  // 2024-01-01T00:00:00.000Z
      validExpiry: 1735689600, // 2025-01-01T00:00:00.000Z
    });
    const result = extractCertificateData(cert);

    expect(result.validFrom).toBe('2024-01-01T00:00:00.000Z');
    expect(result.validTo).toBe('2025-01-01T00:00:00.000Z');
  });

  it('preserva serialNumber', () => {
    const cert = makeCert({ serialNumber: 'DEADBEEF' });
    const result = extractCertificateData(cert);

    expect(result.serialNumber).toBe('DEADBEEF');
  });

  it('retorna signatureAlgorithm "unknown" quando PEM está vazio', () => {
    const cert = makeCert({ data: '' });
    const result = extractCertificateData(cert);

    expect(result.signatureAlgorithm).toBe('unknown');
  });

  it('extrai signatureAlgorithm do PEM quando disponível', () => {
    const cert = makeCert({ data: 'Signature Algorithm: sha256WithRSAEncryption\nRSA Public-Key: (2048 bit)' });
    const result = extractCertificateData(cert);

    expect(result.signatureAlgorithm).toBe('SHA256withRSA');
  });

  it('extrai publicKeyInfo do PEM quando disponível', () => {
    const cert = makeCert({ data: 'rsaEncryption\nPublic-Key: (4096 bit)' });
    const result = extractCertificateData(cert);

    expect(result.publicKeyInfo.type).toBe('RSA');
    expect(result.publicKeyInfo.bits).toBe(4096);
  });

  it('retorna defaults para publicKeyInfo quando PEM não contém informações', () => {
    const cert = makeCert({ data: '' });
    const result = extractCertificateData(cert);

    expect(result.publicKeyInfo).toEqual({ type: 'RSA', bits: 0 });
  });

  it('trata subject com arrays vazios graciosamente', () => {
    const cert = makeCert({
      subject: makePrincipal({
        commonName: 'test.com',
        organizations: [],
        organizationUnits: [],
      }),
    });
    const result = extractCertificateData(cert);

    expect(result.subject.commonName).toBe('test.com');
    expect(result.subject.organization).toBe('');
    expect(result.subject.organizationalUnit).toBe('');
  });

  it('trata issuer com arrays vazios graciosamente', () => {
    const cert = makeCert({
      issuer: makePrincipal({
        commonName: 'Root CA',
        organizations: [],
      }),
    });
    const result = extractCertificateData(cert);

    expect(result.issuer.commonName).toBe('Root CA');
    expect(result.issuer.organization).toBe('');
  });

  it('detecta ECDSA como tipo de chave pública', () => {
    const cert = makeCert({ data: 'id-ecPublicKey\necdsa-with-SHA256\n256 bit' });
    const result = extractCertificateData(cert);

    expect(result.publicKeyInfo.type).toBe('ECDSA');
    expect(result.signatureAlgorithm).toBe('SHA256withECDSA');
  });
});


describe('extractCertificateChain', () => {
  it('retorna array vazio quando issuerCert é undefined', () => {
    const cert = makeCert({ issuerCert: undefined as unknown as Electron.Certificate });
    const chain = extractCertificateChain(cert);

    expect(chain).toEqual([]);
  });

  it('extrai cadeia com um certificado intermediário', () => {
    const intermediate = makeCert({
      fingerprint: 'sha256/11:22:33:44',
      issuer: makePrincipal({ commonName: 'Root CA', organizations: ['Root Org'] }),
      issuerCert: undefined as unknown as Electron.Certificate,
      validStart: 1672531200,  // 2023-01-01T00:00:00Z
      validExpiry: 1767225600, // 2026-01-01T00:00:00Z
    });

    const cert = makeCert({ issuerCert: intermediate });
    const chain = extractCertificateChain(cert);

    expect(chain).toHaveLength(1);
    expect(chain[0]).toEqual({
      issuer: { commonName: 'Root CA', organization: 'Root Org' },
      fingerprintSha256: '11:22:33:44',
      validFrom: '2023-01-01T00:00:00.000Z',
      validTo: '2026-01-01T00:00:00.000Z',
    });
  });

  it('extrai cadeia com intermediário e root', () => {
    const root = makeCert({
      fingerprint: 'sha256/FF:EE:DD:CC',
      issuer: makePrincipal({ commonName: 'Global Root', organizations: ['Global Trust'] }),
      issuerCert: undefined as unknown as Electron.Certificate,
      validStart: 1640995200,
      validExpiry: 1798761600,
    });

    const intermediate = makeCert({
      fingerprint: 'sha256/11:22:33:44',
      issuer: makePrincipal({ commonName: 'Intermediate CA', organizations: ['Inter Org'] }),
      issuerCert: root,
      validStart: 1672531200,
      validExpiry: 1767225600,
    });

    const cert = makeCert({ issuerCert: intermediate });
    const chain = extractCertificateChain(cert);

    expect(chain).toHaveLength(2);
    expect(chain[0].issuer.commonName).toBe('Intermediate CA');
    expect(chain[1].issuer.commonName).toBe('Global Root');
  });

  it('remove prefixo sha256/ do fingerprint dos certificados da cadeia', () => {
    const intermediate = makeCert({
      fingerprint: 'sha256/AA:BB:CC',
      issuerCert: undefined as unknown as Electron.Certificate,
    });

    const cert = makeCert({ issuerCert: intermediate });
    const chain = extractCertificateChain(cert);

    expect(chain[0].fingerprintSha256).toBe('AA:BB:CC');
  });

  it('detecta referência circular e interrompe percurso', () => {
    // Simular referência circular: cert -> intermediate -> intermediate (mesmo fingerprint)
    const intermediate: Electron.Certificate = makeCert({
      fingerprint: 'sha256/CIRCULAR:FP',
      issuer: makePrincipal({ commonName: 'Circular CA', organizations: ['Circular'] }),
      validStart: 1672531200,
      validExpiry: 1767225600,
    });
    // Criar referência circular
    (intermediate as { issuerCert: Electron.Certificate }).issuerCert = intermediate;

    const cert = makeCert({ issuerCert: intermediate });
    const chain = extractCertificateChain(cert);

    // Deve coletar apenas uma vez, detectar circular e parar
    expect(chain).toHaveLength(1);
    expect(chain[0].fingerprintSha256).toBe('CIRCULAR:FP');
  });

  it('respeita profundidade máxima de 10 níveis', () => {
    // Construir cadeia com 15 níveis (deve parar em 10)
    let current: Electron.Certificate | undefined;
    for (let i = 14; i >= 0; i--) {
      current = makeCert({
        fingerprint: `sha256/LEVEL:${i.toString().padStart(2, '0')}`,
        issuer: makePrincipal({ commonName: `CA Level ${i}`, organizations: [`Org ${i}`] }),
        issuerCert: (current ?? undefined) as unknown as Electron.Certificate,
        validStart: 1672531200,
        validExpiry: 1767225600,
      });
    }

    const cert = makeCert({ issuerCert: current! });
    const chain = extractCertificateChain(cert);

    expect(chain).toHaveLength(10);
  });

  it('trata issuer com campos ausentes graciosamente', () => {
    const intermediate = makeCert({
      fingerprint: 'sha256/AA:BB',
      issuer: makePrincipal({ commonName: '', organizations: [] }),
      issuerCert: undefined as unknown as Electron.Certificate,
    });

    const cert = makeCert({ issuerCert: intermediate });
    const chain = extractCertificateChain(cert);

    expect(chain[0].issuer.commonName).toBe('');
    expect(chain[0].issuer.organization).toBe('');
  });
});


// ─── Helpers para mocks do TLSCertificateCollector ──────────────

/** Cria mock de ForensicLogger */
function createMockForensicLogger() {
  return { logEvent: vi.fn() };
}

/** Cria mock de NTPClient */
function createMockNTPClient(timestamp?: string) {
  return { getAdjustedTimestamp: vi.fn(() => timestamp ?? new Date().toISOString()) };
}

/** Cria mock de webContents com listeners rastreáveis */
function createMockWebContents(
  getCertificateFn?: (hostname: string) => Promise<Electron.Certificate>,
) {
  const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
  return {
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(handler);
    }),
    removeListener: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      if (listeners[event]) {
        listeners[event] = listeners[event].filter((h) => h !== handler);
      }
    }),
    isDestroyed: vi.fn(() => false),
    session: {
      getCertificate: getCertificateFn ?? vi.fn(() => Promise.resolve(makeCert())),
    },
    _emit(event: string, ...args: unknown[]) {
      for (const handler of listeners[event] ?? []) {
        handler(...args);
      }
    },
  };
}

// ─── Task 8.1: Testes unitários para TLSCertificateCollector ────

/** Cria mock de fetchCertificate para injeção no TLSCertificateCollector */
function createMockFetchCertificate(
  certFn?: (hostname: string) => Promise<{ certificate: import('../tls-certificate-collector').TLSCertificateData; chain: import('../tls-certificate-collector').ChainCertificate[] }>,
) {
  return certFn ?? ((_hostname: string) => Promise.resolve({
    certificate: {
      subject: { commonName: _hostname, organization: 'Test Org', organizationalUnit: 'IT', country: 'BR', state: 'SP', locality: 'SP' },
      issuer: { commonName: 'Test CA', organization: 'Test CA Org', country: 'BR' },
      serialNumber: 'AABBCCDD',
      validFrom: '2024-01-01T00:00:00.000Z',
      validTo: '2025-01-01T00:00:00.000Z',
      fingerprintSha256: 'AA:BB:CC:DD:EE:FF',
      signatureAlgorithm: 'SHA256withRSA',
      publicKeyInfo: { type: 'RSA', bits: 2048 },
    },
    chain: [],
  }));
}

describe('TLSCertificateCollector', () => {
  it('discard() limpa todos os dados — getEntries() e getHTTPConnections() retornam vazio', async () => {
    const mockLogger = createMockForensicLogger();
    const mockNtp = createMockNTPClient();
    const mockWebContents = createMockWebContents();

    const collector = new TLSCertificateCollector({
      forensicLogger: mockLogger as unknown as TLSCertificateCollectorDeps['forensicLogger'],
      ntpClient: mockNtp as unknown as TLSCertificateCollectorDeps['ntpClient'],
      fetchCertificate: createMockFetchCertificate(),
    });

    collector.start(mockWebContents as unknown as Electron.WebContents);

    // Navegar para HTTPS e HTTP para popular ambos os stores
    mockWebContents._emit('did-navigate', {}, 'https://example.com/', 200, 'OK');
    await Promise.resolve();
    await Promise.resolve();
    mockWebContents._emit('did-navigate', {}, 'http://insecure.com/', 200, 'OK');

    // Verificar que dados foram coletados
    expect(collector.getEntries().length).toBeGreaterThan(0);
    expect(collector.getHTTPConnections().length).toBeGreaterThan(0);

    // discard() deve limpar tudo
    collector.discard();

    expect(collector.getEntries()).toEqual([]);
    expect(collector.getHTTPConnections()).toEqual([]);
  });

  it('stop() impede coleta de navegações subsequentes', async () => {
    const mockLogger = createMockForensicLogger();
    const mockNtp = createMockNTPClient();
    const mockWebContents = createMockWebContents();

    const collector = new TLSCertificateCollector({
      forensicLogger: mockLogger as unknown as TLSCertificateCollectorDeps['forensicLogger'],
      ntpClient: mockNtp as unknown as TLSCertificateCollectorDeps['ntpClient'],
      fetchCertificate: createMockFetchCertificate(),
    });

    collector.start(mockWebContents as unknown as Electron.WebContents);

    // Primeira navegação — deve ser coletada
    mockWebContents._emit('did-navigate', {}, 'https://before-stop.com/', 200, 'OK');
    await Promise.resolve();
    await Promise.resolve();

    expect(collector.getEntries()).toHaveLength(1);

    // Parar coleta
    collector.stop();

    // Navegação após stop — não deve ser coletada
    mockWebContents._emit('did-navigate', {}, 'https://after-stop.com/', 200, 'OK');
    await Promise.resolve();
    await Promise.resolve();

    expect(collector.getEntries()).toHaveLength(1);
    expect(collector.getEntries()[0].hostname).toBe('before-stop.com');
  });

  it('relatório vazio contém seção "Nenhum certificado TLS coletado"', () => {
    const report = generateReport([], [], {
      captureId: 'test-empty',
      startedAt: '2024-01-01T00:00:00.000Z',
      endedAt: '2024-01-01T00:01:00.000Z',
      electronVersion: '40.8.0',
      chromiumVersion: '128.0.0',
    });

    expect(report).toContain('Nenhum certificado TLS coletado');
  });

  it('rodapé contém versões do Electron e Chromium', () => {
    const report = generateReport([], [], {
      captureId: 'test-footer',
      startedAt: '2024-01-01T00:00:00.000Z',
      endedAt: '2024-01-01T00:01:00.000Z',
      electronVersion: '40.8.0',
      chromiumVersion: '128.0.6613.120',
    });

    expect(report).toContain('Versão Electron');
    expect(report).toContain('40.8.0');
    expect(report).toContain('Versão Chromium');
    expect(report).toContain('128.0.6613.120');
  });
});
