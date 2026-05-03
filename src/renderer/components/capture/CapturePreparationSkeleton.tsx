/**
 * CapturePreparationSkeleton — Skeleton exibido enquanto o ambiente
 * forense é preparado (PISA, lockdown, NTP, scanner de processos).
 *
 * Mostra progresso visual das etapas com animações suaves.
 */
import React from 'react';

export interface PrepStep {
  label: string;
  description: string;
}

export const PREP_STEPS: PrepStep[] = [
  { label: 'Verificação de integridade', description: 'Validando ambiente de execução...' },
  { label: 'Sincronização NTP', description: 'Sincronizando relógio com servidor NTP...' },
  { label: 'Scanner de processos', description: 'Verificando processos em execução...' },
  { label: 'Modo Lockdown', description: 'Ativando proteções de segurança...' },
  { label: 'Inicialização PISA', description: 'Gerando hash de inicialização segura...' },
  { label: 'Carregando página', description: 'Preparando navegador forense...' },
];

interface Props {
  currentStep: number;
  onCancel: () => void;
}

export default function CapturePreparationSkeleton({ currentStep, onCancel }: Props): React.JSX.Element {
  console.log('[SKELETON] Renderizando — etapa:', currentStep, '/', PREP_STEPS.length);

  return (
    <div className="h-full w-full flex flex-col bg-[#0a0a0c] overflow-hidden">
      {/* Background aurora — contido dentro do overlay */}
      <div className="absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
        <div className="absolute inset-0 bg-[#0a0a0c]" />
        <div
          className="absolute rounded-full blur-[120px] w-[60vw] h-[60vw] max-w-[800px] max-h-[800px] -top-[20%] -right-[5%]"
          style={{
            background: 'radial-gradient(circle, hsla(160,80%,45%,0.08) 0%, transparent 70%)',
            animation: 'captureDrift 25s ease-in-out infinite',
          }}
        />
      </div>

      <div className="relative z-10 flex-1 flex items-center justify-center">
        <div className="w-full max-w-lg px-8">
          {/* Ícone e título */}
          <div className="text-center mb-10">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-emerald-500/[0.08] border border-emerald-500/20 mb-5">
              <svg className="h-8 w-8 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
            </div>
            <h1 className="text-xl font-semibold text-white mb-2">Preparando ambiente forense</h1>
            <p className="text-sm text-white/40">Aguarde enquanto configuramos o ambiente seguro de captura.</p>
          </div>

          {/* Etapas */}
          <div className="space-y-3" role="list" aria-label="Etapas de preparação">
            {PREP_STEPS.map((step, i) => {
              const isComplete = i < currentStep;
              const isCurrent = i === currentStep;
              return (
                <div
                  key={step.label}
                  role="listitem"
                  className={`flex items-center gap-4 px-4 py-3 rounded-xl border transition-all duration-500 ${
                    isComplete
                      ? 'bg-emerald-500/[0.04] border-emerald-500/15'
                      : isCurrent
                        ? 'bg-white/[0.03] border-emerald-500/20'
                        : 'bg-white/[0.01] border-white/[0.04]'
                  }`}
                >
                  <div className="flex-shrink-0">
                    {isComplete ? (
                      <div className="w-5 h-5 rounded-full bg-emerald-500/20 flex items-center justify-center">
                        <svg className="h-3 w-3 text-emerald-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                          <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                        </svg>
                      </div>
                    ) : isCurrent ? (
                      <svg className="animate-spin h-5 w-5 text-emerald-400" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                      </svg>
                    ) : (
                      <div className="w-5 h-5 rounded-full bg-white/[0.04] border border-white/[0.08]" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className={`text-sm font-medium block ${
                      isComplete ? 'text-emerald-400/80' : isCurrent ? 'text-white/80' : 'text-white/25'
                    }`}>
                      {step.label}
                    </span>
                    {isCurrent && (
                      <span className="text-[11px] text-white/30 block mt-0.5 animate-[captureFadeIn_0.3s_ease-out]">
                        {step.description}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Barra de progresso */}
          <div className="mt-8">
            <div className="h-1 rounded-full bg-white/[0.04] overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500/60 to-emerald-400/80 transition-all duration-700 ease-out"
                style={{ width: `${(currentStep / PREP_STEPS.length) * 100}%` }}
                role="progressbar"
                aria-valuenow={currentStep}
                aria-valuemin={0}
                aria-valuemax={PREP_STEPS.length}
              />
            </div>
            <p className="text-[11px] text-white/20 text-center mt-3">
              Etapa {Math.min(currentStep + 1, PREP_STEPS.length)} de {PREP_STEPS.length}
            </p>
          </div>

          {/* Cancelar */}
          <div className="mt-8 text-center">
            <button
              type="button"
              onClick={onCancel}
              className="px-5 py-2.5 rounded-xl border border-white/[0.08] text-white/40 text-sm hover:bg-white/[0.04] hover:text-white/60 transition-all"
            >
              Cancelar
            </button>
          </div>
        </div>
      </div>

      <style>{`
        @keyframes captureDrift { 0%,100%{transform:translate(0,0) scale(1)} 33%{transform:translate(-40px,25px) scale(1.05)} 66%{transform:translate(20px,-15px) scale(0.95)} }
        @keyframes captureFadeIn { from{opacity:0} to{opacity:1} }
      `}</style>
    </div>
  );
}
