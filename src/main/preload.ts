/**
 * Preload script — expõe API tipada ao renderer via contextBridge.
 * Nenhum módulo Node.js é exposto diretamente; toda comunicação
 * ocorre através de canais IPC definidos em ipc-channels.ts.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { IPC_RENDERER_TO_MAIN, IPC_MAIN_TO_RENDERER } from '../shared/ipc-channels';
import type { AuthResult, CaptureConfig, UploadProgress, UserProfile, CreditsInfo } from '@lexato/types';
import type {
  CapturePackage,
  CaptureResult,
  CaptureType,
  FrameSelectionPayload,
  IpcResult,
  PermissionId,
  PermissionsCheckResult,
  PISAResult,
  UpdateInfo,
  UrlPreviewResult,
} from '../shared/types';
import { createLogger } from './logger';

// Logger estruturado substitui console.log direto — níveis controlados por LEXATO_LOG_LEVEL
const logger = createLogger('PRELOAD');

logger.debug('Script iniciando...');
logger.debug('contextBridge disponível:', !!contextBridge);
logger.debug('ipcRenderer disponível:', !!ipcRenderer);

/** API exposta ao renderer via window.lexatoAPI */
const lexatoAPI = {
  // ─── Autenticação ───────────────────────────────────────────
  auth: {
    login: (): Promise<AuthResult> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.AUTH_LOGIN),
    loginWithEmail: (email: string, password: string): Promise<AuthResult> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.AUTH_LOGIN_EMAIL, email, password),
    logout: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.AUTH_LOGOUT),
    getProfile: (userId: string): Promise<UserProfile | null> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.AUTH_GET_PROFILE, userId),
  },

  // ─── Créditos ───────────────────────────────────────────────
  credits: {
    check: (userId: string): Promise<CreditsInfo> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CREDITS_CHECK, userId),
    consume: (captureId: string): Promise<IpcResult<boolean>> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CREDITS_CONSUME, captureId),
  },

  // ─── Evidência (certificação pós-upload) ────────────────────
  evidence: {
    /** Certifica evidência após upload (aprovar ou descartar) */
    certify: (captureId: string, action: 'approve' | 'discard'): Promise<IpcResult<{ status: string; chainOfCustodyId?: string }>> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EVIDENCE_CERTIFY, captureId, action),
  },

  // ─── Captura ────────────────────────────────────────────────
  capture: {
    startPisa: (config: CaptureConfig): Promise<PISAResult> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_START_PISA, config),
    screenshot: (): Promise<CaptureResult> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_SCREENSHOT),
    startRecording: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_START_RECORDING),
    stopRecording: (): Promise<CaptureResult> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_STOP_RECORDING),
    pauseRecording: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_PAUSE_RECORDING),
    resumeRecording: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_RESUME_RECORDING),
    /** Envia chunk de vídeo WebM do MediaRecorder para o main process */
    sendRecordingChunk: (chunk: ArrayBuffer): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.RECORDING_SEND_CHUNK, chunk),
    approve: (captureId: string, framePayload?: FrameSelectionPayload): Promise<IpcResult<CapturePackage>> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_APPROVE, captureId, framePayload),
    reject: (captureId: string, reason?: string, comment?: string): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_REJECT, captureId, reason, comment),
  },

  // ─── WebContentsView (Navegador embutido) ────────────────────
  captureView: {
    create: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_CREATE),
    destroy: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_DESTROY),
    navigate: (url: string): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_NAVIGATE, url),
    goBack: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_GO_BACK),
    goForward: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_GO_FORWARD),
    reload: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_RELOAD),
    zoomIn: (): Promise<number> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_ZOOM_IN),
    zoomOut: (): Promise<number> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_ZOOM_OUT),
    zoomReset: (): Promise<number> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_ZOOM_RESET),
    zoomGet: (): Promise<number> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_ZOOM_GET),
    find: (text: string, options?: { forward?: boolean; findNext?: boolean }): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_FIND, text, options),
    findStop: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_FIND_STOP),
    show: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.CAPTURE_VIEW_SHOW),
  },

  // ─── Preview de URL ─────────────────────────────────────────
  urlPreview: {
    generate: (url: string): Promise<UrlPreviewResult | null> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.URL_PREVIEW, url),
  },

  // ─── Controle de Janela ─────────────────────────────────────
  window: {
    maximize: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.WINDOW_MAXIMIZE),
    unmaximize: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.WINDOW_UNMAXIMIZE),
    lockResize: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.WINDOW_LOCK_RESIZE),
    unlockResize: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.WINDOW_UNLOCK_RESIZE),
    switchToWeb: (targetPath?: string): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.SWITCH_TO_WEB, targetPath),
  },

  // ─── Upload ─────────────────────────────────────────────────
  upload: {
    start: (capturePackage: CapturePackage): Promise<IpcResult> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.UPLOAD_START, capturePackage),
    pause: (): void =>
      ipcRenderer.send(IPC_RENDERER_TO_MAIN.UPLOAD_PAUSE),
    resume: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.UPLOAD_RESUME),
  },

  // ─── Permissões do Sistema ─────────────────────────────────
  permissions: {
    /** Verifica permissões do SO, filtradas por tipo de captura */
    check: (captureType?: CaptureType): Promise<IpcResult<PermissionsCheckResult>> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.PERMISSIONS_CHECK, captureType),
    /** Abre configurações do SO para a permissão especificada */
    openSettings: (permissionId: PermissionId): Promise<IpcResult<void>> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.PERMISSIONS_OPEN_SETTINGS, permissionId),
    /** Verifica se onboarding de permissões é necessário */
    checkOnboardingNeeded: (): Promise<IpcResult<{ needed: boolean; reason: 'first_run' | 'permissions_revoked' | null }>> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.PERMISSIONS_CHECK_ONBOARDING),
    /** Marca onboarding de permissões como concluído */
    setOnboardingCompleted: (): Promise<IpcResult<void>> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.PERMISSIONS_SET_ONBOARDING_COMPLETED),
  },

  // ─── IP do Usuário ──────────────────────────────────────────
  ip: {
    /** Resolve IP público via main process (com fallbacks e cache) */
    resolve: (): Promise<{ publicIp: string; localIps: string[]; resolvedAt: string; source: string }> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.RESOLVE_IP),
  },

  // ─── Aplicativo Externo (WhatsApp Desktop) ───────────────────
  externalApp: {
    /** Verifica se o WhatsApp Desktop está instalado */
    checkInstalled: (): Promise<{ installed: boolean; path: string | null }> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CHECK_INSTALLED),
    /** Verifica se o WhatsApp Desktop está em execução */
    checkRunning: (): Promise<{ running: boolean; pid: number | null }> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CHECK_RUNNING),
    /** Abre o WhatsApp Desktop via shell.openPath() */
    open: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_OPEN),
    /** Lista janelas disponíveis via desktopCapturer */
    listWindows: (): Promise<Array<{ sourceId: string; name: string; thumbnail: string; appIcon: string | null }>> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_LIST_WINDOWS),
    /** Inicia captura da janela externa */
    startCapture: (sourceId: string): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_START_CAPTURE, sourceId),
    /** Para captura da janela externa */
    stopCapture: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_STOP_CAPTURE),
    /** Pausa captura da janela externa */
    pauseCapture: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_PAUSE_CAPTURE),
    /** Retoma captura da janela externa */
    resumeCapture: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_RESUME_CAPTURE),
    /** Captura screenshot manual da janela externa (botão "Capturar Frame") */
    captureFrame: (): Promise<void> =>
      ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.EXTERNAL_APP_CAPTURE_FRAME),
    /** Listener: status da janela do aplicativo externo (visible/minimized/closed) */
    onWindowStatus: (callback: (status: 'visible' | 'minimized' | 'closed') => void) => {
      const handler = (_event: Electron.IpcRendererEvent, status: 'visible' | 'minimized' | 'closed') => callback(status);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.EXTERNAL_APP_WINDOW_STATUS, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.EXTERNAL_APP_WINDOW_STATUS, handler);
    },
    /** Listener: atualização de metadados de rede do aplicativo externo */
    onNetworkUpdate: (callback: (data: { connections: number; metaConfirmed: number }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { connections: number; metaConfirmed: number }) => callback(data);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.EXTERNAL_APP_NETWORK_UPDATE, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.EXTERNAL_APP_NETWORK_UPDATE, handler);
    },
    /** Listener: duração da gravação do aplicativo externo */
    onCaptureDuration: (callback: (seconds: number) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, seconds: number) => callback(seconds);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.EXTERNAL_APP_CAPTURE_DURATION, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.EXTERNAL_APP_CAPTURE_DURATION, handler);
    },
    /** Listener: resultado da captura externa (finish/error) */
    onCaptureResult: (callback: (result: { success: boolean; captureId?: string; merkleRoot?: string; videoPath?: string; durationSeconds?: number; error?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, result: { success: boolean; captureId?: string; merkleRoot?: string; videoPath?: string; durationSeconds?: number; error?: string }) => callback(result);
      ipcRenderer.on('external-capture:result', handler);
      return () => ipcRenderer.removeListener('external-capture:result', handler);
    },
  },

  // ─── Listeners para eventos do Main ─────────────────────────
  on: {
    lockdownStatus: (callback: (active: boolean) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, active: boolean) => callback(active);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.LOCKDOWN_STATUS, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.LOCKDOWN_STATUS, handler);
    },
    captureProgress: (callback: (progress: UploadProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: UploadProgress) => callback(progress);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_PROGRESS, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_PROGRESS, handler);
    },
    pisaStep: (callback: (step: string, status: 'ok' | 'fail') => void) => {
      const handler = (_event: Electron.IpcRendererEvent, step: string, status: 'ok' | 'fail') => callback(step, status);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.PISA_STEP, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.PISA_STEP, handler);
    },
    connectivityChange: (callback: (online: boolean) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, online: boolean) => callback(online);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CONNECTIVITY_CHANGE, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CONNECTIVITY_CHANGE, handler);
    },
    updateAvailable: (callback: (info: UpdateInfo) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, info: UpdateInfo) => callback(info);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.UPDATE_AVAILABLE, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.UPDATE_AVAILABLE, handler);
    },
    certificationComplete: (callback: (captureId: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, captureId: string) => callback(captureId);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CERTIFICATION_COMPLETE, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CERTIFICATION_COMPLETE, handler);
    },
    recordingDuration: (callback: (seconds: number) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, seconds: number) => callback(seconds);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.RECORDING_DURATION, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.RECORDING_DURATION, handler);
    },
    recordingMemoryWarning: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.RECORDING_MEMORY_WARNING, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.RECORDING_MEMORY_WARNING, handler);
    },
    recordingAutoStop: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.RECORDING_AUTO_STOP, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.RECORDING_AUTO_STOP, handler);
    },
    captureViewUrlChanged: (callback: (url: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, url: string) => callback(url);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_URL_CHANGED, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_URL_CHANGED, handler);
    },
    captureViewTitleChanged: (callback: (title: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, title: string) => callback(title);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_TITLE_CHANGED, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_TITLE_CHANGED, handler);
    },
    captureViewPageLoaded: (callback: (url: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, url: string) => callback(url);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_PAGE_LOADED, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_PAGE_LOADED, handler);
    },
    captureViewLoadFailed: (callback: (data: { url: string; errorCode: number; errorDescription: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { url: string; errorCode: number; errorDescription: string }) => callback(data);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOAD_FAILED, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOAD_FAILED, handler);
    },
    captureViewLoadingStarted: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOADING_STARTED, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOADING_STARTED, handler);
    },
    captureViewLoadingStopped: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOADING_STOPPED, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_LOADING_STOPPED, handler);
    },
    screenshotProgress: (callback: (progress: import('../shared/types').ScreenshotProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: import('../shared/types').ScreenshotProgress) => callback(progress);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.SCREENSHOT_PROGRESS, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.SCREENSHOT_PROGRESS, handler);
    },
    captureViewFindResult: (callback: (result: { activeMatchOrdinal: number; matches: number }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, result: { activeMatchOrdinal: number; matches: number }) => callback(result);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_FIND_RESULT, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_FIND_RESULT, handler);
    },
    captureViewToggleFind: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_TOGGLE_FIND, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_TOGGLE_FIND, handler);
    },
    /** Zoom do captureView alterado pelo main process (ex: normalizado antes de captura) */
    captureViewZoomChanged: (callback: (zoomFactor: number) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, zoomFactor: number) => callback(zoomFactor);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_ZOOM_CHANGED, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_ZOOM_CHANGED, handler);
    },
    /** Progresso de navegação do captureView (percentual heurístico 0-100) */
    captureViewNavigationProgress: (callback: (percent: number) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, percent: number) => callback(percent);
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_NAVIGATION_PROGRESS, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.CAPTURE_VIEW_NAVIGATION_PROGRESS, handler);
    },
    /** Sessão expirada — redirecionar para tela de login */
    authSessionExpired: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(IPC_MAIN_TO_RENDERER.AUTH_SESSION_EXPIRED, handler);
      return () => ipcRenderer.removeListener(IPC_MAIN_TO_RENDERER.AUTH_SESSION_EXPIRED, handler);
    },
  },
};

// Expõe a API tipada ao renderer — acessível via window.lexatoAPI
contextBridge.exposeInMainWorld('lexatoAPI', lexatoAPI);
logger.debug('API exposta com sucesso via contextBridge');

// Tipo exportado para uso no renderer
export type LexatoAPI = typeof lexatoAPI;
