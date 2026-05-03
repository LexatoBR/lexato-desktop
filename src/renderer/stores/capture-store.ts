/**
 * CaptureStore — Estado de captura no renderer process via Zustand.
 *
 * Comunica com o main process via IPC (window.lexatoAPI.capture).
 * Gerencia todo o ciclo de vida da captura: PISA, lockdown, gravação,
 * hash, registro Polygon, prévia, upload e conclusão.
 *
 * Escuta eventos do main process via window.lexatoAPI.on:
 * - lockdownStatus: ativação/desativação do Modo Lockdown
 * - captureProgress: progresso do upload multipart
 * - recordingDuration: duração da gravação em andamento
 *
 * Valida: Requisitos 7.1, 8.1, 10.1, 10.2, 10.3, 10.4, 10.5
 */
import { create } from 'zustand';
import { toast } from 'sonner';
import type { CaptureConfig, CaptureStatus, UploadProgress } from '@lexato/types';
import type {
  CapturePackage,
  CaptureResult,
  FrameSelectionPayload,
  PISAResult,
} from '../../shared/types';
import { createObservabilityRendererLogger } from '../utils/observability-renderer-logger';

const logger = createObservabilityRendererLogger('CAPTURE_STORE');

/**
 * Mapa de transições de status válidas no fluxo de captura.
 * Usado para detectar e logar transições inválidas (Requisito 10.5).
 */
const VALID_TRANSITIONS: Record<CaptureStatus, CaptureStatus[]> = {
  idle: ['pre_capture', 'pisa_running'],
  pre_capture: ['pisa_running', 'idle'],
  pisa_running: ['pisa_failed', 'capturing', 'recording'],
  pisa_failed: ['idle', 'pisa_running', 'pre_capture'],
  capturing: ['processing_hash', 'recording', 'idle'],
  recording: ['processing_hash', 'recording_paused', 'capturing', 'idle'],
  recording_paused: ['recording', 'processing_hash', 'idle'],
  processing_hash: ['registering_polygon', 'capturing', 'recording', 'idle'],
  registering_polygon: ['preview', 'idle'],
  preview: ['uploading', 'upload_failed', 'rejected', 'idle'],
  uploading: ['completed', 'upload_failed', 'idle'],
  upload_failed: ['uploading', 'idle'],
  certification_pending: ['completed', 'idle'],
  completed: ['idle'],
  rejected: ['idle'],
};

/**
 * Gera um UUID v4 para correlationId.
 * Usa crypto.randomUUID quando disponível, fallback para Math.random.
 */
function generateCorrelationId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // Fallback para ambientes sem crypto.randomUUID
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }
}

/**
 * Valida e loga transição de status.
 * Emite WARN se a transição não estiver no mapa de transições válidas.
 *
 * @param from - Status atual
 * @param to - Novo status
 * @param captureType - Tipo de captura ativo
 * @param correlationId - ID de correlação da sessão
 */
function logTransition(
  from: CaptureStatus,
  to: CaptureStatus,
  captureType: 'screenshot' | 'video' | null,
  correlationId: string | null,
): void {
  const allowed = VALID_TRANSITIONS[from];
  if (allowed && !allowed.includes(to)) {
    logger.warn(
      `Transição de estado inválida: ${from} -> ${to}`,
      JSON.stringify({
        previousStatus: from,
        newStatus: to,
        captureType,
        correlationId,
        validTransitions: allowed,
        stack: new Error().stack,
      }),
    );
    return;
  }

  logger.debug(
    `Transição de status: ${from} -> ${to}`,
    JSON.stringify({
      previousStatus: from,
      newStatus: to,
      captureType,
      correlationId,
    }),
  );
}

/** Informações do aplicativo externo no CaptureStore */
export interface ExternalAppState {
  /** Se o WhatsApp Desktop está instalado */
  installed: boolean | null;
  /** Se o WhatsApp Desktop está em execução */
  running: boolean | null;
  /** Informações da janela detectada */
  windowInfo: {
    sourceId: string;
    name: string;
    thumbnail: string;
    appIcon: string | null;
  } | null;
  /** Status da janela durante captura */
  windowStatus: 'visible' | 'minimized' | 'closed' | null;
  /** Contagem de conexões de rede detectadas */
  networkConnections: number;
  /** Informações do processo */
  processInfo: {
    name: string;
    version: string;
    hashVerified: boolean | null;
    codesignValid: boolean | null;
  } | null;
}

/** Estado e ações do CaptureStore */
export interface CaptureState {
  /** Status atual do fluxo de captura */
  status: CaptureStatus;
  /** Tipo de captura selecionado */
  captureType: 'screenshot' | 'video' | null;
  /** URL alvo da captura */
  targetUrl: string;
  /** Indica se o Modo Lockdown está ativo */
  isLockdownActive: boolean;
  /** Resultado do processo PISA */
  pisaResult: PISAResult | null;
  /** Progresso do upload multipart */
  uploadProgress: UploadProgress | null;
  /** Duração da gravação em segundos */
  recordingDuration: number;
  /** Resultado da captura (captureId, merkleRoot, polygonTxHash) */
  captureResult: CaptureResult | null;
  /** Mensagem de erro da última operação */
  error: string | null;
  /** ID de correlação da sessão de captura (UUID v4) */
  correlationId: string | null;
  /** CapturePackage armazenado para retry sem remontar */
  capturePackage: CapturePackage | null;
  /** Contador de tentativas consecutivas de upload */
  retryCount: number;
  /** Modo de captura: 'web' (padrão) ou 'whatsapp_desktop' */
  captureMode: 'web' | 'whatsapp_desktop';
  /** Estado do aplicativo externo (WhatsApp Desktop) */
  externalApp: ExternalAppState;

  /** Configura URL e tipo de captura sem iniciar PISA (usado pela PreCapturePage) */
  configure: (config: CaptureConfig) => void;
  /** Inicia captura: executa PISA e transiciona para modo captura */
  startCapture: (config: CaptureConfig) => Promise<void>;
  /** Captura screenshot do viewport */
  takeScreenshot: () => Promise<void>;
  /** Inicia gravação de video */
  startRecording: () => Promise<void>;
  /** Para gravação de video */
  stopRecording: () => Promise<void>;
  /** Pausa gravação de video */
  pauseRecording: () => Promise<void>;
  /** Retoma gravação de video */
  resumeRecording: () => Promise<void>;
  /** Aprova captura: CAPTURE_APPROVE → UPLOAD_START → EVIDENCE_CERTIFY */
  approveCapture: (framePayload?: FrameSelectionPayload) => Promise<void>;
  /** Rejeita captura (descarta sem descontar) */
  rejectCapture: (reason?: string, comment?: string) => Promise<void>;
  /** Retenta upload com CapturePackage armazenado e aciona EVIDENCE_CERTIFY */
  retryUpload: () => Promise<void>;
  /** Pausa upload em andamento */
  pauseUpload: () => void;
  /** Retoma upload pausado */
  resumeUpload: () => void;
  /** Registra listeners IPC do main process */
  subscribeToMainEvents: () => () => void;
  /** Reseta o store para estado inicial */
  reset: () => void;
  /** Define o modo de captura */
  setCaptureMode: (mode: 'web' | 'whatsapp_desktop') => void;
  /** Define se o WhatsApp Desktop está instalado */
  setExternalAppInstalled: (installed: boolean) => void;
  /** Define se o WhatsApp Desktop está em execução */
  setExternalAppRunning: (running: boolean) => void;
  /** Define informações da janela do WhatsApp */
  setExternalAppWindowInfo: (windowInfo: ExternalAppState['windowInfo']) => void;
  /** Define status da janela durante captura */
  setExternalAppWindowStatus: (status: ExternalAppState['windowStatus']) => void;
  /** Define contagem de conexões de rede */
  setExternalAppNetworkConnections: (count: number) => void;
  /** Define informações do processo */
  setExternalAppProcessInfo: (info: ExternalAppState['processInfo']) => void;
}

/** Estado inicial do store */
const initialState = {
  status: 'idle' as CaptureStatus,
  captureType: null as 'screenshot' | 'video' | null,
  targetUrl: '',
  isLockdownActive: false,
  pisaResult: null as PISAResult | null,
  uploadProgress: null as UploadProgress | null,
  recordingDuration: 0,
  captureResult: null as CaptureResult | null,
  error: null as string | null,
  correlationId: null as string | null,
  capturePackage: null as CapturePackage | null,
  retryCount: 0,
  captureMode: 'web' as 'web' | 'whatsapp_desktop',
  externalApp: {
    installed: null,
    running: null,
    windowInfo: null,
    windowStatus: null,
    networkConnections: 0,
    processInfo: null,
  } as ExternalAppState,
};

/**
 * Store Zustand de captura.
 *
 * Cada ação comunica com o main process via window.lexatoAPI.capture.*
 * e atualiza o status conforme o fluxo de captura avança.
 * Inclui logging de observabilidade para transições de estado,
 * falhas em ações, eventos IPC e progresso de upload.
 */
export const useCaptureStore = create<CaptureState>((set, get) => ({
  ...initialState,

  configure: (config: CaptureConfig) => {
    const prev = get().status;
    set({
      status: 'pre_capture',
      captureType: config.captureType,
      targetUrl: config.url ?? '',
      captureMode: config.captureMode ?? 'web',
      error: null,
      captureResult: null,
      uploadProgress: null,
      recordingDuration: 0,
    });
    logTransition(prev, 'pre_capture', config.captureType, get().correlationId);
  },

  startCapture: async (config: CaptureConfig) => {
    const prev = get().status;
    const correlationId = generateCorrelationId();

    set({
      status: 'pisa_running',
      captureType: config.captureType,
      targetUrl: config.url ?? '',
      captureMode: config.captureMode ?? 'web',
      error: null,
      captureResult: null,
      uploadProgress: null,
      recordingDuration: 0,
      correlationId,
    });

    logTransition(prev, 'pisa_running', config.captureType, correlationId);
    logger.debug(
      'startCapture iniciado',
      JSON.stringify({ correlationId, captureType: config.captureType, targetUrl: config.url }),
    );

    try {
      const pisaResult = await window.lexatoAPI.capture.startPisa(config);

      if (pisaResult.status === 'PISA_FALHA') {
        const prevStatus = get().status;
        set({
          status: 'pisa_failed',
          pisaResult,
          error: pisaResult.errorMessage ?? 'Falha no processo PISA',
        });
        logTransition(prevStatus, 'pisa_failed', config.captureType, correlationId);
        logger.error(
          'startCapture falhou — PISA_FALHA',
          JSON.stringify({
            action: 'startCapture',
            correlationId,
            captureType: config.captureType,
            errorMessage: pisaResult.errorMessage,
            errorCode: pisaResult.errorCode,
            recoverable: false,
          }),
        );
        return;
      }

      // PISA OK — transiciona para captura ou gravação
      const nextStatus: CaptureStatus =
        config.captureType === 'video' ? 'recording' : 'capturing';
      const prevStatus = get().status;

      set({
        status: nextStatus,
        pisaResult,
      });
      logTransition(prevStatus, nextStatus, config.captureType, correlationId);
    } catch (err) {
      const prevStatus = get().status;
      const errorMessage = err instanceof Error ? err.message : 'Erro inesperado no processo PISA';
      set({
        status: 'pisa_failed',
        error: errorMessage,
      });
      logTransition(prevStatus, 'pisa_failed', config.captureType, correlationId);
      logger.error(
        'startCapture falhou — exceção',
        JSON.stringify({
          action: 'startCapture',
          correlationId,
          captureType: config.captureType,
          errorMessage,
          storeState: { status: 'pisa_failed', targetUrl: config.url },
          recoverable: false,
        }),
      );
    }
  },

  takeScreenshot: async () => {
    const { status: prev, captureType, correlationId } = get();
    set({ status: 'processing_hash', error: null });
    logTransition(prev, 'processing_hash', captureType, correlationId);

    try {
      const result = await window.lexatoAPI.capture.screenshot();
      const prevStatus = get().status;

      set({
        status: 'registering_polygon',
        captureResult: result,
      });
      logTransition(prevStatus, 'registering_polygon', captureType, correlationId);

      // Transiciona para prévia após registro (simplificado — o main process
      // gerencia o registro Polygon e retorna o resultado completo)
      const prevStatus2 = get().status;
      set({ status: 'preview' });
      logTransition(prevStatus2, 'preview', captureType, correlationId);
    } catch (err) {
      const prevStatus = get().status;
      const errorMessage = err instanceof Error ? err.message : 'Erro ao capturar screenshot';
      set({
        status: 'capturing',
        error: errorMessage,
      });
      logTransition(prevStatus, 'capturing', captureType, correlationId);
      logger.error(
        'takeScreenshot falhou',
        JSON.stringify({
          action: 'takeScreenshot',
          correlationId,
          captureType,
          errorMessage,
          storeState: { status: 'capturing', targetUrl: get().targetUrl },
          recoverable: false,
        }),
      );
    }
  },

  startRecording: async () => {
    const { status: prev, captureType, correlationId } = get();
    set({ status: 'recording', error: null, recordingDuration: 0 });
    logTransition(prev, 'recording', captureType, correlationId);

    try {
      await window.lexatoAPI.capture.startRecording();
    } catch (err) {
      const prevStatus = get().status;
      const errorMessage = err instanceof Error ? err.message : 'Erro ao iniciar gravação';
      set({
        status: 'capturing',
        error: errorMessage,
      });
      logTransition(prevStatus, 'capturing', captureType, correlationId);
      logger.error(
        'startRecording falhou',
        JSON.stringify({
          action: 'startRecording',
          correlationId,
          captureType,
          errorMessage,
          storeState: { status: 'capturing', targetUrl: get().targetUrl },
          recoverable: false,
        }),
      );
    }
  },

  stopRecording: async () => {
    const { status: prev, captureType, correlationId } = get();
    set({ status: 'processing_hash', error: null });
    logTransition(prev, 'processing_hash', captureType, correlationId);

    try {
      const result = await window.lexatoAPI.capture.stopRecording();
      const prevStatus = get().status;

      set({
        status: 'registering_polygon',
        captureResult: result,
      });
      logTransition(prevStatus, 'registering_polygon', captureType, correlationId);

      const prevStatus2 = get().status;
      set({ status: 'preview' });
      logTransition(prevStatus2, 'preview', captureType, correlationId);
    } catch (err) {
      const prevStatus = get().status;
      const errorMessage = err instanceof Error ? err.message : 'Erro ao parar gravação';
      set({
        status: 'recording',
        error: errorMessage,
      });
      logTransition(prevStatus, 'recording', captureType, correlationId);
      logger.error(
        'stopRecording falhou',
        JSON.stringify({
          action: 'stopRecording',
          correlationId,
          captureType,
          errorMessage,
          storeState: { status: 'recording', targetUrl: get().targetUrl },
          recoverable: false,
        }),
      );
    }
  },

  pauseRecording: async () => {
    const { status: prev, captureType, correlationId } = get();
    try {
      await window.lexatoAPI.capture.pauseRecording();
      set({ status: 'recording_paused' });
      logTransition(prev, 'recording_paused', captureType, correlationId);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Erro ao pausar gravação';
      set({ error: errorMessage });
      logger.error(
        'pauseRecording falhou',
        JSON.stringify({
          action: 'pauseRecording',
          correlationId,
          captureType,
          errorMessage,
          recoverable: true,
        }),
      );
    }
  },

  resumeRecording: async () => {
    const { status: prev, captureType, correlationId } = get();
    try {
      await window.lexatoAPI.capture.resumeRecording();
      set({ status: 'recording' });
      logTransition(prev, 'recording', captureType, correlationId);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Erro ao retomar gravação';
      set({ error: errorMessage });
      logger.error(
        'resumeRecording falhou',
        JSON.stringify({
          action: 'resumeRecording',
          correlationId,
          captureType,
          errorMessage,
          recoverable: true,
        }),
      );
    }
  },

  approveCapture: async (framePayload?: FrameSelectionPayload) => {
    const { captureResult, status: prev, captureType, correlationId } = get();
    if (!captureResult) {
      set({ error: 'Nenhuma captura para aprovar' });
      logger.warn(
        'approveCapture chamado sem captureResult',
        JSON.stringify({ correlationId, captureType, status: prev }),
      );
      return;
    }

    // Toast de progresso — atualizado via ID conforme a operação avança (Req 9.1)
    const toastId = toast.loading('Aprovando evidência...');

    // 1. CAPTURE_APPROVE → monta CapturePackage (Req 1.1)
    const approveResult = await window.lexatoAPI.capture.approve(captureResult.captureId, framePayload);
    if (!approveResult.success) {
      const prevStatus = get().status;
      const errorMessage = approveResult.error?.message ?? 'Erro ao montar pacote de captura';
      set({ status: 'upload_failed', error: errorMessage });
      toast.error(errorMessage, { id: toastId });
      logTransition(prevStatus, 'upload_failed', captureType, correlationId);
      logger.error(
        'approveCapture falhou — CAPTURE_APPROVE',
        JSON.stringify({
          action: 'approveCapture',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorMessage,
          errorCode: approveResult.error?.code,
          recoverable: true,
        }),
      );
      return;
    }

    // 2. Armazena pacote para retry e transiciona para uploading (Req 3.3)
    set({ capturePackage: approveResult.data ?? null, status: 'uploading', retryCount: 0, error: null });
    logTransition(prev, 'uploading', captureType, correlationId);

    // 3. UPLOAD_START (Req 1.2)
    const uploadResult = await window.lexatoAPI.upload.start(approveResult.data!);
    if (!uploadResult.success) {
      const prevStatus = get().status;
      const errorMessage = uploadResult.error?.message ?? 'Erro ao iniciar upload';
      set({ status: 'upload_failed', error: errorMessage });
      toast.error(errorMessage, { id: toastId });
      logTransition(prevStatus, 'upload_failed', captureType, correlationId);
      logger.error(
        'approveCapture falhou — UPLOAD_START',
        JSON.stringify({
          action: 'approveCapture',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorMessage,
          errorCode: uploadResult.error?.code,
          recoverable: true,
        }),
      );
      return;
    }

    // 4. EVIDENCE_CERTIFY — aciona certificação no backend (Req 9.1, 11.1)
    const certifyResult = await window.lexatoAPI.evidence.certify(captureResult.captureId, 'approve');

    if (certifyResult.success) {
      // 200 — certificação aceita, transiciona para completed (Req 9.3)
      const prevStatus = get().status;
      set({ status: 'completed' });
      toast.success('Evidência aprovada com sucesso', { id: toastId });
      logTransition(prevStatus, 'completed', captureType, correlationId);
      return;
    }

    const errorCode = certifyResult.error?.code;
    const errorMessage = certifyResult.error?.message ?? 'Erro ao certificar evidência';

    if (errorCode === 'ALREADY_PROCESSED') {
      // 409 — evidência já processada, tratamento idempotente (Req 9.5)
      const prevStatus = get().status;
      set({ status: 'completed' });
      toast.success('Evidência já certificada anteriormente', { id: toastId });
      logTransition(prevStatus, 'completed', captureType, correlationId);
      logger.info(
        'Evidência já processada (409) — tratamento idempotente',
        JSON.stringify({
          action: 'approveCapture',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorCode,
        }),
      );
      return;
    }

    if (errorCode === 'SERVICE_UNAVAILABLE') {
      // 503 — serviço indisponível, mantém estado para retry (Req 9.6)
      toast.warning('Serviço de certificação temporariamente indisponível. Tente novamente em instantes.', { id: toastId });
      logger.warn(
        'Serviço de certificação indisponível (503) — retry disponível',
        JSON.stringify({
          action: 'approveCapture',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorCode,
          errorMessage,
          recoverable: true,
        }),
      );
      return;
    }

    if (errorCode === 'INSUFFICIENT_CREDITS') {
      // 402 — créditos insuficientes (Req 9.4)
      const prevStatus = get().status;
      set({ status: 'upload_failed', error: 'Créditos insuficientes para certificar a evidência' });
      toast.error('Créditos insuficientes para certificar a evidência', { id: toastId });
      logTransition(prevStatus, 'upload_failed', captureType, correlationId);
      logger.error(
        'Créditos insuficientes para certificação (402)',
        JSON.stringify({
          action: 'approveCapture',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorCode,
          errorMessage,
          recoverable: false,
        }),
      );
      return;
    }

    // Outros erros — transiciona para upload_failed
    const prevStatus = get().status;
    set({ status: 'upload_failed', error: errorMessage });
    toast.error(errorMessage, { id: toastId });
    logTransition(prevStatus, 'upload_failed', captureType, correlationId);
    logger.error(
      'approveCapture falhou — EVIDENCE_CERTIFY',
      JSON.stringify({
        action: 'approveCapture',
        correlationId,
        captureType,
        captureId: captureResult.captureId,
        errorMessage,
        errorCode,
        recoverable: true,
      }),
    );
  },

  retryUpload: async () => {
    const { capturePackage, captureResult, retryCount, captureType, correlationId } = get();
    if (!capturePackage || !captureResult) {
      set({ error: 'Nenhum pacote disponível para retry' });
      logger.warn(
        'retryUpload chamado sem capturePackage ou captureResult',
        JSON.stringify({ correlationId, captureType, hasCapturePackage: !!capturePackage, hasCaptureResult: !!captureResult }),
      );
      return;
    }

    // Toast de progresso — atualizado via ID conforme a operação avança (Req 9.1)
    const toastId = toast.loading('Reenviando evidência...');

    const prev = get().status;
    set({ status: 'uploading', error: null, retryCount: retryCount + 1 });
    logTransition(prev, 'uploading', captureType, correlationId);
    logger.debug(
      'retryUpload iniciado',
      JSON.stringify({
        action: 'retryUpload',
        correlationId,
        captureType,
        captureId: captureResult.captureId,
        retryCount: retryCount + 1,
      }),
    );

    // UPLOAD_START com pacote armazenado (Req 3.2, 3.3)
    const uploadResult = await window.lexatoAPI.upload.start(capturePackage);
    if (!uploadResult.success) {
      const prevStatus = get().status;
      const errorMessage = uploadResult.error?.message ?? 'Erro ao iniciar upload';
      set({ status: 'upload_failed', error: errorMessage });
      toast.error(errorMessage, { id: toastId });
      logTransition(prevStatus, 'upload_failed', captureType, correlationId);
      logger.error(
        'retryUpload falhou — UPLOAD_START',
        JSON.stringify({
          action: 'retryUpload',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorMessage,
          errorCode: uploadResult.error?.code,
          retryCount: retryCount + 1,
          recoverable: true,
        }),
      );
      return;
    }

    // EVIDENCE_CERTIFY — aciona certificação no backend (Req 9.1, 11.1)
    const certifyResult = await window.lexatoAPI.evidence.certify(captureResult.captureId, 'approve');

    if (certifyResult.success) {
      // 200 — certificação aceita, transiciona para completed (Req 9.3)
      const prevStatus = get().status;
      set({ status: 'completed', retryCount: 0 });
      toast.success('Evidência aprovada com sucesso', { id: toastId });
      logTransition(prevStatus, 'completed', captureType, correlationId);
      return;
    }

    const errorCode = certifyResult.error?.code;
    const errorMessage = certifyResult.error?.message ?? 'Erro ao certificar evidência';

    if (errorCode === 'ALREADY_PROCESSED') {
      // 409 — evidência já processada, tratamento idempotente (Req 9.5)
      const prevStatus = get().status;
      set({ status: 'completed', retryCount: 0 });
      toast.success('Evidência já certificada anteriormente', { id: toastId });
      logTransition(prevStatus, 'completed', captureType, correlationId);
      logger.info(
        'Evidência já processada (409) — tratamento idempotente',
        JSON.stringify({
          action: 'retryUpload',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorCode,
          retryCount: retryCount + 1,
        }),
      );
      return;
    }

    if (errorCode === 'SERVICE_UNAVAILABLE') {
      // 503 — serviço indisponível, mantém estado para retry (Req 9.6)
      toast.warning('Serviço de certificação temporariamente indisponível. Tente novamente em instantes.', { id: toastId });
      logger.warn(
        'Serviço de certificação indisponível (503) — retry disponível',
        JSON.stringify({
          action: 'retryUpload',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorCode,
          errorMessage,
          retryCount: retryCount + 1,
          recoverable: true,
        }),
      );
      return;
    }

    if (errorCode === 'INSUFFICIENT_CREDITS') {
      // 402 — créditos insuficientes (Req 9.4)
      const prevStatus = get().status;
      set({ status: 'upload_failed', error: 'Créditos insuficientes para certificar a evidência' });
      toast.error('Créditos insuficientes para certificar a evidência', { id: toastId });
      logTransition(prevStatus, 'upload_failed', captureType, correlationId);
      logger.error(
        'Créditos insuficientes para certificação (402)',
        JSON.stringify({
          action: 'retryUpload',
          correlationId,
          captureType,
          captureId: captureResult.captureId,
          errorCode,
          errorMessage,
          retryCount: retryCount + 1,
          recoverable: false,
        }),
      );
      return;
    }

    // Outros erros — transiciona para upload_failed
    const prevStatus = get().status;
    set({ status: 'upload_failed', error: errorMessage });
    toast.error(errorMessage, { id: toastId });
    logTransition(prevStatus, 'upload_failed', captureType, correlationId);
    logger.error(
      'retryUpload falhou — EVIDENCE_CERTIFY',
      JSON.stringify({
        action: 'retryUpload',
        correlationId,
        captureType,
        captureId: captureResult.captureId,
        errorMessage,
        errorCode,
        retryCount: retryCount + 1,
        recoverable: true,
      }),
    );
  },

  pauseUpload: () => {
    const { correlationId, captureType } = get();
    logger.debug(
      'pauseUpload chamado',
      JSON.stringify({ action: 'pauseUpload', correlationId, captureType }),
    );
    window.lexatoAPI.upload.pause();
  },

  resumeUpload: () => {
    const { correlationId, captureType } = get();
    logger.debug(
      'resumeUpload chamado',
      JSON.stringify({ action: 'resumeUpload', correlationId, captureType }),
    );
    window.lexatoAPI.upload.resume();
  },

  rejectCapture: async (reason?: string, comment?: string) => {
    const { captureResult, captureType, correlationId } = get();

    // Toast de progresso — atualizado via ID conforme a operação avança (Req 9.1)
    const toastId = toast.loading('Descartando captura...');

    try {
      await window.lexatoAPI.capture.reject(captureResult?.captureId ?? '', reason, comment);
      const prev = get().status;
      set({ ...initialState, status: 'rejected' });
      toast.success('Captura descartada', { id: toastId });
      logTransition(prev, 'rejected', captureType, correlationId);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Erro ao rejeitar captura';
      set({ error: errorMessage });
      toast.error(errorMessage, { id: toastId });
      logger.error(
        'rejectCapture falhou',
        JSON.stringify({
          action: 'rejectCapture',
          correlationId,
          captureType,
          captureId: captureResult?.captureId,
          errorMessage,
          recoverable: true,
        }),
      );
    }
  },

  subscribeToMainEvents: () => {
    const unsubLockdown = window.lexatoAPI.on.lockdownStatus((active: boolean) => {
      logger.debug(
        'Evento IPC recebido: lockdownStatus',
        JSON.stringify({ event: 'lockdownStatus', active, correlationId: get().correlationId }),
      );
      set({ isLockdownActive: active });
    });

    const unsubProgress = window.lexatoAPI.on.captureProgress((progress: UploadProgress) => {
      const speed = progress.totalBytes > 0
        ? ((progress.bytesUploaded / progress.totalBytes) * 100).toFixed(1)
        : '0';
      logger.debug(
        'Upload progress atualizado',
        JSON.stringify({
          event: 'captureProgress',
          percentage: progress.percentage,
          bytesUploaded: progress.bytesUploaded,
          totalBytes: progress.totalBytes,
          completedParts: progress.completedParts,
          totalParts: progress.totalParts,
          speedEstimate: `${speed}%`,
          correlationId: get().correlationId,
        }),
      );
      set({ uploadProgress: progress });
    });

    const unsubDuration = window.lexatoAPI.on.recordingDuration((seconds: number) => {
      logger.debug(
        'Evento IPC recebido: recordingDuration',
        JSON.stringify({ event: 'recordingDuration', seconds, correlationId: get().correlationId }),
      );
      set({ recordingDuration: seconds });
    });

    // Retorna função de cleanup para remover todos os listeners
    return () => {
      unsubLockdown();
      unsubProgress();
      unsubDuration();
    };
  },

  reset: () => {
    const { status: prev, captureType, correlationId } = get();
    set(initialState);
    logTransition(prev, 'idle', captureType, correlationId);
  },

  setCaptureMode: (mode: 'web' | 'whatsapp_desktop') => {
    set({ captureMode: mode });
  },

  setExternalAppInstalled: (installed: boolean) => {
    set((state) => ({
      externalApp: { ...state.externalApp, installed },
    }));
  },

  setExternalAppRunning: (running: boolean) => {
    set((state) => ({
      externalApp: { ...state.externalApp, running },
    }));
  },

  setExternalAppWindowInfo: (windowInfo: ExternalAppState['windowInfo']) => {
    set((state) => ({
      externalApp: { ...state.externalApp, windowInfo },
    }));
  },

  setExternalAppWindowStatus: (windowStatus: ExternalAppState['windowStatus']) => {
    set((state) => ({
      externalApp: { ...state.externalApp, windowStatus },
    }));
  },

  setExternalAppNetworkConnections: (networkConnections: number) => {
    set((state) => ({
      externalApp: { ...state.externalApp, networkConnections },
    }));
  },

  setExternalAppProcessInfo: (processInfo: ExternalAppState['processInfo']) => {
    set((state) => ({
      externalApp: { ...state.externalApp, processInfo },
    }));
  },
}));
