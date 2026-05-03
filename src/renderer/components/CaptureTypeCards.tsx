/**
 * CaptureTypeCards — Seleção de tipo de captura com design compacto.
 * Exibido apenas quando a URL é válida (controlado pelo pai).
 *
 * Quando o domínio requer navegação (ex: WhatsApp Web, Instagram),
 * a opção "Captura em um clique" é desabilitada e uma nota explicativa
 * é exibida ao usuário.
 *
 * Micro-interações: scale(1.02)->scale(1) ao selecionar, pulso emerald na borda.
 * Valida: Requisitos 7.1, 14.1
 */
import React, { useState, useEffect, useRef } from 'react';
import { Camera as CameraIcon, Video as VideoIcon, Info as InfoIcon } from 'lucide-react';

type CaptureType = 'screenshot' | 'video';

interface CaptureTypeCardsProps {
  captureType: CaptureType | null;
  onSelect: (type: CaptureType) => void;
  showError: boolean;
  errorMessage?: string;
  /** Quando true, desabilita a opção de screenshot e exibe nota explicativa */
  navigationRequired?: boolean;
}

interface TypeOptionProps {
  type: CaptureType;
  selected: boolean;
  justSelected: boolean;
  onSelect: () => void;
  icon: React.ReactNode;
  label: string;
  description: string;
  tags: string[];
  disabled?: boolean;
}

function TypeOption({ type: _type, selected, justSelected, onSelect, icon, label, description, tags, disabled }: TypeOptionProps): React.JSX.Element {
  return (
    <button type="button" role="radio" aria-checked={selected}
      onClick={disabled ? undefined : onSelect}
      aria-label={`Captura de ${label}`}
      aria-disabled={disabled}
      className={`relative flex items-start gap-4 w-full text-left px-5 py-4 rounded-xl border transition-all duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
        disabled
          ? 'opacity-40 cursor-not-allowed'
          : justSelected
            ? 'scale-[1.02] anim-border-pulse-emerald active:scale-[0.98] active:shadow-none hover:scale-[1.01]'
            : 'scale-100 active:scale-[0.98] active:shadow-none hover:scale-[1.01]'
      } ${
        disabled
          ? 'border-white/[0.04] bg-white/[0.01]'
          : selected
            ? 'border-emerald-500/40 bg-emerald-500/[0.06] shadow-[0_0_20px_rgba(52,211,153,0.06)]'
            : 'border-white/[0.06] bg-white/[0.015] hover:border-white/[0.15] hover:shadow'
      }`}>
      <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
        disabled ? 'bg-white/[0.02]' : selected ? 'bg-emerald-500/15' : 'bg-white/[0.04]'
      }`}>
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className={`text-sm font-medium ${disabled ? 'text-white/30' : selected ? 'text-white' : 'text-white/70'}`}>{label}</span>
        </div>
        <p className="text-[11px] text-white/30 mt-0.5 leading-relaxed">{description}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <span key={tag} className="px-1.5 py-0.5 rounded-md bg-white/[0.03] text-[9px] text-white/20">{tag}</span>
          ))}
        </div>
      </div>
      {/* Indicador de seleção */}
      {!disabled && (
        <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0 mt-1 transition-colors ${
          selected ? 'border-emerald-400 bg-emerald-500' : 'border-white/15 bg-transparent'
        }`}>
          {selected && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
        </div>
      )}
    </button>
  );
}

export default function CaptureTypeCards({ captureType, onSelect, showError, errorMessage, navigationRequired = false }: CaptureTypeCardsProps): React.JSX.Element {
  const [justSelected, setJustSelected] = useState<CaptureType | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Limpa o estado justSelected após 300ms (duração da animação scale)
  useEffect(() => {
    if (justSelected) {
      timerRef.current = setTimeout(() => setJustSelected(null), 300);
    }
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [justSelected]);

  const handleSelect = (type: CaptureType) => {
    if (type === 'screenshot' && navigationRequired) return;
    setJustSelected(type);
    onSelect(type);
  };

  return (
    <section className="animate-fadeIn">
      <fieldset>
        <legend className="block text-xs font-medium text-white/50 uppercase tracking-wider mb-3">
          Tipo de captura <span aria-label="obrigatório" className="text-red-400 ml-1">*</span>
        </legend>
        <div className="space-y-3">
          <TypeOption
            type="screenshot"
            selected={captureType === 'screenshot'}
            justSelected={justSelected === 'screenshot'}
            onSelect={() => handleSelect('screenshot')}
            icon={<CameraIcon className={`h-5 w-5 ${navigationRequired ? 'text-white/20' : captureType === 'screenshot' ? 'text-emerald-400' : 'text-emerald-400/40'}`} />}
            label="Captura em um clique"
            description="Registra a página inteira automaticamente. Você não precisa navegar — basta clicar e a evidência é gerada."
            tags={['Instantâneo', 'PNG + HTML']}
            disabled={navigationRequired}
          />
          <TypeOption
            type="video"
            selected={captureType === 'video'}
            justSelected={justSelected === 'video'}
            onSelect={() => handleSelect('video')}
            icon={<VideoIcon className={`h-5 w-5 ${captureType === 'video' ? 'text-emerald-400' : 'text-emerald-400/40'}`} />}
            label="Captura com navegação"
            description="Você navega pela página em tempo real e a Lexato grava tudo. Ideal para registrar interações e fluxos completos."
            tags={['Até 30 min', 'WebM VP9']}
          />
        </div>

        {/* Nota explicativa quando screenshot está desabilitado */}
        {navigationRequired && (
          <div className="mt-3 flex items-start gap-2 px-3 py-2.5 rounded-lg bg-amber-500/[0.06] border border-amber-500/15">
            <InfoIcon className="h-3.5 w-3.5 text-amber-400/60 mt-0.5 flex-shrink-0" aria-hidden="true" />
            <p className="text-[11px] text-amber-400/60 leading-relaxed">
              Este site requer login ou interação para exibir conteúdo. Use a captura com navegação para registrar a evidência completa.
            </p>
          </div>
        )}

        {showError && errorMessage && (
          <div className="anim-error-enter">
            <p role="alert" className="mt-2 text-xs text-red-400">{errorMessage}</p>
          </div>
        )}
      </fieldset>
    </section>
  );
}
