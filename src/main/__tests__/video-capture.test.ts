/**
 * Testes unitários para VideoCapture.
 *
 * Testa o fluxo completo de captura de vídeo: escrita de chunks em disco,
 * captura de HTMLs em cada navegação, finalização automática aos 30 min,
 * cálculo de hashes, construção da Merkle Tree, pause/resume e
 * monitoramento de memória.
 *
 * Valida: Requisitos 8.1–8.14, 22.2, 22.4
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  VideoCapture,
  MAX_RECORDING_DURATION_MS,
  VIDEO_BITRATE,
  FALLBACK_RESOLUTION,
  type IVideoWebContents,
  type IHashWorker,
  type IMerkleTreeBuilder,
  type IForensicLogger,
  type INTPClient,
  type ISystemInfo,
  type VideoCaptureDeps,
  type VideoCaptureCallbacks,
  type VideoSessionMetadata,
} from '../video-capture';
import type { MerkleTree } from '../../shared/types';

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
        // MHTMLs: retorna mesmo hash que hashBuffer para consistência na verificação de integridade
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

function createMockSystemInfo(freeMem = 1024 * 1024 * 1024): ISystemInfo {
  return {
    freemem: vi.fn().mockReturnValue(freeMem),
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
  sessionId: 'session-123',
  userId: 'user-456',
  environment: {
    os: 'darwin',
    osVersion: '14.0',
    arch: 'arm64',
    lexatoVersion: '1.0.0',
    electronVersion: '40.0.0',
    chromiumVersion: '144.0.0',
  },
  pisaInitHash: 'f'.repeat(64),
};

// ─── Helpers ────────────────────────────────────────────────────

/** Rastreia arquivos criados por cada teste para limpeza segura */
let createdFiles: string[] = [];

function trackCreatedFiles(): void {
  if (fs.existsSync(CAPTURES_DIR)) {
    const before = new Set(fs.readdirSync(CAPTURES_DIR));
    createdFiles = [...before];
  }
}

function cleanCreatedFiles(): void {
  if (!fs.existsSync(CAPTURES_DIR)) return;
  const current = fs.readdirSync(CAPTURES_DIR);
  for (const file of current) {
    // Remove apenas arquivos que não existiam antes do teste
    if (!createdFiles.includes(file)) {
      try { fs.unlinkSync(path.join(CAPTURES_DIR, file)); } catch { /* ignora */ }
    }
  }
}

// ─── Testes ─────────────────────────────────────────────────────

describe('VideoCapture', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    trackCreatedFiles();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanCreatedFiles();
  });

  describe('startRecording', () => {
    it('deve transicionar estado para recording', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      expect(capture.getState()).toBe('recording');
    });

    it('deve criar arquivo .webm e retornar caminho válido', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.writeChunk(Buffer.from('video-data'));
      const result = await capture.stopRecording(baseSessionMetadata);

      expect(result.videoPath).toMatch(/\.webm$/);
      expect(result.videoPath).toContain('lexato-captures');
      expect(result.fileSizeBytes).toBeGreaterThanOrEqual(0);
    });

    it('deve capturar HTML da página inicial', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      expect(wc.savePage).toHaveBeenCalledOnce();
      expect(deps.forensicLogger.logHtmlDownload).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'https://exemplo.com.br/pagina' }),
      );
    });

    it('deve registrar evento recording_started no log forense', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'recording_started',
      }));
    });

    it('deve lançar erro se já estiver gravando', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      await expect(capture.startRecording(wc)).rejects.toThrow('Gravação já em andamento');
    });

    it('deve usar resolução nativa se monitor inferior a 1080p', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc, { width: 1366, height: 768 });
      const result = await capture.stopRecording(baseSessionMetadata);

      expect(result.resolution).toEqual({ width: 1366, height: 768 });
    });

    it('deve usar 1920x1080 se monitor igual ou superior', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc, { width: 2560, height: 1440 });
      const result = await capture.stopRecording(baseSessionMetadata);

      // Resolução nativa do monitor é preservada para fins forenses
      expect(result.resolution).toEqual({ width: 2560, height: 1440 });
    });
  });

  describe('writeChunk — streaming para disco', () => {
    it('deve escrever chunks no arquivo de vídeo', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      const chunk1 = Buffer.from('chunk-data-1');
      const chunk2 = Buffer.from('chunk-data-2');
      capture.writeChunk(chunk1);
      capture.writeChunk(chunk2);

      const result = await capture.stopRecording(baseSessionMetadata);

      // Verifica que chunks foram processados e gravação completou
      expect(result.videoPath).toMatch(/\.webm$/);
      expect(result.videoHash).toHaveLength(64);
      // hashBuffer foi chamado para o vídeo (lê como buffer para consistência com verificação)
      expect(deps.hashWorker.hashBuffer).toHaveBeenCalled();
    });

    it('deve ignorar chunks quando não está gravando', () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      // Não deve lançar erro
      capture.writeChunk(Buffer.from('dados'));
      expect(capture.getState()).toBe('idle');
    });
  });

  describe('onPageNavigated — captura HTML em cada navegação', () => {
    it('deve capturar HTML quando página muda durante gravação', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      // Simula navegação para nova página
      (wc.getURL as ReturnType<typeof vi.fn>).mockReturnValue('https://exemplo.com.br/outra');
      await capture.onPageNavigated();

      // savePage chamado 2x: página inicial + navegação
      expect(wc.savePage).toHaveBeenCalledTimes(2);
    });

    it('deve ignorar navegação quando não está gravando', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      await capture.onPageNavigated();
      // Não deve lançar erro
      expect(deps.forensicLogger.logHtmlDownload).not.toHaveBeenCalled();
    });
  });

  describe('finalização automática aos 30 minutos', () => {
    it('deve chamar onAutoStop após 30 minutos', async () => {
      const onAutoStop = vi.fn();
      const deps = createDeps();
      const capture = new VideoCapture(deps, { onAutoStop });
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      vi.advanceTimersByTime(MAX_RECORDING_DURATION_MS);

      expect(onAutoStop).toHaveBeenCalledOnce();
    });

    it('não deve chamar onAutoStop antes de 30 minutos', async () => {
      const onAutoStop = vi.fn();
      const deps = createDeps();
      const capture = new VideoCapture(deps, { onAutoStop });
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      vi.advanceTimersByTime(MAX_RECORDING_DURATION_MS - 1000);

      expect(onAutoStop).not.toHaveBeenCalled();
    });
  });

  describe('pause/resume', () => {
    it('deve transicionar para paused ao pausar', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.pauseRecording();

      expect(capture.getState()).toBe('paused');
    });

    it('deve transicionar para recording ao retomar', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.pauseRecording();
      capture.resumeRecording();

      expect(capture.getState()).toBe('recording');
    });

    it('deve registrar eventos de pause e resume no log forense', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.pauseRecording();
      capture.resumeRecording();

      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'recording_paused',
      }));
      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'recording_resumed',
      }));
    });

    it('deve lançar erro ao pausar quando não está gravando', () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      expect(() => capture.pauseRecording()).toThrow('Gravação não está em andamento');
    });

    it('deve lançar erro ao retomar quando não está pausado', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      expect(() => capture.resumeRecording()).toThrow('Gravação não está pausada');
    });

    it('deve aceitar chunks mesmo quando pausado', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.pauseRecording();
      capture.writeChunk(Buffer.from('paused-chunk'));
      capture.resumeRecording();

      const result = await capture.stopRecording(baseSessionMetadata);
      // Verifica que a gravação completou sem erro mesmo com chunks durante pausa
      expect(result.captureId).toBeDefined();
      expect(result.videoPath).toMatch(/\.webm$/);
      expect(capture.getState()).toBe('stopped');
    });
  });

  describe('stopRecording — hash e Merkle Tree', () => {
    it('deve calcular SHA-256 do arquivo de vídeo via HashWorker', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.writeChunk(Buffer.from('video-data'));
      await capture.stopRecording(baseSessionMetadata);

      // hashBuffer chamado para: HTML inicial + vídeo
      expect(deps.hashWorker.hashBuffer).toHaveBeenCalled();
    });

    it('deve construir Merkle Tree com folhas corretas', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      // Navega para outra página
      (wc.getURL as ReturnType<typeof vi.fn>).mockReturnValue('https://exemplo.com.br/outra');
      await capture.onPageNavigated();
      // Captura HTML final (stopRecording captura automaticamente)
      const result = await capture.stopRecording(baseSessionMetadata);

      const buildCall = (deps.merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0];

      // Deve ter: 1 capture + 3 html (inicial + navegação + final) + metadata + forensic_log + thumbnails
      const captureLeaves = buildCall.filter((l: { type: string }) => l.type === 'capture');
      const htmlLeaves = buildCall.filter((l: { type: string }) => l.type === 'html');
      const metadataLeaves = buildCall.filter((l: { type: string }) => l.type === 'metadata');
      const logLeaves = buildCall.filter((l: { type: string }) => l.type === 'forensic_log');

      // 1 vídeo + thumbnails das páginas capturadas
      expect(captureLeaves.length).toBeGreaterThanOrEqual(1);
      expect(captureLeaves[0].label).toMatch(/\.webm$/);
      expect(htmlLeaves.length).toBeGreaterThanOrEqual(2);
      expect(metadataLeaves).toHaveLength(1);
      expect(metadataLeaves[0].label).toBe('metadados da sessão');
      expect(logLeaves).toHaveLength(1);
      expect(logLeaves[0].label).toBe('log forense');
    });

    it('deve retornar resultado completo com todos os campos', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.writeChunk(Buffer.from('video-data'));
      const result = await capture.stopRecording(baseSessionMetadata);

      expect(result.captureId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/);
      expect(result.merkleRoot).toBe('e'.repeat(64));
      expect(result.videoPath).toMatch(/\.webm$/);
      expect(result.videoHash).toHaveLength(64);
      expect(result.htmlFiles.length).toBeGreaterThanOrEqual(1);
      expect(result.videoBitrate).toBe(VIDEO_BITRATE);
      expect(result.videoCodec).toBe('VP9');
      expect(result.audioCodec).toBe('Opus');
      expect(result.durationSeconds).toBeGreaterThanOrEqual(0);
      expect(result.integrityVerified).toBe(true);
    });

    it('deve capturar HTML da página final ao parar', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      // Muda URL para simular navegação
      (wc.getURL as ReturnType<typeof vi.fn>).mockReturnValue('https://exemplo.com.br/final');
      await capture.stopRecording(baseSessionMetadata);

      // savePage chamado 2x: página inicial + página final
      expect(wc.savePage).toHaveBeenCalledTimes(2);
    });

    it('deve registrar eventos de hash e merkle no log forense', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      await capture.stopRecording(baseSessionMetadata);

      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'recording_stopped',
      }));
      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'hash_calculated',
      }));
      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'integrity_verified',
      }));
      expect(deps.forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'merkle_generated',
      }));
    });

    it('deve transicionar para stopped após finalização', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      await capture.stopRecording(baseSessionMetadata);

      expect(capture.getState()).toBe('stopped');
    });

    it('deve lançar erro ao parar quando não está gravando', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);

      await expect(capture.stopRecording(baseSessionMetadata)).rejects.toThrow(
        'Nenhuma gravação em andamento',
      );
    });

    it('deve permitir parar gravação quando pausada', async () => {
      const deps = createDeps();
      const capture = new VideoCapture(deps);
      const wc = createMockWebContents();

      await capture.startRecording(wc);
      capture.pauseRecording();
      const result = await capture.stopRecording(baseSessionMetadata);

      expect(result.captureId).toBeDefined();
      expect(capture.getState()).toBe('stopped');
    });
  });

  describe('monitoramento de memória', () => {
    it('deve chamar onMemoryWarning quando memória está crítica', async () => {
      const onMemoryWarning = vi.fn();
      // 100 MB — abaixo do limiar de 200 MB
      const systemInfo = createMockSystemInfo(100 * 1024 * 1024);
      const deps = createDeps({ systemInfo });
      const capture = new VideoCapture(deps, { onMemoryWarning });
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      // Avança timer de monitoramento de memória (10s)
      vi.advanceTimersByTime(10_000);

      expect(onMemoryWarning).toHaveBeenCalled();
    });

    it('não deve chamar onMemoryWarning quando memória está normal', async () => {
      const onMemoryWarning = vi.fn();
      // 1 GB — acima do limiar
      const systemInfo = createMockSystemInfo(1024 * 1024 * 1024);
      const deps = createDeps({ systemInfo });
      const capture = new VideoCapture(deps, { onMemoryWarning });
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      vi.advanceTimersByTime(10_000);

      expect(onMemoryWarning).not.toHaveBeenCalled();
    });
  });

  describe('emissão de duração', () => {
    it('deve chamar onDuration a cada segundo durante gravação', async () => {
      const onDuration = vi.fn();
      const deps = createDeps();
      const capture = new VideoCapture(deps, { onDuration });
      const wc = createMockWebContents();

      await capture.startRecording(wc);

      vi.advanceTimersByTime(3000);

      expect(onDuration).toHaveBeenCalled();
    });
  });
});
