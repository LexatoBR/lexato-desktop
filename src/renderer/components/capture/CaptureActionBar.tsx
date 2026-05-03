/**
 * CaptureActionBar — Barra unificada de navegação e controles de captura.
 *
 * Combina em uma única linha (56px):
 * - Botões de navegação (voltar, avançar, recarregar)
 * - Barra de endereço com favicon + cadeado HTTPS
 * - Indicador de gravação + duração
 * - Botões de ação (concluir captura, marcar momento)
 * - Controles de zoom
 *
 * Melhorias de UX baseadas em boas práticas:
 * - Barra de endereço: select-all ao focar (padrão de navegadores)
 * - Cadeado HTTPS sempre visível ao lado do favicon
 * - Indicador de gravação com "Gravando" em pt-BR
 * - Botão "Marcar Momento" com descrição clara da finalidade
 * - Fontes maiores para legibilidade
 *
 * Regras:
 * - Screenshot: navegação desabilitada, mostra indicador de captura
 * - Vídeo: controles (Concluir, Marcar Momento, zoom, Cancelar) visíveis
 *   desde o início; indicador "Gravando" + cronômetro aparecem somente
 *   quando a gravação está de fato ativa (isRecording=true)
 */
import React, { useCallback, useRef } from 'react';
import Tooltip from '../Tooltip';

interface Props {
  captureType: 'screenshot' | 'video' | null;
  isRecording: boolean;
  recordingDuration: number;
  addressBarValue: string;
  currentUrl: string;
  favicon: string | null;
  isNavigationDisabled: boolean;
  isBackDisabled: boolean;
  isForwardDisabled: boolean;
  isViewLoading: boolean;
  /** Progresso de carregamento da view (0-100). 0 = oculta. */
  viewLoadProgress: number;
  zoomLevel: number;
  onAddressChange: (value: string) => void;
  onNavigate: (e: React.FormEvent) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onEndCapture: () => void;
  onCancelCapture: () => void;
  onScreenshot: () => void;
  /** Indica que a captura está sendo finalizada (feedback visual) */
  isEnding?: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  /** Timestamp formatado do último frame registrado (feedback visual temporário) */
  lastMarkedFrame: string | null;
  /** Quantidade de frames registrados manualmente pelo usuário */
  markedFramesCount: number;
}

/** Formata segundos em HH:MM:SS */
function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600).toString().padStart(2, '0');
  const m = Math.floor((seconds % 3600) / 60).toString().padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${h}:${m}:${s}`;
}

/** Limite de gravação em segundos (30 minutos) */
const MAX_RECORDING_SECONDS = 1800;

/** Estilo base compartilhado para botões de ícone */
const iconBtnBase = 'w-8 h-8 flex items-center justify-center rounded-lg transition-colors';
const iconBtnEnabled = `${iconBtnBase} text-white/50 hover:text-white/90 hover:bg-white/[0.06] active:bg-white/[0.10]`;
const iconBtnDisabled = `${iconBtnBase} text-white/15 cursor-not-allowed`;

export default function CaptureActionBar({
  captureType,
  isRecording,
  recordingDuration,
  addressBarValue,
  currentUrl,
  favicon,
  isNavigationDisabled,
  isBackDisabled,
  isForwardDisabled,
  isViewLoading: _isViewLoading,
  viewLoadProgress,
  zoomLevel,
  onAddressChange,
  onNavigate,
  onGoBack,
  onGoForward,
  onReload,
  onEndCapture,
  onCancelCapture,
  onScreenshot,
  isEnding = false,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  lastMarkedFrame,
  markedFramesCount,
}: Props): React.JSX.Element {
  const isScreenshotMode = captureType === 'screenshot';
  const isVideoMode = captureType === 'video';
  const isHttps = currentUrl.startsWith('https://');
  const addressInputRef = useRef<HTMLInputElement>(null);

  const handleFaviconError = useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.target as HTMLImageElement;
    // Fallback para DuckDuckGo se Google falhar
    if (img.src.includes('google.com')) {
      try {
        const hostname = new URL(currentUrl).hostname;
        img.src = `https://icons.duckduckgo.com/ip3/${hostname}.ico`;
      } catch {
        img.style.display = 'none';
      }
    } else {
      img.style.display = 'none';
    }
  }, [currentUrl]);

  /** Seleciona todo o texto ao focar na barra de endereço (padrão de navegadores) */
  const handleAddressFocus = useCallback(() => {
    // Timeout para garantir que o select funcione após o focus
    setTimeout(() => addressInputRef.current?.select(), 0);
  }, []);

  const remaining = Math.max(0, MAX_RECORDING_SECONDS - recordingDuration);
  const isTimeWarning = remaining <= 300; // 5 minutos
  const isTimeCritical = remaining <= 60;  // 1 minuto

  return (
    <nav
      className="relative flex items-center gap-2.5 px-3 bg-[#0d0c10]/95 border-b border-white/[0.06] backdrop-blur-xl shrink-0"
      style={{ height: 56 }}
      aria-label="Barra de ações da captura"
    >
      {/* Navegação: voltar, avançar, recarregar */}
      <div className="flex items-center gap-0.5">
        <Tooltip text="Voltar" position="top">
          <button type="button" onClick={onGoBack} disabled={isBackDisabled} aria-label="Voltar"
            className={isBackDisabled ? iconBtnDisabled : iconBtnEnabled}>
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M12.707 5.293a1 1 0 010 1.414L9.414 10l3.293 3.293a1 1 0 01-1.414 1.414l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
          </button>
        </Tooltip>
        <Tooltip text="Avançar" position="top">
          <button type="button" onClick={onGoForward} disabled={isForwardDisabled} aria-label="Avançar"
            className={isForwardDisabled ? iconBtnDisabled : iconBtnEnabled}>
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
            </svg>
          </button>
        </Tooltip>
        <Tooltip text="Recarregar" position="top">
          <button type="button" onClick={onReload} disabled={isNavigationDisabled} aria-label="Recarregar"
            className={isNavigationDisabled ? iconBtnDisabled : iconBtnEnabled}>
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clipRule="evenodd" />
            </svg>
          </button>
        </Tooltip>
      </div>

      {/* Barra de endereço — com cadeado HTTPS e favicon */}
      <form onSubmit={onNavigate} className="flex-1 min-w-0">
        <div className="relative flex items-center">
          <div className="absolute left-2.5 flex items-center gap-1.5">
            {/* Cadeado HTTPS — sempre visível quando a conexão é segura */}
            {isHttps && (
              <Tooltip text="Conexão segura (HTTPS)" position="top">
                <span className="flex items-center cursor-help">
                  <svg className="h-3.5 w-3.5 text-emerald-400/70" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </span>
              </Tooltip>
            )}
            {/* Favicon do site */}
            {favicon && (
              <img
                src={favicon} alt=""
                className="h-4 w-4 rounded-sm pointer-events-none"
                onError={handleFaviconError}
              />
            )}
            {/* Globo quando não é HTTPS e sem favicon */}
            {!isHttps && !favicon && (
              <svg className="h-3.5 w-3.5 text-white/25 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" />
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              </svg>
            )}
          </div>
          <input
            ref={addressInputRef}
            type="text" value={addressBarValue}
            onChange={(e) => onAddressChange(e.target.value)}
            onFocus={handleAddressFocus}
            disabled={isNavigationDisabled} readOnly={isScreenshotMode}
            placeholder="Digite um endereço" aria-label="Barra de endereço"
            className={`w-full h-9 pr-3 rounded-lg bg-white/[0.04] border border-white/[0.08] text-white/90 text-sm placeholder-white/25 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500/30 transition-all hover:border-white/[0.14] disabled:opacity-40 disabled:cursor-not-allowed ${
              isHttps && favicon ? 'pl-[52px]' : isHttps || favicon ? 'pl-9' : 'pl-9'
            }`}
          />
        </div>
      </form>

      {/* Separador */}
      <div className="w-px h-6 bg-white/[0.08] shrink-0" aria-hidden="true" />

      {/* Controles de captura — vídeo: visíveis desde o início, indicador de gravação aparece quando ativa */}
      {isVideoMode && (
        <div className="flex items-center gap-2.5">
          {/* Indicador de gravação — só aparece quando a gravação está de fato ativa */}
          {isRecording ? (
            <div className="flex items-center gap-2.5 px-3.5 h-10 rounded-xl bg-red-500/[0.08] border border-red-500/20">
              <div className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" aria-hidden="true" />
              <span className="text-xs font-semibold text-red-400/90 tracking-wide">Gravando</span>
              <div className="w-px h-5 bg-red-500/15" aria-hidden="true" />
              <span className="text-base font-mono font-bold text-white/80 tabular-nums tracking-tight">{formatDuration(recordingDuration)}</span>
              <div className="w-px h-5 bg-red-500/15" aria-hidden="true" />
              <span className={`text-xs font-mono tabular-nums ${
                isTimeCritical ? 'text-red-400/90 font-bold' : isTimeWarning ? 'text-amber-400/70' : 'text-white/35'
              }`}>
                -{formatDuration(remaining)}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2 px-3.5 h-10 rounded-xl bg-white/[0.03] border border-white/[0.06]">
              <svg className="animate-spin h-3.5 w-3.5 text-white/30" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="text-xs text-white/30">Preparando...</span>
            </div>
          )}

          {/* Concluir Captura — ação principal (desabilitado antes da gravação iniciar) */}
          <Tooltip text={isEnding ? 'Finalizando gravação...' : !isRecording ? 'Aguardando início da gravação' : 'Concluir gravação e ir para prévia'} position="top">
            <button type="button" onClick={onEndCapture} aria-label="Concluir Captura"
              disabled={isEnding || !isRecording}
              className={`flex items-center gap-2 h-10 px-5 rounded-xl text-white text-sm font-semibold transition-all shadow-lg shadow-emerald-900/20 ${
                isEnding
                  ? 'bg-emerald-600/50 cursor-wait'
                  : !isRecording
                    ? 'bg-emerald-600/30 cursor-not-allowed opacity-50'
                    : 'bg-emerald-600/80 hover:bg-emerald-600 active:bg-emerald-700 active:scale-[0.97]'
              }`}>
              {isEnding ? (
                <>
                  <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Finalizando...
                </>
              ) : (
                <>
                  <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                  </svg>
                  Concluir Captura
                </>
              )}
            </button>
          </Tooltip>

          {/* Marcar Momento — registra timestamp na gravação (desabilitado antes da gravação) */}
          <Tooltip text={!isRecording ? 'Disponível após início da gravação' : 'Marca o instante atual da gravação. Na prévia, esse momento aparecerá pré-selecionado para extração como imagem.'} position="top">
            <button type="button" onClick={onScreenshot} aria-label="Marcar Momento"
              disabled={!isRecording}
              className={`relative flex items-center gap-2 h-10 px-4 rounded-xl border text-sm font-medium transition-all ${
                !isRecording
                  ? 'bg-white/[0.02] border-white/[0.05] text-white/25 cursor-not-allowed'
                  : 'bg-white/[0.04] border-white/[0.08] text-white/60 hover:bg-white/[0.08] hover:text-white/90 hover:border-white/[0.14] active:bg-white/[0.12]'
              }`}>
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 3v1.5M3 21v-6m0 0 2.77-.693a9 9 0 0 1 6.208.682l.108.054a9 9 0 0 0 6.086.71l3.114-.732a48.524 48.524 0 0 1-.005-10.499l-3.11.732a9 9 0 0 1-6.085-.711l-.108-.054a9 9 0 0 0-6.208-.682L3 4.5M3 15V4.5" />
              </svg>
              Marcar Momento
              {markedFramesCount > 0 && (
                <span className="ml-1 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 text-[11px] font-bold tabular-nums">
                  {markedFramesCount}
                </span>
              )}
              {/* Feedback visual do momento registrado */}
              {lastMarkedFrame && (
                <span className="absolute -top-9 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg bg-emerald-500/90 text-white text-xs font-mono whitespace-nowrap anim-fade-in-up shadow-lg">
                  {lastMarkedFrame}
                </span>
              )}
            </button>
          </Tooltip>

          {/* Separador antes do zoom */}
          <div className="w-px h-6 bg-white/[0.08] shrink-0" aria-hidden="true" />

          {/* Controles de zoom */}
          <div className="flex items-center gap-0.5">
            <Tooltip text="Diminuir zoom" position="top">
              <button type="button" onClick={onZoomOut} aria-label="Diminuir zoom" className={iconBtnEnabled}>
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35M8 11h6" strokeLinecap="round" />
                </svg>
              </button>
            </Tooltip>
            <Tooltip text={`Zoom: ${Math.round(zoomLevel * 100)}% — clique para resetar`} position="top">
              <button type="button" onClick={onZoomReset} aria-label={`Zoom ${Math.round(zoomLevel * 100)}%`}
                className="h-8 px-2 rounded-lg text-xs font-mono text-white/50 hover:text-white/80 hover:bg-white/[0.06] transition-colors tabular-nums">
                {Math.round(zoomLevel * 100)}%
              </button>
            </Tooltip>
            <Tooltip text="Aumentar zoom" position="top">
              <button type="button" onClick={onZoomIn} aria-label="Aumentar zoom" className={iconBtnEnabled}>
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35M8 11h6M11 8v6" strokeLinecap="round" />
                </svg>
              </button>
            </Tooltip>
          </div>

          {/* Separador antes do cancelar */}
          <div className="w-px h-6 bg-white/[0.08] shrink-0" aria-hidden="true" />

          {/* Cancelar captura — sempre habilitado no modo vídeo */}
          <Tooltip text="Cancelar captura e descartar gravação" position="top">
            <button type="button" onClick={onCancelCapture} aria-label="Cancelar Captura"
              className="flex items-center gap-1.5 h-10 px-3.5 rounded-xl border border-red-500/20 text-red-400/60 text-xs font-medium hover:bg-red-500/10 hover:text-red-400 hover:border-red-500/30 transition-all">
              <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
              </svg>
              Cancelar
            </button>
          </Tooltip>
        </div>
      )}

      {/* Indicador de screenshot em andamento */}
      {isScreenshotMode && (
        <div className="flex items-center gap-2.5 px-3.5 h-9 rounded-lg bg-emerald-500/[0.06] border border-emerald-500/15">
          <svg className="animate-spin h-4 w-4 text-emerald-400" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <span className="text-sm text-emerald-400/80 font-medium">Capturando...</span>
        </div>
      )}

      {/* Barra de progresso de carregamento determinada */}
      {viewLoadProgress > 0 && viewLoadProgress < 100 && (
        <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-white/[0.04] overflow-hidden">
          <div
            className="h-full bg-emerald-400 rounded-r-full transition-all duration-300 ease-out"
            style={{ width: `${viewLoadProgress}%` }}
          />
        </div>
      )}
      {/* Barra completa com fade-out */}
      {viewLoadProgress === 100 && (
        <div
          className="absolute bottom-0 left-0 right-0 h-[2px] bg-white/[0.04] overflow-hidden anim-fade-out"
          style={{ animationDelay: '300ms', animationFillMode: 'forwards' }}
        >
          <div className="h-full w-full bg-emerald-400 rounded-r-full" />
        </div>
      )}
    </nav>
  );
}
