/**
 * Preload script dedicado da CaptureControlWindow.
 *
 * Expõe via contextBridge apenas os canais IPC necessários para
 * o controle de captura, mantendo a superfície mínima de API
 * para isolamento de segurança.
 *
 * Canais expostos:
 * - onStateUpdate: receber atualizações de estado do main process
 * - sendAction: enviar ações do usuário (finish/cancel/capture-frame)
 * - ready: sinalizar que a janela está pronta
 * - sendRecordingChunk: enviar chunks do MediaRecorder ao main process
 *
 * @module control-window-preload
 * @see Requisito 3A.11 — Preload dedicado com superfície mínima
 */

import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CONTROL_WINDOW, IPC_RENDERER_TO_MAIN } from '../shared/ipc-channels';

console.log('[CONTROL_PRELOAD] Preload da CaptureControlWindow carregando...');
console.log('[CONTROL_PRELOAD] IPC_CONTROL_WINDOW:', JSON.stringify(IPC_CONTROL_WINDOW));
console.log('[CONTROL_PRELOAD] RECORDING_SEND_CHUNK:', IPC_RENDERER_TO_MAIN.RECORDING_SEND_CHUNK);

// ─── Tipos exportados para uso no HTML da janela de controle ────

/**
 * Estado da captura recebido do main process.
 * Usado pelo HTML da janela de controle para atualizar a interface.
 */
export interface ControlWindowState {
  /** Segundos de gravação decorridos */
  duration: number;
  /** Status da janela do WhatsApp monitorada */
  windowStatus: 'visible' | 'minimized' | 'closed';
  /** Contagem de conexões de rede ativas */
  networkConnections: number;
  /** Indica se a gravação está ativa */
  isRecording: boolean;
  /** Indica se a gravação está pausada */
  isPaused: boolean;
}

/**
 * Ações que o usuário pode executar na janela de controle.
 */
export type ControlAction = 'finish' | 'cancel' | 'capture-frame';

// ─── API exposta via contextBridge ──────────────────────────────

/**
 * API da janela de controle exposta ao renderer via window.controlAPI.
 * Superfície mínima: apenas os canais necessários para o controle de captura.
 *
 * @see Requisito 3A.11
 */
const controlAPI = {
  /**
   * Registra listener para atualizações de estado do main process.
   * Retorna função de cleanup para remover o listener.
   *
   * @param callback - Função invocada com o novo estado
   * @returns Função para remover o listener
   */
  onStateUpdate: (callback: (state: ControlWindowState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ControlWindowState) => {
      callback(state);
    };
    ipcRenderer.on(IPC_CONTROL_WINDOW.CONTROL_WINDOW_UPDATE_STATE, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CONTROL_WINDOW.CONTROL_WINDOW_UPDATE_STATE, handler);
    };
  },

  /**
   * Envia ação do usuário ao main process.
   *
   * @param action - Ação executada: 'finish', 'cancel' ou 'capture-frame'
   */
  sendAction: (action: ControlAction): void => {
    ipcRenderer.send(IPC_CONTROL_WINDOW.CONTROL_WINDOW_ACTION, action);
  },

  /**
   * Sinaliza ao main process que a janela de controle está pronta
   * para receber atualizações de estado.
   */
  ready: (): void => {
    ipcRenderer.send(IPC_CONTROL_WINDOW.CONTROL_WINDOW_READY);
  },

  /**
   * Envia chunk de gravação do MediaRecorder ao main process.
   * Reutiliza o canal RECORDING_SEND_CHUNK existente.
   *
   * @param chunk - Buffer com dados do chunk de vídeo (ArrayBuffer)
   * @returns Promise que resolve quando o chunk é processado
   */
  sendRecordingChunk: (chunk: ArrayBuffer): Promise<void> => {
    return ipcRenderer.invoke(IPC_RENDERER_TO_MAIN.RECORDING_SEND_CHUNK, chunk);
  },

  /**
   * Registra listener para confirmação de frame marcado.
   * O main process envia o timestamp formatado após registrar o frame.
   *
   * @param callback - Função invocada com o timestamp formatado (ex: "01:23")
   * @returns Função para remover o listener
   */
  onFrameMarked: (callback: (timestamp: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, timestamp: string) => {
      callback(timestamp);
    };
    ipcRenderer.on(IPC_CONTROL_WINDOW.CONTROL_WINDOW_FRAME_MARKED, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CONTROL_WINDOW.CONTROL_WINDOW_FRAME_MARKED, handler);
    };
  },
};

// Expõe a API ao renderer — acessível via window.controlAPI
contextBridge.exposeInMainWorld('controlAPI', controlAPI);
console.log('[CONTROL_PRELOAD] API exposta com sucesso via contextBridge');

/** Tipo exportado para uso no HTML da janela de controle */
export type ControlAPI = typeof controlAPI;
