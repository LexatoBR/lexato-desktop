/**
 * CaptureCountdown — Contagem regressiva 3-2-1 exibida antes do início
 * da captura forense. Alerta o usuário sobre a gravação iminente.
 *
 * Fluxo visual: 3 → (1s) → 2 → (1s) → 1 → (1s) → "Iniciando..." → (600ms) → onComplete
 *
 * Exibido ANTES da captura iniciar, portanto NÃO é gravado.
 * Não interfere no processo de registro (ISO 27037).
 *
 * Valida: UX de preparação do usuário sem comprometer integridade forense.
 */
import React, { useState, useEffect, useRef } from 'react';

interface Props {
  /** Tipo de captura que será iniciada */
  captureType: 'screenshot' | 'video';
  /** Chamado quando a contagem termina */
  onComplete: () => void;
  /** Chamado se o usuário cancelar durante a contagem */
  onCancel: () => void;
}

export default function CaptureCountdown({ captureType, onComplete, onCancel }: Props): React.JSX.Element {
  const [count, setCount] = useState(3);
  const [phase, setPhase] = useState<'counting' | 'go'>('counting');

  // Refs estáveis para callbacks — evita que mudanças de referência
  // reiniciem os timers da contagem regressiva
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  // Contagem regressiva: 3 → 2 → 1 → "Iniciando..." → onComplete
  useEffect(() => {
    if (phase === 'go') {
      const timer = setTimeout(() => onCompleteRef.current(), 600);
      return () => clearTimeout(timer);
    }

    // Quando count chega a 1, o próximo tick transiciona para 'go'
    // em vez de mostrar 0 (que não faz sentido visualmente)
    if (count <= 0) {
      setPhase('go');
      return;
    }

    const timer = setTimeout(() => setCount((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [count, phase]);

  // Escape para cancelar
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancelRef.current();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  const label = captureType === 'video' ? 'Captura com navegação' : 'Captura em um clique';

  return (
    <div className="h-full w-full flex flex-col bg-[#0a0a0c] overflow-hidden">
      {/* Background aurora sutil */}
      <div className="absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
        <div className="absolute inset-0 bg-[#0a0a0c]" />
        <div
          className="absolute rounded-full blur-[150px] w-[50vw] h-[50vw] max-w-[700px] max-h-[700px] top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          style={{
            background: 'radial-gradient(circle, hsla(160,80%,45%,0.12) 0%, transparent 70%)',
          }}
        />
      </div>

      <div className="relative z-10 flex-1 flex flex-col items-center justify-center" role="alert" aria-live="assertive">
        {/* Tipo de captura */}
        <p className="text-sm text-white/40 mb-6 tracking-wide uppercase">
          {label}
        </p>

        {/* Número grande ou mensagem "Iniciando" */}
        <div className="relative flex items-center justify-center w-48 h-48">
          {/* Anel pulsante ao redor do número */}
          <div
            className="absolute inset-0 rounded-full border-2 border-emerald-500/20"
            style={{ animation: 'countdownPulse 1s ease-out infinite' }}
            aria-hidden="true"
          />

          {phase === 'counting' && count > 0 ? (
            <span
              key={count}
              className="text-[120px] font-bold text-emerald-400 leading-none tabular-nums select-none"
              style={{ animation: 'countdownPop 0.4s cubic-bezier(0.34, 1.56, 0.64, 1) both' }}
            >
              {count}
            </span>
          ) : (
            <span
              className="text-2xl font-semibold text-emerald-400"
              style={{ animation: 'countdownFadeIn 0.3s ease-out both' }}
            >
              Iniciando...
            </span>
          )}
        </div>

        {/* Mensagem contextual */}
        <p className="text-sm text-white/30 mt-8">
          {phase === 'counting' && count > 0
            ? 'Prepare-se. A captura será iniciada em instantes.'
            : 'Iniciando ambiente de captura forense...'}
        </p>

        {/* Cancelar */}
        {phase === 'counting' && count > 0 && (
          <button
            type="button"
            onClick={() => onCancelRef.current()}
            className="mt-8 px-5 py-2.5 rounded-xl border border-white/[0.08] text-white/40 text-sm hover:bg-white/[0.04] hover:text-white/60 transition-all"
          >
            Cancelar
            <span className="ml-2 text-[10px] text-white/20">(Esc)</span>
          </button>
        )}
      </div>

      <style>{`
        @keyframes countdownPop {
          0% { transform: scale(0.5); opacity: 0; }
          60% { transform: scale(1.05); opacity: 1; }
          100% { transform: scale(1); opacity: 1; }
        }
        @keyframes countdownPulse {
          0% { transform: scale(1); opacity: 0.4; }
          50% { transform: scale(1.15); opacity: 0; }
          100% { transform: scale(1.15); opacity: 0; }
        }
        @keyframes countdownFadeIn {
          from { opacity: 0; transform: scale(0.9); }
          to { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </div>
  );
}
