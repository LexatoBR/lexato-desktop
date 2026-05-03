/**
 * Testes unitários para adaptações do VideoCapture ao modo whatsapp_desktop.
 *
 * Testa:
 * - startRecording() sem webContents: não chama captureCurrentHtml()
 * - startRecording() com webContents: comportamento existente preservado
 * - stopRecording() com additionalLeaves: folhas extras incluídas na Merkle tree
 * - stopRecording() sem additionalLeaves: comportamento existente preservado
 *
 * @see Requisitos 3.5, 7.6
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  VideoCapture,
  type IVideoWebContents,
  type IHashWorker,
  type IMerkleTreeBuilder,
  type IForensicLogger,
  type INTPClient,
  type ISystemInfo,
  type VideoCaptureDeps,
  type VideoSessionMetadata,
} from '../video-capture';
import type { MerkleLeaf, MerkleTree } from '../../shared/types';

// ─── Diretório de capturas temporárias ──────────────────────────

const CAPTURES_DIR = path.join(os.tmpdir(), 'lexato-captures');

// ─── Mocks ──────────────────────────────────────────────────────

function createMockWebContents(): IVideoWebContents {
  return {
    savePage: vi.fn().mockImplementation(async (fullPath: string) => {
      fs.writeFileSync(fullPath, 'fake-mhtml-content');
    }),
    getURL: vi.fn().mockReturnValue('https://exemplo.com.br/pagina'),
    getTitle: vi.fn().mockReturnValue('Página de Exemplo'),
  };
}

function createMockHashWorker(): IHashWorker {
  let fileCallCount = 0;
  const fileHashCache = new Map<string, string>();
  return {
    hashFile: vi.fn().mockImplementation(async (filePath: string) => {
      if (!fileHashCache.has(filePath)) {
        if (filePath.endsWith('.mhtml')) {
          fileHashCache.set(filePath, 't'.repeat(64));
        } else {
          fileCallCount++;
          fileHashCache.set(filePath, String.fromCharCode(96 + fileCallCount).repeat(64));
        }
      }
      return fileHashCache.get(filePath)!;
    }),
    hashString: vi.fn().mockResolvedValue('m'.repeat(64)),
    hashBuffer: vi.fn().mockResolvedValue('t'.repeat(64)),
    terminate: vi.fn().mockResolvedValue(undefined),
  };
}

function createMockMerkleTreeBuilder(): IMerkleTreeBuilder {
  const mockTree: MerkleTree = {
    root: 'e'.repeat(64),
    leaves: [],
    nodes: [],
    depth: 2,
  };
  return {
    build: vi.fn().mockResolvedValue(mockTree),
  };
}

function createMockForensicLogger(): IForensicLogger {
  return {
    logHtmlDownload: vi.fn(),
    logEvent: vi.fn(),
    getLogHash: vi.fn().mockResolvedValue('d'.repeat(64)),
    startSession: vi.fn(),
    finalize: vi.fn().mockReturnValue([]),
    getEntries: vi.fn().mockReturnValue([]),
  };
}

function createMockNTPClient(): INTPClient {
  return {
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
  };
}

function createMockSystemInfo(): ISystemInfo {
  return {
    freemem: vi.fn().mockReturnValue(1024 * 1024 * 1024),
  };
}

function createDeps(overrides?: Partial<VideoCaptureDeps>): VideoCaptureDeps {
  return {
    hashWorker: createMockHashWorker(),
    merkleTreeBuilder: createMockMerkleTreeBuilder(),
    forensicLogger: createMockForensicLogger(),
    ntpClient: createMockNTPClient(),
    systemInfo: createMockSystemInfo(),
    ...overrides,
  };
}

const baseSessionMetadata: VideoSessionMetadata = {
  sessionId: 'session-ext-123',
  userId: 'user-456',
  environment: {
    os: 'darwin',
    osVersion: '14.0',
    arch: 'arm64',
    lexatoVersion: '1.0.0',
    electronVersion: '41.0.0',
    chromiumVersion: '144.0.0',
  },
  pisaInitHash: 'f'.repeat(64),
};

// ─── Helpers ────────────────────────────────────────────────────

let createdFiles: string[] = [];

function trackCreatedFiles(): void {
  if (fs.existsSync(CAPTURES_DIR)) {
    createdFiles = [...fs.readdirSync(CAPTURES_DIR)];
  }
}

function cleanCreatedFiles(): void {
  if (!fs.existsSync(CAPTURES_DIR)) return;
  const current = fs.readdirSync(CAPTURES_DIR);
  for (const file of current) {
    if (!createdFiles.includes(file)) {
      try { fs.unlinkSync(path.join(CAPTURES_DIR, file)); } catch { /* ignora */ }
    }
  }
}

// ─── Testes ─────────────────────────────────────────────────────

describe('VideoCapture — adaptações para modo externo', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    trackCreatedFiles();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanCreatedFiles();
  });

  // ─── startRecording() sem webContents ─────────────────────────

  describe('startRecording() sem webContents', () => {
    it('não deve chamar captureCurrentHtml() quando webContents é omitido', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      // Inicia sem webContents (modo whatsapp_desktop)
      await capture.startRecording();

      expect(capture.getState()).toBe('recording');
      // savePage não deve ter sido chamado (não há webContents)
      // Verificamos indiretamente: logHtmlDownload não é chamado
      expect(deps.forensicLogger.logHtmlDownload).not.toHaveBeenCalled();
    });

    it('deve retornar URL vazia quando webContents é omitido', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      await capture.startRecording();

      expect(capture.getURL()).toBe('');
      expect(capture.getTitle()).toBe('');
    });

    it('deve gravar chunks normalmente sem webContents', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      await capture.startRecording();
      capture.writeChunk(Buffer.from('video-data-external'));

      const result = await capture.stopRecording(baseSessionMetadata);

      expect(result.videoPath).toMatch(/\.webm$/);
      expect(result.videoHash).toHaveLength(64);
      expect(result.captureId).toBeDefined();
    });

    it('deve registrar evento recording_started com indicação de modo externo', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      await capture.startRecording();

      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: 'recording_started',
          details: expect.stringContaining('sem webContents'),
        }),
      );
    });
  });

  // ─── startRecording() com webContents ─────────────────────────

  describe('startRecording() com webContents', () => {
    it('deve chamar captureCurrentHtml() quando webContents é fornecido', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      expect(wc.savePage).toHaveBeenCalledOnce();
      expect(deps.forensicLogger.logHtmlDownload).toHaveBeenCalled();
    });

    it('deve retornar URL e título do webContents', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      expect(capture.getURL()).toBe('https://exemplo.com.br/pagina');
      expect(capture.getTitle()).toBe('Página de Exemplo');
    });

    it('deve capturar HTML final ao parar com webContents', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      await capture.stopRecording(baseSessionMetadata);

      // savePage chamado 2x: página inicial + página final
      expect(wc.savePage).toHaveBeenCalledTimes(2);
    });
  });

  // ─── stopRecording() com additionalLeaves ─────────────────────

  describe('stopRecording() com additionalLeaves', () => {
    it('deve incluir folhas extras na Merkle tree', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      await capture.startRecording(); // Sem webContents
      capture.writeChunk(Buffer.from('video-data'));

      const additionalLeaves: MerkleLeaf[] = [
        { type: 'network_forensics', hash: 'n'.repeat(64), label: 'network-forensics.md' },
        { type: 'process_forensics', hash: 'p'.repeat(64), label: 'process-forensics.md' },
        { type: 'periodic_screenshot', hash: 's'.repeat(64), label: 'screenshot-2025-01-15.png' },
      ];

      await capture.stopRecording(baseSessionMetadata, additionalLeaves);

      const buildCall = (deps.merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0] as MerkleLeaf[];

      // Verificar que as folhas adicionais estão presentes
      const networkLeaf = buildCall.find((l) => l.type === 'network_forensics');
      const processLeaf = buildCall.find((l) => l.type === 'process_forensics');
      const screenshotLeaf = buildCall.find((l) => l.type === 'periodic_screenshot');

      expect(networkLeaf).toBeDefined();
      expect(networkLeaf!.hash).toBe('n'.repeat(64));
      expect(networkLeaf!.label).toBe('network-forensics.md');

      expect(processLeaf).toBeDefined();
      expect(processLeaf!.hash).toBe('p'.repeat(64));
      expect(processLeaf!.label).toBe('process-forensics.md');

      expect(screenshotLeaf).toBeDefined();
      expect(screenshotLeaf!.hash).toBe('s'.repeat(64));
    });

    it('deve manter folhas padrão junto com as adicionais', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      await capture.startRecording(); // Sem webContents
      capture.writeChunk(Buffer.from('video-data'));

      const additionalLeaves: MerkleLeaf[] = [
        { type: 'network_forensics', hash: 'n'.repeat(64), label: 'network-forensics.md' },
      ];

      await capture.stopRecording(baseSessionMetadata, additionalLeaves);

      const buildCall = (deps.merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0] as MerkleLeaf[];

      // Folhas padrão devem estar presentes
      const captureLeaf = buildCall.find((l) => l.type === 'capture');
      const metadataLeaf = buildCall.find((l) => l.type === 'metadata');
      const forensicLogLeaf = buildCall.find((l) => l.type === 'forensic_log');

      expect(captureLeaf).toBeDefined();
      expect(captureLeaf!.label).toMatch(/\.webm$/);
      expect(metadataLeaf).toBeDefined();
      expect(metadataLeaf!.label).toBe('metadados da sessão');
      expect(forensicLogLeaf).toBeDefined();
      expect(forensicLogLeaf!.label).toBe('log forense');

      // Folha adicional também presente
      const networkLeaf = buildCall.find((l) => l.type === 'network_forensics');
      expect(networkLeaf).toBeDefined();
    });
  });

  // ─── stopRecording() sem additionalLeaves ─────────────────────

  describe('stopRecording() sem additionalLeaves', () => {
    it('deve construir Merkle tree apenas com folhas padrão', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.writeChunk(Buffer.from('video-data'));
      await capture.stopRecording(baseSessionMetadata);

      const buildCall = (deps.merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0] as MerkleLeaf[];

      // Não deve ter folhas de tipo network_forensics ou process_forensics
      const networkLeaves = buildCall.filter((l) => l.type === 'network_forensics');
      const processLeaves = buildCall.filter((l) => l.type === 'process_forensics');
      const screenshotLeaves = buildCall.filter((l) => l.type === 'periodic_screenshot');

      expect(networkLeaves).toHaveLength(0);
      expect(processLeaves).toHaveLength(0);
      expect(screenshotLeaves).toHaveLength(0);

      // Folhas padrão devem estar presentes
      const captureLeaves = buildCall.filter((l) => l.type === 'capture');
      expect(captureLeaves.length).toBeGreaterThanOrEqual(1);
    });

    it('deve preservar comportamento existente com webContents', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.writeChunk(Buffer.from('video-data'));
      const result = await capture.stopRecording(baseSessionMetadata);

      // Resultado completo com todos os campos
      expect(result.captureId).toBeDefined();
      expect(result.merkleRoot).toBe('e'.repeat(64));
      expect(result.videoPath).toMatch(/\.webm$/);
      expect(result.videoHash).toHaveLength(64);
      expect(result.htmlFiles.length).toBeGreaterThanOrEqual(1);
      expect(result.integrityVerified).toBe(true);
      expect(capture.getState()).toBe('stopped');
    });
  });
});
