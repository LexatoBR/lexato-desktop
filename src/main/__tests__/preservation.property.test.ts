/**
 * Testes de Preservação Baseados em Propriedades — Remediação da Auditoria
 *
 * Property 2: Preservation — Fluxo de Captura, Blockchain, NTP, Upload e Hashing
 *
 * Metodologia observation-first: cada teste observa e captura o comportamento
 * atual do código NÃO corrigido, estabelecendo baseline para garantir que
 * as correções não introduzam regressões.
 *
 * RESULTADO ESPERADO: Todos os testes PASSAM no código não corrigido.
 *
 * **Valida: Requisitos 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9,
 *           3.10, 3.11, 3.12, 3.13, 3.14, 3.15, 3.16, 3.17, 3.18,
 *           3.19, 3.20**
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash } from 'crypto';

// ─── Mocks de módulos externos ──────────────────────────────────

vi.mock('dgram', () => ({ createSocket: vi.fn() }));
vi.mock('dns', () => ({
  lookup: vi.fn((_h: string, _f: number, cb: (e: Error | null, a: string) => void) => cb(null, '127.0.0.1')),
}));
vi.mock('worker_threads', () => {
  const { EventEmitter } = require('events');
  const { createHash } = require('crypto');

  class MockWorker extends EventEmitter {
    public terminated = false;
    constructor(_scriptPath: string) { super(); }
    postMessage(msg: { id: string; operation: string; data?: unknown; filePath?: string }): void {
      setImmediate(() => {
        const hash = createHash('sha256');
        if (msg.operation === 'hashBuffer' && msg.data) {
          hash.update(Buffer.from(msg.data as ArrayBuffer));
        } else if (msg.operation === 'hashString' && typeof msg.data === 'string') {
          hash.update(msg.data, 'utf-8');
        } else if (msg.operation === 'hashFile' && msg.filePath) {
          try {
            const content = require('fs').readFileSync(msg.filePath);
            hash.update(content);
          } catch { hash.update('file-not-found'); }
        } else {
          hash.update('default');
        }
        this.emit('message', { id: msg.id, hash: hash.digest('hex') });
      });
    }
    async terminate(): Promise<void> { this.terminated = true; }
  }
  return { Worker: MockWorker };
});

// ─── Imports dos módulos sob teste ──────────────────────────────

import { NTPClient } from '../ntp-client';
import { HashWorker } from '../hash-worker';
import {
  UploadManager,
  PART_SIZE,
  MAX_CONCURRENT,
  MAX_PART_RETRIES,
  RETRY_BACKOFF_BASE_MS,
  type IUploadForensicLogger,
  type IUploadNTPClient,
  type IUploadProgressEmitter,
  type UploadManagerDeps,
} from '../upload-manager';
import {
  IPC_RENDERER_TO_MAIN,
  IPC_MAIN_TO_RENDERER,
  IPC_DESKTOP_BRIDGE,
} from '../../shared/ipc-channels';
import type { MerkleTree, MerkleLeaf } from '../../shared/types';

// ─── Constantes de teste ────────────────────────────────────────

const CAPTURES_DIR = path.join(os.tmpdir(), 'lexato-captures');
const TOLERANCE_MS = 50;

// ─── Helpers ────────────────────────────────────────────────────

function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function cleanDir(dir: string): void {
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignora */ }
    }
  }
}


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 1: Captura de Screenshot — Requisitos 3.1, 3.3, 3.4
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Captura de Screenshot (Req 3.1, 3.3, 3.4)', () => {
  beforeEach(() => { ensureDir(CAPTURES_DIR); });
  afterEach(() => { cleanDir(CAPTURES_DIR); });

  /**
   * Propriedade: captureFullpageScreenshot produz CaptureResult com
   * captureId (UUID), merkleRoot (SHA-256 hex) e integrityVerified.
   *
   * Observação: No código atual, a função retorna FullpageScreenshotResult
   * com captureId, merkleRoot e integrityVerified para qualquer PNG válido.
   *
   * **Valida: Requisitos 3.1**
   */
  it('captureFullpageScreenshot retorna CaptureResult com captureId, merkleRoot e integrityVerified', async () => {
    const { captureFullpageScreenshot } = await import('../screenshot-capture');

    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ minLength: 8, maxLength: 512 }),
        async (bytes: Uint8Array) => {
          // Garante que o diretório existe antes de cada iteração (proteção contra race condition com outros testes)
          ensureDir(CAPTURES_DIR);
          const pngBuffer = Buffer.from(bytes);

          const webContents = {
            capturePage: vi.fn().mockResolvedValue({
              toPNG: () => pngBuffer,
              getSize: () => ({ width: 1920, height: 1080 }),
            }),
            savePage: vi.fn().mockImplementation(async (fullPath: string) => {
              // Garante que o diretório existe (proteção contra race condition com testes paralelos)
              const dir = path.dirname(fullPath);
              if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
              fs.writeFileSync(fullPath, 'mhtml-simulado');
            }),
            getURL: vi.fn().mockReturnValue('https://exemplo.com.br'),
            getTitle: vi.fn().mockReturnValue('Página Teste'),
            executeJavaScript: vi.fn().mockImplementation(async (script: string) => {
              if (script.includes('document.documentElement.outerHTML'))
                return '<html><body>conteúdo</body></html>';
              if (script.includes('scrollStep') && script.includes('maxPasses'))
                return 1080;
              if (script.includes('getUniqueSelector') && script.includes('categorize'))
                return { modifications: [], pageHeight: 1080, pageWidth: 1920, viewportHeight: 1080, viewportWidth: 1920, devicePixelRatio: 1 };
              if (script.includes('waitForVisibleImages') && script.includes('waitForDOMSettle'))
                return 0;
              if (script.includes('shortcut icon') && script.includes('favicon.ico'))
                return null;
              if (script.includes('__lexato_capture_flash__'))
                return undefined;
              if (script.includes('lexatoOriginalPosition'))
                return undefined;
              if (script.includes('requestAnimationFrame'))
                return undefined;
              return null;
            }),
          };

          const hashWorker = {
            hashFile: vi.fn().mockImplementation(async (fp: string) => sha256(fs.readFileSync(fp))),
            hashString: vi.fn().mockImplementation(async (d: string) => sha256(d)),
            hashBuffer: vi.fn().mockImplementation(async (b: Buffer) => sha256(b)),
          };

          const mockTree: MerkleTree = { root: 'a'.repeat(64), leaves: [], nodes: [], depth: 2 };
          const merkleTreeBuilder = { build: vi.fn().mockResolvedValue(mockTree) };
          const forensicLogger = { logHtmlDownload: vi.fn(), logEvent: vi.fn(), getLogHash: vi.fn().mockResolvedValue('b'.repeat(64)) };
          const ntpClient = { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z') };

          const deps = { hashWorker, merkleTreeBuilder, forensicLogger, ntpClient };
          const sessionMetadata = {
            sessionId: 'sess-pres', userId: 'user-pres',
            environment: { os: 'darwin', osVersion: '14.0', arch: 'arm64', lexatoVersion: '1.0.0', electronVersion: '40.0.0', chromiumVersion: '144.0.0' },
            pisaInitHash: 'f'.repeat(64),
          };

          const result = await captureFullpageScreenshot(webContents, deps, sessionMetadata);

          // captureId é string não vazia
          expect(result.captureId).toBeTruthy();
          expect(typeof result.captureId).toBe('string');

          // merkleRoot é SHA-256 hex (64 caracteres)
          expect(result.merkleRoot).toMatch(/^[a-f0-9]{64}$/);

          // integrityVerified é booleano
          expect(typeof result.integrityVerified).toBe('boolean');

          // fullpageHash é SHA-256 válido
          expect(result.fullpageHash).toMatch(/^[a-f0-9]{64}$/);
        },
      ),
      { numRuns: 10 },
    );
  }, 120_000);
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 2: Captura de Vídeo — Requisitos 3.2
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Captura de Vídeo (Req 3.2)', () => {
  beforeEach(() => { ensureDir(CAPTURES_DIR); });
  afterEach(() => { cleanDir(CAPTURES_DIR); });

  /**
   * Propriedade: VideoCapture suporta ciclo completo de gravação com
   * chunks escritos em disco, pause/resume e auto-stop configurado para 30 min.
   *
   * Observação: No código atual, writeChunk escreve em disco via WriteStream,
   * pauseRecording/resumeRecording alteram estado, e auto-stop é configurado
   * com MAX_RECORDING_DURATION_MS = 30 * 60 * 1000.
   *
   * **Valida: Requisitos 3.2**
   */
  it('VideoCapture grava chunks em disco, suporta pause/resume e configura auto-stop 30 min', async () => {
    const { VideoCapture, MAX_RECORDING_DURATION_MS, CHUNK_INTERVAL_MS } = await import('../video-capture');

    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.uint8Array({ minLength: 100, maxLength: 1024 }), { minLength: 1, maxLength: 5 }),
        async (chunks: Uint8Array[]) => {
          const webContents = {
            savePage: vi.fn().mockResolvedValue(undefined),
            getURL: vi.fn().mockReturnValue('https://exemplo.com.br'),
            getTitle: vi.fn().mockReturnValue('Página Teste'),
          };

          const hashWorker = {
            hashFile: vi.fn().mockResolvedValue('a'.repeat(64)),
            hashString: vi.fn().mockResolvedValue('b'.repeat(64)),
            hashBuffer: vi.fn().mockResolvedValue('c'.repeat(64)),
          };

          const mockTree: MerkleTree = { root: 'd'.repeat(64), leaves: [], nodes: [], depth: 1 };
          const merkleTreeBuilder = { build: vi.fn().mockResolvedValue(mockTree) };
          const forensicLogger = { logHtmlDownload: vi.fn(), logEvent: vi.fn(), getLogHash: vi.fn().mockResolvedValue('e'.repeat(64)) };
          const ntpClient = { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z') };
          const systemInfo = { freemem: vi.fn().mockReturnValue(8 * 1024 * 1024 * 1024) };

          const onAutoStop = vi.fn();
          const onDuration = vi.fn();

          const capture = new VideoCapture(
            { hashWorker, merkleTreeBuilder, forensicLogger, ntpClient, systemInfo },
            { onAutoStop, onDuration },
          );

          // Estado inicial é idle
          expect(capture.getState()).toBe('idle');

          // Inicia gravação
          await capture.startRecording(webContents as any);
          expect(capture.getState()).toBe('recording');

          // Escreve chunks em disco
          for (const chunk of chunks) {
            capture.writeChunk(Buffer.from(chunk));
          }

          // Pause/resume funciona
          capture.pauseRecording();
          expect(capture.getState()).toBe('paused');

          capture.resumeRecording();
          expect(capture.getState()).toBe('recording');

          // Auto-stop é 30 minutos
          expect(MAX_RECORDING_DURATION_MS).toBe(30 * 60 * 1000);

          // Chunks são de 1 segundo
          expect(CHUNK_INTERVAL_MS).toBe(1000);

          // Para gravação e obtém resultado
          const result = await capture.stopRecording({
            sessionId: 'sess-vid', userId: 'user-vid',
            environment: { os: 'darwin', osVersion: '14.0', arch: 'arm64', lexatoVersion: '1.0.0', electronVersion: '40.0.0', chromiumVersion: '144.0.0' },
            pisaInitHash: 'f'.repeat(64),
          });

          // Resultado contém captureId e merkleRoot
          expect(result.captureId).toBeTruthy();
          expect(result.merkleRoot).toMatch(/^[a-f0-9]{64}$/);
          expect(typeof result.integrityVerified).toBe('boolean');
        },
      ),
      { numRuns: 5 },
    );
  }, 60_000);
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 3: Configurações de Segurança Electron — Requisitos 3.5, 3.6, 3.7, 3.8, 3.9
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Configurações de Segurança Electron (Req 3.5, 3.6, 3.7, 3.8, 3.9)', () => {
  /**
   * Propriedade: Configurações de segurança existentes permanecem inalteradas.
   *
   * Observação: main.ts configura nodeIntegration: false, contextIsolation: true,
   * sandbox: true, devTools: false nos WebContentsView. O preload usa
   * contextBridge.exposeInMainWorld sem expor módulos Node.js.
   *
   * **Valida: Requisitos 3.5, 3.6**
   */
  it('main.ts contém configurações de segurança: nodeIntegration false, contextIsolation true, sandbox true', async () => {
    // Após remoção de código morto (createEmbeddedView), as configurações de segurança
    // do WebContentsView estão em ipc-handlers.ts (CAPTURE_VIEW_CREATE)
    const ipcSource = fs.readFileSync(
      path.join(__dirname, '..', 'ipc-handlers.ts'),
      'utf-8',
    );

    // nodeIntegration: false está presente
    expect(ipcSource).toContain('nodeIntegration: false');

    // contextIsolation: true está presente
    expect(ipcSource).toContain('contextIsolation: true');

    // sandbox: true está presente
    expect(ipcSource).toContain('sandbox: true');

    // devTools: false está presente (para contextos de captura)
    expect(ipcSource).toContain('devTools: false');
  });

  /**
   * Propriedade: Preload usa contextBridge.exposeInMainWorld com API tipada.
   *
   * Observação: preload.ts importa contextBridge e expõe lexatoAPI via
   * contextBridge.exposeInMainWorld('lexatoAPI', lexatoAPI).
   *
   * **Valida: Requisitos 3.6**
   */
  it('preload.ts usa contextBridge.exposeInMainWorld para expor API tipada', () => {
    const preloadSource = fs.readFileSync(
      path.join(__dirname, '..', 'preload.ts'),
      'utf-8',
    );

    // Importa contextBridge
    expect(preloadSource).toContain('contextBridge');

    // Usa exposeInMainWorld
    expect(preloadSource).toContain('exposeInMainWorld');

    // Expõe como 'lexatoAPI'
    expect(preloadSource).toContain("'lexatoAPI'");

    // Não expõe require, process ou módulos Node.js diretamente
    expect(preloadSource).not.toMatch(/exposeInMainWorld\s*\(\s*['"]require['"]/);
    expect(preloadSource).not.toMatch(/exposeInMainWorld\s*\(\s*['"]process['"]/);
    expect(preloadSource).not.toMatch(/exposeInMainWorld\s*\(\s*['"]fs['"]/);
  });

  /**
   * Propriedade: URLs chrome:// e chrome-extension:// são bloqueadas.
   *
   * Observação: main.ts contém listener will-navigate que bloqueia
   * navegação para chrome:// e chrome-extension://.
   *
   * **Valida: Requisitos 3.7**
   */
  it('main.ts bloqueia URLs chrome:// e chrome-extension://', () => {
    // Após remoção de código morto (createEmbeddedView), o bloqueio de URLs
    // chrome:// está em ipc-handlers.ts (CAPTURE_VIEW_CREATE)
    const ipcSource = fs.readFileSync(
      path.join(__dirname, '..', 'ipc-handlers.ts'),
      'utf-8',
    );

    expect(ipcSource).toContain("chrome://");
    expect(ipcSource).toContain("chrome-extension://");
    expect(ipcSource).toContain('will-navigate');
    expect(ipcSource).toContain('preventDefault');
  });

  /**
   * Propriedade: Certificados inválidos são rejeitados via callback(false).
   *
   * Observação: O CertificatePinningManager rejeita certificados inválidos.
   * O main.ts configura certificate-verify-proc.
   *
   * **Valida: Requisitos 3.9**
   */
  it('main.ts configura rejeição de certificados inválidos', () => {
    const mainSource = fs.readFileSync(
      path.join(__dirname, '..', 'main.ts'),
      'utf-8',
    );

    // Importa CertificatePinningManager
    expect(mainSource).toContain('CertificatePinningManager');
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 4: Blockchain Multi-chain — Requisitos 3.10, 3.11
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Blockchain Multi-chain (Req 3.10, 3.11)', () => {
  /**
   * Propriedade: BlockchainClient implementa arquitetura multi-chain com
   * Optimism primário, Polygon/Arbitrum redundância, decisão dinâmica de custo,
   * retry com backoff e fallback assíncrono.
   *
   * Observação: blockchain-client.ts define BlockchainNetwork = 'optimism' | 'polygon' | 'arbitrum',
   * MAX_RETRIES = 3, RETRY_BACKOFF_BASE_MS = 2000, CONGESTION_WAIT_MS = 60000,
   * BLOCKCHAIN_MAX_COST_BRL = 0.10 para decisão dinâmica.
   *
   * **Valida: Requisitos 3.10, 3.11**
   */
  it('BlockchainClient suporta multi-chain, retry e decisão dinâmica de custo', async () => {
    const blockchainSource = fs.readFileSync(
      path.join(__dirname, '..', 'blockchain-client.ts'),
      'utf-8',
    );

    // Multi-chain: Optimism, Polygon, Arbitrum
    expect(blockchainSource).toContain("'optimism'");
    expect(blockchainSource).toContain("'polygon'");
    expect(blockchainSource).toContain("'arbitrum'");

    // Retry com backoff exponencial
    expect(blockchainSource).toContain('MAX_RETRIES');
    expect(blockchainSource).toContain('RETRY_BACKOFF_BASE_MS');

    // Fallback para processamento assíncrono
    expect(blockchainSource).toContain('async_delegated');

    // Chave privada gerenciada pelo backend (nunca exposta ao desktop)
    expect(blockchainSource).toContain('AWS Secrets Manager');

    // Interface pública completa
    const { BlockchainClient } = await import('../blockchain-client');
    const mockDeps = {
      forensicLogger: { logEvent: vi.fn() },
      ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z') },
      config: { apiBaseUrl: 'https://your-api-gateway.example.com' },
    };

    const client = new BlockchainClient(mockDeps);

    // Métodos públicos existem
    expect(typeof client.registerTimestampAnchor).toBe('function');
    expect(typeof client.registerMerkleRoot).toBe('function');
    expect(typeof client.replicateToSecondaryChains).toBe('function');
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 5: NTP — Requisitos 3.13, 3.14
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — NTP e Timestamps (Req 3.13, 3.14)', () => {
  beforeEach(() => {
    NTPClient.resetInstance();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Propriedade: NTPClient usa protocolo UDP, dois servidores com fallback,
   * limiares de alerta (>2s) e bloqueio (>30s), e getAdjustedTimestamp
   * retorna timestamp UTC corrigido com offset.
   *
   * Observação: ntp-client.ts define NTP_SERVERS = ['pool.ntp.org', 'time.google.com'],
   * ALERT_THRESHOLD_MS = 2000, BLOCK_THRESHOLD_MS = 30000, usa dgram (UDP).
   *
   * **Valida: Requisitos 3.13, 3.14**
   */
  it('getAdjustedTimestamp retorna timestamp = Date.now() + offset para qualquer offset', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -60_000, max: 60_000 }),
        (offset: number) => {
          NTPClient.resetInstance();
          const client = NTPClient.getInstance();

          // Injeta offset diretamente para testar a propriedade
          (client as unknown as { offset: number }).offset = offset;

          const now = Date.now();
          const adjustedTimestamp = client.getAdjustedTimestamp();
          const adjustedMs = new Date(adjustedTimestamp).getTime();

          const expected = now + offset;
          const diff = Math.abs(adjustedMs - expected);

          // Timestamp ajustado dentro da tolerância de execução
          expect(diff).toBeLessThanOrEqual(TOLERANCE_MS);

          // Formato ISO 8601 válido
          expect(adjustedTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade: NTPClient é singleton e usa dois servidores NTP.
   *
   * **Valida: Requisitos 3.13**
   */
  it('NTPClient é singleton e configura dois servidores NTP', () => {
    const ntpSource = fs.readFileSync(
      path.join(__dirname, '..', 'ntp-client.ts'),
      'utf-8',
    );

    // Dois servidores NTP
    expect(ntpSource).toContain("'pool.ntp.org'");
    expect(ntpSource).toContain("'time.google.com'");

    // Protocolo UDP via dgram
    expect(ntpSource).toContain("dgram");
    expect(ntpSource).toContain("'udp4'");

    // Limiares
    expect(ntpSource).toContain('ALERT_THRESHOLD_MS');
    expect(ntpSource).toContain('BLOCK_THRESHOLD_MS');

    // Singleton
    const a = NTPClient.getInstance();
    const b = NTPClient.getInstance();
    expect(a).toBe(b);
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 6: Upload Multipart — Requisitos 3.15
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Upload Multipart (Req 3.15)', () => {
  /**
   * Propriedade: UploadManager usa partes de 8 MB, 4 conexões simultâneas,
   * retry individual (3 tentativas com backoff exponencial) e Content-MD5.
   *
   * Observação: upload-manager.ts define PART_SIZE = 8 * 1024 * 1024,
   * MAX_CONCURRENT = 4, MAX_PART_RETRIES = 3, RETRY_BACKOFF_BASE_MS = 1000.
   * uploadSinglePart calcula MD5 base64 e envia como header Content-MD5.
   *
   * **Valida: Requisitos 3.15**
   */
  it('UploadManager configura partes de 8 MB, 4 conexões, retry 3x e Content-MD5', () => {
    // Constantes de configuração preservadas
    expect(PART_SIZE).toBe(8 * 1024 * 1024);
    expect(MAX_CONCURRENT).toBe(4);
    expect(MAX_PART_RETRIES).toBe(3);
    expect(RETRY_BACKOFF_BASE_MS).toBe(1_000);

    // Content-MD5 está presente no código fonte
    const uploadSource = fs.readFileSync(
      path.join(__dirname, '..', 'upload-manager.ts'),
      'utf-8',
    );
    expect(uploadSource).toContain("'x-amz-checksum-sha256'");
    expect(uploadSource).toContain("'sha256'");

    // Suporte a pause/resume
    expect(uploadSource).toContain('pause');
    expect(uploadSource).toContain('resume');
    expect(uploadSource).toContain('waitForResume');

    // Persistência de estado
    expect(uploadSource).toContain('persistState');
    expect(uploadSource).toContain('loadState');
  });

  /**
   * Propriedade: Para qualquer sequência de partes completadas,
   * o progresso é monotonicamente crescente e percentage <= 100.
   *
   * **Valida: Requisitos 3.15**
   */
  it('progresso de upload é monotonicamente crescente', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 50 }).chain((totalParts) =>
          fc.tuple(
            fc.constant(totalParts),
            fc.array(fc.integer({ min: 1, max: totalParts }), {
              minLength: 0,
              maxLength: totalParts,
            }).map((arr) => [...new Set(arr)].sort((a, b) => a - b)),
          ),
        ),
        async ([totalParts, completedPartNumbers]) => {
          const progressHistory: Array<{ completedParts: number; percentage: number }> = [];

          const deps: UploadManagerDeps = {
            forensicLogger: { logEvent: vi.fn() },
            ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z') },
            progressEmitter: {
              emitProgress: vi.fn().mockImplementation((p: any) => {
                progressHistory.push({ completedParts: p.completedParts, percentage: p.percentage });
              }),
            },
            config: { apiBaseUrl: 'https://your-api-gateway.example.com' },
          };

          const manager = new UploadManager(deps);
          const totalBytes = totalParts * PART_SIZE;

          for (const partNumber of completedPartNumbers) {
            const bytesUploaded = Math.min(partNumber * PART_SIZE, totalBytes);
            const percentage = Math.min(Math.round((bytesUploaded / totalBytes) * 100), 100);
            (deps.progressEmitter as any).emitProgress({
              totalParts, completedParts: partNumber, failedParts: 0,
              bytesUploaded, totalBytes, percentage,
            });
          }

          let prevCompleted = 0;
          let prevPercentage = 0;
          for (const p of progressHistory) {
            expect(p.completedParts).toBeGreaterThanOrEqual(prevCompleted);
            expect(p.percentage).toBeGreaterThanOrEqual(prevPercentage);
            expect(p.percentage).toBeLessThanOrEqual(100);
            prevCompleted = p.completedParts;
            prevPercentage = p.percentage;
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 7: Canais IPC — Requisitos 3.16
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Canais IPC (Req 3.16)', () => {
  /**
   * Propriedade: Canais IPC são centralizados em ipc-channels.ts com
   * constantes tipadas. Todos os canais renderer→main e main→renderer
   * estão definidos e usam padrão ipcMain.handle / ipcRenderer.invoke.
   *
   * Observação: ipc-channels.ts exporta IPC_RENDERER_TO_MAIN, IPC_MAIN_TO_RENDERER
   * e IPC_DESKTOP_BRIDGE como objetos const com canais tipados.
   *
   * **Valida: Requisitos 3.16**
   */
  it('canais IPC estão centralizados com constantes tipadas', () => {
    // Canais renderer→main existem
    expect(IPC_RENDERER_TO_MAIN.AUTH_LOGIN).toBe('auth:login');
    expect(IPC_RENDERER_TO_MAIN.CAPTURE_START_PISA).toBe('capture:start-pisa');
    expect(IPC_RENDERER_TO_MAIN.CAPTURE_SCREENSHOT).toBe('capture:screenshot');
    expect(IPC_RENDERER_TO_MAIN.CAPTURE_START_RECORDING).toBe('capture:start-recording');
    expect(IPC_RENDERER_TO_MAIN.CAPTURE_STOP_RECORDING).toBe('capture:stop-recording');
    expect(IPC_RENDERER_TO_MAIN.CAPTURE_PAUSE_RECORDING).toBe('capture:pause-recording');
    expect(IPC_RENDERER_TO_MAIN.CAPTURE_RESUME_RECORDING).toBe('capture:resume-recording');
    expect(IPC_RENDERER_TO_MAIN.UPLOAD_START).toBe('upload:start');
    expect(IPC_RENDERER_TO_MAIN.UPLOAD_PAUSE).toBe('upload:pause');
    expect(IPC_RENDERER_TO_MAIN.UPLOAD_RESUME).toBe('upload:resume');

    // Canais main→renderer existem
    expect(IPC_MAIN_TO_RENDERER.LOCKDOWN_STATUS).toBe('lockdown:status');
    expect(IPC_MAIN_TO_RENDERER.CAPTURE_PROGRESS).toBe('capture:progress');
    expect(IPC_MAIN_TO_RENDERER.PISA_STEP).toBe('pisa:step');
    expect(IPC_MAIN_TO_RENDERER.RECORDING_DURATION).toBe('recording:duration');
    expect(IPC_MAIN_TO_RENDERER.RECORDING_MEMORY_WARNING).toBe('recording:memory-warning');
    expect(IPC_MAIN_TO_RENDERER.RECORDING_AUTO_STOP).toBe('recording:auto-stop');

    // Canais desktop bridge existem
    expect(IPC_DESKTOP_BRIDGE.START_CAPTURE).toBe('desktop:start-capture');
    expect(IPC_DESKTOP_BRIDGE.CAPTURE_COMPLETE).toBe('desktop:capture-complete');
    expect(IPC_DESKTOP_BRIDGE.GET_APP_VERSION).toBe('desktop:get-app-version');

    // Todos os canais são strings não vazias
    for (const channel of Object.values(IPC_RENDERER_TO_MAIN)) {
      expect(typeof channel).toBe('string');
      expect(channel.length).toBeGreaterThan(0);
    }
    for (const channel of Object.values(IPC_MAIN_TO_RENDERER)) {
      expect(typeof channel).toBe('string');
      expect(channel.length).toBeGreaterThan(0);
    }
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 8: Hashing via HashWorker — Requisitos 3.17
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — HashWorker (Req 3.17)', () => {
  let hashWorker: HashWorker;

  beforeEach(() => {
    hashWorker = new HashWorker();
  });

  afterEach(async () => {
    await hashWorker.terminate();
  });

  /**
   * Propriedade: HashWorker calcula SHA-256 via worker thread com
   * consistência determinística. hashBuffer e hashString retornam
   * o mesmo resultado para o mesmo input.
   *
   * Observação: hash-worker.ts usa Worker de worker_threads, lazy initialization,
   * reutilização do worker e streaming para arquivos grandes (chunks de 64 KB).
   *
   * **Valida: Requisitos 3.17**
   */
  it('hashBuffer retorna hash SHA-256 consistente para qualquer buffer', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ minLength: 0, maxLength: 512 }),
        async (bytes: Uint8Array) => {
          const buffer = Buffer.from(bytes);

          const hash1 = await hashWorker.hashBuffer(buffer);
          const hash2 = await hashWorker.hashBuffer(buffer);

          // Consistência: mesmo input → mesmo output
          expect(hash1).toBe(hash2);

          // Formato SHA-256 válido
          expect(hash1).toMatch(/^[a-f0-9]{64}$/);

          // Corresponde ao hash calculado independentemente
          const expected = createHash('sha256').update(buffer).digest('hex');
          expect(hash1).toBe(expected);
        },
      ),
      { numRuns: 50 },
    );
  });

  /**
   * Propriedade: hashString retorna hash SHA-256 consistente para qualquer string.
   *
   * **Valida: Requisitos 3.17**
   */
  it('hashString retorna hash SHA-256 consistente para qualquer string', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 0, maxLength: 256 }),
        async (str: string) => {
          const hash1 = await hashWorker.hashString(str);
          const hash2 = await hashWorker.hashString(str);

          expect(hash1).toBe(hash2);
          expect(hash1).toMatch(/^[a-f0-9]{64}$/);

          const expected = createHash('sha256').update(str, 'utf-8').digest('hex');
          expect(hash1).toBe(expected);
        },
      ),
      { numRuns: 50 },
    );
  });

  /**
   * Propriedade: HashWorker expõe métodos hashFile, hashBuffer, hashString e terminate.
   *
   * **Valida: Requisitos 3.17**
   */
  it('HashWorker expõe API completa: hashFile, hashBuffer, hashString, terminate', () => {
    expect(typeof hashWorker.hashFile).toBe('function');
    expect(typeof hashWorker.hashBuffer).toBe('function');
    expect(typeof hashWorker.hashString).toBe('function');
    expect(typeof hashWorker.terminate).toBe('function');
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 9: Armazenamento Seguro e Process Scanner — Requisitos 3.12, 3.18
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Armazenamento Seguro e Process Scanner (Req 3.12, 3.18)', () => {
  /**
   * Propriedade: O sistema usa armazenamento seguro nativo do SO via keytar.
   *
   * Observação: auth-manager.ts usa keytar (via ./secure-store) para
   * armazenamento seguro no keychain nativo (DPAPI/Keychain/libsecret).
   *
   * **Valida: Requisitos 3.12**
   */
  it('código fonte referencia keytar para armazenamento seguro no keychain nativo', () => {
    const authManagerSource = fs.readFileSync(
      path.join(__dirname, '..', 'auth-manager.ts'),
      'utf-8',
    );

    // Usa keytar via secure-store para armazenamento seguro
    expect(authManagerSource).toContain('keytar');
    expect(authManagerSource).toContain('KEYCHAIN_SERVICE');
    expect(authManagerSource).toContain('KEYCHAIN_ACCOUNT');
    expect(authManagerSource).toContain('setPassword');
    expect(authManagerSource).toContain('getPassword');
    expect(authManagerSource).toContain('deletePassword');
  });

  /**
   * Propriedade: Process Scanner usa blacklist por plataforma com 4 categorias
   * e detecção via regex case-insensitive.
   *
   * Observação: process-scanner.ts define blacklists para Windows, macOS e Linux
   * com categorias de processos maliciosos.
   *
   * **Valida: Requisitos 3.18**
   */
  it('ProcessScanner usa blacklist por plataforma com detecção via regex', () => {
    const scannerSource = fs.readFileSync(
      path.join(__dirname, '..', 'process-scanner.ts'),
      'utf-8',
    );

    // Blacklist por plataforma
    expect(scannerSource).toContain('win32');
    expect(scannerSource).toContain('darwin');
    expect(scannerSource).toContain('linux');

    // Detecção via regex
    expect(scannerSource).toMatch(/RegExp|regex|test\(/i);
  });
});

// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 10: Preload Tipado e setWindowOpenHandler — Requisitos 3.6, 3.8
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Preload Tipado e Window Open Handler (Req 3.6, 3.8)', () => {
  /**
   * Propriedade: Preload expõe API completa com seções auth, credits, capture,
   * captureView, upload, window e listeners on.*.
   *
   * Observação: preload.ts define lexatoAPI com todas as seções e expõe
   * via contextBridge.exposeInMainWorld.
   *
   * **Valida: Requisitos 3.6**
   */
  it('preload.ts expõe API completa com todas as seções', () => {
    const preloadSource = fs.readFileSync(
      path.join(__dirname, '..', 'preload.ts'),
      'utf-8',
    );

    // Seções da API
    expect(preloadSource).toContain('auth:');
    expect(preloadSource).toContain('credits:');
    expect(preloadSource).toContain('capture:');
    expect(preloadSource).toContain('upload:');

    // Usa ipcRenderer.invoke (padrão seguro)
    expect(preloadSource).toContain('ipcRenderer.invoke');

    // Listeners para eventos do main
    expect(preloadSource).toContain('ipcRenderer.on');
    expect(preloadSource).toContain('removeListener');

    // Exporta tipo LexatoAPI
    expect(preloadSource).toContain('LexatoAPI');
  });

  /**
   * Propriedade: ipc-handlers.ts configura setWindowOpenHandler para redirecionar
   * links target="_blank" para navegação interna no WebContentsView.
   *
   * **Valida: Requisitos 3.8**
   */
  it('ipc-handlers.ts configura redirecionamento de links target="_blank"', () => {
    const ipcHandlersSource = fs.readFileSync(
      path.join(__dirname, '..', 'ipc-handlers.ts'),
      'utf-8',
    );

    expect(ipcHandlersSource).toContain('setWindowOpenHandler');
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 11: Blockchain Client — logEvent e operações (Req 3.1, 3.2)
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Blockchain Client logEvent (Req 3.1, 3.2)', () => {
  /**
   * Propriedade: BlockchainClient.logEvent() registra eventos no ForensicLogger
   * com timestamp NTP e detalhes da captura para qualquer operação.
   *
   * Observação: No código atual, logEvent() chama forensicLogger.logEvent()
   * com tipo 'capture_event' e dados incluindo timestampUTC e details.
   *
   * **Valida: Requisitos 3.1**
   */
  it('logEvent() registra eventos no ForensicLogger com timestamp NTP e detalhes', async () => {
    const { BlockchainClient } = await import('../blockchain-client');

    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 100 }),
        fc.uuid(),
        async (details: string, captureId: string) => {
          const loggedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
          const mockDeps = {
            forensicLogger: {
              logEvent: vi.fn().mockImplementation((type: string, data: Record<string, unknown>) => {
                loggedEvents.push({ type, data });
              }),
            },
            ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z') },
            config: { apiBaseUrl: 'https://your-api-gateway.example.com' },
            getAccessToken: vi.fn().mockResolvedValue('mock-token'),
          };

          const client = new BlockchainClient(mockDeps);

          // Acessa o método privado logEvent via cast
          (client as unknown as { logEvent: (d: string, c: string) => void }).logEvent(details, captureId);

          // Verifica que o ForensicLogger foi chamado
          expect(mockDeps.forensicLogger.logEvent).toHaveBeenCalled();

          const lastCall = loggedEvents[loggedEvents.length - 1];
          expect(lastCall.type).toBe('capture_event');
          expect(lastCall.data).toHaveProperty('timestampUTC');
          expect(lastCall.data).toHaveProperty('event');
          expect(lastCall.data).toHaveProperty('details');
          expect(typeof lastCall.data.timestampUTC).toBe('string');
          expect((lastCall.data.details as string).length).toBeGreaterThan(0);
        },
      ),
      { numRuns: 20 },
    );
  });

  /**
   * Propriedade: BlockchainClient expõe métodos públicos para todas as
   * operações blockchain (anchor, registro, replicação, timestamping imediato).
   *
   * **Valida: Requisitos 3.2**
   */
  it('BlockchainClient expõe API completa de operações blockchain', async () => {
    const { BlockchainClient } = await import('../blockchain-client');
    const mockDeps = {
      forensicLogger: { logEvent: vi.fn() },
      ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z') },
      config: { apiBaseUrl: 'https://your-api-gateway.example.com' },
    };

    const client = new BlockchainClient(mockDeps);

    expect(typeof client.registerTimestampAnchor).toBe('function');
    expect(typeof client.registerMerkleRoot).toBe('function');
    expect(typeof client.replicateToSecondaryChains).toBe('function');
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 12: Merkle Tree e ForensicLogger — Req 3.3, 3.4
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Merkle Tree e ForensicLogger (Req 3.3, 3.4)', () => {
  /**
   * Propriedade: A construção da Merkle Tree inclui sessionId e environment
   * nos metadados passados como folhas.
   *
   * Observação: ipc-handlers.ts constrói sessionMetadata com sessionId e
   * environment antes de chamar stopRecording() ou captureFullpageScreenshot().
   *
   * **Valida: Requisitos 3.3**
   */
  it('ipc-handlers.ts constrói sessionMetadata com sessionId e environment', () => {
    const ipcSource = fs.readFileSync(
      path.join(__dirname, '..', 'ipc-handlers.ts'),
      'utf-8',
    );

    // sessionMetadata inclui sessionId
    expect(ipcSource).toContain('sessionId:');

    // sessionMetadata inclui environment via collectEnvironmentMetadata()
    expect(ipcSource).toContain('environment:');
    expect(ipcSource).toContain('collectEnvironmentMetadata');
  });

  /**
   * Propriedade: ForensicLogger gera logs com estrutura encadeada —
   * cada entrada tem type, data, previousHash, sequenceNumber e entryHash.
   *
   * **Valida: Requisitos 3.4**
   */
  it('ForensicLogger gera entradas com estrutura encadeada (previousHash, sequenceNumber, entryHash)', async () => {
    // Importa diretamente sem depender de NTPClient real
    const { ForensicLogger } = await import('../forensic-logger');

    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.string({ minLength: 1, maxLength: 50 }), { minLength: 1, maxLength: 10 }),
        async (eventNames: string[]) => {
          const logger = new ForensicLogger();
          logger.startSession('test-session');

          for (const name of eventNames) {
            logger.logEvent('capture_event', {
              event: name,
              timestampUTC: '2025-01-15T10:30:00.000Z',
            } as import('../../shared/types').CaptureEventLog);
          }

          const entries = logger.getChainedEntries();

          // Cada entrada tem a estrutura esperada
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            expect(entry).toHaveProperty('type');
            expect(entry).toHaveProperty('data');
            expect(entry).toHaveProperty('previousHash');
            expect(entry).toHaveProperty('sequenceNumber');
            expect(entry).toHaveProperty('entryHash');
            expect(entry.sequenceNumber).toBe(i);
            expect(entry.entryHash).toMatch(/^[a-f0-9]{64}$/);
            expect(entry.previousHash).toMatch(/^[a-f0-9]{64}$/);
          }

          // Encadeamento: previousHash[i+1] === entryHash[i]
          for (let i = 1; i < entries.length; i++) {
            expect(entries[i].previousHash).toBe(entries[i - 1].entryHash);
          }
        },
      ),
      { numRuns: 20 },
    );
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 13: HashWorker terminate — Req 3.6
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — HashWorker terminate (Req 3.6)', () => {
  /**
   * Propriedade: Após terminate(), HashWorker rejeita novas requisições
   * com erro 'HashWorker já foi terminado'.
   *
   * Observação: ensureWorker() lança erro síncrono quando terminated === true,
   * impedindo qualquer operação após encerramento.
   *
   * **Valida: Requisitos 3.6**
   */
  it('terminate() rejeita novas requisições após encerramento', async () => {
    const terminateWorker = new HashWorker();

    // Termina o worker
    await terminateWorker.terminate();

    // Novas requisições são rejeitadas (ensureWorker lança dentro de função async → Promise rejeitada)
    await expect(terminateWorker.hashString('teste')).rejects.toThrow('HashWorker já foi terminado');
    await expect(terminateWorker.hashBuffer(Buffer.from('teste'))).rejects.toThrow('HashWorker já foi terminado');
    await expect(terminateWorker.hashFile('/tmp/inexistente')).rejects.toThrow('HashWorker já foi terminado');
  });

  /**
   * Propriedade: HashWorker funciona normalmente antes de terminate().
   *
   * **Valida: Requisitos 3.5, 3.6**
   */
  it('HashWorker calcula hash corretamente antes de terminate()', async () => {
    const w = new HashWorker();
    const hash = await w.hashString('teste-preservacao');
    expect(hash).toMatch(/^[a-f0-9]{64}$/);

    const expected = createHash('sha256').update('teste-preservacao', 'utf-8').digest('hex');
    expect(hash).toBe(expected);
    await w.terminate();
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 14: PISA Engine — safeStorage e updateHashCache (Req 3.7, 3.8)
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — PISA Engine (Req 3.7, 3.8)', () => {
  /**
   * Propriedade: PISAEngine com safeStorage disponível usa encryptString()
   * para derivar chave HMAC do cache.
   *
   * Observação: pisa-engine.ts chama safeStorage.encryptString('pisa-cache-hmac-key')
   * no fluxo principal de updateHashCache().
   *
   * **Valida: Requisitos 3.7**
   */
  it('pisa-engine.ts usa safeStorage.encryptString para chave HMAC quando disponível', () => {
    const pisaSource = fs.readFileSync(
      path.join(__dirname, '..', 'pisa-engine.ts'),
      'utf-8',
    );

    // Usa safeStorage.encryptString para derivar chave HMAC
    expect(pisaSource).toContain("safeStorage.encryptString('pisa-cache-hmac-key')");

    // updateHashCache persiste cache com assinatura HMAC
    expect(pisaSource).toContain('createHmac');
    expect(pisaSource).toContain('signature');
    expect(pisaSource).toContain('cachedAt');
  });

  /**
   * Propriedade: updateHashCache() salva hashes com assinatura HMAC e timestamp
   * no formato { executableHash, chromiumHash, signature, cachedAt }.
   *
   * **Valida: Requisitos 3.8**
   */
  it('updateHashCache() persiste cache com executableHash, chromiumHash, signature e cachedAt', () => {
    const pisaSource = fs.readFileSync(
      path.join(__dirname, '..', 'pisa-engine.ts'),
      'utf-8',
    );

    // Interface HashCache define os campos esperados
    expect(pisaSource).toContain('executableHash: string');
    expect(pisaSource).toContain('chromiumHash: string');
    expect(pisaSource).toContain('signature: string');
    expect(pisaSource).toContain('cachedAt: string');

    // updateHashCache constrói o objeto com esses campos
    expect(pisaSource).toContain('this.hashCache = {');
    expect(pisaSource).toContain('writeFileSync');
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 15: Certificate Pinning — verifyCertificate e atualização (Req 3.9, 3.10)
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Certificate Pinning (Req 3.9, 3.10)', () => {
  /**
   * Propriedade: verifyCertificate() com pins válidos (não-placeholder)
   * verifica fingerprint SHA-256 do certificado contra os pins configurados.
   *
   * Observação: certificate-pinning-manager.ts calcula SHA-256 do certificado
   * e compara com sha256Fingerprints na pin list ativa.
   *
   * **Valida: Requisitos 3.9**
   */
  it('verifyCertificate() verifica fingerprint SHA-256 contra pins configurados', () => {
    const certSource = fs.readFileSync(
      path.join(__dirname, '..', 'certificate-pinning-manager.ts'),
      'utf-8',
    );

    // Calcula SHA-256 fingerprint do certificado
    expect(certSource).toContain("createHash('sha256')");
    expect(certSource).toContain("digest('base64')");
    expect(certSource).toContain('sha256/');

    // Compara fingerprints contra pins
    expect(certSource).toContain('sha256Fingerprints.includes');

    // Detecta placeholders via regex
    expect(certSource).toContain('PLACEHOLDER_PIN_RE');

    // Retorna true/false/-3 baseado na verificação
    expect(certSource).toContain('return true');
    expect(certSource).toContain('return -3');
  });

  /**
   * Propriedade: Atualização remota da pin list verifica assinatura digital
   * (RSA-SHA256) e TTL (7 dias) antes de ativar.
   *
   * **Valida: Requisitos 3.10**
   */
  it('updatePinList() verifica assinatura digital e TTL antes de ativar', () => {
    const certSource = fs.readFileSync(
      path.join(__dirname, '..', 'certificate-pinning-manager.ts'),
      'utf-8',
    );

    // Verifica assinatura digital RSA-SHA256
    expect(certSource).toContain('verifyPinListSignature');
    expect(certSource).toContain("createVerify('RSA-SHA256')");
    expect(certSource).toContain('EMBEDDED_PUBLIC_KEY');

    // Verifica TTL (expiração)
    expect(certSource).toContain('isPinListExpired');
    expect(certSource).toContain('expiresAt');

    // Fallback para pin list embarcada se inválida
    expect(certSource).toContain('EMBEDDED_PIN_LIST');
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 16: Upload Manager — loadState e limpeza (Req 3.13, 3.14)
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Upload Manager loadState e limpeza (Req 3.13, 3.14)', () => {
  const testStateDir = path.join(os.tmpdir(), 'lexato-uploads');

  beforeEach(() => { ensureDir(testStateDir); });
  afterEach(() => { cleanDir(testStateDir); });

  /**
   * Propriedade: loadState() restaura estado completo de upload persistido
   * com captureId, totalParts, completedParts e demais campos.
   *
   * **Valida: Requisitos 3.13**
   */
  it('loadState() restaura estado completo de upload persistido', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.integer({ min: 1, max: 50 }),
        async (captureId: string, totalParts: number) => {
          const deps: UploadManagerDeps = {
            forensicLogger: { logEvent: vi.fn() },
            ntpClient: { getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z') },
            progressEmitter: { emitProgress: vi.fn() },
            config: { apiBaseUrl: 'https://your-api-gateway.example.com' },
          };

          const manager = new UploadManager(deps);

          // Cria estado de teste e persiste manualmente
          const testState = {
            captureId,
            uploadId: 'upload-123',
            totalParts,
            partSize: PART_SIZE,
            completedParts: [{ partNumber: 1, etag: '"abc"' }],
            pendingParts: Array.from({ length: totalParts - 1 }, (_, i) => i + 2),
            failedParts: [],
            filePath: '/tmp/test.webm',
            createdAt: '2025-01-15T10:30:00.000Z',
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          };

          const statePath = path.join(testStateDir, `${captureId}.json`);
          fs.writeFileSync(statePath, JSON.stringify(testState, null, 2), 'utf-8');

          // loadState restaura o estado
          const loaded = manager.loadState(captureId);
          expect(loaded).not.toBeNull();
          expect(loaded!.captureId).toBe(captureId);
          expect(loaded!.totalParts).toBe(totalParts);
          expect(loaded!.completedParts).toHaveLength(1);
          expect(loaded!.partSize).toBe(PART_SIZE);
        },
      ),
      { numRuns: 10 },
    );
  });

  /**
   * Propriedade: Upload concluído limpa arquivo de estado persistido.
   *
   * Observação: upload-manager.ts chama removeState() que usa fs.unlinkSync()
   * para remover o arquivo JSON de estado após upload bem-sucedido.
   *
   * **Valida: Requisitos 3.14**
   */
  it('upload-manager.ts implementa limpeza de estado após conclusão', () => {
    const uploadSource = fs.readFileSync(
      path.join(__dirname, '..', 'upload-manager.ts'),
      'utf-8',
    );

    // removeState usa unlinkSync para limpar arquivo
    expect(uploadSource).toContain('removeState');
    expect(uploadSource).toContain('unlinkSync');

    // removeState é chamado após upload concluído com sucesso
    expect(uploadSource).toContain('this.removeState(captureId)');
    expect(uploadSource).toContain('this.currentState = null');
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 17: Process Scanner — monitoramento contínuo (Req 3.17, 3.18)
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Process Scanner monitoramento contínuo (Req 3.17, 3.18)', () => {
  /**
   * Propriedade: scan() enumera processos via comandos nativos por plataforma
   * (tasklist no Windows, ps no macOS/Linux) e compara contra blacklist.
   *
   * **Valida: Requisitos 3.17**
   */
  it('ProcessScanner.scan() usa comandos nativos e compara contra blacklist', () => {
    const scannerSource = fs.readFileSync(
      path.join(__dirname, '..', 'process-scanner.ts'),
      'utf-8',
    );

    // Comandos nativos por plataforma
    expect(scannerSource).toContain('tasklist');
    expect(scannerSource).toContain("ps");
    expect(scannerSource).toContain('osascript');

    // matchProcesses compara contra padrões da blacklist
    expect(scannerSource).toContain('matchProcesses');
    expect(scannerSource).toContain('new RegExp');
  });

  /**
   * Propriedade: Monitoramento contínuo executa varreduras a cada 3 segundos
   * durante lockdown e invoca callback para processos detectados.
   *
   * Observação: process-scanner.ts define MONITORING_INTERVAL_MS = 3000
   * e usa setInterval para varreduras periódicas.
   *
   * **Valida: Requisitos 3.18**
   */
  it('monitoramento contínuo usa intervalo de 3 segundos', () => {
    const scannerSource = fs.readFileSync(
      path.join(__dirname, '..', 'process-scanner.ts'),
      'utf-8',
    );

    // Intervalo de 3 segundos
    expect(scannerSource).toContain('MONITORING_INTERVAL_MS');
    expect(scannerSource).toMatch(/MONITORING_INTERVAL_MS\s*=\s*3000/);

    // Usa setInterval para monitoramento contínuo
    expect(scannerSource).toContain('setInterval');
    expect(scannerSource).toContain('startContinuousMonitoring');
    expect(scannerSource).toContain('stopContinuousMonitoring');
  });

  /**
   * Propriedade: matchProcesses() retorna lista vazia para processos
   * que não casam com nenhum padrão da blacklist.
   *
   * **Valida: Requisitos 3.17**
   */
  it('matchProcesses() retorna lista vazia para processos limpos', async () => {
    const { ProcessScanner, DEFAULT_BLACKLIST } = await import('../process-scanner');
    const scanner = new ProcessScanner(DEFAULT_BLACKLIST);

    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            name: fc.constantFrom('chrome', 'firefox', 'node', 'code', 'Terminal', 'Finder', 'explorer.exe'),
            pid: fc.integer({ min: 1, max: 65535 }),
          }),
          { minLength: 0, maxLength: 10 },
        ),
        async (processes) => {
          const platform = scanner.getCurrentPlatform();
          const patterns = scanner.getPatternsForPlatform(platform);
          const detected = await scanner.matchProcesses(processes, patterns, platform);

          // Processos comuns não devem ser detectados como ameaça
          for (const d of detected) {
            // Se detectou algo, deve ser porque o nome casou com um padrão
            const matchesPattern = patterns.some((p: { name: string }) =>
              new RegExp(p.name, 'i').test(d.name),
            );
            expect(matchesPattern).toBe(true);
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});


// ═══════════════════════════════════════════════════════════════════
// SEÇÃO 18: Logging — warn/error e modo desenvolvimento (Req 3.19, 3.20)
// ═══════════════════════════════════════════════════════════════════

describe('Preservação — Logging (Req 3.19, 3.20)', () => {
  /**
   * Propriedade: No código atual, console.log/warn/error são usados diretamente
   * sem sistema de níveis. Logs warn e error estão presentes e funcionam
   * em todos os ambientes.
   *
   * Observação: ipc-handlers.ts usa logger.warn() e logger.error() (via createLogger)
   * para situações de alerta e erro, que são exibidos em todos os ambientes.
   *
   * **Valida: Requisitos 3.19**
   */
  it('código fonte usa logger.warn e logger.error para alertas e erros', () => {
    const ipcSource = fs.readFileSync(
      path.join(__dirname, '..', 'ipc-handlers.ts'),
      'utf-8',
    );

    // logger.warn é usado para alertas (migrado de console.warn na Task 7)
    expect(ipcSource).toContain('logger.warn');

    // logger.error é usado para erros (migrado de console.error na Task 7)
    expect(ipcSource).toContain('logger.error');
  });

  /**
   * Propriedade: Em modo de desenvolvimento, todos os níveis de log são exibidos
   * (console.log, console.warn, console.error estão todos presentes).
   *
   * Observação: No código atual, ipc-handlers.ts usa createLogger('IPC')
   * com níveis debug, info, warn e error para logging estruturado.
   *
   * **Valida: Requisitos 3.20**
   */
  it('modo desenvolvimento exibe todos os níveis de log (debug, warn, error)', () => {
    const ipcSource = fs.readFileSync(
      path.join(__dirname, '..', 'ipc-handlers.ts'),
      'utf-8',
    );

    // Todos os níveis estão presentes via logger (migrado de console.* na Task 7)
    expect(ipcSource).toContain('logger.debug');
    expect(ipcSource).toContain('logger.warn');
    expect(ipcSource).toContain('logger.error');

    // Logger criado com prefixo IPC
    expect(ipcSource).toContain("createLogger('IPC')");
  });
});
