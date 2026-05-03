/**
 * ProcessingPage — Tela de processamento e upload de evidência.
 *
 * Exibe o progresso do upload multipart, tratamento de falhas com retry,
 * e tela de sucesso após conclusão. Consome estado do CaptureStore
 * para derivar os estados visuais:
 *
 * - uploading + uploadProgress === null → "Preparando upload..."
 * - uploading + uploadProgress !== null → Barra de progresso
 * - upload_failed + retryCount < 3 → Mensagem de erro + botão retry
 * - upload_failed + retryCount >= 3 → Mensagem de conexão + "Tentar Mais Tarde"
 * - completed → Tela de sucesso com captureId
 *
 * @see Requisito 2 — Tela de processamento com progresso de upload
 * @see Requisito 3 — Tratamento de falhas e retry de upload
 * @see Requisito 4 — Tela de sucesso pós-upload
 */
import React, { useState, useRef, useEffect } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { useCaptureStore } from '../stores/capture-store';
import { useNavigationStore } from '../stores/navigation-store';
import { useConnectivityStore } from '../stores/connectivity-store';
import { Button } from '../components/ui/Button';
import {
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Upload,
  RefreshCw,
  Pause,
  Play,
  WifiOff,
  ExternalLink,
  Plus,
  Copy,
  Check,
} from 'lucide-react';
import lexatoLogo from '../assets/lexato-logo.svg';

// =============================================================================
// UTILITÁRIOS
// =============================================================================

/**
 * Converte bytes para megabytes formatados com 1 casa decimal.
 *
 * @param bytes - Valor em bytes
 * @returns String formatada em MB (ex: "12.5")
 */
function bytesToMB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/**
 * Calcula velocidade de upload em MB/s com 1 casa decimal.
 *
 * @param bytesDelta - Diferença de bytes entre duas medições
 * @param timeDeltaMs - Diferença de tempo em milissegundos
 * @returns Velocidade em MB/s formatada com 1 casa decimal, ou null se dados insuficientes
 */
export function calculateUploadSpeed(bytesDelta: number, timeDeltaMs: number): string | null {
  if (bytesDelta <= 0 || timeDeltaMs <= 0) return null;
  const timeDeltaSeconds = timeDeltaMs / 1000;
  const speedMBs = bytesDelta / (1024 * 1024) / timeDeltaSeconds;
  return speedMBs.toFixed(1);
}

// =============================================================================
// COMPONENTES INTERNOS
// =============================================================================

/**
 * Estado visual: "Preparando upload..." — exibido quando status=uploading
 * e uploadProgress ainda é null (antes do primeiro evento de progresso).
 *
 * Usa indicador de carregamento indeterminado (spinner).
 */
function PreparingState(): React.JSX.Element {
  const status = useCaptureStore((s) => s.status);

  // Etapas do fluxo pós-aprovação com progresso estimado
  const steps = [
    { key: 'packaging', label: 'Montando pacote de evidência', pct: 15 },
    { key: 'uploading_main', label: 'Enviando arquivo principal', pct: 40 },
    { key: 'uploading_artifacts', label: 'Enviando artefatos forenses', pct: 65 },
    { key: 'completing', label: 'Finalizando upload', pct: 85 },
    { key: 'certifying', label: 'Solicitando certificação digital', pct: 95 },
  ];

  // Progresso animado que avança suavemente entre etapas
  const [stepIndex, setStepIndex] = useState(0);
  const [animatedPct, setAnimatedPct] = useState(5);

  // Avança etapa a cada intervalo (simula progresso visual)
  useEffect(() => {
    if (status !== 'uploading') return;
    const timer = setInterval(() => {
      setStepIndex((prev) => Math.min(prev + 1, steps.length - 1));
    }, 3000);
    return () => clearInterval(timer);
  }, [status, steps.length]);

  // Anima porcentagem suavemente até o target da etapa atual
  useEffect(() => {
    const target = steps[stepIndex]?.pct ?? 5;
    const timer = setInterval(() => {
      setAnimatedPct((prev) => {
        if (prev >= target) { clearInterval(timer); return target; }
        return prev + 1;
      });
    }, 60);
    return () => clearInterval(timer);
  }, [stepIndex, steps]);

  const currentLabel = steps[stepIndex]?.label ?? steps[0].label;

  return (
    <div className="flex flex-col items-center gap-6 anim-crossfade" data-testid="preparing-state">
      <div className="relative">
        <div className="h-20 w-20 rounded-full bg-primary/10 flex items-center justify-center">
          <Upload className="h-8 w-8 text-primary" />
        </div>
        <Loader2
          className="absolute -inset-2 h-24 w-24 text-primary/40 animate-spin"
          aria-hidden="true"
        />
      </div>

      <div className="text-center space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          Processando evidência...
        </h2>
        {/* Texto dinâmico com efeito shimmer */}
        <p
          className="text-sm bg-gradient-to-r from-white/50 via-white to-white/50 bg-[length:200%_100%] bg-clip-text text-transparent animate-shimmer"
          key={stepIndex}
        >
          {currentLabel}
        </p>
      </div>

      {/* Barra de progresso com porcentagem */}
      <div className="w-full max-w-sm space-y-1.5">
        <div
          role="progressbar"
          aria-valuenow={animatedPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Progresso: ${animatedPct}%`}
          className="w-full h-2 rounded-full bg-white/10 overflow-hidden"
          data-testid="indeterminate-progress"
        >
          <div
            className="h-full rounded-full bg-gradient-to-r from-primary-dark to-primary transition-all duration-300 ease-out"
            style={{ width: `${animatedPct}%` }}
          />
        </div>
        <div className="text-center">
          <span className="text-xs font-mono tabular-nums text-muted-foreground/60">
            {animatedPct}%
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * Estado visual: Barra de progresso — exibido quando status=uploading
 * e uploadProgress contém dados do upload em andamento.
 *
 * Exibe percentage, volume "X MB de Y MB" e "Parte X de Y".
 * Inclui botões para pausar/retomar o upload.
 *
 * @param props.percentage - Percentual de progresso (0-100)
 * @param props.bytesUploaded - Bytes já enviados
 * @param props.totalBytes - Total de bytes a enviar
 * @param props.completedParts - Partes concluídas
 * @param props.totalParts - Total de partes
 * @param props.isPaused - Se o upload está pausado
 * @param props.onPause - Callback para pausar
 * @param props.onResume - Callback para retomar
 */
function UploadingState(props: {
  percentage: number;
  bytesUploaded: number;
  totalBytes: number;
  completedParts: number;
  totalParts: number;
  isPaused: boolean;
  uploadSpeedMBs: string | null;
  onPause: () => void;
  onResume: () => void;
}): React.JSX.Element {
  const {
    percentage,
    bytesUploaded,
    totalBytes,
    completedParts,
    totalParts,
    isPaused,
    uploadSpeedMBs,
    onPause,
    onResume,
  } = props;

  return (
    <div className="flex flex-col items-center gap-6 w-full max-w-md anim-crossfade" data-testid="uploading-state">
      <div className="relative">
        <div className="h-20 w-20 rounded-full bg-primary/10 flex items-center justify-center">
          <Upload className="h-8 w-8 text-primary" />
        </div>
        {!isPaused && (
          <Loader2
            className="absolute -inset-2 h-24 w-24 text-primary/40 animate-spin"
            aria-hidden="true"
          />
        )}
      </div>

      <div className="text-center space-y-1">
        <h2 className="text-lg font-semibold text-foreground">
          {isPaused ? 'Upload pausado' : 'Enviando evidência...'}
        </h2>
        <p className="text-sm text-muted-foreground" data-testid="upload-volume">
          {bytesToMB(bytesUploaded)} MB de {bytesToMB(totalBytes)} MB
        </p>
      </div>

      {/* Barra de progresso */}
      <div className="w-full space-y-2">
        <div
          role="progressbar"
          aria-valuenow={Math.round(percentage)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Upload ${Math.round(percentage)}% concluído`}
          className="w-full h-2.5 rounded-full bg-white/10 overflow-hidden"
          data-testid="upload-progress-bar"
        >
          <div
            className={`h-full rounded-full bg-gradient-to-r from-primary-dark to-primary transition-all duration-300 ease-out${isPaused ? ' animate-pulse' : ''}`}
            style={{ width: `${Math.min(100, Math.max(0, percentage))}%` }}
            data-testid="upload-progress-fill"
          />
        </div>

        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span data-testid="upload-parts">
            Parte {completedParts} de {totalParts}
          </span>
          <span className="font-mono tabular-nums" data-testid="upload-percentage">
            {Math.round(percentage)}%
          </span>
        </div>

        {/* Velocidade estimada de upload (Req 11.3) */}
        {uploadSpeedMBs !== null && (
          <div className="text-center text-xs text-muted-foreground/60" data-testid="upload-speed">
            {uploadSpeedMBs} MB/s
          </div>
        )}
      </div>

      {/* Botão pausar/retomar */}
      {isPaused ? (
        <Button
          variant="primary"
          onClick={onResume}
          aria-label="Retomar upload"
          leftIcon={<Play className="h-4 w-4" />}
          data-testid="resume-upload-button"
        >
          Retomar Upload
        </Button>
      ) : (
        <Button
          variant="secondary"
          onClick={onPause}
          aria-label="Pausar upload"
          leftIcon={<Pause className="h-4 w-4" />}
          data-testid="pause-upload-button"
        >
          Pausar Upload
        </Button>
      )}
    </div>
  );
}

/**
 * Estado visual: Erro de upload — exibido quando status=upload_failed
 * e retryCount < 3. Mostra mensagem de erro e botão "Tentar Novamente".
 *
 * @param props.errorMessage - Mensagem de erro do CaptureStore
 * @param props.onRetry - Callback para tentar novamente
 */
function ErrorState(props: {
  errorMessage: string;
  isRetrying: boolean;
  isOffline: boolean;
  onRetry: () => void;
}): React.JSX.Element {
  const { errorMessage, isRetrying, isOffline, onRetry } = props;

  return (
    <div className="flex flex-col items-center gap-6 w-full max-w-md anim-crossfade" data-testid="error-state">
      <div className="h-20 w-20 rounded-full bg-error/10 flex items-center justify-center">
        <AlertTriangle className="h-8 w-8 text-error" />
      </div>

      <div className="text-center space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          Falha no upload
        </h2>
        <p className="text-sm text-muted-foreground" data-testid="error-message">
          {errorMessage}
        </p>
      </div>

      <Button
        variant="primary"
        onClick={onRetry}
        aria-label="Tentar novamente o upload"
        isLoading={isRetrying}
        loadingText="Reenviando..."
        disabled={isOffline}
        leftIcon={<RefreshCw className="h-4 w-4" />}
        data-testid="retry-upload-button"
      >
        Tentar Novamente
      </Button>
    </div>
  );
}

/**
 * Estado visual: Falha persistente — exibido quando status=upload_failed
 * e retryCount >= 3. Orienta o usuário a verificar a conexão e oferece
 * opção de tentar mais tarde (navega para modo web).
 *
 * @param props.onTryLater - Callback para "Tentar Mais Tarde"
 */
function PersistentFailureState(props: {
  onTryLater: () => void;
}): React.JSX.Element {
  const { onTryLater } = props;

  return (
    <div className="flex flex-col items-center gap-6 w-full max-w-md anim-crossfade" data-testid="persistent-failure-state">
      <div className="h-20 w-20 rounded-full bg-warning/10 flex items-center justify-center">
        <WifiOff className="h-8 w-8 text-warning" />
      </div>

      <div className="text-center space-y-2">
        <h2 className="text-lg font-semibold text-foreground">
          Problema de conexão
        </h2>
        <p className="text-sm text-muted-foreground">
          Não foi possível enviar a evidência após várias tentativas.
          Verifique sua conexão de internet.
        </p>
        <p className="text-xs text-muted-foreground/60">
          O upload será retomado automaticamente quando o app reabrir.
        </p>
      </div>

      <Button
        variant="primary"
        onClick={onTryLater}
        aria-label="Tentar mais tarde e voltar ao dashboard"
        leftIcon={<ExternalLink className="h-4 w-4" />}
        data-testid="try-later-button"
      >
        Tentar Mais Tarde
      </Button>
    </div>
  );
}

/**
 * Estado visual: Sucesso — exibido quando status=completed.
 * Mostra ícone de sucesso, título "Evidência Enviada", captureId,
 * e botões "Nova Captura" e "Ver no Dashboard".
 *
 * @param props.captureId - ID da captura enviada
 * @param props.onNewCapture - Callback para iniciar nova captura
 * @param props.onViewDashboard - Callback para abrir dashboard web
 */
function SuccessState(props: {
  captureId: string;
  onNewCapture: () => void;
  onViewDashboard: () => void;
}): React.JSX.Element {
  const { captureId, onNewCapture, onViewDashboard } = props;
  const [copied, setCopied] = useState(false);

  /** Copia o captureId para a área de transferência */
  const handleCopy = () => {
    navigator.clipboard.writeText(captureId).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="flex flex-col items-center gap-6 w-full max-w-md anim-crossfade" data-testid="success-state">
      <div className="h-20 w-20 rounded-full bg-success/10 flex items-center justify-center anim-check-scale anim-glow-pulse-3">
        <CheckCircle2 className="h-10 w-10 text-success" />
      </div>

      <div className="text-center space-y-2">
        <h2 className="text-xl font-semibold text-foreground">
          Evidência Enviada
        </h2>
        <p className="text-sm text-muted-foreground">
          Sua evidência foi enviada com sucesso. Acompanhe o progresso da certificação digital no dashboard.
        </p>
      </div>

      {/* CaptureId */}
      {captureId && (
        <div className="w-full rounded-lg bg-card border border-border p-3" data-testid="capture-id-container">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
            ID da Evidência
          </span>
          <div className="flex items-center gap-2 mt-1">
            <code
              className="flex-1 text-xs font-mono text-primary truncate"
              data-testid="capture-id"
            >
              {captureId}
            </code>
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copiar ID da evidência"
              className="shrink-0 p-1.5 rounded-md hover:bg-white/10 transition-colors text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              data-testid="copy-capture-id-button"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-success" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      )}

      {/* Ações */}
      <div className="flex flex-col sm:flex-row items-center gap-3 w-full">
        <Button
          variant="primary"
          onClick={onNewCapture}
          aria-label="Iniciar nova captura"
          leftIcon={<Plus className="h-4 w-4" />}
          className="flex-1 w-full"
          data-testid="new-capture-button"
        >
          Nova Captura
        </Button>

        <Button
          variant="secondary"
          onClick={onViewDashboard}
          aria-label="Acompanhar certificação"
          leftIcon={<ExternalLink className="h-4 w-4" />}
          className="flex-1 w-full"
          data-testid="view-dashboard-button"
        >
          Acompanhar Certificação
        </Button>
      </div>
    </div>
  );
}

// =============================================================================
// COMPONENTE PRINCIPAL
// =============================================================================

/**
 * ProcessingPage — Página de processamento e upload de evidência.
 *
 * Renderiza o estado visual adequado com base no status e uploadProgress
 * do CaptureStore. Gerencia estado local de pausa para alternar entre
 * os botões "Pausar Upload" e "Retomar Upload".
 *
 * @returns Componente React da página de processamento
 */
export default function ProcessingPage(): React.JSX.Element {
  // PERF-06: Seletores atômicos com useShallow — evita re-renders desnecessários
  const {
    status,
    uploadProgress,
    error,
    retryCount,
    captureResult,
    pauseUpload,
    resumeUpload,
    retryUpload,
    reset,
  } = useCaptureStore(useShallow((s) => ({
    status: s.status,
    uploadProgress: s.uploadProgress,
    error: s.error,
    retryCount: s.retryCount,
    captureResult: s.captureResult,
    pauseUpload: s.pauseUpload,
    resumeUpload: s.resumeUpload,
    retryUpload: s.retryUpload,
    reset: s.reset,
  })));

  const navigate = useNavigationStore((s) => s.navigate);

  /** Derivar estado offline do ConnectivityStore (Req 12.3) */
  const isOffline = useConnectivityStore((s) => s.status !== 'online');

  /** Estado local para controlar pausa/retomada do upload */
  const [isPaused, setIsPaused] = useState(false);

  /** Estado local para loading do botão "Tentar Novamente" (Req 4.4) */
  const [isRetrying, setIsRetrying] = useState(false);

  // ─── Milestone tracking (Req 11.2) ─────────────────────────────
  /** Flags de marcos de upload — useRef para evitar re-renders */
  const milestoneFlags = useRef({ reached25: false, reached50: false, reached75: false });

  /** Reseta flags quando um novo upload inicia */
  useEffect(() => {
    if (status === 'uploading' && uploadProgress === null) {
      milestoneFlags.current = { reached25: false, reached50: false, reached75: false };
    }
  }, [status, uploadProgress]);

  /** Dispara toasts de marco ao cruzar 25%, 50%, 75% */
  useEffect(() => {
    if (status !== 'uploading' || uploadProgress === null) return;

    const pct = uploadProgress.percentage;
    const flags = milestoneFlags.current;

    if (pct >= 25 && !flags.reached25) {
      toast.info('Upload: 25% concluído', { duration: 2000 });
      flags.reached25 = true;
    }
    if (pct >= 50 && !flags.reached50) {
      toast.info('Upload: 50% concluído', { duration: 2000 });
      flags.reached50 = true;
    }
    if (pct >= 75 && !flags.reached75) {
      toast.info('Upload: 75% concluído', { duration: 2000 });
      flags.reached75 = true;
    }
  }, [status, uploadProgress]);

  // ─── Upload speed calculation (Req 11.3) ───────────────────────
  /** Referência para cálculo de velocidade: bytes e timestamp anteriores */
  const speedTracker = useRef<{ prevBytes: number; prevTimestamp: number }>({
    prevBytes: 0,
    prevTimestamp: Date.now(),
  });

  /** Velocidade de upload calculada em MB/s */
  const [uploadSpeedMBs, setUploadSpeedMBs] = useState<string | null>(null);

  /** Reseta speed tracker quando upload inicia */
  useEffect(() => {
    if (status === 'uploading' && uploadProgress === null) {
      speedTracker.current = { prevBytes: 0, prevTimestamp: Date.now() };
      setUploadSpeedMBs(null);
    }
  }, [status, uploadProgress]);

  /** Calcula velocidade a cada 2 segundos */
  useEffect(() => {
    if (status !== 'uploading' || uploadProgress === null) return;

    const interval = setInterval(() => {
      const now = Date.now();
      const tracker = speedTracker.current;
      const currentBytes = uploadProgress.bytesUploaded;
      const timeDelta = now - tracker.prevTimestamp;

      const speed = calculateUploadSpeed(currentBytes - tracker.prevBytes, timeDelta);
      if (speed !== null) {
        setUploadSpeedMBs(speed);
      }

      tracker.prevBytes = currentBytes;
      tracker.prevTimestamp = now;
    }, 2000);

    return () => clearInterval(interval);
  }, [status, uploadProgress]);

  /** Pausa o upload e atualiza estado local */
  const handlePause = () => {
    pauseUpload();
    setIsPaused(true);
  };

  /** Retoma o upload e atualiza estado local */
  const handleResume = () => {
    resumeUpload();
    setIsPaused(false);
  };

  /** Tenta novamente o upload */
  const handleRetry = () => {
    setIsPaused(false);
    setIsRetrying(true);
    retryUpload().finally(() => setIsRetrying(false));
  };

  /** Navega para o modo web (tentar mais tarde) */
  const handleSwitchToWeb = () => {
    window.lexatoAPI.window.switchToWeb();
  };

  /** Reseta o store e navega para nova captura */
  const handleNewCapture = () => {
    reset();
    navigate('pre-capture');
  };

  /** Abre o dashboard web na rota canônica de processamento */
  const handleViewDashboard = () => {
    const evidenceId = captureResult?.captureId;
    if (evidenceId) {
      window.lexatoAPI.window.switchToWeb(`/capturas/${evidenceId}/processando`);
    } else {
      window.lexatoAPI.window.switchToWeb();
    }
  };

  /** Determina qual estado visual renderizar */
  const renderContent = (): React.JSX.Element => {
    // Estado de sucesso (Req 4)
    if (status === 'completed') {
      return (
        <SuccessState
          captureId={captureResult?.captureId ?? ''}
          onNewCapture={handleNewCapture}
          onViewDashboard={handleViewDashboard}
        />
      );
    }

    // Estado de falha persistente — retryCount >= 3 (Req 3.4)
    if (status === 'upload_failed' && retryCount >= 3) {
      return <PersistentFailureState onTryLater={handleSwitchToWeb} />;
    }

    // Estado de erro — retryCount < 3 (Req 3.1)
    if (status === 'upload_failed') {
      return (
        <ErrorState
          errorMessage={error ?? 'Erro desconhecido no upload'}
          isRetrying={isRetrying}
          isOffline={isOffline}
          onRetry={handleRetry}
        />
      );
    }

    // Estado de upload com progresso (Req 2.2, 2.3, 2.4)
    if (status === 'uploading' && uploadProgress !== null) {
      return (
        <UploadingState
          percentage={uploadProgress.percentage}
          bytesUploaded={uploadProgress.bytesUploaded}
          totalBytes={uploadProgress.totalBytes}
          completedParts={uploadProgress.completedParts}
          totalParts={uploadProgress.totalParts}
          isPaused={isPaused}
          uploadSpeedMBs={uploadSpeedMBs}
          onPause={handlePause}
          onResume={handleResume}
        />
      );
    }

    // Estado padrão: preparando upload (Req 2.5)
    return <PreparingState />;
  };

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center bg-background px-6"
      data-testid="processing-page"
    >
        {/* Logo */}
        <img
          src={lexatoLogo}
          alt="Lexato"
          className="h-10 w-auto mb-10 opacity-40"
        />

        {/* Conteúdo dinâmico com aria-live para acessibilidade */}
        <div
          aria-live="polite"
          aria-atomic="true"
          className="w-full max-w-md flex flex-col items-center"
          data-testid="processing-content"
        >
          {renderContent()}
        </div>
      </div>
  );
}
