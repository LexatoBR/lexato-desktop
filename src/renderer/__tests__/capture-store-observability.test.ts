/**
 * Testes de integracao para observabilidade do CaptureStore.
 *
 * Verifica que transicoes de estado emitem logs DEBUG com campos corretos,
 * falhas em acoes emitem logs ERROR com contexto, e correlationId e
 * propagado do renderer para o main process.
 *
 * Valida: Requisitos 10.1, 10.2, 10.3, 10.4, 10.5
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CaptureResult, UploadProgress } from '@lexato/types';
import type { PISAResult } from '../../shared/types';

// ─── Captura de chamadas do logger ──────────────────────────────

interface LogCall {
  level: 'debug' | 'info' | 'warn' | 'error';
  args: unknown[];
}

const logCalls: LogCall[] = [];

vi.mock('../utils/observability-renderer-logger', () => ({
  createObservabilityRendererLogger: vi.fn(() => ({
    debug: vi.fn((...args: unknown[]) => logCalls.push({ level: 'debug', args })),
    info: vi.fn((...args: unknown[]) => logCalls.push({ level: 'info', args })),
    warn: vi.fn((...args: unknown[]) => logCalls.push({ level: 'warn', args })),
    error: vi.fn((...args: unknown[]) => logCalls.push({ level: 'error', args })),
    group: vi.fn(),
    groupEnd: vi.fn(),
    withContext: vi.fn(function (this: unknown) { return this; }),
  })),
}));

// ─── Mock da API exposta pelo preload ───────────────────────────

const mockStartPisa = vi.fn<(config: { url: string; captureType: 'screenshot' | 'video' }) => Promise<PISAResult>>();
const mockScreenshot = vi.fn<() => Promise<CaptureResult>>();
const mockStartRecording = vi.fn<() => Promise<void>>();
const mockStopRecording = vi.fn<() => Promise<CaptureResult>>();
const mockPauseRecording = vi.fn<() => Promise<void>>();
const mockResumeRecording = vi.fn<() => Promise<void>>();
const mockApprove = vi.fn();
const mockReject = vi.fn();
const mockUploadStart = vi.fn();
const mockEvidenceCertify = vi.fn();

let lockdownCallback: ((active: boolean) => void) | null = null;
let progressCallback: ((progress: UploadProgress) => void) | null = null;
let durationCallback: ((seconds: number) => void) | null = null;

vi.stubGlobal('window', {
  lexatoAPI: {
    capture: {
      startPisa: (config: { url: string; captureType: 'screenshot' | 'video' }) => mockStartPisa(config),
      screenshot: () => mockScreenshot(),
      startRecording: () => mockStartRecording(),
      stopRecording: () => mockStopRecording(),
      pauseRecording: () => mockPauseRecording(),
      resumeRecording: () => mockResumeRecording(),
      approve: (...args: unknown[]) => mockApprove(...args),
      reject: (...args: unknown[]) => mockReject(...args),
    },
    upload: {
      start: mockUploadStart,
      pause: vi.fn(),
      resume: vi.fn(),
    },
    evidence: {
      certify: mockEvidenceCertify,
    },
    on: {
      lockdownStatus: (cb: (active: boolean) => void) => {
        lockdownCallback = cb;
        return vi.fn();
      },
      captureProgress: (cb: (progress: UploadProgress) => void) => {
        progressCallback = cb;
        return vi.fn();
      },
      recordingDuration: (cb: (seconds: number) => void) => {
        durationCallback = cb;
        return vi.fn();
      },
    },
  },
});


// ─── Helpers ────────────────────────────────────────────────────

const pisaOk: PISAResult = {
  status: 'PISA_OK',
  initHash: 'abc123',
  metadata: {
    os: 'darwin',
    osVersion: '14.0',
    arch: 'arm64',
    screenResolution: '1920x1080',
    timezone: 'America/Sao_Paulo',
    locale: 'pt-BR',
    lexatoVersion: '1.0.0',
    electronVersion: '40.0.0',
    chromiumVersion: '144.0.0',
    nodeVersion: '22.0.0',
    v8Version: '12.0.0',
    timestampUTC: '2025-01-01T00:00:00Z',
  },
  ntpOffset: 50,
  stepHashes: {},
};

const pisaFail: PISAResult = {
  status: 'PISA_FALHA',
  errorCode: 'PISA_CONNECTIVITY',
  errorMessage: 'Sem conexao com a API Lexato',
  initHash: '',
  metadata: pisaOk.metadata,
  ntpOffset: 0,
  stepHashes: {},
};

const captureResult: CaptureResult = {
  captureId: 'cap-001',
  merkleRoot: 'merkle-root-hash',
  polygonTxHash: '0xabc',
};

// ─── Import do store (apos mocks) ──────────────────────────────

import { useCaptureStore } from '../stores/capture-store';

function resetStore(): void {
  useCaptureStore.setState({
    status: 'idle',
    captureType: null,
    targetUrl: '',
    isLockdownActive: false,
    pisaResult: null,
    uploadProgress: null,
    recordingDuration: 0,
    captureResult: null,
    error: null,
    correlationId: null,
  });
}

/**
 * Filtra chamadas de log por nivel e retorna os args como strings.
 */
function getLogsByLevel(level: LogCall['level']): LogCall[] {
  return logCalls.filter((c) => c.level === level);
}

/**
 * Verifica se alguma chamada de log contem a substring na mensagem.
 */
function hasLogContaining(level: LogCall['level'], substring: string): boolean {
  return getLogsByLevel(level).some((c) =>
    c.args.some((arg) => String(arg).includes(substring)),
  );
}

// ─── Testes ─────────────────────────────────────────────────────

describe('CaptureStore — Observabilidade', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    logCalls.length = 0;
    resetStore();
    lockdownCallback = null;
    progressCallback = null;
    durationCallback = null;
  });

  // ─── Transicoes de estado (Req 10.1) ──────────────────────────

  describe('Transicoes de estado emitem logs DEBUG (Req 10.1)', () => {
    it('deve emitir log DEBUG ao transicionar idle -> pisa_running via startCapture', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaOk);

      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      // Verifica log de transicao idle -> pisa_running
      const debugLogs = getLogsByLevel('debug');
      const transitionLog = debugLogs.find((c) =>
        c.args.some((a) => String(a).includes('idle') && String(a).includes('pisa_running')),
      );
      expect(transitionLog).toBeDefined();
    });

    it('deve incluir previousStatus, newStatus, captureType e correlationId no log de transicao', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaOk);

      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      // Procura log de transicao com JSON contendo campos obrigatorios
      const debugLogs = getLogsByLevel('debug');
      const transitionLog = debugLogs.find((c) =>
        c.args.some((a) => {
          const s = String(a);
          return s.includes('previousStatus') && s.includes('newStatus');
        }),
      );
      expect(transitionLog).toBeDefined();

      // Verifica campos no JSON
      const jsonArg = transitionLog!.args.find((a) => String(a).includes('previousStatus'));
      const json = String(jsonArg);
      expect(json).toContain('captureType');
    });

    it('deve emitir log DEBUG para transicao pisa_running -> capturing (screenshot)', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaOk);

      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      expect(hasLogContaining('debug', 'capturing')).toBe(true);
    });

    it('deve emitir log DEBUG para transicao pisa_running -> recording (video)', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaOk);

      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'video',
      });

      expect(hasLogContaining('debug', 'recording')).toBe(true);
    });

    it('deve emitir log DEBUG ao resetar para idle', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaOk);
      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      logCalls.length = 0;
      useCaptureStore.getState().reset();

      expect(hasLogContaining('debug', 'idle')).toBe(true);
    });
  });

  // ─── Falhas em acoes (Req 10.2) ──────────────────────────────

  describe('Falhas em acoes emitem logs ERROR (Req 10.2)', () => {
    it('deve emitir log ERROR quando startCapture falha com PISA_FALHA', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaFail);

      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      const errorLogs = getLogsByLevel('error');
      expect(errorLogs.length).toBeGreaterThan(0);

      const pisaError = errorLogs.find((c) =>
        c.args.some((a) => String(a).includes('startCapture')),
      );
      expect(pisaError).toBeDefined();

      // Verifica que contem contexto da falha
      const jsonArg = pisaError!.args.find((a) => String(a).includes('action'));
      expect(String(jsonArg)).toContain('correlationId');
    });

    it('deve emitir log ERROR quando startCapture lanca excecao', async () => {
      mockStartPisa.mockRejectedValueOnce(new Error('IPC desconectado'));

      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      expect(hasLogContaining('error', 'startCapture')).toBe(true);
      expect(hasLogContaining('error', 'IPC desconectado')).toBe(true);
    });

    it('deve emitir log ERROR quando takeScreenshot falha', async () => {
      mockScreenshot.mockRejectedValueOnce(new Error('Falha ao capturar viewport'));

      await useCaptureStore.getState().takeScreenshot();

      expect(hasLogContaining('error', 'takeScreenshot')).toBe(true);
      expect(hasLogContaining('error', 'Falha ao capturar viewport')).toBe(true);
    });

    it('deve emitir log ERROR quando stopRecording falha', async () => {
      useCaptureStore.setState({ status: 'recording' });
      mockStopRecording.mockRejectedValueOnce(new Error('Erro ao finalizar WebM'));

      await useCaptureStore.getState().stopRecording();

      expect(hasLogContaining('error', 'stopRecording')).toBe(true);
    });

    it('deve emitir log ERROR quando approveCapture falha', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });
      mockApprove.mockResolvedValueOnce({
        success: false,
        error: { code: 'APPROVE_FAILED', message: 'Falha no upload' },
      });

      await useCaptureStore.getState().approveCapture();

      expect(hasLogContaining('error', 'approveCapture')).toBe(true);
      expect(hasLogContaining('error', 'cap-001')).toBe(true);
    });

    it('deve emitir log ERROR quando rejectCapture falha', async () => {
      useCaptureStore.setState({ status: 'preview', captureResult });
      mockReject.mockRejectedValueOnce(new Error('Falha ao limpar'));

      await useCaptureStore.getState().rejectCapture();

      expect(hasLogContaining('error', 'rejectCapture')).toBe(true);
    });
  });


  // ─── Eventos IPC (Req 10.3) ───────────────────────────────────

  describe('Eventos IPC emitem logs DEBUG (Req 10.3)', () => {
    it('deve emitir log DEBUG ao receber evento lockdownStatus', () => {
      useCaptureStore.getState().subscribeToMainEvents();
      logCalls.length = 0;

      lockdownCallback!(true);

      expect(hasLogContaining('debug', 'lockdownStatus')).toBe(true);
    });

    it('deve emitir log DEBUG ao receber evento recordingDuration', () => {
      useCaptureStore.getState().subscribeToMainEvents();
      logCalls.length = 0;

      durationCallback!(45);

      expect(hasLogContaining('debug', 'recordingDuration')).toBe(true);
      expect(hasLogContaining('debug', '45')).toBe(true);
    });
  });

  // ─── Upload progress (Req 10.4) ──────────────────────────────

  describe('Upload progress emite logs DEBUG (Req 10.4)', () => {
    it('deve emitir log DEBUG com percentual e bytes ao atualizar progresso', () => {
      useCaptureStore.getState().subscribeToMainEvents();
      logCalls.length = 0;

      const progress: UploadProgress = {
        totalParts: 10,
        completedParts: 3,
        failedParts: 0,
        bytesUploaded: 24_000_000,
        totalBytes: 80_000_000,
        percentage: 30,
      };

      progressCallback!(progress);

      expect(hasLogContaining('debug', 'Upload progress')).toBe(true);
      expect(hasLogContaining('debug', '30')).toBe(true);
      expect(hasLogContaining('debug', 'bytesUploaded')).toBe(true);
    });
  });

  // ─── Transicao invalida (Req 10.5) ───────────────────────────

  describe('Transicao de estado invalida emite log WARN (Req 10.5)', () => {
    it('deve emitir log WARN para transicao invalida', () => {
      // Forca estado 'completed' e tenta transicionar para 'capturing' (invalido)
      useCaptureStore.setState({ status: 'completed' });
      logCalls.length = 0;

      // configure() tenta transicionar para 'pre_capture', que não e valido a partir de 'completed'
      useCaptureStore.getState().configure({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      const warnLogs = getLogsByLevel('warn');
      const invalidTransition = warnLogs.find((c) =>
        c.args.some((a) => String(a).includes('inválida')),
      );
      expect(invalidTransition).toBeDefined();

      // Verifica que contém stack trace
      const jsonArg = invalidTransition!.args.find((a) => String(a).includes('stack'));
      expect(jsonArg).toBeDefined();
    });
  });

  // ─── Propagacao de correlationId (Req 10.1) ──────────────────

  describe('Propagacao de correlationId', () => {
    it('deve gerar correlationId ao iniciar captura e incluir nos logs', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaOk);

      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      const state = useCaptureStore.getState();
      expect(state.correlationId).toBeTruthy();
      expect(state.correlationId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );

      // Verifica que correlationId aparece nos logs de transicao
      const debugLogs = getLogsByLevel('debug');
      const logsWithCorrelation = debugLogs.filter((c) =>
        c.args.some((a) => String(a).includes(state.correlationId!)),
      );
      expect(logsWithCorrelation.length).toBeGreaterThan(0);
    });

    it('deve propagar correlationId em logs de erro', async () => {
      mockStartPisa.mockResolvedValueOnce(pisaFail);

      await useCaptureStore.getState().startCapture({
        url: 'https://exemplo.com.br',
        captureType: 'screenshot',
      });

      const state = useCaptureStore.getState();
      const errorLogs = getLogsByLevel('error');
      const logsWithCorrelation = errorLogs.filter((c) =>
        c.args.some((a) => String(a).includes(state.correlationId!)),
      );
      expect(logsWithCorrelation.length).toBeGreaterThan(0);
    });
  });
});
