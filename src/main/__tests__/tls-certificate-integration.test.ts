/**
 * Testes de integração para TLSCertificateCollector com CapturePackage e Merkle Tree.
 *
 * Valida que finalize() produz resultado compatível com CapturePackage
 * (tlsCertificatesFile + tlsCertificatesHash) e Merkle Tree (folha tls_certificates),
 * e que discard() limpa dados corretamente no fluxo CAPTURE_REJECT.
 *
 * @see Requisitos 4.1, 4.2, 4.3, 6.3
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  TLSCertificateCollector,
  type TLSCertificateCollectorDeps,
} from '../tls-certificate-collector';

// ─── Helpers ────────────────────────────────────────────────────

function makePrincipal(
  overrides: Partial<Electron.CertificatePrincipal> = {},
): Electron.CertificatePrincipal {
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

function makeCert(
  overrides: Partial<Electron.Certificate> = {},
): Electron.Certificate {
  return {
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
    validExpiry: 1735689600,
    validStart: 1704067200,
    ...overrides,
  };
}

function createMockForensicLogger() {
  return { logEvent: vi.fn() };
}

function createMockNTPClient(timestamp?: string) {
  return { getAdjustedTimestamp: vi.fn(() => timestamp ?? '2024-06-15T10:00:00.000Z') };
}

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

// ─── Testes de integração ───────────────────────────────────────

describe('Integração: TLSCertificateCollector + CapturePackage + Merkle Tree', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignorar erros de limpeza
      }
    }
    tmpDirs.length = 0;
  });

  it('finalize() produz tlsCertificatesFile e tlsCertificatesHash válidos para CapturePackage', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-integ-approve-'));
    tmpDirs.push(tmpDir);

    const mockLogger = createMockForensicLogger();
    const mockNtp = createMockNTPClient();
    const mockWebContents = createMockWebContents(
      (hostname) =>
        Promise.resolve(
          makeCert({
            subject: makePrincipal({ commonName: hostname }),
            fingerprint: `sha256/${hostname.replace(/\./g, ':')}`,
          }),
        ),
    );

    const collector = new TLSCertificateCollector({
      forensicLogger: mockLogger as unknown as TLSCertificateCollectorDeps['forensicLogger'],
      ntpClient: mockNtp as unknown as TLSCertificateCollectorDeps['ntpClient'],
      fetchCertificate: (hostname) => Promise.resolve({
        certificate: {
          subject: { commonName: hostname, organization: 'Test', organizationalUnit: '', country: 'BR', state: '', locality: '' },
          issuer: { commonName: 'CA', organization: 'CA Org', country: 'BR' },
          serialNumber: 'AABB', validFrom: '2024-01-01T00:00:00.000Z', validTo: '2025-01-01T00:00:00.000Z',
          fingerprintSha256: `${hostname.replace(/\./g, ':')}:FF`, signatureAlgorithm: 'SHA256withRSA',
          publicKeyInfo: { type: 'RSA', bits: 2048 },
        },
        chain: [],
      }),
    });

    collector.start(mockWebContents as unknown as Electron.WebContents);

    mockWebContents._emit('did-navigate', {}, 'https://site-a.com/page', 200, 'OK');
    await Promise.resolve();
    await Promise.resolve();

    mockWebContents._emit('did-navigate', {}, 'https://site-b.com/page', 200, 'OK');
    await Promise.resolve();
    await Promise.resolve();

    const result = await collector.finalize(tmpDir, 'capture-test-123');

    // tlsCertificatesFile: arquivo existe no disco
    expect(fs.existsSync(result.filePath)).toBe(true);
    expect(result.filePath).toContain('tls-certificates.md');

    // tlsCertificatesHash: hash SHA-256 corresponde ao conteúdo do arquivo
    const fileContent = fs.readFileSync(result.filePath, 'utf-8');
    const independentHash = crypto.createHash('sha256').update(fileContent, 'utf-8').digest('hex');
    expect(result.sha256).toBe(independentHash);

    // certificateCount correto
    expect(result.certificateCount).toBe(2);
  });

  it('finalize() produz resultado com estrutura compatível para folha Merkle Tree tls_certificates', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-integ-merkle-'));
    tmpDirs.push(tmpDir);

    const mockLogger = createMockForensicLogger();
    const mockNtp = createMockNTPClient();
    const mockWebContents = createMockWebContents();

    const collector = new TLSCertificateCollector({
      forensicLogger: mockLogger as unknown as TLSCertificateCollectorDeps['forensicLogger'],
      ntpClient: mockNtp as unknown as TLSCertificateCollectorDeps['ntpClient'],
      fetchCertificate: () => Promise.resolve({
        certificate: {
          subject: { commonName: 'example.com', organization: '', organizationalUnit: '', country: '', state: '', locality: '' },
          issuer: { commonName: 'CA', organization: '', country: '' },
          serialNumber: 'AA', validFrom: '2024-01-01T00:00:00.000Z', validTo: '2025-01-01T00:00:00.000Z',
          fingerprintSha256: 'AA:BB', signatureAlgorithm: 'unknown', publicKeyInfo: { type: 'RSA', bits: 0 },
        },
        chain: [],
      }),
    });

    collector.start(mockWebContents as unknown as Electron.WebContents);

    mockWebContents._emit('did-navigate', {}, 'https://example.com/', 200, 'OK');
    await Promise.resolve();
    await Promise.resolve();

    const result = await collector.finalize(tmpDir, 'capture-merkle-test');

    // Simular construção da folha Merkle Tree como faria o CAPTURE_APPROVE
    const merkleLeaf = {
      type: 'tls_certificates' as const,
      hash: result.sha256,
      label: 'certificados TLS',
    };

    // Verificar que a folha tem a estrutura esperada
    expect(merkleLeaf.type).toBe('tls_certificates');
    expect(merkleLeaf.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(merkleLeaf.label).toBe('certificados TLS');

    // Hash não é vazio e tem formato SHA-256 (64 hex chars)
    expect(result.sha256).toHaveLength(64);
  });

  it('discard() limpa todos os dados — simula fluxo CAPTURE_REJECT', async () => {
    const mockLogger = createMockForensicLogger();
    const mockNtp = createMockNTPClient();
    const mockWebContents = createMockWebContents();

    const collector = new TLSCertificateCollector({
      forensicLogger: mockLogger as unknown as TLSCertificateCollectorDeps['forensicLogger'],
      ntpClient: mockNtp as unknown as TLSCertificateCollectorDeps['ntpClient'],
      fetchCertificate: () => Promise.resolve({
        certificate: {
          subject: { commonName: 'example.com', organization: '', organizationalUnit: '', country: '', state: '', locality: '' },
          issuer: { commonName: 'CA', organization: '', country: '' },
          serialNumber: 'AA', validFrom: '2024-01-01T00:00:00.000Z', validTo: '2025-01-01T00:00:00.000Z',
          fingerprintSha256: 'AA:BB', signatureAlgorithm: 'unknown', publicKeyInfo: { type: 'RSA', bits: 0 },
        },
        chain: [],
      }),
    });

    collector.start(mockWebContents as unknown as Electron.WebContents);

    // Coletar certificado e conexão HTTP
    mockWebContents._emit('did-navigate', {}, 'https://example.com/', 200, 'OK');
    await Promise.resolve();
    await Promise.resolve();
    mockWebContents._emit('did-navigate', {}, 'http://insecure.com/', 200, 'OK');

    expect(collector.getEntries().length).toBeGreaterThan(0);
    expect(collector.getHTTPConnections().length).toBeGreaterThan(0);

    // Simular CAPTURE_REJECT: chamar discard()
    collector.discard();

    // Todos os dados devem estar limpos
    expect(collector.getEntries()).toEqual([]);
    expect(collector.getHTTPConnections()).toEqual([]);
  });
});
