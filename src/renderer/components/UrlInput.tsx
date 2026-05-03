/**
 * UrlInput — Campo de URL com prefixo https:// visual e auto-normalização.
 * Adiciona https:// automaticamente ao sair do campo se omitido.
 */
import React, { useCallback } from 'react';
import Tooltip from './Tooltip';
import { Lock as LockIcon, Clipboard as ClipboardIcon, ClipboardCheck as ClipboardCheckIcon, Info as InfoIcon } from 'lucide-react';

interface UrlInputProps {
  url: string;
  onChange: (url: string) => void;
  urlIsValid: boolean;
  resolvedUrl: string;
  isLoadingPreview: boolean;
  pasteFlash: boolean;
  showError: boolean;
  errorMessage?: string;
  onPaste: () => void;
  onInputPaste: () => void;
}

/** Extrai hostname de uma URL */
function extractDomain(url: string): string {
  try { return new URL(url.trim()).hostname; } catch { return ''; }
}

export default function UrlInput({
  url, onChange, urlIsValid, resolvedUrl, isLoadingPreview,
  pasteFlash, showError, errorMessage, onPaste, onInputPaste,
}: UrlInputProps): React.JSX.Element {
  // Ao sair do campo, adiciona https:// se necessário
  const handleBlur = useCallback(() => {
    const trimmed = url.trim();
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      onChange(`https://${trimmed}`);
    }
  }, [url, onChange]);

  // Remove protocolo do valor exibido (o prefixo visual já mostra https://)
  const displayValue = url.replace(/^https?:\/\//i, '');

  return (
    <section>
      <div className="flex items-center gap-1.5 mb-2">
        <label htmlFor="capture-url" className="block text-xs font-medium text-white/50 uppercase tracking-wider">
          URL de início <span aria-label="obrigatório" className="text-red-400 ml-1">*</span>
        </label>
        <Tooltip text="Informe o endereço da página que deseja capturar. O prefixo https:// será adicionado automaticamente se omitido." position="right">
          <InfoIcon className="h-3.5 w-3.5 text-emerald-400/40 cursor-help" />
        </Tooltip>
      </div>
      <div className="relative flex">
        <div className="flex items-center px-3 rounded-l-xl bg-white/[0.05] border border-r-0 border-white/[0.08] select-none">
          <LockIcon className="h-3.5 w-3.5 text-emerald-400/50 mr-1.5" />
          <span className="text-xs text-white/30 font-mono">https://</span>
        </div>
        <input
          id="capture-url" type="text" value={displayValue}
          onChange={(e) => onChange(e.target.value.replace(/^https?:\/\//i, ''))}
          onBlur={handleBlur}
          onPaste={onInputPaste}
          placeholder="exemplo.com.br/pagina"
          aria-describedby={showError ? 'url-error' : undefined}
          aria-invalid={showError}
          aria-required="true"
          className={`flex-1 px-4 py-3 rounded-r-xl bg-white/[0.03] border border-l-0 text-white text-sm placeholder-white/20 transition-all duration-300 focus:outline-2 focus:outline-ring focus:outline-offset-2 ${
            pasteFlash ? 'border-emerald-400/60 shadow-[0_0_12px_rgba(52,211,153,0.15)]'
            : (showError && !!errorMessage) || (url.trim() && !urlIsValid) ? 'border-red-500/50'
            : urlIsValid ? 'border-emerald-500/30 shadow-[0_0_8px_rgba(52,211,153,0.08)]'
            : 'border-white/[0.08] hover:border-white/[0.12]'
          }`}
        />
        <Tooltip text={pasteFlash ? 'URL colada' : 'Colar URL da área de transferência'} position="left">
          <button type="button" onClick={onPaste} aria-label="Colar da área de transferência"
            className={`absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg transition-all duration-300 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
              pasteFlash
                ? 'text-emerald-400/70 bg-emerald-500/[0.08]'
                : 'text-white/30 hover:text-emerald-400/60 hover:bg-white/[0.04]'
            }`}>
            {pasteFlash ? (
              <ClipboardCheckIcon className="h-3.5 w-3.5" />
            ) : (
              <ClipboardIcon className="h-3.5 w-3.5" />
            )}
            <span className="text-[11px] font-medium">
              {pasteFlash ? 'Colado!' : 'Colar'}
            </span>
          </button>
        </Tooltip>
      </div>
      {url.trim() && urlIsValid && (
        <p className="mt-1.5 text-[11px] text-emerald-400/40 font-mono truncate animate-fadeIn">{resolvedUrl}</p>
      )}
      {url.trim() && !urlIsValid && (
        <div className="anim-error-enter">
          <p role="alert" className="mt-2 text-xs text-red-400">URL inválida. Informe um endereço válido (ex: exemplo.com.br).</p>
        </div>
      )}
      {showError && errorMessage && !url.trim() && (
        <div className="anim-error-enter">
          <p id="url-error" role="alert" className="mt-2 text-xs text-red-400">{errorMessage}</p>
        </div>
      )}
      {isLoadingPreview && (
        <div className="mt-2 flex items-center gap-2 animate-fadeIn">
          <svg className="animate-spin h-3.5 w-3.5 text-emerald-400/50" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <span className="text-[11px] text-white/25">Gerando preview de {extractDomain(resolvedUrl)}...</span>
        </div>
      )}
    </section>
  );
}
