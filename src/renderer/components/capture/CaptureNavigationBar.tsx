/**
 * CaptureNavigationBar — Barra de navegação do navegador embutido.
 *
 * Contém: botões voltar/avançar/recarregar, barra de endereço com favicon,
 * e indicador de download. Respeita as regras de desabilitação por tipo de captura.
 *
 * - Screenshot: todos os controles desabilitados (captura automática)
 * - Vídeo: voltar desabilitado na página inicial (sem histórico)
 */
import React, { useCallback } from 'react';
import Tooltip from '../Tooltip';

interface Props {
  /** Valor atual da barra de endereço */
  addressBarValue: string;
  /** URL atual carregada */
  currentUrl: string;
  /** URL do favicon */
  favicon: string | null;
  /** Se os controles de navegação estão desabilitados (modo screenshot) */
  isNavigationDisabled: boolean;
  /** Se o botão voltar está desabilitado */
  isBackDisabled: boolean;
  /** Se o botão avançar está desabilitado */
  isForwardDisabled: boolean;
  /** Callbacks */
  onAddressChange: (value: string) => void;
  onNavigate: (e: React.FormEvent) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
}

export default function CaptureNavigationBar({
  addressBarValue,
  currentUrl,
  favicon,
  isNavigationDisabled,
  isBackDisabled,
  isForwardDisabled,
  onAddressChange,
  onNavigate,
  onGoBack,
  onGoForward,
  onReload,
}: Props): React.JSX.Element {
  const handleFaviconError = useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    (e.target as HTMLImageElement).style.display = 'none';
  }, []);

  return (
    <nav
      className="flex items-center gap-2 px-3 py-1.5 bg-[#0d0c10]/90 border-b border-white/[0.04] shrink-0"
      style={{ height: 40 }}
      aria-label="Navegação do navegador"
    >
      {/* Botões de navegação */}
      <div className="flex items-center gap-0.5">
        <Tooltip text="Voltar à página anterior" position="bottom">
          <button
            type="button"
            onClick={onGoBack}
            disabled={isBackDisabled}
            aria-label="Voltar"
            className="p-1.5 rounded-lg text-white/30 hover:text-white/70 hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-white/30"
          >
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M12.707 5.293a1 1 0 010 1.414L9.414 10l3.293 3.293a1 1 0 01-1.414 1.414l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
          </button>
        </Tooltip>

        <Tooltip text="Avançar para a próxima página" position="bottom">
          <button
            type="button"
            onClick={onGoForward}
            disabled={isForwardDisabled}
            aria-label="Avançar"
            className="p-1.5 rounded-lg text-white/30 hover:text-white/70 hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-white/30"
          >
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
            </svg>
          </button>
        </Tooltip>

        <Tooltip text="Recarregar a página atual" position="bottom">
          <button
            type="button"
            onClick={onReload}
            disabled={isNavigationDisabled}
            aria-label="Recarregar"
            className="p-1.5 rounded-lg text-white/30 hover:text-white/70 hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-white/30"
          >
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clipRule="evenodd" />
            </svg>
          </button>
        </Tooltip>
      </div>

      {/* Barra de endereço */}
      <form onSubmit={onNavigate} className="flex-1 min-w-0">
        <div className="relative flex items-center">
          {/* Favicon ou indicador HTTPS */}
          <div className="absolute left-3 pointer-events-none flex items-center">
            {favicon ? (
              <img
                src={favicon}
                alt=""
                className="h-3.5 w-3.5 rounded-sm"
                onError={handleFaviconError}
              />
            ) : currentUrl.startsWith('https://') ? (
              <svg className="h-3 w-3 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
            ) : (
              <svg className="h-3 w-3 text-white/20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" />
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              </svg>
            )}
          </div>
          <input
            type="text"
            value={addressBarValue}
            onChange={(e) => onAddressChange(e.target.value)}
            disabled={isNavigationDisabled}
            readOnly={isNavigationDisabled}
            placeholder="Digite um endereço"
            aria-label="Barra de endereço"
            className="w-full pl-9 pr-4 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.06] text-white/80 text-xs font-mono placeholder-white/20 focus:outline-2 focus:outline-ring focus:outline-offset-2 transition-colors hover:border-white/[0.12] disabled:opacity-50 disabled:cursor-not-allowed"
          />
        </div>
      </form>
    </nav>
  );
}
