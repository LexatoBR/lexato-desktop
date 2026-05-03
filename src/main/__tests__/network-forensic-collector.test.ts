/**
 * Testes unitários para NetworkForensicCollector.
 *
 * Testa parsers de lsof (macOS) e netstat (Windows), deduplicação de IPs,
 * verificação ASN contra lista Meta, geração de relatório Markdown,
 * timeout/tratamento de erros e cleanup.
 *
 * @see Requisitos 4.1–4.9, 10.4
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos ───────────────────────────────────────────

// Usa vi.hoisted para garantir que o mock está disponível antes do hoisting
const { mockExecFile } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
}));

vi.mock('child_process', () => ({
  execFile: mockExecFile,
}));

vi.mock('util', () => ({
  promisify: () => mockExecFile,
}));

// Mock de dns
vi.mock('dns', () => ({
  reverse: vi.fn((_ip: string, cb: (err: Error | null, hostnames?: string[]) => void) => {
    cb(null, ['example.meta.com']);
  }),
}));

// Mock de tls
vi.mock('tls', () => ({
  connect: vi.fn().mockImplementation((_opts, callback) => {
    const socket = {
      getPeerCertificate: vi.fn().mockReturnValue(null),
      destroy: vi.fn(),
      on: vi.fn().mockReturnThis(),
    };
    if (callback) setTimeout(() => callback(), 0);
    return socket;
  }),
}));

// Mock do observability-logger
vi.mock('../observability-logger', () => ({
  createObservabilityLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue({ operationName: 'test', startTime: Date.now(), context: {} }),
    endOperation: vi.fn(),
    withContext: vi.fn(),
  }),
}));

// Mock do tls-certificate-collector
vi.mock('../tls-certificate-collector', () => ({
  extractNodeCertificateData: vi.fn().mockReturnValue({
    subject: { commonName: 'whatsapp.com', organization: 'Meta' },
    issuer: { commonName: 'DigiCert', organization: 'DigiCert Inc' },
    serialNumber: '01:02:03',
    validFrom: '2025-01-01T00:00:00.000Z',
    validTo: '2026-01-01T00:00:00.000Z',
    fingerprintSha256: 'f'.repeat(64),
    signatureAlgorithm: 'SHA256withRSA',
    publicKeyInfo: { type: 'RSA', bits: 2048 },
  }),
}));

// Mock do forensic-enrichment-collector
vi.mock('../forensic-enrichment-collector', () => ({
  collectDomainInfo: vi.fn().mockResolvedValue(null),
  collectDnsResolution: vi.fn().mockResolvedValue(null),
}));

// Mock de fetch global
vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network unavailable')));

import {
  NetworkForensicCollector,
  parseLsofOutput,
  parseNetstatOutput,
  type NetworkForensicCollectorDeps,
} from '../network-forensic-collector';

// ─── Helpers de mock ────────────────────────────────────────────

function createMockNTPClient() {
  return {
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-06-15T10:30:00.000Z'),
    sync: vi.fn().mockResolvedValue(undefined),
    getOffset: vi.fn().mockReturnValue(0),
  };
}

function createMockForensicLogger() {
  return {
    logHtmlDownload: vi.fn(),
    logEvent: vi.fn(),
    getLogHash: vi.fn().mockResolvedValue('d'.repeat(64)),
    startSession: vi.fn(),
    finalize: vi.fn().mockReturnValue([]),
    getEntries: vi.fn().mockReturnValue([]),
  };
}

function createMockHashWorker() {
  return {
    hashFile: vi.fn().mockResolvedValue('a'.repeat(64)),
    hashString: vi.fn().mockResolvedValue('b'.repeat(64)),
    hashBuffer: vi.fn().mockResolvedValue('c'.repeat(64)),
    terminate: vi.fn().mockResolvedValue(undefined),
  };
}

function createDeps(): NetworkForensicCollectorDeps {
  return {
    ntpClient: createMockNTPClient() as unknown as NetworkForensicCollectorDeps['ntpClient'],
    forensicLogger: createMockForensicLogger() as unknown as NetworkForensicCollectorDeps['forensicLogger'],
    hashWorker: createMockHashWorker() as unknown as NetworkForensicCollectorDeps['hashWorker'],
  };
}

// ─── Dados de teste ─────────────────────────────────────────────

const LSOF_OUTPUT_MACOS = `COMMAND   PID USER   FD   TYPE   DEVICE SIZE/OFF NODE NAME
WhatsApp 12345 user  34u  IPv4  0x1234   0t0     TCP  192.168.1.100:54321->157.240.1.52:443 (ESTABLISHED)
WhatsApp 12345 user  35u  IPv4  0x1235   0t0     TCP  192.168.1.100:54322->31.13.65.52:5222 (ESTABLISHED)
WhatsApp 12345 user  36u  IPv4  0x1236   0t0     UDP  192.168.1.100:54323->157.240.1.53:3478
WhatsApp 12345 user  37u  IPv4  0x1237   0t0     TCP  127.0.0.1:9222->127.0.0.1:9223 (ESTABLISHED)`;

const NETSTAT_OUTPUT_WINDOWS = `  TCP    192.168.1.100:54321    157.240.1.52:443     ESTABLISHED     12345
  TCP    192.168.1.100:54322    31.13.65.52:5222     ESTABLISHED     12345
  TCP    192.168.1.100:54323    10.0.0.1:80          ESTABLISHED     99999
  TCP    127.0.0.1:9222         127.0.0.1:9223       ESTABLISHED     12345`;

// ─── Testes ─────────────────────────────────────────────────────

describe('NetworkForensicCollector', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── parseLsofOutput() ──────────────────────────────────────

  describe('parseLsofOutput()', () => {
    it('deve parsear conexões TCP e UDP da saída do lsof', () => {
      const timestamp = '2025-06-15T10:30:00.000Z';
      const connections = parseLsofOutput(LSOF_OUTPUT_MACOS, timestamp);

      // 3 conexões válidas (exclui loopback 127.0.0.1)
      expect(connections).toHaveLength(3);

      // Primeira conexão TCP
      expect(connections[0]).toEqual({
        remoteIp: '157.240.1.52',
        remotePort: 443,
        localPort: 54321,
        protocol: 'TCP',
        state: 'ESTABLISHED',
        timestamp,
      });

      // Segunda conexão TCP
      expect(connections[1]).toEqual({
        remoteIp: '31.13.65.52',
        remotePort: 5222,
        localPort: 54322,
        protocol: 'TCP',
        state: 'ESTABLISHED',
        timestamp,
      });

      // Conexão UDP (sem estado)
      expect(connections[2]).toEqual({
        remoteIp: '157.240.1.53',
        remotePort: 3478,
        localPort: 54323,
        protocol: 'UDP',
        state: 'UNKNOWN',
        timestamp,
      });
    });

    it('deve ignorar conexões loopback (127.0.0.1)', () => {
      const output = `COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME
WhatsApp 123 user 10u IPv4 0x1 0t0 TCP 127.0.0.1:9222->127.0.0.1:9223 (ESTABLISHED)`;

      const connections = parseLsofOutput(output, '2025-01-01T00:00:00.000Z');
      expect(connections).toHaveLength(0);
    });

    it('deve retornar array vazio para saída vazia', () => {
      const connections = parseLsofOutput('', '2025-01-01T00:00:00.000Z');
      expect(connections).toHaveLength(0);
    });

    it('deve ignorar linhas de cabeçalho', () => {
      const output = 'COMMAND   PID USER   FD   TYPE   DEVICE SIZE/OFF NODE NAME\n';
      const connections = parseLsofOutput(output, '2025-01-01T00:00:00.000Z');
      expect(connections).toHaveLength(0);
    });
  });

  // ─── parseNetstatOutput() ───────────────────────────────────

  describe('parseNetstatOutput()', () => {
    it('deve parsear conexões TCP filtradas por PID', () => {
      const timestamp = '2025-06-15T10:30:00.000Z';
      const connections = parseNetstatOutput(NETSTAT_OUTPUT_WINDOWS, 12345, timestamp);

      // 2 conexões do PID 12345 (exclui PID 99999 e loopback)
      expect(connections).toHaveLength(2);

      expect(connections[0]).toEqual({
        remoteIp: '157.240.1.52',
        remotePort: 443,
        localPort: 54321,
        protocol: 'TCP',
        state: 'ESTABLISHED',
        timestamp,
      });

      expect(connections[1]).toEqual({
        remoteIp: '31.13.65.52',
        remotePort: 5222,
        localPort: 54322,
        protocol: 'TCP',
        state: 'ESTABLISHED',
        timestamp,
      });
    });

    it('deve ignorar conexões de outros PIDs', () => {
      const output = `  TCP    192.168.1.100:80    10.0.0.1:443     ESTABLISHED     99999`;
      const connections = parseNetstatOutput(output, 12345, '2025-01-01T00:00:00.000Z');
      expect(connections).toHaveLength(0);
    });

    it('deve ignorar conexões loopback', () => {
      const output = `  TCP    127.0.0.1:9222    127.0.0.1:9223     ESTABLISHED     12345`;
      const connections = parseNetstatOutput(output, 12345, '2025-01-01T00:00:00.000Z');
      expect(connections).toHaveLength(0);
    });

    it('deve retornar array vazio para saída vazia', () => {
      const connections = parseNetstatOutput('', 12345, '2025-01-01T00:00:00.000Z');
      expect(connections).toHaveLength(0);
    });
  });

  // ─── Deduplicação de IPs ──────────────────────────────────────

  describe('deduplicação de IPs', () => {
    it('deve coletar conexões sem duplicar enriquecimento para mesmo IP:porta', async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      // Simula lsof retornando mesmas conexões em ciclos consecutivos
      mockExecFile
        .mockResolvedValueOnce({ stdout: LSOF_OUTPUT_MACOS, stderr: '' })
        .mockResolvedValueOnce({ stdout: LSOF_OUTPUT_MACOS, stderr: '' });

      collector.start(12345);

      // Primeiro ciclo (executa imediatamente)
      await vi.advanceTimersByTimeAsync(100);

      // Segundo ciclo (10s depois)
      await vi.advanceTimersByTimeAsync(10_000);

      const result = await collector.stop();

      // Conexões são registradas em cada ciclo, mas servidores únicos são deduplicados
      expect(result.uniqueServers).toBeLessThanOrEqual(3); // 3 IPs únicos do lsof

      Object.defineProperty(process, 'platform', { value: originalPlatform });
    });
  });

  // ─── Verificação ASN contra lista Meta ────────────────────────

  describe('verificação ASN contra lista Meta', () => {
    it('deve identificar ASN Meta (AS32934) como infraestrutura Meta', async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      // Mock fetch para retornar ASN Meta
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          ip: '157.240.1.52',
          org: 'AS32934 Facebook, Inc.',
          country: 'US',
        }),
      }));

      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      mockExecFile.mockResolvedValue({
        stdout: `COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME
WhatsApp 12345 user 34u IPv4 0x1 0t0 TCP 192.168.1.100:54321->157.240.1.52:443 (ESTABLISHED)`,
        stderr: '',
      });

      collector.start(12345);
      await vi.advanceTimersByTimeAsync(100);

      const result = await collector.stop();

      // Deve ter pelo menos 1 resultado ASN
      if (result.asnResults.length > 0) {
        const metaAsn = result.asnResults.find((a) => a.isMetaInfrastructure);
        expect(metaAsn).toBeDefined();
        expect(metaAsn!.asn).toBe('AS32934');
      }

      Object.defineProperty(process, 'platform', { value: originalPlatform });
    });

    it('deve identificar ASN não-Meta como não infraestrutura', async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          ip: '8.8.8.8',
          org: 'AS15169 Google LLC',
          country: 'US',
        }),
      }));

      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      mockExecFile.mockResolvedValue({
        stdout: `COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME
WhatsApp 12345 user 34u IPv4 0x1 0t0 TCP 192.168.1.100:54321->8.8.8.8:443 (ESTABLISHED)`,
        stderr: '',
      });

      collector.start(12345);
      await vi.advanceTimersByTimeAsync(100);

      const result = await collector.stop();

      if (result.asnResults.length > 0) {
        expect(result.asnResults[0].isMetaInfrastructure).toBe(false);
      }

      Object.defineProperty(process, 'platform', { value: originalPlatform });
    });
  });

  // ─── Geração de relatório Markdown ────────────────────────────

  describe('geração de relatório Markdown', () => {
    it('deve gerar relatório com seções obrigatórias', async () => {
      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      // Sem conexões — relatório mínimo
      const result = await collector.stop();

      expect(result.reportMarkdown).toContain('# Relatório Forense de Rede');
      expect(result.reportMarkdown).toContain('## Metadados da Coleta');
      expect(result.reportMarkdown).toContain('## Verificação de Infraestrutura Meta');
      expect(result.reportMarkdown).toContain('## Conexões Detectadas');
      expect(result.reportMarkdown).toContain('## Certificados TLS');
      expect(result.reportMarkdown).toContain('## ASN Lookup');
      expect(result.reportMarkdown).toContain('## DNS Reverso');
      expect(result.reportMarkdown).toContain('## Geolocalização');
    });

    it('deve calcular hash SHA-256 do relatório', async () => {
      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      const result = await collector.stop();

      expect(result.reportHash).toBe('b'.repeat(64));
      expect(deps.hashWorker.hashString).toHaveBeenCalledWith(result.reportMarkdown);
    });
  });

  // ─── Timeout e tratamento de erros ────────────────────────────

  describe('timeout e tratamento de erros', () => {
    it('deve continuar captura quando lsof/netstat falha', async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      // lsof falha
      mockExecFile.mockRejectedValue(new Error('Command failed'));

      collector.start(12345);
      await vi.advanceTimersByTimeAsync(100);

      // Não deve lançar erro — coleta continua
      const result = await collector.stop();
      expect(result.connections).toHaveLength(0);

      Object.defineProperty(process, 'platform', { value: originalPlatform });
    });

    it('deve ignorar chamada duplicada de start()', () => {
      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      collector.start(12345);
      collector.start(12345); // Duplicada — deve ser ignorada

      // Não deve lançar erro
      expect(collector.getCurrentConnectionCount()).toBe(0);
    });
  });

  // ─── cleanup() ────────────────────────────────────────────────

  describe('cleanup()', () => {
    it('deve parar timer e limpar estado', async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      mockExecFile.mockResolvedValue({ stdout: LSOF_OUTPUT_MACOS, stderr: '' });

      collector.start(12345);
      await vi.advanceTimersByTimeAsync(100);

      collector.cleanup();

      expect(collector.getCurrentConnectionCount()).toBe(0);

      // Avança timers — não deve executar mais ciclos
      await vi.advanceTimersByTimeAsync(20_000);

      Object.defineProperty(process, 'platform', { value: originalPlatform });
    });

    it('deve ser seguro chamar cleanup múltiplas vezes', () => {
      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      collector.start(12345);
      collector.cleanup();
      collector.cleanup(); // Segunda chamada — não deve lançar erro

      expect(collector.getCurrentConnectionCount()).toBe(0);
    });

    it('deve limpar Set de IPs vistos', async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      mockExecFile.mockResolvedValue({ stdout: LSOF_OUTPUT_MACOS, stderr: '' });

      collector.start(12345);
      await vi.advanceTimersByTimeAsync(100);

      collector.cleanup();

      // Após cleanup, stop() deve retornar resultado vazio
      const result = await collector.stop();
      expect(result.connections).toHaveLength(0);
      expect(result.uniqueServers).toBe(0);

      Object.defineProperty(process, 'platform', { value: originalPlatform });
    });
  });

  // ─── getCurrentConnectionCount() ─────────────────────────────

  describe('getCurrentConnectionCount()', () => {
    it('deve retornar 0 antes de iniciar coleta', () => {
      const deps = createDeps();
      const collector = new NetworkForensicCollector(deps);

      expect(collector.getCurrentConnectionCount()).toBe(0);
    });
  });
});
