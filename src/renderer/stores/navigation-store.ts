/**
 * NavigationStore — Gerencia navegação entre telas via Zustand.
 *
 * Substitui react-router-dom com roteamento baseado em estado,
 * evitando dependência externa desnecessária.
 *
 * Inclui guard de navegação: impede acesso à rota 'onboarding'
 * quando o onboarding não é necessário, redirecionando para 'pre-capture'.
 */
import { create } from 'zustand';
import { useOnboardingStore } from './onboarding-store';

/** Rotas disponíveis na aplicação (modo híbrido — fluxo de captura + onboarding) */
export type AppRoute =
  | 'onboarding'
  | 'pre-capture'
  | 'capture'
  | 'preview'
  | 'processing';

export interface NavigationState {
  /** Rota atual */
  currentRoute: AppRoute;
  /**
   * Navega para uma rota com guard de onboarding.
   * Impede acesso à rota 'onboarding' quando não necessário,
   * redirecionando para 'pre-capture' (Req 14.3).
   *
   * @param route - Rota de destino
   */
  navigate: (route: AppRoute) => void;
}

export const useNavigationStore = create<NavigationState>((set) => ({
  currentRoute: 'pre-capture',
  navigate: (route) => {
    // Guard: impede navegação para onboarding quando não necessário (Req 14.3)
    if (route === 'onboarding') {
      const { isOnboardingNeeded } = useOnboardingStore.getState();
      if (!isOnboardingNeeded) {
        set({ currentRoute: 'pre-capture' });
        return;
      }
    }
    set({ currentRoute: route });
  },
}));
