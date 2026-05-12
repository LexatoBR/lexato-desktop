/**
 * FrameStore — Gerencia seleção de timestamps (frames) no vídeo capturado.
 *
 * Os frames são timestamps marcados no vídeo. O backend extrai os frames
 * reais do vídeo usando esses timestamps durante o pipeline de certificação.
 *
 * Compatível com o formato do your-app-domain.example.com (FrameSelectionPayload).
 *
 * Regras:
 * - Máximo de 100 frames
 * - Intervalo mínimo de 0.5s entre frames
 * - Modo automático: 1 frame a cada 15s
 * - Modo manual: usuário seleciona livremente
 * - Modo híbrido: automáticos + manuais combinados
 *
 * @see Requisitos 10.5, 10.6
 */
import { create } from 'zustand';
import type {
  SelectedFrame,
  FrameExtractionMode,
  FrameSelectionPayload,
  FrameSelectionLimits,
} from '../../shared/types';
import {
  DEFAULT_FRAME_LIMITS,
  AUTO_FRAME_INTERVAL_SECONDS,
} from '../../shared/types';

export interface FrameState {
  /** Modo de extração atual */
  mode: FrameExtractionMode;
  /** Frames selecionados (ordenados por timestamp) */
  frames: SelectedFrame[];
  /** Limites de seleção */
  limits: FrameSelectionLimits;

  /** Gera frames automáticos a cada 15s para a duração do vídeo */
  generateAutoFrames: (videoDuration: number, userId: string) => void;
  /** Adiciona um frame manual no timestamp especificado */
  addFrame: (timestamp: number, userId: string, reason?: string) => boolean;
  /** Remove um frame pelo ID */
  removeFrame: (frameId: string) => void;
  /** Limpa todos os frames e volta ao modo automático */
  clearFrames: () => void;
  /** Verifica se pode adicionar mais frames */
  canAddFrame: () => boolean;
  /** Verifica se um timestamp está muito próximo de outro frame existente */
  isTimestampTooClose: (timestamp: number) => boolean;
  /** Gera o payload para envio ao backend na aprovação */
  generatePayload: () => Promise<FrameSelectionPayload>;
  /** Reseta o store */
  reset: () => void;
}

/** Gera UUID simples sem dependência externa */
function generateId(): string {
  return `frame-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Calcula hash SHA-256 dos timestamps via Web Crypto API.
 * Usa JSON.stringify para serialização — consistente com o HashWorker
 * do main process que recalcula via hashWorker.hashString(JSON.stringify(...)).
 *
 * @param timestamps - Array de timestamps em segundos
 * @returns Hash SHA-256 em hexadecimal
 */
async function hashTimestamps(timestamps: number[]): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(timestamps));
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

const initialState = {
  mode: 'automatic' as FrameExtractionMode,
  frames: [] as SelectedFrame[],
  limits: DEFAULT_FRAME_LIMITS,
};

export const useFrameStore = create<FrameState>((set, get) => ({
  ...initialState,

  generateAutoFrames: (videoDuration: number, userId: string) => {
    const frames: SelectedFrame[] = [];
    const now = new Date().toISOString();
    const interval = AUTO_FRAME_INTERVAL_SECONDS;

    for (let t = 0; t <= videoDuration && frames.length < get().limits.maxFrames; t += interval) {
      frames.push({
        id: generateId(),
        timestamp: Math.round(t * 100) / 100,
        selectedAt: now,
        selectedBy: userId,
        isAutomatic: true,
      });
    }

    set({ mode: 'automatic', frames });
  },

  addFrame: (timestamp: number, userId: string, reason?: string): boolean => {
    const { frames, limits } = get();

    if (frames.length >= limits.maxFrames) return false;

    // Verifica intervalo mínimo
    const tooClose = frames.some(
      (f) => Math.abs(f.timestamp - timestamp) < limits.minIntervalSeconds,
    );
    if (tooClose) return false;

    const newFrame: SelectedFrame = {
      id: generateId(),
      timestamp: Math.round(timestamp * 100) / 100,
      selectedAt: new Date().toISOString(),
      selectedBy: userId,
      reason,
      isAutomatic: false,
    };

    const newFrames = [...frames, newFrame].sort((a, b) => a.timestamp - b.timestamp);

    // Determina modo: se há manuais + automáticos = hybrid, só manuais = manual
    const hasAuto = newFrames.some((f) => f.isAutomatic);
    const hasManual = newFrames.some((f) => !f.isAutomatic);
    const mode: FrameExtractionMode = hasAuto && hasManual ? 'hybrid' : hasManual ? 'manual' : 'automatic';

    set({ frames: newFrames, mode });
    return true;
  },

  removeFrame: (frameId: string) => {
    const { frames } = get();
    const newFrames = frames.filter((f) => f.id !== frameId);

    if (newFrames.length === 0) {
      set({ frames: [], mode: 'automatic' });
      return;
    }

    const hasAuto = newFrames.some((f) => f.isAutomatic);
    const hasManual = newFrames.some((f) => !f.isAutomatic);
    const mode: FrameExtractionMode = hasAuto && hasManual ? 'hybrid' : hasManual ? 'manual' : 'automatic';

    set({ frames: newFrames, mode });
  },

  clearFrames: () => {
    set({ frames: [], mode: 'automatic' });
  },

  canAddFrame: (): boolean => {
    return get().frames.length < get().limits.maxFrames;
  },

  isTimestampTooClose: (timestamp: number): boolean => {
    return get().frames.some(
      (f) => Math.abs(f.timestamp - timestamp) < get().limits.minIntervalSeconds,
    );
  },

  generatePayload: async (): Promise<FrameSelectionPayload> => {
    const { mode, frames } = get();
    const timestamps = frames.map((f) => f.timestamp);

    return {
      extractionMode: mode,
      selectedTimestamps: timestamps,
      selectionMetadata: frames.map((f) => ({
        timestamp: f.timestamp,
        selectedAt: f.selectedAt,
        selectedBy: f.selectedBy,
        isAutomatic: f.isAutomatic,
        reason: f.reason,
      })),
      timestampsHash: await hashTimestamps(timestamps),
    };
  },

  reset: () => {
    set(initialState);
  },
}));
