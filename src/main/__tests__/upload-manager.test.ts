/**
 * Testes unitários para UploadManager.
 *
 * Testa o fluxo completo de upload:
 * - Screenshot (single-file): presign → PUT → complete
 * - Vídeo (multipart): video/start → N × (video/chunk + PUT) → video/complete
 *
 * Inclui: retry individual, pause/resume, persistência e retomada de estado.
 *
 * Valida: Requisitos 11.1, 11.5, 11.7
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ─── Mock do Electron (safeStorage indisponível em ambiente de teste) ────
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn().mockReturnValue(false),
    encryptString: vi.fn().mockImplementation(() => {
      throw new Error('safeStorage indisponível');
    }),
    decryptString: vi.fn().mockImplementation(() => {
      throw new Error('safeStorage indisponível');
    }),
  },
}));

import {
  UploadManager,
  PART_SIZE,
  MAX_PART_RETRIES,
  RETRY_BACKOFF_BASE_MS,
  type IUploadForensicLogger,
  type IUploadNTPClient,
  type IUploadProgressEmitter,
  type UploadManagerDeps,
} from '../upload-manager';
import type { UploadProgress } from '@lexato/types';

// ─── Diretório temporário ───────────────────────────────────────

const TEMP_DIR = path.join(os.tmpdir(), 'lexato-upload-test');
const UPLOAD_STATE_DIR = path.join(os.tmpdir(), 'lexato-uploads');

// ─── Constantes de teste ────────────────────────────────────────

const API_BASE = 'https://your-api-gateway.example.com';

// ─── Helpers ────────────────────────────────────────────────────

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function cleanDir(dir: string): void {
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) {
      try {
        fs.unlinkSync(path.join(dir, file));
      } catch {
        // ignora
      }
    }
  }
}

function createTestFile(filePath: string, sizeBytes: number): void {
  ensureDir(path.dirname(filePath));
  const buffer = Buffer.alloc(sizeBytes);
  fs.writeFileSync(filePath, buffer);
}

function createMockForensicLogger(): IUploadForensicLogger {
  return {
    logEvent: vi.fn(),
  };
}

function createMockNTPClient(): IUploadNTPClient {
  return {
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
  };
}

function createDeps(overrides?: Partial<UploadManagerDeps>): UploadManagerDeps {
  return {
    forensicLogger: createMockForensicLogger(),
    ntpClient: createMockNTPClient(),
    progressEmitter: {
      emitProgress: vi.fn(),
    },
    config: {
      apiBaseUrl: API_BASE,
      authToken: 'test-jwt-token',
    },
    ...overrides,
  };
}

// ─── Mocks globais ──────────────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

/**
 * Cria uma resposta HTTP mockada com headers compatíveis.
 * Usa Map para simular Headers (suporta .get()).
 */
function mockResponse(status: number, body: Record<string, unknown>) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['ETag', '"etag-mock"']]),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// ─── Helpers de mock para fluxo de screenshot ───────────────────

/**
 * Retorna resposta de presign no formato esperado pelo uploadScreenshot:
 * { success: true, data: { evidenceId, uploadUrl, key, bucket, expiresAt } }
 */
function screenshotPresignResponse(captureId: string) {
  return mockResponse(200, {
    success: true,
    data: {
      evidenceId: captureId,
      uploadUrl: 'https://s3.example.com/upload',
      key: `evidence/${captureId}/screenshot.png`,
      bucket: 'lexato-evidence',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
  });
}

/** Retorna resposta de sucesso genérica (PUT ao S3, complete, etc.) */
function successResponse() {
  return mockResponse(200, { success: true });
}

// ─── Helpers de mock para fluxo de vídeo ────────────────────────

/**
 * Retorna resposta de video/start no formato double-wrapped esperado:
 * { success: true, data: { success: true, data: { uploadId, captureId, s3Key } } }
 */
function videoStartResponse(uploadId: string, captureId: string) {
  return mockResponse(200, {
    success: true,
    data: {
      success: true,
      data: {
        uploadId,
        captureId,
        s3Key: `videos/${captureId}.webm`,
      },
    },
  });
}

/**
 * Retorna resposta de video/chunk no formato double-wrapped esperado:
 * { success: true, data: { success: true, data: { presignedUrl, checksumSha256 } } }
 */
function videoChunkResponse(partNumber: number) {
  return mockResponse(200, {
    success: true,
    data: {
      success: true,
      data: {
        presignedUrl: `https://s3.example.com/part${partNumber}`,
        checksumSha256: 'mock-checksum',
      },
    },
  });
}

/**
 * Retorna resposta de video/complete no formato double-wrapped esperado.
 */
function videoCompleteResponse(captureId: string) {
  return mockResponse(200, {
    success: true,
    data: {
      success: true,
      data: {
        url: `https://your-cdn-domain.example.com/videos/${captureId}.webm`,
        key: `videos/${captureId}.webm`,
        evidenceId: captureId,
        status: 'uploaded',
        confirmationDeadline: new Date(Date.now() + 86400_000).toISOString(),
      },
    },
  });
}

/**
 * Configura mockFetch para rotear chamadas do fluxo de vídeo
 * com base na URL da requisição.
 *
 * @param uploadId - ID do upload multipart
 * @param captureId - ID da captura
 * @param options - Opções para simular falhas em partes específicas
 */
function setupVideoFlowMock(
  uploadId: string,
  captureId: string,
  options?: {
    /** Número de falhas no PUT antes de sucesso (por parte) */
    putFailuresPerPart?: number;
    /** Se true, todas as tentativas de PUT falham */
    allPutsFail?: boolean;
    /** Se true, video/complete falha */
    completeFails?: boolean;
  },
) {
  const putAttempts = new Map<number, number>();

  mockFetch.mockImplementation(async (url: string, opts?: RequestInit) => {
    // POST /video/start
    if (url.includes('/video/start')) {
      return videoStartResponse(uploadId, captureId);
    }

    // POST /video/chunk
    if (url.includes('/video/chunk')) {
      const body = JSON.parse(opts?.body as string);
      return videoChunkResponse(body.partNumber);
    }

    // PUT ao S3 (presigned URL)
    if (url.includes('s3.example.com')) {
      // Extrai número da parte da URL
      const partMatch = url.match(/part(\d+)/);
      const partNumber = partMatch ? parseInt(partMatch[1], 10) : 1;

      if (options?.allPutsFail) {
        return mockResponse(500, {});
      }

      const attempts = (putAttempts.get(partNumber) ?? 0) + 1;
      putAttempts.set(partNumber, attempts);

      if (options?.putFailuresPerPart && attempts <= options.putFailuresPerPart) {
        return mockResponse(500, {});
      }

      return mockResponse(200, {});
    }

    // POST /video/complete
    if (url.includes('/video/complete')) {
      if (options?.completeFails) {
        return mockResponse(500, {});
      }
      return videoCompleteResponse(captureId);
    }

    return mockResponse(404, { error: 'Rota não encontrada no mock' });
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('UploadManager', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    ensureDir(TEMP_DIR);
    ensureDir(UPLOAD_STATE_DIR);
  });

  afterEach(() => {
    cleanDir(TEMP_DIR);
    cleanDir(UPLOAD_STATE_DIR);
  });

  describe('upload de screenshot (single-file)', () => {
    it('deve completar upload de screenshot com presign + PUT + complete', async () => {
      const filePath = path.join(TEMP_DIR, 'test-screenshot.png');
      createTestFile(filePath, 1 * 1024 * 1024); // 1 MB

      mockFetch
        .mockResolvedValueOnce(screenshotPresignResponse('cap-ss-001'))
        .mockResolvedValueOnce(successResponse()) // PUT ao S3
        .mockResolvedValueOnce(successResponse()); // POST complete

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const result = await manager.upload(filePath, 'cap-ss-001', {
        captureType: 'screenshot',
      });

      expect(result.success).toBe(true);

      // Verifica que presign foi chamado com URL correta
      const presignCall = mockFetch.mock.calls.find(
        (call) => (call[0] as string).includes('/upload/presign'),
      );
      expect(presignCall).toBeDefined();
      expect(presignCall![0]).toBe(`${API_BASE}/v1/upload/presign`);
      expect(presignCall![1].method).toBe('POST');
      expect(presignCall![1].body).toContain('"evidenceId":"cap-ss-001"');
    });

    it('deve emitir progresso com percentage correto ao final', async () => {
      const filePath = path.join(TEMP_DIR, 'test-progress-ss.png');
      createTestFile(filePath, 2 * 1024 * 1024); // 2 MB

      mockFetch
        .mockResolvedValueOnce(screenshotPresignResponse('cap-ss-prog'))
        .mockResolvedValueOnce(successResponse()) // PUT ao S3
        .mockResolvedValueOnce(successResponse()); // POST complete

      const progressEmitter = {
        emitProgress: vi.fn(),
      };
      const deps = createDeps({ progressEmitter });
      const manager = new UploadManager(deps);

      await manager.upload(filePath, 'cap-ss-prog', {
        captureType: 'screenshot',
      });

      // Verifica que emitProgress foi chamado com percentage = 100
      const lastCall = (progressEmitter.emitProgress as ReturnType<typeof vi.fn>).mock
        .calls.pop();
      expect(lastCall?.[0].percentage).toBe(100);
      expect(lastCall?.[0].completedParts).toBe(1);
    });

    it('deve retornar erro se presign falhar', async () => {
      const filePath = path.join(TEMP_DIR, 'test-presign-fail.png');
      createTestFile(filePath, 1 * 1024 * 1024);

      mockFetch.mockResolvedValueOnce(mockResponse(500, {}));

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const result = await manager.upload(filePath, 'cap-presign-fail', {
        captureType: 'screenshot',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('presign');
    });

    it('deve retornar erro se complete falhar', async () => {
      const filePath = path.join(TEMP_DIR, 'test-complete-fail.png');
      createTestFile(filePath, 1 * 1024 * 1024);

      mockFetch
        .mockResolvedValueOnce(screenshotPresignResponse('cap-complete-fail'))
        .mockResolvedValueOnce(successResponse()) // PUT sucesso
        .mockResolvedValueOnce(mockResponse(500, {})); // POST complete falha

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const result = await manager.upload(filePath, 'cap-complete-fail', {
        captureType: 'screenshot',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('complete');
    });
  });


  describe('divisão de arquivo em partes (fluxo de vídeo)', () => {
    it('deve dividir arquivo de 16 MB em 2 partes', async () => {
      const filePath = path.join(TEMP_DIR, 'test-16mb.webm');
      createTestFile(filePath, 16 * 1024 * 1024);

      setupVideoFlowMock('upload-123', 'cap-001');

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const result = await manager.upload(filePath, 'cap-001', {
        captureType: 'video',
      });

      expect(result.success).toBe(true);

      // Verifica que video/start foi chamado
      const startCalls = mockFetch.mock.calls.filter(
        (call) => (call[0] as string).includes('/video/start'),
      );
      expect(startCalls).toHaveLength(1);

      // Verifica que 2 chunks foram solicitados
      const chunkCalls = mockFetch.mock.calls.filter(
        (call) => (call[0] as string).includes('/video/chunk'),
      );
      expect(chunkCalls).toHaveLength(2);

      // Verifica que 2 PUTs ao S3 foram feitos
      const putCalls = mockFetch.mock.calls.filter(
        (call) => (call[0] as string).includes('s3.example.com'),
      );
      expect(putCalls).toHaveLength(2);
    });

    it('deve dividir arquivo de 25 MB em 4 partes (3x8MB + 1MB)', async () => {
      const filePath = path.join(TEMP_DIR, 'test-25mb.webm');
      createTestFile(filePath, 25 * 1024 * 1024);

      setupVideoFlowMock('upload-456', 'cap-002');

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const result = await manager.upload(filePath, 'cap-002', {
        captureType: 'video',
      });

      expect(result.success).toBe(true);

      // Verifica que 4 chunks foram solicitados
      const chunkCalls = mockFetch.mock.calls.filter(
        (call) => (call[0] as string).includes('/video/chunk'),
      );
      expect(chunkCalls).toHaveLength(4);
    });

    it('deve emitir progresso após cada lote de partes', async () => {
      const filePath = path.join(TEMP_DIR, 'test-progress-video.webm');
      createTestFile(filePath, 16 * 1024 * 1024);

      setupVideoFlowMock('upload-progress', 'cap-progress');

      const progressEmitter = {
        emitProgress: vi.fn(),
      };
      const deps = createDeps({ progressEmitter });
      const manager = new UploadManager(deps);

      await manager.upload(filePath, 'cap-progress', {
        captureType: 'video',
      });

      // Verifica que emitProgress foi chamado múltiplas vezes
      expect(
        (progressEmitter.emitProgress as ReturnType<typeof vi.fn>).mock.calls.length,
      ).toBeGreaterThan(0);

      // Última chamada deve ter percentage = 100
      const lastCall = (progressEmitter.emitProgress as ReturnType<typeof vi.fn>).mock
        .calls.pop();
      expect(lastCall?.[0].percentage).toBe(100);
    });
  });

  describe('retry individual de parte falhada (fluxo de vídeo)', () => {
    it('deve fazer retry após falha no PUT na primeira tentativa', async () => {
      const filePath = path.join(TEMP_DIR, 'test-retry.webm');
      createTestFile(filePath, 8 * 1024 * 1024);

      // Configura mock: 1 falha no PUT antes de sucesso
      setupVideoFlowMock('upload-retry', 'cap-retry', {
        putFailuresPerPart: 1,
      });

      const deps = createDeps();
      const manager = new UploadManager(deps);

      // shouldAdvanceTime permite que Promises assíncronas resolvam
      // enquanto fake timers avançam o backoff do sleep()
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const uploadPromise = manager.upload(filePath, 'cap-retry', {
        captureType: 'video',
      });

      // Avança timers em loop para cobrir backoff exponencial
      for (let i = 0; i < 20; i++) {
        await vi.advanceTimersByTimeAsync(RETRY_BACKOFF_BASE_MS);
      }

      const result = await uploadPromise;

      expect(result.success).toBe(true);

      // PUT foi chamado 2x: falha + retry com sucesso
      const putCalls = mockFetch.mock.calls.filter(
        (call) => (call[0] as string).includes('s3.example.com'),
      );
      expect(putCalls.length).toBe(2);

      vi.useRealTimers();
    }, 30_000);

    it('deve registrar parte como falha após 3 tentativas', async () => {
      const filePath = path.join(TEMP_DIR, 'test-fail.webm');
      createTestFile(filePath, 8 * 1024 * 1024);

      // Configura mock: todos os PUTs falham
      setupVideoFlowMock('upload-fail', 'cap-fail', {
        allPutsFail: true,
      });

      const deps = createDeps();
      const manager = new UploadManager(deps);

      vi.useFakeTimers({ shouldAdvanceTime: true });
      const uploadPromise = manager.upload(filePath, 'cap-fail', {
        captureType: 'video',
      });

      // Avança timers para cobrir todos os backoffs exponenciais (1s + 2s + 4s)
      for (let i = 0; i < 30; i++) {
        await vi.advanceTimersByTimeAsync(RETRY_BACKOFF_BASE_MS);
      }

      const result = await uploadPromise;

      expect(result.success).toBe(false);
      expect(result.error).toContain('falharam');

      const state = manager.getState();
      expect(state?.failedParts).toHaveLength(1);
      expect(state?.failedParts[0].partNumber).toBe(1);
      expect(state?.failedParts[0].attempts).toBe(MAX_PART_RETRIES);

      vi.useRealTimers();
    }, 30_000);
  });


  describe('pause/resume do upload (fluxo de vídeo)', () => {
    it('deve pausar upload e retomar depois', async () => {
      const filePath = path.join(TEMP_DIR, 'test-pause.webm');
      createTestFile(filePath, 16 * 1024 * 1024);

      // Usa Promise para coordenar pause com o momento certo do upload
      let firstChunkStarted: (() => void) | null = null;
      const firstChunkPromise = new Promise<void>((resolve) => {
        firstChunkStarted = resolve;
      });

      mockFetch.mockImplementation(async (url: string, opts?: RequestInit) => {
        if ((url as string).includes('/video/start')) {
          return videoStartResponse('upload-pause', 'cap-pause');
        }
        if ((url as string).includes('/video/chunk')) {
          const body = JSON.parse(opts?.body as string);
          // Sinaliza que o primeiro chunk começou
          if (firstChunkStarted) {
            firstChunkStarted();
            firstChunkStarted = null;
          }
          return videoChunkResponse(body.partNumber);
        }
        if ((url as string).includes('s3.example.com')) {
          return mockResponse(200, {});
        }
        if ((url as string).includes('/video/complete')) {
          return videoCompleteResponse('cap-pause');
        }
        return mockResponse(404, {});
      });

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const uploadPromise = manager.upload(filePath, 'cap-pause', {
        captureType: 'video',
      });

      // Aguarda o primeiro chunk iniciar antes de pausar
      await firstChunkPromise;
      manager.pause();

      // Aguarda um pouco e retoma
      await new Promise((resolve) => setTimeout(resolve, 50));
      manager.resume();

      const result = await uploadPromise;

      expect(result.success).toBe(true);
      expect(manager.getState()).toBeNull();
    }, 15_000);

    it('deve manter estado durante pausa', async () => {
      const filePath = path.join(TEMP_DIR, 'test-pause-state.webm');
      createTestFile(filePath, 8 * 1024 * 1024);

      let chunkStarted: (() => void) | null = null;
      const chunkPromise = new Promise<void>((resolve) => {
        chunkStarted = resolve;
      });

      mockFetch.mockImplementation(async (url: string, opts?: RequestInit) => {
        if ((url as string).includes('/video/start')) {
          return videoStartResponse('upload-pause-state', 'cap-pause-state');
        }
        if ((url as string).includes('/video/chunk')) {
          if (chunkStarted) {
            chunkStarted();
            chunkStarted = null;
          }
          const body = JSON.parse(opts?.body as string);
          return videoChunkResponse(body.partNumber);
        }
        if ((url as string).includes('s3.example.com')) {
          return mockResponse(200, {});
        }
        if ((url as string).includes('/video/complete')) {
          return videoCompleteResponse('cap-pause-state');
        }
        return mockResponse(404, {});
      });

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const uploadPromise = manager.upload(filePath, 'cap-pause-state', {
        captureType: 'video',
      });

      // Aguarda o chunk iniciar antes de pausar
      await chunkPromise;
      manager.pause();

      const pausedState = manager.getState();
      expect(pausedState).toBeDefined();
      expect(pausedState?.captureId).toBe('cap-pause-state');

      manager.resume();
      await uploadPromise;

      expect(manager.getState()).toBeNull();
    }, 15_000);

    it('deve resolver pause/resume em rápida sucessão sem race condition', async () => {
      const filePath = path.join(TEMP_DIR, 'test-rapid-pause.webm');
      createTestFile(filePath, 16 * 1024 * 1024);

      setupVideoFlowMock('upload-rapid', 'cap-rapid');

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const uploadPromise = manager.upload(filePath, 'cap-rapid', {
        captureType: 'video',
      });

      // Ciclos rápidos de pause/resume — sem polling, não deve travar
      for (let i = 0; i < 10; i++) {
        manager.pause();
        manager.resume();
      }

      const result = await uploadPromise;

      expect(result.success).toBe(true);
      expect(manager.getState()).toBeNull();
    }, 15_000);

    it('deve desbloquear waitForResume imediatamente ao chamar resume()', async () => {
      const filePath = path.join(TEMP_DIR, 'test-immediate-resume.webm');
      createTestFile(filePath, 8 * 1024 * 1024);

      let chunkStarted: (() => void) | null = null;
      const chunkPromise = new Promise<void>((resolve) => {
        chunkStarted = resolve;
      });

      mockFetch.mockImplementation(async (url: string, opts?: RequestInit) => {
        if ((url as string).includes('/video/start')) {
          return videoStartResponse('upload-immediate', 'cap-immediate');
        }
        if ((url as string).includes('/video/chunk')) {
          if (chunkStarted) {
            chunkStarted();
            chunkStarted = null;
          }
          const body = JSON.parse(opts?.body as string);
          return videoChunkResponse(body.partNumber);
        }
        if ((url as string).includes('s3.example.com')) {
          return mockResponse(200, {});
        }
        if ((url as string).includes('/video/complete')) {
          return videoCompleteResponse('cap-immediate');
        }
        return mockResponse(404, {});
      });

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const uploadPromise = manager.upload(filePath, 'cap-immediate', {
        captureType: 'video',
      });

      // Aguarda o chunk iniciar
      await chunkPromise;

      // Pausa e mede tempo até resume desbloquear
      manager.pause();
      const startTime = Date.now();

      // Resume após 10ms — deve desbloquear instantaneamente (sem polling de 500ms)
      setTimeout(() => manager.resume(), 10);

      const result = await uploadPromise;
      const elapsed = Date.now() - startTime;

      expect(result.success).toBe(true);
      // Com polling antigo (500ms), levaria >= 500ms. Com Promise, < 500ms.
      expect(elapsed).toBeLessThan(500);
    }, 15_000);
  });

  describe('persistência e retomada de estado', () => {
    it('deve persistir estado em arquivo JSON', async () => {
      const filePath = path.join(TEMP_DIR, 'test-persist.webm');
      createTestFile(filePath, 16 * 1024 * 1024);

      // Configura mock: todos os PUTs falham para forçar persistência
      setupVideoFlowMock('upload-persist', 'cap-persist', {
        allPutsFail: true,
      });

      const deps = createDeps();
      const manager = new UploadManager(deps);

      vi.useFakeTimers({ shouldAdvanceTime: true });
      const uploadPromise = manager.upload(filePath, 'cap-persist', {
        captureType: 'video',
      });

      // Avança timers para cobrir todos os backoffs
      for (let i = 0; i < 30; i++) {
        await vi.advanceTimersByTimeAsync(RETRY_BACKOFF_BASE_MS);
      }

      await uploadPromise;
      vi.useRealTimers();

      // Verifica que arquivo de estado foi criado
      const stateFile = path.join(UPLOAD_STATE_DIR, 'cap-persist.json');
      expect(fs.existsSync(stateFile)).toBe(true);

      const savedState = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
      expect(savedState.captureId).toBe('cap-persist');
      expect(savedState.uploadId).toBe('upload-persist');
      expect(savedState.totalParts).toBe(2);
    }, 30_000);

    it('deve retomar upload a partir de estado persistido', async () => {
      const filePath = path.join(TEMP_DIR, 'test-resume.webm');
      createTestFile(filePath, 16 * 1024 * 1024);

      // Primeira tentativa: todos os PUTs falham
      setupVideoFlowMock('upload-resume', 'cap-resume', {
        allPutsFail: true,
      });

      const deps1 = createDeps();
      const manager1 = new UploadManager(deps1);

      vi.useFakeTimers({ shouldAdvanceTime: true });
      const firstUpload = manager1.upload(filePath, 'cap-resume', {
        captureType: 'video',
      });

      for (let i = 0; i < 30; i++) {
        await vi.advanceTimersByTimeAsync(RETRY_BACKOFF_BASE_MS);
      }

      await firstUpload;
      vi.useRealTimers();

      // Segunda tentativa: retoma e completa com sucesso
      mockFetch.mockClear();
      setupVideoFlowMock('upload-resume', 'cap-resume');

      const deps2 = createDeps();
      const manager2 = new UploadManager(deps2);

      const result = await manager2.upload(filePath, 'cap-resume', {
        captureType: 'video',
      });

      expect(result.success).toBe(true);

      // Verifica que arquivo de estado foi removido após sucesso
      const stateFile = path.join(UPLOAD_STATE_DIR, 'cap-resume.json');
      expect(fs.existsSync(stateFile)).toBe(false);
    }, 30_000);

    it('deve limpar arquivos expirados (> 24 horas)', async () => {
      const stateFile = path.join(UPLOAD_STATE_DIR, 'expired-cap.json');
      const expiredState = {
        captureId: 'expired-cap',
        uploadId: 'upload-expired',
        totalParts: 1,
        partSize: PART_SIZE,
        completedParts: [],
        pendingParts: [1],
        failedParts: [],
        filePath: '/tmp/fake-file.bin',
        createdAt: '2025-01-01T00:00:00.000Z',
        expiresAt: new Date(Date.now() - 1000).toISOString(), // Expirado
      };

      ensureDir(UPLOAD_STATE_DIR);
      fs.writeFileSync(stateFile, JSON.stringify(expiredState));

      const deps = createDeps();
      const manager = new UploadManager(deps);

      manager.cleanExpiredFiles();

      expect(fs.existsSync(stateFile)).toBe(false);
    });

    it('não deve limpar arquivos não expirados', async () => {
      const stateFile = path.join(UPLOAD_STATE_DIR, 'valid-cap.json');
      const validState = {
        captureId: 'valid-cap',
        uploadId: 'upload-valid',
        totalParts: 1,
        partSize: PART_SIZE,
        completedParts: [],
        pendingParts: [1],
        failedParts: [],
        filePath: '/tmp/fake-file.bin',
        createdAt: '2025-01-15T10:30:00.000Z',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), // Válido
      };

      ensureDir(UPLOAD_STATE_DIR);
      fs.writeFileSync(stateFile, JSON.stringify(validState));

      const deps = createDeps();
      const manager = new UploadManager(deps);

      manager.cleanExpiredFiles();

      expect(fs.existsSync(stateFile)).toBe(true);
    });
  });

  describe('tratamento de erros (fluxo de vídeo)', () => {
    it('deve retornar erro se video/start falhar', async () => {
      const filePath = path.join(TEMP_DIR, 'test-start-fail.webm');
      createTestFile(filePath, 16 * 1024 * 1024);

      mockFetch.mockResolvedValueOnce(mockResponse(500, {}));

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const result = await manager.upload(filePath, 'cap-start-fail', {
        captureType: 'video',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('video/start');
    });

    it('deve retornar erro se video/complete falhar', async () => {
      const filePath = path.join(TEMP_DIR, 'test-vcomplete-fail.webm');
      createTestFile(filePath, 8 * 1024 * 1024);

      setupVideoFlowMock('upload-vcomplete-fail', 'cap-vcomplete-fail', {
        completeFails: true,
      });

      const deps = createDeps();
      const manager = new UploadManager(deps);

      const result = await manager.upload(filePath, 'cap-vcomplete-fail', {
        captureType: 'video',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('video/complete');
    });
  });
});
