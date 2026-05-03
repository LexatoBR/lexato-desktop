/**
 * Componente raiz da aplicação Lexato Desktop (renderer process).
 *
 * Utiliza o NavigationStore (Zustand) para roteamento baseado em estado,
 * renderizando a tela correspondente à rota atual.
 *
 * Integra verificação de onboarding de permissões no mount:
 * - Exibe loading screen enquanto verifica necessidade de onboarding
 * - Redireciona para OnboardingPermissionsPage quando necessário
 * - Impede navegação para outras rotas durante o onboarding
 *
 * No modo híbrido, login e dashboard são servidos por your-app-domain.example.com.
 * O renderer local suporta apenas as rotas do fluxo de captura + onboarding.
 *
 * @see Requisito 14 — Integrar onboarding no fluxo de navegação do app
 * @see Design — Seção 12 (App.tsx expandido)
 */
import React, { useEffect } from 'react';
import { useNavigationStore } from './stores/navigation-store';
import { useOnboardingStore } from './stores/onboarding-store';
import PreCapturePage from './pages/PreCapturePage';
import CapturePage from './pages/CapturePage';
import PreviewPage from './pages/PreviewPage';
import ProcessingPage from './pages/ProcessingPage';
import OnboardingPermissionsPage from './pages/OnboardingPermissionsPage';
import { Toaster } from 'sonner';
import { Loader2 } from 'lucide-react';
import lexatoLogo from './assets/lexato-logo.svg';
import { useCaptureStore } from './stores/capture-store';
import { ConnectivityBanner } from './components/ConnectivityBanner';
import { PageTransition } from './components/ui/PageTransition';

/**
 * Tela de carregamento exibida enquanto o OnboardingStore verifica
 * se o onboarding de permissões é necessário.
 *
 * @returns Componente de loading com logo Lexato e spinner
 */
function LoadingScreen(): React.JSX.Element {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[#0D0F11]">
      <img src={lexatoLogo} alt="Lexato" className="h-8 w-auto mb-6" />
      <Loader2 className="h-6 w-6 text-primary animate-spin" aria-label="Carregando" />
      <p className="text-xs text-white/40 mt-3">Verificando configurações...</p>
    </div>
  );
}

export default function App(): React.JSX.Element {
  return <MainApp />;
}

/**
 * Aplicação principal — gerencia roteamento e onboarding de permissões.
 *
 * No mount, verifica se o onboarding é necessário via OnboardingStore.
 * Redireciona automaticamente para a rota 'onboarding' quando necessário.
 * Exibe LoadingScreen durante a verificação inicial.
 *
 * @returns Página correspondente à rota atual
 */
function MainApp(): React.JSX.Element {
  const currentRoute = useNavigationStore((s) => s.currentRoute);
  const navigate = useNavigationStore((s) => s.navigate);
  const { isOnboardingNeeded, isLoading, checkOnboardingNeeded } = useOnboardingStore();
  const captureStatus = useCaptureStore((s) => s.status);

  // Verificar necessidade de onboarding ao montar (Req 14.1)
  useEffect(() => {
    checkOnboardingNeeded();
  }, [checkOnboardingNeeded]);

  // Redirecionar para onboarding quando necessário (Req 14.1, 14.4)
  useEffect(() => {
    if (!isLoading && isOnboardingNeeded && currentRoute !== 'onboarding') {
      navigate('onboarding');
    }
  }, [isLoading, isOnboardingNeeded, currentRoute, navigate]);

  // Guard: impede acesso direto à ProcessingPage sem contexto de upload (Req 5.2)
  useEffect(() => {
    if (currentRoute === 'processing' && captureStatus === 'idle') {
      navigate('pre-capture');
    }
  }, [currentRoute, captureStatus, navigate]);

  // Navegar para 'processing' quando status transiciona para 'uploading' (Req 2.1, 6.2)
  useEffect(() => {
    if (captureStatus === 'uploading' && currentRoute !== 'processing') {
      navigate('processing');
    }
  }, [captureStatus, currentRoute, navigate]);

  // Loading screen enquanto verifica onboarding (Req 11.5 / Design Seção 12)
  if (isLoading) return <LoadingScreen />;

  const page = (() => {
    switch (currentRoute) {
      case 'onboarding':  return <OnboardingPermissionsPage />;
      case 'pre-capture': return <PreCapturePage />;
      case 'capture':     return <CapturePage />;
      case 'preview':     return <PreviewPage />;
      case 'processing':  return <ProcessingPage />;
      default:            return <PreCapturePage />;
    }
  })();

  return (
    <>
      {/* Drag region para arrastar janela no macOS (titleBarStyle: hidden) */}
      <div className="drag-region" aria-hidden="true" />
      <ConnectivityBanner />
      <PageTransition routeKey={currentRoute}>
        {page}
      </PageTransition>
      <Toaster
        theme="dark"
        position="bottom-right"
        richColors
        closeButton
        visibleToasts={3}
        gap={8}
        toastOptions={{
          duration: 4000,
          className: 'border border-white/10',
        }}
      />
    </>
  );
}
