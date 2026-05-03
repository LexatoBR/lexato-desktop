/**
 * CaptureToolbar — Barra de ferramentas da página de captura.
 *
 * Contém: controles de captura (gravação/screenshot)
 * e botão de cancelar. Adapta-se ao tipo de captura (screenshot vs vídeo).
 * Sem abas — a sessão é única durante a captura.
 */
import React from 'react';
import Tooltip from '../Tooltip';

interface Props {
  /** Tipo de captura selecionado */
  captureType: 'screenshot' | 'video' | null;
  /** Se está gravando vídeo */
  isRecording: boolean;
  /** Duração da gravação em segundos */
  recordingDuration: number;
  /** Callbacks */
  onEndCapture: () => void;
  onCancelCapture: () => void;
  onScreenshot: () => void;
}

/** Formata segundos em HH:MM:SS */
function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600).toString().padStart(2, '0');
  const m = Math.floor((seconds % 3600) / 60).toString().padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export default function CaptureToolbar({
  captureType,
  isRecording,
  recordingDuration,
  onEndCapture,
  onCancelCapture,
  onScreenshot,
}: Props): React.JSX.Element {
  const isScreenshotMode = captureType === 'screenshot';
  const isVideoMode = captureType === 'video';

  return (
    <header
      className="flex items-center gap-2 px-3 bg-[#0d0c10]/95 border-b border-white/[0.06] backdrop-blur-xl shrink-0"
      style={{ height: 40 }}
    >
      <div className="flex-1" />

      {/* Controles de captura — centro */}
      <div className="flex items-center gap-2">
        {isVideoMode && isRecording && (
          <>
            {/* Indicador de gravação */}
            <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-red-500/10 border border-red-500/20">
              <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" aria-hidden="true" />
              <span className="text-[11px] font-semibold text-red-400">GRAVANDO</span>
              <span className="text-[11px] font-mono text-white/50 ml-1">{formatDuration(recordingDuration)}</span>
            </div>

            {/* Parar captura */}
            <Tooltip text="Parar gravação e ir para prévia" position="bottom">
              <button
                type="button"
                onClick={onEndCapture}
                aria-label="Parar Captura"
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-red-500/80 text-white text-xs font-medium hover:bg-red-500 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-colors"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <rect x="4" y="4" width="12" height="12" rx="1" />
                </svg>
                Parar Captura
              </button>
            </Tooltip>

            {/* Capturar frame */}
            <Tooltip text="Capturar frame da tela atual" position="bottom">
              <button
                type="button"
                onClick={onScreenshot}
                aria-label="Capturar Frame"
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-medium hover:bg-emerald-500/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-colors"
              >
                <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0z" />
                </svg>
                Capturar Frame
              </button>
            </Tooltip>
          </>
        )}

        {isScreenshotMode && (
          <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-emerald-500/[0.06] border border-emerald-500/15">
            <svg className="animate-spin h-3.5 w-3.5 text-emerald-400" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            <span className="text-[11px] text-emerald-400/70 font-medium">Capturando página...</span>
          </div>
        )}
      </div>

      <div className="flex-1" />

      <div className="w-px h-5 bg-white/[0.06]" aria-hidden="true" />

      {/* Cancelar captura — sempre disponível */}
      <Tooltip text="Cancelar captura e voltar à configuração" position="bottom">
        <button
          type="button"
          onClick={onCancelCapture}
          aria-label="Cancelar Captura"
          className="px-3 py-1.5 rounded-lg border border-red-500/20 text-red-400/70 text-xs font-medium hover:bg-red-500/10 hover:text-red-400 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-colors"
        >
          Cancelar Captura
        </button>
      </Tooltip>
    </header>
  );
}
