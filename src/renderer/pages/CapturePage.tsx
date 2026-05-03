/**
 * CapturePage — Página de Captura com navegador Chromium embutido.
 *
 * Layout de 2 linhas:
 * - Linha 1 (40px): SecurityBar — metadados de segurança
 * - Linha 2 (56px): ActionBar — navegação + controles de captura unificados
 * Total: 96px de barras, restante para o WebContentsView.
 *
 * No modo whatsapp_desktop, envia IPC external-app:start-capture e aguarda
 * resultado. A CaptureControlWindow gerencia a gravação de forma independente.
 *
 * Valida: Requisitos 6.1-6.7, 27.1-27.4, 25.1-25.4, 30.1-30.4
 */
import React, { useState, useEffect } from 'react';
import { useCapturePageState } from '../hooks/useCapturePageState';
import { useAuthStore } from '../stores/auth-store';
import { useCaptureStore } from '../stores/capture-store';
import { useNavigationStore } from '../stores/navigation-store';
import { createRendererLogger } from '../utils/renderer-logger';

const logger = createRendererLogger('CAPTURE_PAGE');
import CapturePreparationSkeleton from '../components/capture/CapturePreparationSkeleton';
import CaptureCountdown from '../components/capture/CaptureCountdown';
import CaptureSecurityBar from '../components/capture/CaptureSecurityBar';
import CaptureActionBar from '../components/capture/CaptureActionBar';
import { Loader2, MessageCircle } from 'lucide-react';

/**
 * Componente exibido durante a captura do WhatsApp Desktop.
 * A gravação é gerenciada pela CaptureControlWindow (janela flutuante).
 * Este componente apenas exibe status e aguarda o resultado.
 */
function WhatsAppCaptureView(): React.JSX.Element {
  const navigate = useNavigationStore((s) => s.navigate);
  const captureMode = useCaptureStore((s) => s.captureMode);
  const captureResult = useCaptureStore((s) => s.captureResult);
  const captureStatus = useCaptureStore((s) => s.status);
  const error = useCaptureStore((s) => s.error);
  const windowInfo = useCaptureStore((s) => s.externalApp.windowInfo);
  const [isStarting, setIsStarting] = useState(true);
  const [startError, setStartError] = useState<string | null>(null);

  // Iniciar captura via IPC ao montar
  useEffect(() => {
    if (captureMode !== 'whatsapp_desktop' || !windowInfo?.sourceId) return;

    let cancelled = false;

    const startCapture = async () => {
      try {
        await window.lexatoAPI.externalApp.startCapture(windowInfo.sourceId);
        if (!cancelled) setIsStarting(false);
      } catch (err) {
        if (!cancelled) {
          setStartError(err instanceof Error ? err.message : 'Erro ao iniciar captura');
          setIsStarting(false);
        }
      }
    };

    startCapture();

    return () => { cancelled = true; };
  }, [captureMode, windowInfo?.sourceId]);

  // Conectar listeners IPC para eventos do modo externo
  useEffect(() => {
    const unsubWindowStatus = window.lexatoAPI.externalApp.onWindowStatus((status) => {
      useCaptureStore.getState().setExternalAppWindowStatus(status);
    });

    const unsubNetwork = window.lexatoAPI.externalApp.onNetworkUpdate((data) => {
      useCaptureStore.getState().setExternalAppNetworkConnections(data.connections);
    });

    const unsubDuration = window.lexatoAPI.externalApp.onCaptureDuration((seconds) => {
      useCaptureStore.setState({ recordingDuration: seconds });
    });

    // Listener para resultado da captura (finish do botão Concluir)
    const unsubResult = window.lexatoAPI.externalApp.onCaptureResult((result) => {
      if (result.success && result.captureId) {
        // Atualiza CaptureStore com resultado e transiciona para preview
        useCaptureStore.setState({
          captureResult: {
            captureId: result.captureId,
            merkleRoot: result.merkleRoot ?? '',
            videoDurationSeconds: result.durationSeconds,
          },
          status: 'preview',
        });
      } else {
        setStartError(result.error ?? 'Erro ao finalizar captura');
      }
    });

    return () => {
      unsubWindowStatus();
      unsubNetwork();
      unsubDuration();
      unsubResult();
    };
  }, []);

  // Navegar para PreviewPage quando captura é concluída
  useEffect(() => {
    if (captureStatus === 'preview' && captureResult) {
      navigate('preview');
    }
  }, [captureStatus, captureResult, navigate]);

  if (startError) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#0a0a0c] gap-4">
        <div className="p-3 rounded-2xl bg-red-500/[0.08] border border-red-500/20">
          <MessageCircle className="h-8 w-8 text-red-400" />
        </div>
        <div className="text-center">
          <p className="text-lg font-semibold text-white mb-1">Erro ao iniciar captura</p>
          <p className="text-sm text-white/40 max-w-md">{startError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#0a0a0c] gap-6">
      <div className="p-4 rounded-2xl bg-emerald-500/[0.08] border border-emerald-500/20">
        <MessageCircle className="h-10 w-10 text-emerald-400" />
      </div>
      <div className="text-center max-w-md">
        <h2 className="text-xl font-semibold text-white mb-2">
          {isStarting ? 'Iniciando captura...' : 'Captura em andamento'}
        </h2>
        <p className="text-sm text-white/40 leading-relaxed">
          {isStarting
            ? 'Preparando a captura da janela do WhatsApp Desktop...'
            : 'A gravação está sendo gerenciada pela janela de controle flutuante. Use os controles na janela flutuante para concluir ou cancelar a captura.'}
        </p>
      </div>
      {isStarting && (
        <Loader2 className="h-6 w-6 text-emerald-400 animate-spin" />
      )}
      {!isStarting && (
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
          <span className="text-xs text-white/50">REC</span>
        </div>
      )}
      {error && (
        <p className="text-xs text-red-400 mt-2">{error}</p>
      )}
    </div>
  );
}

export default function CapturePage(): React.JSX.Element {
  const captureMode = useCaptureStore((s) => s.captureMode);

  // Modo WhatsApp Desktop — renderiza view dedicada (Requisito 22.2-22.3)
  if (captureMode === 'whatsapp_desktop') {
    return <WhatsAppCaptureView />;
  }

  // Modo Web — fluxo existente sem alteração (Requisito 22.2)
  return <WebCaptureView />;
}

/** Fluxo de captura web existente — zero alteração funcional */
function WebCaptureView(): React.JSX.Element {
  const state = useCapturePageState();
  const user = useAuthStore((s) => s.user);
  const restoreSession = useAuthStore((s) => s.restoreSession);

  // Carrega perfil do usuário se ainda não estiver no store
  useEffect(() => {
    if (!user) {
      restoreSession();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Fade-out suave: overlay permanece durante preparação E countdown.
  // Só faz fade-out quando ambos terminam (countdown concluído).
  // Para vídeo, mantém overlay até a gravação iniciar (isRecording=true).
  const [showOverlay, setShowOverlay] = useState(true);
  const [overlayOpacity, setOverlayOpacity] = useState(1);

  // Overlay visível enquanto: preparando OU countdown ativo OU screenshot em andamento
  // OU vídeo aguardando início da gravação (gap entre countdown e MediaRecorder.start)
  const isScreenshotCapturing = state.isScreenshotMode && !state.isPreparing && !state.showCountdown;
  const isVideoStarting = state.isVideoMode && !state.isPreparing && !state.showCountdown && !state.isRecording;
  const overlayActive = state.isPreparing || state.showCountdown || isScreenshotCapturing || isVideoStarting;

  useEffect(() => {
    logger.debug('overlayActive:', overlayActive, '| showOverlay:', showOverlay, '| isPreparing:', state.isPreparing, '| showCountdown:', state.showCountdown);

    if (!overlayActive && showOverlay) {
      logger.debug('Preparação e countdown concluídos — iniciando fade-out do overlay');
      setOverlayOpacity(0);
      const timer = setTimeout(() => {
        logger.debug('Fade-out concluído — removendo overlay do DOM');
        setShowOverlay(false);
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [overlayActive, showOverlay]); // eslint-disable-line react-hooks/exhaustive-deps

  // Timeout de segurança: se o overlay de vídeo ficar preso (ex: erro no MediaRecorder),
  // força o fade-out após 15 segundos para não travar a interface
  useEffect(() => {
    if (!isVideoStarting) return;
    const fallback = setTimeout(() => {
      logger.warn('Timeout de segurança — forçando fade-out do overlay de vídeo');
      setOverlayOpacity(0);
      setTimeout(() => setShowOverlay(false), 500);
    }, 15_000);
    return () => clearTimeout(fallback);
  }, [isVideoStarting]);

  logger.debug('Render — isPreparing:', state.isPreparing, '| showOverlay:', showOverlay, '| isPageLoaded:', state.isPageLoaded, '| captureType:', state.captureType);
  logger.debug('user:', user ? { userId: user.userId, email: user.email, fullName: user.fullName } : 'null');
  logger.debug('favicon:', state.favicon, '| currentUrl:', state.currentUrl);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0a0a0c] overflow-hidden">
      {/* Barras sempre visíveis — carregam instantaneamente */}
      <CaptureSecurityBar
        isLockdownActive={state.isLockdownActive}
        userName={user?.fullName ?? null}
        userEmail={user?.email ?? ''}
        targetUrl={state.currentUrl}
        captureType={state.captureType}
        sessionStartTime={state.sessionStartTime}
      />

      <CaptureActionBar
        captureType={state.captureType}
        isRecording={state.isRecording}
        recordingDuration={state.recordingDuration}
        addressBarValue={state.addressBarValue}
        currentUrl={state.currentUrl}
        favicon={state.favicon}
        isNavigationDisabled={state.isNavigationDisabled}
        isBackDisabled={state.isBackDisabled}
        isForwardDisabled={state.isForwardDisabled}
        isViewLoading={state.viewLoadProgress > 0}
        viewLoadProgress={state.viewLoadProgress}
        zoomLevel={state.zoomLevel}
        onAddressChange={state.setAddressBarValue}
        onNavigate={state.handleNavigate}
        onGoBack={state.handleGoBack}
        onGoForward={state.handleGoForward}
        onReload={state.handleReload}
        onEndCapture={state.handleEndCapture}
        onCancelCapture={state.handleCancelCapture}
        onScreenshot={state.handleScreenshot}
        isEnding={state.isEnding}
        onZoomIn={state.handleZoomIn}
        onZoomOut={state.handleZoomOut}
        onZoomReset={state.handleZoomReset}
        lastMarkedFrame={state.lastMarkedFrame}
        markedFramesCount={state.markedFramesCount}
      />

      {/* Área do WebContentsView — ocupa todo o espaço restante */}
      <main className="flex-1 bg-[#0a0a0c] relative" aria-label={`Conteúdo web: ${state.pageTitle || state.currentUrl}`}
        ref={(el) => { if (el) logger.debug('<main> montado — offsetHeight:', el.offsetHeight); }}
      >
        {/* Overlay de preparação/countdown/screenshot — cobre apenas a área de conteúdo, barras ficam visíveis */}
        {showOverlay && (
          <div
            className="absolute inset-0 z-50 transition-opacity duration-500 ease-out"
            style={{ opacity: overlayOpacity }}
          >
            {state.showCountdown && state.captureType ? (
              <CaptureCountdown
                captureType={state.captureType}
                onComplete={state.handleCountdownComplete}
                onCancel={state.handleCountdownCancel}
              />
            ) : isScreenshotCapturing ? (
              /* Overlay de captura screenshot — mantém tela escura enquanto captura fullpage */
              <div className="h-full w-full flex flex-col items-center justify-center bg-[#0a0a0c]">
                <div className="flex flex-col items-center gap-4">
                  <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-emerald-500/[0.08] border border-emerald-500/20">
                    <svg className="h-7 w-7 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z" />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0z" />
                    </svg>
                  </div>
                  <div className="text-center">
                    <p className="text-lg font-semibold text-white mb-1">Capturando página</p>
                    <p className="text-sm text-white/40">
                      {state.screenshotProgress?.message || 'Aguarde enquanto a página é capturada em alta resolução...'}
                    </p>
                  </div>
                  <svg className="animate-spin h-5 w-5 text-emerald-400 mt-2" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                </div>
              </div>
            ) : isVideoStarting ? (
              /* Overlay de preparação do vídeo — exibido entre countdown e início da gravação */
              <div className="h-full w-full flex flex-col items-center justify-center bg-[#0a0a0c]">
                <div className="flex flex-col items-center gap-4">
                  <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-emerald-500/[0.08] border border-emerald-500/20">
                    <svg className="h-7 w-7 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="m15.75 10.5 4.72-4.72a.75.75 0 0 1 1.28.53v11.38a.75.75 0 0 1-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 0 0 2.25-2.25v-9a2.25 2.25 0 0 0-2.25-2.25h-9A2.25 2.25 0 0 0 2.25 7.5v9a2.25 2.25 0 0 0 2.25 2.25Z" />
                    </svg>
                  </div>
                  <div className="text-center">
                    <p className="text-lg font-semibold text-white mb-1">Preparando gravação</p>
                    <p className="text-sm text-white/40">Configurando captura de tela e áudio...</p>
                  </div>
                  <svg className="animate-spin h-5 w-5 text-emerald-400 mt-2" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                </div>
              </div>
            ) : (
              <CapturePreparationSkeleton
                currentStep={state.currentPrepStep}
                onCancel={state.handleCancelCapture}
              />
            )}
          </div>
        )}

        {!state.isPageLoaded && !state.isPreparing && (
          <div className="h-full flex items-center justify-center bg-[#0a0a0c]">
            <div className="flex flex-col items-center gap-3">
              <svg className="animate-spin h-6 w-6 text-emerald-400" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="text-xs text-white/30">Carregando página...</span>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
