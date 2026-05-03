/**
 * useCapturePageState — Hook que encapsula toda a lógica de estado
 * e efeitos colaterais da página de captura.
 *
 * Gerencia: preparação do ambiente (overlay skeleton), WebContentsView,
 * navegação, gravação, teclado virtual e bloqueio de teclado físico.
 *
 * O skeleton de preparação é um overlay sobre a página principal.
 * O WebContentsView começa a carregar imediatamente em paralelo.
 * O overlay desaparece quando: animação mínima concluída E página carregada.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { toast } from 'sonner';
import { useNavigationStore } from '../stores/navigation-store';
import { useCaptureStore } from '../stores/capture-store';
import { useFrameStore } from '../stores/frame-store';
import { useAuthStore } from '../stores/auth-store';
import { PREP_STEPS } from '../components/capture/CapturePreparationSkeleton';
import { createRendererLogger } from '../utils/renderer-logger';
import { getPisaErrorFeedback } from '../utils/pisa-error-feedback';

const logger = createRendererLogger('CAPTURE_STATE');

/**
 * Calcula o incremento de trickle baseado no progresso atual e no próximo marco.
 * Incrementos são decrescentes conforme se aproxima do marco (padrão NProgress).
 *
 * @param current - Progresso atual (0-100)
 * @param nextMilestone - Próximo marco conhecido (60, 90, 100)
 * @returns Incremento a aplicar (sempre > 0, nunca ultrapassa nextMilestone - 1)
 */
export function calculateTrickleIncrement(current: number, nextMilestone: number): number {
  const gap = nextMilestone - current;
  const increment = Math.max(0.1, gap * 0.1);
  // Garante que current + increment nunca atinja ou ultrapasse nextMilestone
  const maxAllowed = nextMilestone - 1 - current;
  if (maxAllowed <= 0) return 0.1;
  return Math.min(increment, maxAllowed);
}

/**
 * Aguarda o MediaRecorder parar completamente (último chunk enviado).
 * Resolve quando o evento `onstop` é disparado, garantindo que todos
 * os dados foram processados antes de notificar o main process.
 */
function stopMediaRecorderGracefully(recorder: MediaRecorder, stream: MediaStream): Promise<void> {
  return new Promise((resolve) => {
    if (recorder.state === 'inactive') {
      stream.getTracks().forEach(track => track.stop());
      resolve();
      return;
    }

    const originalOnStop = recorder.onstop;
    recorder.onstop = (event) => {
      // Executa handler original se existir
      if (typeof originalOnStop === 'function') {
        originalOnStop.call(recorder, event);
      }
      stream.getTracks().forEach(track => track.stop());
      resolve();
    };

    recorder.stop();
  });
}

export function useCapturePageState() {
  const navigate = useNavigationStore((s) => s.navigate);
  const { targetUrl, captureType, startCapture, stopRecording: storeStopRecording } = useCaptureStore();
  // Status do store para verificar se PISA completou antes do auto-start
  const captureStoreStatus = useCaptureStore((s) => s.status);

  // ─── Estado ─────────────────────────────────────────────────

  const [currentUrl, setCurrentUrl] = useState(targetUrl || '');
  const [addressBarValue, setAddressBarValue] = useState(targetUrl || '');
  const [pageTitle, setPageTitle] = useState('');
  const [favicon, setFavicon] = useState<string | null>(null);
  const [isLockdownActive, setIsLockdownActive] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [isPageLoaded, setIsPageLoaded] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [viewLoadProgress, setViewLoadProgress] = useState(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);

  // Overlay de preparação — duas condições para fechar
  const [isAnimationDone, setIsAnimationDone] = useState(false);
  const [currentPrepStep, setCurrentPrepStep] = useState(0);

  // Countdown 3-2-1 exibido entre preparação e início da captura
  const [showCountdown, setShowCountdown] = useState(false);
  const [countdownDone, setCountdownDone] = useState(false);

  // O overlay fica visível enquanto a animação OU a página não terminou
  const isPreparing = !isAnimationDone || !isPageLoaded;

  logger.debug('Estado atual — isAnimationDone:', isAnimationDone, '| isPageLoaded:', isPageLoaded, '| isPreparing:', isPreparing, '| currentPrepStep:', currentPrepStep);

  // Timestamp de início da sessão
  const [sessionStartTime] = useState(() => new Date());

  const hasAutoStarted = useRef(false);
  const navigationCount = useRef(0);

  // Refs para trickle da barra de progresso determinada
  const trickleTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const nextMilestoneRef = useRef(0);
  // Timeout de segurança: se não receber did-stop-loading em 15s, avança para 100%
  const safetyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Ref para o MediaRecorder ativo (captura de tela + áudio)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  // Flag para evitar chamadas duplicadas de parada
  const isStoppingRef = useRef(false);

  // Estado visual de finalização — usado pelo botão "Concluir Captura" para feedback
  const [isEnding, setIsEnding] = useState(false);

  // Ref estável para performGracefulStop (acessível nos listeners IPC)
  const performGracefulStopRef = useRef<() => Promise<void>>(() => Promise.resolve());

  // Estado de alerta de memória
  const [memoryWarning, setMemoryWarning] = useState(false);

  // Progresso da captura fullpage (screenshot)
  const [screenshotProgress, setScreenshotProgress] = useState<import('../../shared/types').ScreenshotProgress | null>(null);

  // Estado de zoom e busca na página
  const [zoomLevel, setZoomLevel] = useState(1);
  const [findText, setFindText] = useState('');
  const [isFindOpen, setIsFindOpen] = useState(false);
  const [findResult, setFindResult] = useState<{ current: number; total: number } | null>(null);

  // Frames marcados pelo usuário durante a gravação de vídeo
  const addFrame = useFrameStore((s) => s.addFrame);
  const markedFramesCount = useFrameStore((s) => s.frames.filter((f) => !f.isAutomatic).length);
  // Feedback visual temporário ao marcar um frame (timestamp formatado)
  const [lastMarkedFrame, setLastMarkedFrame] = useState<string | null>(null);
  const lastMarkedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ─── Derivados ──────────────────────────────────────────────

  const isScreenshotMode = captureType === 'screenshot';
  const isVideoMode = captureType === 'video';
  const isBackDisabled = isScreenshotMode || (isVideoMode && !canGoBack);
  const isForwardDisabled = isScreenshotMode || !canGoForward;
  const isNavigationDisabled = isScreenshotMode;

  // ─── Utilitário de favicon ──────────────────────────────────
  // Usa Google Favicons como primário e DuckDuckGo como fallback.
  // Ambos os domínios estão permitidos no CSP do renderer nativo.

  const updateFavicon = useCallback((url: string) => {
    try {
      const urlObj = new URL(url);
      setFavicon(`https://www.google.com/s2/favicons?domain=${urlObj.hostname}&sz=32`);
    } catch { /* URL inválida — sem favicon */ }
  }, []);

  // ─── Inicialização imediata: janela + PISA + WebContentsView ─

  useEffect(() => {
    const t0 = performance.now();
    logger.group('Inicialização da Captura');
    logger.debug('t0:', t0.toFixed(0), 'ms | targetUrl:', targetUrl, '| captureType:', captureType);

    // Maximiza e trava resize imediatamente
    logger.debug('Maximizando janela e travando resize...');
    window.lexatoAPI.window.maximize();
    window.lexatoAPI.window.lockResize();

    // Animação do skeleton — roda em paralelo com o carregamento
    const stepDurations = [800, 600, 700, 500, 900, 600];
    let totalDelay = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];

    logger.debug('Iniciando animação do skeleton — total de etapas:', PREP_STEPS.length);

    stepDurations.forEach((duration, i) => {
      totalDelay += duration;
      const scheduledAt = totalDelay;
      timers.push(setTimeout(() => {
        const elapsed = performance.now() - t0;
        logger.debug(`Skeleton etapa ${i + 1}/${PREP_STEPS.length} — agendada em ${scheduledAt}ms, executada em ${elapsed.toFixed(0)}ms`);
        setCurrentPrepStep(i + 1);
      }, totalDelay));
    });

    // Marca animação como concluída após todas as etapas + buffer
    const animationEndDelay = totalDelay + 400;
    timers.push(setTimeout(() => {
      const elapsed = performance.now() - t0;
      logger.debug(`Animação do skeleton CONCLUÍDA — agendada em ${animationEndDelay}ms, executada em ${elapsed.toFixed(0)}ms`);
      setIsAnimationDone(true);
    }, animationEndDelay));

    logger.debug('Duração total planejada da animação:', animationEndDelay, 'ms');

    // Inicia PISA em paralelo (não bloqueia o skeleton)
    if (targetUrl && captureType) {
      logger.debug('Iniciando PISA em paralelo...');
      startCapture({ url: targetUrl, captureType })
        .then(() => {
          const elapsed = performance.now() - t0;
          logger.debug(`PISA concluído em ${elapsed.toFixed(0)}ms`);
        })
        .catch((err) => {
          const elapsed = performance.now() - t0;
          logger.error(`PISA falhou em ${elapsed.toFixed(0)}ms:`, err);
        });
    } else {
      logger.warn('PISA não iniciado — targetUrl ou captureType ausente');
    }

    // Cria WebContentsView e navega IMEDIATAMENTE (em paralelo com skeleton)
    // IMPORTANTE: await create() antes de navigate() para evitar race condition
    // onde navigate() é processado antes da view existir (captureView === null)
    logger.debug('Criando WebContentsView...');
    window.lexatoAPI.captureView.create()
      .then(() => {
        logger.debug('WebContentsView criado com sucesso');
        if (targetUrl) {
          logger.debug('Navegando WebContentsView para:', targetUrl);
          window.lexatoAPI.captureView.navigate(targetUrl).catch((err) => {
            logger.error('Falha ao navegar WebContentsView:', err);
          });
          updateFavicon(targetUrl);
        } else {
          logger.warn('Nenhuma targetUrl — WebContentsView criado sem navegação');
        }
      })
      .catch((err) => {
        logger.error('Falha ao criar WebContentsView:', err);
      });

    return () => {
      logger.debug('Cleanup do efeito de inicialização — limpando timers');
      logger.groupEnd();
      timers.forEach(clearTimeout);
      window.lexatoAPI.window.unlockResize();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Ref para toggle de busca (acessível no listener de teclado sem dependência)
  const toggleFindRef = useRef<() => void>(() => {});

  // ─── Bloqueio seletivo de atalhos perigosos (ISO 27037) ───
  // Permite digitação normal mas bloqueia atalhos que possam
  // comprometer a integridade da captura ou alterar o ambiente.

  useEffect(() => {
    toggleFindRef.current = () => {
      setIsFindOpen((prev) => {
        if (prev) {
          window.lexatoAPI.captureView.findStop();
          setFindText('');
          setFindResult(null);
        }
        return !prev;
      });
    };
  });

  useEffect(() => {
    const blockDangerousShortcuts = (e: KeyboardEvent) => {
      const isCtrlOrCmd = e.ctrlKey || e.metaKey;

      // Sempre permitir Escape (cancelar captura)
      if (e.key === 'Escape') return;

      // Permitir atalhos Lexato: Ctrl/Cmd+Shift+S/R/P
      if (isCtrlOrCmd && e.shiftKey) {
        const k = e.key.toLowerCase();
        if (k === 's' || k === 'r' || k === 'p') return;
      }

      // Ctrl+F — abrir/fechar busca na página (interceptar antes do bloqueio)
      if (isCtrlOrCmd && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleFindRef.current();
        return;
      }

      // Bloquear atalhos perigosos que comprometem a captura
      if (isCtrlOrCmd) {
        const k = e.key.toLowerCase();
        // DevTools
        if (e.shiftKey && (k === 'i' || k === 'j' || k === 'c')) { e.preventDefault(); return; }
        // View Source, Save, Print, Open File, New Window/Tab, Close Tab
        if (['u', 's', 'p', 'o', 'n', 't', 'w'].includes(k)) { e.preventDefault(); return; }
        // Ctrl+L (foco na barra de endereço do Chromium)
        if (k === 'l') { e.preventDefault(); return; }
        // Ctrl+Shift+Delete (limpar dados)
        if (e.shiftKey && k === 'delete') { e.preventDefault(); return; }
      }

      // Bloquear F12 (DevTools), F5 (reload direto), F11 (fullscreen)
      if (['F12', 'F5', 'F11'].includes(e.key)) { e.preventDefault(); return; }

      // Bloquear Alt+F4 (fechar janela)
      if (e.altKey && e.key === 'F4') { e.preventDefault(); return; }

      // Permitir toda digitação normal (letras, números, símbolos, Enter, Tab, Backspace, etc.)
    };

    document.addEventListener('keydown', blockDangerousShortcuts, true);

    return () => {
      document.removeEventListener('keydown', blockDangerousShortcuts, true);
    };
  }, []);

  // ─── Listeners IPC do WebContentsView ───────────────────────

  useEffect(() => {
    const t0 = performance.now();
    logger.group('Listeners IPC');
    logger.debug('Registrando listeners IPC do WebContentsView...');

    const unsubUrl = window.lexatoAPI.on.captureViewUrlChanged((url: string) => {
      const elapsed = performance.now() - t0;
      logger.debug(`URL alterada em ${elapsed.toFixed(0)}ms:`, url);
      setCurrentUrl(url);
      setAddressBarValue(url);
      navigationCount.current += 1;
      setCanGoBack(navigationCount.current > 1);
      updateFavicon(url);
    });

    const unsubTitle = window.lexatoAPI.on.captureViewTitleChanged((title: string) => {
      const elapsed = performance.now() - t0;
      logger.debug(`Título alterado em ${elapsed.toFixed(0)}ms:`, title);
      setPageTitle(title);
    });

    // Sinal primário de carregamento: did-finish-load do WebContentsView
    const unsubPageLoaded = window.lexatoAPI.on.captureViewPageLoaded((url: string) => {
      const elapsed = performance.now() - t0;
      logger.debug(`Página carregou completamente (did-finish-load) em ${elapsed.toFixed(0)}ms:`, url);
      setIsPageLoaded(true);
    });

    // Fallback: se o WebContentsView não emitir did-finish-load em 8s,
    // marca como carregado para não travar a interface
    const fallbackTimer = setTimeout(() => {
      const elapsed = performance.now() - t0;
      logger.warn(`FALLBACK: marcando página como carregada (8s timeout) em ${elapsed.toFixed(0)}ms`);
      setIsPageLoaded(true);
    }, 8000);

    // Listener de falha de navegação (DNS, rede, certificado, etc.)
    const unsubLoadFailed = window.lexatoAPI.on.captureViewLoadFailed((data) => {
      const elapsed = performance.now() - t0;
      logger.warn(`Falha ao carregar página em ${elapsed.toFixed(0)}ms:`, data.url, `— código ${data.errorCode}: ${data.errorDescription}`);
      // Reseta barra de progresso ao falhar
      if (trickleTimerRef.current) {
        clearInterval(trickleTimerRef.current);
        trickleTimerRef.current = null;
      }
      if (safetyTimeoutRef.current) {
        clearTimeout(safetyTimeoutRef.current);
        safetyTimeoutRef.current = null;
      }
      setViewLoadProgress(0);
    });

    // Listeners de início/fim de carregamento (compatibilidade com canais existentes)
    const unsubLoadingStarted = window.lexatoAPI.on.captureViewLoadingStarted(() => {
      // Mantido para compatibilidade — progresso real vem via captureViewNavigationProgress
    });

    const unsubLoadingStopped = window.lexatoAPI.on.captureViewLoadingStopped(() => {
      // Mantido para compatibilidade — progresso real vem via captureViewNavigationProgress
    });

    // Listener de progresso de navegação determinado (marcos: 10, 60, 90, 100)
    const unsubNavProgress = window.lexatoAPI.on.captureViewNavigationProgress((percent: number) => {
      // Limpa trickle anterior
      if (trickleTimerRef.current) {
        clearInterval(trickleTimerRef.current);
        trickleTimerRef.current = null;
      }

      setViewLoadProgress(percent);

      if (percent >= 100) {
        // Completo — limpa timeout de segurança e oculta após 600ms
        if (safetyTimeoutRef.current) {
          clearTimeout(safetyTimeoutRef.current);
          safetyTimeoutRef.current = null;
        }
        setTimeout(() => setViewLoadProgress(0), 600);
        return;
      }

      if (percent <= 0) {
        // Falha ou reset — limpa timeout de segurança
        if (safetyTimeoutRef.current) {
          clearTimeout(safetyTimeoutRef.current);
          safetyTimeoutRef.current = null;
        }
        return;
      }

      // Determina próximo marco e inicia trickle
      const milestones = [60, 90, 100];
      const next = milestones.find(m => m > percent) ?? 100;
      nextMilestoneRef.current = next;

      trickleTimerRef.current = setInterval(() => {
        setViewLoadProgress(prev => {
          const increment = calculateTrickleIncrement(prev, nextMilestoneRef.current);
          const newValue = Math.min(prev + increment, nextMilestoneRef.current - 1);
          return newValue;
        });
      }, 500);

      // Timeout de segurança de 15s: se não receber did-stop-loading, avança para 100%
      if (safetyTimeoutRef.current) {
        clearTimeout(safetyTimeoutRef.current);
      }
      safetyTimeoutRef.current = setTimeout(() => {
        if (trickleTimerRef.current) {
          clearInterval(trickleTimerRef.current);
          trickleTimerRef.current = null;
        }
        setViewLoadProgress(100);
        setTimeout(() => setViewLoadProgress(0), 600);
      }, 15_000);
    });

    const unsubLockdown = window.lexatoAPI.on.lockdownStatus((active: boolean) => {
      const elapsed = performance.now() - t0;
      logger.debug(`Lockdown status em ${elapsed.toFixed(0)}ms:`, active);
      setIsLockdownActive(active);
    });

    const unsubDuration = window.lexatoAPI.on.recordingDuration((seconds: number) => {
      setRecordingDuration(seconds);
    });

    // Listener de alerta de memória crítica (Correção #5)
    const unsubMemoryWarning = window.lexatoAPI.on.recordingMemoryWarning(() => {
      logger.warn('Alerta de memória crítica recebido');
      setMemoryWarning(true);
    });

    // Listener de progresso da captura fullpage (screenshot)
    const unsubScreenshotProgress = window.lexatoAPI.on.screenshotProgress((progress) => {
      logger.debug(`Screenshot progresso: ${progress.phase} — ${progress.message}`);
      setScreenshotProgress(progress);
    });

    // Listener de resultado de busca na página (find-in-page)
    const unsubFindResult = window.lexatoAPI.on.captureViewFindResult((result) => {
      setFindResult({ current: result.activeMatchOrdinal, total: result.matches });
    });

    // Listener de toggle de busca (Ctrl+F pressionado no captureView)
    const unsubToggleFind = window.lexatoAPI.on.captureViewToggleFind(() => {
      toggleFindRef.current();
    });

    // Listener de zoom alterado pelo main process (normalização antes de captura)
    const unsubZoomChanged = window.lexatoAPI.on.captureViewZoomChanged((zoomFactor: number) => {
      logger.debug(`Zoom alterado pelo main process: ${Math.round(zoomFactor * 100)}%`);
      setZoomLevel(zoomFactor);
    });

    // Listener de sessão expirada — redireciona para pre-capture com logout
    const unsubSessionExpired = window.lexatoAPI.on.authSessionExpired(() => {
      logger.warn('Sessão expirada — redirecionando para login');
      window.lexatoAPI.captureView.destroy().catch(() => {});
      window.lexatoAPI.window.unlockResize();
      window.lexatoAPI.auth.logout().catch(() => {});
      navigate('pre-capture');
    });

    // Listener de auto-stop por limite de 30 minutos (Correção #3)
    const unsubAutoStop = window.lexatoAPI.on.recordingAutoStop(() => {
      logger.info('Auto-stop recebido — limite de 30 minutos atingido');
      // Usa ref para acessar a versão mais recente de performGracefulStop
      // Após parar, navega para preview automaticamente
      performGracefulStopRef.current()
        .then(async () => {
          await window.lexatoAPI.captureView.destroy();
          window.lexatoAPI.window.unlockResize();
          navigate('preview');
        })
        .catch((err) => {
          logger.error('Erro no auto-stop:', err);
        });
    });

    return () => {
      logger.debug('Cleanup — destruindo WebContentsView e removendo listeners');
      logger.groupEnd();
      window.lexatoAPI.captureView.destroy().catch(() => {});
      clearTimeout(fallbackTimer);
      // Limpa trickle e timeout de segurança da barra de progresso
      if (trickleTimerRef.current) {
        clearInterval(trickleTimerRef.current);
        trickleTimerRef.current = null;
      }
      if (safetyTimeoutRef.current) {
        clearTimeout(safetyTimeoutRef.current);
        safetyTimeoutRef.current = null;
      }
      unsubUrl();
      unsubTitle();
      unsubPageLoaded();
      unsubLoadFailed();
      unsubLoadingStarted();
      unsubLoadingStopped();
      unsubNavProgress();
      unsubLockdown();
      unsubDuration();
      unsubMemoryWarning();
      unsubScreenshotProgress();
      unsubFindResult();
      unsubToggleFind();
      unsubZoomChanged();
      unsubSessionExpired();
      unsubAutoStop();
    };
  }, [updateFavicon, navigate]); // eslint-disable-line react-hooks/exhaustive-deps


  // ─── Ativar countdown quando preparação terminar ─────────────

  useEffect(() => {
    if (!isPreparing && !showCountdown && !countdownDone) {
      // Se o PISA já falhou, aborta direto sem exibir countdown
      if (captureStoreStatus === 'pisa_failed') {
        logger.error('Preparação concluída mas PISA falhou — abortando sem countdown');
        const storeState = useCaptureStore.getState();
        const feedback = getPisaErrorFeedback(
          storeState.pisaResult?.errorCode ?? null,
          storeState.error,
        );
        toast.error(feedback.title, {
          description: feedback.description,
          duration: 8000,
        });
        window.lexatoAPI.captureView.destroy().catch(() => {});
        window.lexatoAPI.window.unlockResize();
        window.lexatoAPI.window.unmaximize();
        navigate('pre-capture');
        return;
      }
      logger.debug('Preparação concluída — exibindo countdown 3-2-1');
      setShowCountdown(true);
    }
  }, [isPreparing, showCountdown, countdownDone, captureStoreStatus, navigate]);

  // Callback quando countdown termina
  const handleCountdownComplete = useCallback(async () => {
    logger.debug('Countdown concluído — revelando WebContentsView e liberando auto-start');
    // Revela o WebContentsView que estava oculto (bounds zerados) durante preparação.
    // Aguarda conclusão para garantir que a view tem bounds reais antes da captura.
    try {
      await window.lexatoAPI.captureView.show();
      logger.debug('WebContentsView revelado com sucesso');
    } catch (err) {
      logger.error('Falha ao revelar WebContentsView:', err);
    }
    setShowCountdown(false);
    setCountdownDone(true);
  }, []);

  // Callback quando usuário cancela durante countdown
  const handleCountdownCancel = useCallback(() => {
    logger.debug('Countdown cancelado pelo usuário');
    setShowCountdown(false);
    navigate('pre-capture');
    window.lexatoAPI.captureView.destroy().catch(() => {});
    window.lexatoAPI.window.unlockResize();
    window.lexatoAPI.window.unmaximize();
  }, [navigate]);

  // ─── Auto-iniciar captura após countdown concluir ──────────

  useEffect(() => {
    logger.debug('Verificando auto-start — isPreparing:', isPreparing, '| countdownDone:', countdownDone, '| hasAutoStarted:', hasAutoStarted.current, '| isCapturing:', isCapturing, '| captureType:', captureType, '| storeStatus:', captureStoreStatus);

    if (isPreparing || !countdownDone || hasAutoStarted.current || isCapturing || !captureType) {
      logger.debug('Condições de auto-start não atendidas — aguardando');
      return;
    }

    // Verifica se o PISA foi bem-sucedido antes de iniciar a captura
    // Status válidos após PISA OK: 'capturing' (screenshot) ou 'recording' (vídeo)
    if (captureStoreStatus === 'pisa_failed') {
      logger.error('Auto-start bloqueado — PISA falhou. Status:', captureStoreStatus, '| Erro:', useCaptureStore.getState().error);

      // Exibe toast com feedback amigável sobre o motivo da falha
      const storeState = useCaptureStore.getState();
      const feedback = getPisaErrorFeedback(
        storeState.pisaResult?.errorCode ?? null,
        storeState.error,
      );
      toast.error(feedback.title, {
        description: feedback.description,
        duration: 8000,
      });

      // Navega de volta para pre-capture com feedback de erro
      window.lexatoAPI.captureView.destroy().catch(() => {});
      window.lexatoAPI.window.unlockResize();
      window.lexatoAPI.window.unmaximize();
      navigate('pre-capture');
      return;
    }

    if (captureStoreStatus !== 'capturing' && captureStoreStatus !== 'recording') {
      logger.warn('Auto-start adiado — PISA ainda não concluiu. Status:', captureStoreStatus);
      return;
    }

    logger.info('Countdown concluído — auto-iniciando captura:', captureType);
    hasAutoStarted.current = true;
    setIsCapturing(true);

    if (captureType === 'screenshot') {
      logger.debug('Iniciando captura fullpage automática...');
      (async () => {
        try {
          // Chama o IPC handler que executa a captura fullpage forense completa
          const result = await window.lexatoAPI.capture.screenshot();
          logger.info('Screenshot fullpage concluído — captureId:', result.captureId);

          if (!result.captureId) {
            logger.error('Screenshot falhou — captureId vazio, erro:', (result as Record<string, unknown>).error);
            // Navega de volta para pre-capture
            await window.lexatoAPI.captureView.destroy();
            window.lexatoAPI.window.unlockResize();
            window.lexatoAPI.window.unmaximize();
            useCaptureStore.setState({ status: 'idle', error: 'Falha na captura de screenshot' });
            navigate('pre-capture');
            return;
          }

          // Armazena resultado no store para a PreviewPage
          useCaptureStore.setState({
            status: 'preview',
            captureResult: result,
          });

          // Fecha WebContentsView e destrava janela
          await window.lexatoAPI.captureView.destroy();
          window.lexatoAPI.window.unlockResize();

          // Navega para a página de prévia
          navigate('preview');
        } catch (err) {
          logger.error('Erro na captura fullpage:', err);
          await window.lexatoAPI.captureView.destroy().catch(() => {});
          window.lexatoAPI.window.unlockResize();
          window.lexatoAPI.window.unmaximize();
          useCaptureStore.setState({ status: 'idle', error: err instanceof Error ? err.message : 'Erro na captura' });
          navigate('pre-capture');
        }
      })();
    } else if (captureType === 'video') {
      logger.debug('Iniciando gravação de vídeo...');

      // 1. Notifica o main process para iniciar o VideoCapture (cria arquivo, timers, etc.)
      window.lexatoAPI.capture.startRecording()
        .then(async () => {
          logger.debug('Main process pronto — iniciando MediaRecorder...');

          try {
            // 2. Solicita captura de tela + áudio via getDisplayMedia
            // O main process já configurou setDisplayMediaRequestHandler
            // que retorna a tela principal + áudio loopback
            const stream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: true,
            });
            mediaStreamRef.current = stream;

            logger.debug('Stream obtido — tracks:', stream.getTracks().map(t => `${t.kind}:${t.label}`).join(', '));

            // 3. Seleciona codec com fallback por capacidade de hardware.
            // VP9 é mais eficiente mas exige mais CPU — em máquinas com < 4 cores
            // lógicos, usamos VP8 para evitar degradação de performance durante captura.
            const cores = navigator.hardwareConcurrency ?? 2;
            const forcarVP8 = cores < 4;

            let mimeType: string;
            if (forcarVP8) {
              // Hardware limitado — VP8 como fallback seguro
              mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
                ? 'video/webm;codecs=vp8,opus'
                : 'video/webm';
            } else {
              // Hardware adequado — tenta VP9, fallback para VP8
              mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
                ? 'video/webm;codecs=vp9,opus'
                : MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
                  ? 'video/webm;codecs=vp8,opus'
                  : 'video/webm';
            }

            const codecSelecionado = mimeType.includes('vp9') ? 'VP9' : mimeType.includes('vp8') ? 'VP8' : 'padrão';
            logger.info(
              `Codec selecionado: ${codecSelecionado} | cores: ${cores} | forçado VP8: ${forcarVP8 ? 'sim' : 'não'} | mimeType: ${mimeType}`
            );

            const recorder = new MediaRecorder(stream, {
              mimeType,
              videoBitsPerSecond: 2_500_000, // 2.5 Mbps — qualidade forense adequada
            });

            recorder.ondataavailable = async (event) => {
              if (event.data.size > 0) {
                const arrayBuffer = await event.data.arrayBuffer();
                window.lexatoAPI.capture.sendRecordingChunk(arrayBuffer);
              }
            };

            recorder.onstop = () => {
              logger.debug('MediaRecorder parou');
              // Limpeza de refs — tracks são liberadas por stopMediaRecorderGracefully
              mediaRecorderRef.current = null;
            };

            recorder.onerror = (err) => {
              logger.error('MediaRecorder erro:', err);
            };

            // Inicia gravação com chunks a cada 1 segundo
            recorder.start(1000);
            mediaRecorderRef.current = recorder;
            setIsRecording(true);

            logger.info('MediaRecorder iniciado — gravando');
          } catch (err) {
            logger.error('Erro ao iniciar MediaRecorder:', err);
            setIsRecording(false);
          }
        })
        .catch((err) => {
          logger.error('Erro ao iniciar gravação no main:', err);
        });
    }
  }, [isPreparing, countdownDone, captureType, isCapturing, navigate, captureStoreStatus]);

  // ─── Handlers ───────────────────────────────────────────────

  const handleNavigate = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (isScreenshotMode) return;
    let url = addressBarValue.trim();
    if (!url) return;
    if (!url.startsWith('http://') && !url.startsWith('https://')) url = `https://${url}`;
    logger.debug('Navegando para:', url);
    window.lexatoAPI.captureView.navigate(url);
    setCanGoForward(false);
  }, [addressBarValue, isScreenshotMode]);

  const handleGoBack = useCallback(() => {
    if (isBackDisabled) return;
    logger.debug('Voltando no histórico');
    window.lexatoAPI.captureView.goBack();
    setCanGoForward(true);
  }, [isBackDisabled]);

  const handleGoForward = useCallback(() => {
    if (isForwardDisabled) return;
    logger.debug('Avançando no histórico');
    window.lexatoAPI.captureView.goForward();
  }, [isForwardDisabled]);

  const handleReload = useCallback(() => {
    if (isNavigationDisabled) return;
    logger.debug('Recarregando página');
    window.lexatoAPI.captureView.reload();
  }, [isNavigationDisabled]);

  /**
   * Marca o timestamp atual da gravação como frame selecionado pelo usuário.
   * Não captura screenshot — apenas registra o momento exato no frame-store.
   * Na PreviewPage, esses frames manuais aparecerão pré-selecionados junto
   * com os frames automáticos (a cada 15s).
   */
  const handleMarkFrame = useCallback(() => {
    const userId = useAuthStore.getState().user?.userId ?? '';
    const timestamp = recordingDuration;
    const added = addFrame(timestamp, userId, 'Seleção manual durante captura');

    if (added) {
      // Feedback visual temporário
      const h = Math.floor(timestamp / 3600).toString().padStart(2, '0');
      const m = Math.floor((timestamp % 3600) / 60).toString().padStart(2, '0');
      const s = (timestamp % 60).toString().padStart(2, '0');
      const formatted = `${h}:${m}:${s}`;
      logger.info(`Frame marcado em ${formatted} (${timestamp}s)`);

      // Limpa timer anterior se existir
      if (lastMarkedTimerRef.current) clearTimeout(lastMarkedTimerRef.current);
      setLastMarkedFrame(formatted);
      lastMarkedTimerRef.current = setTimeout(() => setLastMarkedFrame(null), 2000);
    } else {
      logger.warn('Frame não adicionado — limite atingido ou muito próximo de outro');
    }
  }, [recordingDuration, addFrame]);

  /**
   * Para a gravação de forma segura: aguarda último chunk do MediaRecorder,
   * depois notifica o main process e armazena o resultado no store.
   * Retorna o CaptureResult para uso pelo chamador.
   */
  const performGracefulStop = useCallback(async (): Promise<void> => {
    // Evita chamadas duplicadas (ex: auto-stop + botão simultâneo)
    if (isStoppingRef.current) {
      logger.debug('Parada já em andamento — ignorando chamada duplicada');
      return;
    }
    isStoppingRef.current = true;

    try {
      // 1. Para o MediaRecorder e aguarda o último chunk ser enviado via IPC
      if (mediaRecorderRef.current && mediaStreamRef.current) {
        logger.debug('Aguardando último chunk do MediaRecorder...');
        await stopMediaRecorderGracefully(mediaRecorderRef.current, mediaStreamRef.current);
        mediaStreamRef.current = null;
        logger.debug('MediaRecorder parou — todos os chunks enviados');
      }

      // 2. Pequeno delay para garantir que o último chunk chegou ao main process via IPC
      await new Promise((resolve) => setTimeout(resolve, 100));

      // 3. Notifica o main process e obtém o resultado (hash, Merkle Tree, etc.)
      // Usa o store para que o captureResult fique disponível na PreviewPage
      await storeStopRecording();
      logger.info('Gravação finalizada no main process');

      setIsRecording(false);
    } catch (err) {
      logger.error('Erro ao parar gravação:', err);
      setIsRecording(false);
    } finally {
      isStoppingRef.current = false;
    }
  }, [storeStopRecording]);

  // Mantém ref sincronizado para acesso estável nos listeners IPC
  performGracefulStopRef.current = performGracefulStop;

  const handleCancelCapture = useCallback(async () => {
    logger.debug('Cancelando captura — isRecording:', isRecording);
    if (isRecording) {
      await performGracefulStop();
    }
    window.lexatoAPI.window.unlockResize();
    window.lexatoAPI.window.unmaximize();
    navigate('pre-capture');
  }, [navigate, isRecording, performGracefulStop]);

  const handleEndCapture = useCallback(async () => {
    // Guard contra cliques duplicados — o botão pode ser clicado enquanto o stop está em andamento
    if (isStoppingRef.current || isEnding) {
      logger.debug('Concluir captura ignorado — parada já em andamento');
      return;
    }
    setIsEnding(true);
    logger.debug('Concluindo captura — isRecording:', isRecording);
    if (isRecording) {
      await performGracefulStop();
    }
    // Destrói WebContentsView e destrava janela
    await window.lexatoAPI.captureView.destroy();
    window.lexatoAPI.window.unlockResize();
    navigate('preview');
  }, [navigate, isRecording, isEnding, performGracefulStop]);

  // ─── Handlers de zoom e busca na página ──────────────────

  const handleZoomIn = useCallback(async () => {
    const level = await window.lexatoAPI.captureView.zoomIn();
    setZoomLevel(level);
  }, []);

  const handleZoomOut = useCallback(async () => {
    const level = await window.lexatoAPI.captureView.zoomOut();
    setZoomLevel(level);
  }, []);

  const handleZoomReset = useCallback(async () => {
    const level = await window.lexatoAPI.captureView.zoomReset();
    setZoomLevel(level);
  }, []);

  const handleToggleFind = useCallback(() => {
    if (isFindOpen) {
      window.lexatoAPI.captureView.findStop();
      setIsFindOpen(false);
      setFindText('');
      setFindResult(null);
    } else {
      setIsFindOpen(true);
    }
  }, [isFindOpen]);

  const handleFind = useCallback((text: string, forward = true) => {
    setFindText(text);
    if (!text) {
      window.lexatoAPI.captureView.findStop();
      setFindResult(null);
      return;
    }
    window.lexatoAPI.captureView.find(text, { forward, findNext: false });
  }, []);

  const handleFindNext = useCallback(() => {
    if (!findText) return;
    window.lexatoAPI.captureView.find(findText, { forward: true, findNext: true });
  }, [findText]);

  const handleFindPrev = useCallback(() => {
    if (!findText) return;
    window.lexatoAPI.captureView.find(findText, { forward: false, findNext: true });
  }, [findText]);

  return {
    currentUrl,
    addressBarValue,
    setAddressBarValue: (v: string) => setAddressBarValue(v),
    pageTitle,
    favicon,
    isLockdownActive,
    isRecording,
    recordingDuration,
    isPageLoaded,
    isPreparing,
    viewLoadProgress,
    currentPrepStep,
    captureType,
    sessionStartTime,
    memoryWarning,
    screenshotProgress,
    isScreenshotMode,
    isVideoMode,
    isBackDisabled,
    isForwardDisabled,
    isNavigationDisabled,
    handleNavigate,
    handleGoBack,
    handleGoForward,
    handleReload,
    handleScreenshot: handleMarkFrame,
    handleCancelCapture,
    handleEndCapture,
    isEnding,
    lastMarkedFrame,
    markedFramesCount,
    zoomLevel,
    isFindOpen,
    findText,
    findResult,
    handleZoomIn,
    handleZoomOut,
    handleZoomReset,
    handleToggleFind,
    handleFind,
    handleFindNext,
    handleFindPrev,
    totalPrepSteps: PREP_STEPS.length,
    // Countdown 3-2-1
    showCountdown,
    handleCountdownComplete,
    handleCountdownCancel,
  };
}
