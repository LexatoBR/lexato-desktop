/**
 * FlowProgressIndicator — Indicador visual de progresso do fluxo de captura.
 *
 * Exibe uma barra horizontal com 4 círculos conectados por linhas,
 * representando as etapas do fluxo: Configurar, Capturar, Revisar e Processar.
 * Cada etapa possui estados visuais distintos (concluída, atual, futura)
 * com transições suaves de 200ms.
 *
 * Omitido automaticamente na rota `onboarding` (retorna `null`).
 * Não interfere na drag-region (38px superiores).
 *
 * @see Requisitos 6.1, 6.2, 6.3, 6.4, 6.5 do spec desktop-ux-interactions-polish
 */
import React from 'react';
import { Settings, Camera, Eye, Upload, Check } from 'lucide-react';
import type { AppRoute } from '../../stores/navigation-store';

// --- Tipos ---

export interface FlowProgressIndicatorProps {
  /** Rota atual da aplicação */
  currentRoute: AppRoute;
}

/** Definição de uma etapa do fluxo de captura */
export interface FlowStep {
  /** Label exibido abaixo do círculo */
  label: string;
  /** Rota correspondente à etapa */
  route: AppRoute;
  /** Componente de ícone Lucide React */
  icon: React.ComponentType<{ className?: string }>;
}

// --- Constantes ---

/** Etapas do fluxo de captura na ordem de execução */
export const FLOW_STEPS: FlowStep[] = [
  { label: 'Configurar', route: 'pre-capture', icon: Settings },
  { label: 'Capturar', route: 'capture', icon: Camera },
  { label: 'Revisar', route: 'preview', icon: Eye },
  { label: 'Processar', route: 'processing', icon: Upload },
];

// --- Funções puras ---

/**
 * Mapeia uma rota para o índice da etapa correspondente no fluxo de captura.
 *
 * Retorna um inteiro de 0 a 3 para rotas do fluxo, ou -1 para `onboarding`
 * (que não faz parte do fluxo de captura).
 *
 * @param route - Rota atual da aplicação
 * @returns Índice da etapa (0-3) ou -1 para onboarding
 */
export function getFlowStepIndex(route: AppRoute): number {
  const index = FLOW_STEPS.findIndex((step) => step.route === route);
  return index !== -1 ? index : -1;
}

// --- Componente ---

/**
 * Indicador de progresso do fluxo multi-step.
 *
 * @param props - Props contendo a rota atual
 * @returns Barra de progresso horizontal ou null para onboarding
 */
export function FlowProgressIndicator({
  currentRoute,
}: FlowProgressIndicatorProps): React.JSX.Element | null {
  // Omitir na rota onboarding (Req 6.5)
  if (currentRoute === 'onboarding') return null;

  const currentIndex = getFlowStepIndex(currentRoute);

  return (
    <div
      className="flex items-center justify-center h-12 px-8 bg-[#0a0a0c]/60 backdrop-blur-sm"
      role="navigation"
      aria-label="Progresso do fluxo de captura"
    >
      <div className="flex items-center w-full max-w-md">
        {FLOW_STEPS.map((step, index) => {
          const isConcluded = index < currentIndex;
          const isCurrent = index === currentIndex;
          const StepIcon = step.icon;

          return (
            <React.Fragment key={step.route}>
              {/* Linha conectora antes do círculo (exceto o primeiro) */}
              {index > 0 && (
                <div
                  className={[
                    'flex-1 h-[2px] transition-all duration-200',
                    isConcluded || isCurrent ? 'bg-primary' : 'bg-white/15',
                  ].join(' ')}
                  aria-hidden="true"
                />
              )}

              {/* Etapa: círculo + label */}
              <div className="flex flex-col items-center gap-0.5">
                <div
                  className={[
                    'flex items-center justify-center w-7 h-7 rounded-full transition-all duration-200',
                    isConcluded
                      ? 'bg-primary'
                      : isCurrent
                        ? 'border-2 border-primary bg-primary/10'
                        : 'border border-white/15 bg-transparent',
                  ].join(' ')}
                  aria-current={isCurrent ? 'step' : undefined}
                >
                  {isConcluded ? (
                    <Check className="w-3.5 h-3.5 text-white" aria-hidden="true" />
                  ) : (
                    <StepIcon
                      className={[
                        'w-3.5 h-3.5 transition-all duration-200',
                        isCurrent ? 'text-primary' : 'text-white/30',
                      ].join(' ')}
                      aria-hidden="true"
                    />
                  )}
                </div>
                <span
                  className={[
                    'text-[10px] font-medium leading-tight transition-all duration-200 whitespace-nowrap',
                    isConcluded
                      ? 'text-primary'
                      : isCurrent
                        ? 'text-white'
                        : 'text-white/30',
                  ].join(' ')}
                >
                  {step.label}
                </span>
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}
