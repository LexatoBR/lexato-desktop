/**
 * WhatsAppSetupPanel — Painel de detecção e configuração do WhatsApp Desktop.
 *
 * Exibe 4 estados com transições animadas:
 * 1. Loading: skeleton + "Verificando WhatsApp Desktop..."
 * 2. Não instalado: mensagem + link download + "Verificar novamente"
 * 3. Não aberto: mensagem + "Abrir WhatsApp" + polling 3s (máximo 60s) + "Verificar novamente"
 * 4. Detectado: thumbnail da janela + nome + indicador verde
 *
 * Comunicação via window.lexatoAPI.externalApp.*
 *
 * @see Requisito 1.3 — Fluxo específico WhatsApp Desktop
 * @see Requisito 2.1–2.6 — Detecção e validação
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  MessageCircle,
  Download,
  RefreshCw,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Loader2,
  Monitor,
} from 'lucide-react';
import { Button } from './ui/Button';
import { Skeleton } from './ui/Skeleton';

/** Informações da janela do WhatsApp detectada */
interface WindowInfo {
  sourceId: string;
  name: string;
  thumbnail: string;
  appIcon: string | null;
}

type SetupState = 'loading' | 'not_installed' | 'not_running' | 'detected';

interface WhatsAppSetupPanelProps {
  /** Callback quando o WhatsApp é detectado e pronto para captura */
  onReady: (windowInfo: WindowInfo) => void;
}

/** Intervalo de polling para verificar se o WhatsApp abriu (3 segundos) */
const POLL_INTERVAL_MS = 3_000;
/** Tempo máximo de polling (60 segundos) */
const POLL_MAX_MS = 60_000;

export default function WhatsAppSetupPanel({
  onReady,
}: WhatsAppSetupPanelProps): React.JSX.Element {
  const [state, setState] = useState<SetupState>('loading');
  const [windowInfo, setWindowInfo] = useState<WindowInfo | null>(null);
  const [isPolling, setIsPolling] = useState(false);
  const [isOpening, setIsOpening] = useState(false);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollStartRef = useRef<number>(0);
  const mountedRef = useRef(true);

  /** Para o polling ativo */
  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setIsPolling(false);
  }, []);

  /** Verifica instalação e execução do WhatsApp Desktop */
  const checkWhatsApp = useCallback(async () => {
    if (!mountedRef.current) return;
    setState('loading');

    try {
      // 1. Verificar instalação
      const installResult = await window.lexatoAPI.externalApp.checkInstalled();
      if (!mountedRef.current) return;

      if (!installResult.installed) {
        setState('not_installed');
        return;
      }

      // 2. Verificar execução
      const runResult = await window.lexatoAPI.externalApp.checkRunning();
      if (!mountedRef.current) return;

      if (!runResult.running) {
        setState('not_running');
        return;
      }

      // 3. Listar janelas e encontrar WhatsApp
      const windows = await window.lexatoAPI.externalApp.listWindows();
      if (!mountedRef.current) return;

      const whatsappWindow = windows.find((w) =>
        w.name.toLowerCase().includes('whatsapp'),
      );

      if (whatsappWindow) {
        setWindowInfo(whatsappWindow);
        setState('detected');
        onReady(whatsappWindow);
      } else {
        // Processo existe mas janela não encontrada — tratar como não aberto
        setState('not_running');
      }
    } catch {
      // Erro na verificação — tratar como não instalado (fail-safe)
      if (mountedRef.current) {
        setState('not_installed');
      }
    }
  }, [onReady]);

  /** Inicia polling para detectar quando o WhatsApp abre */
  const startPolling = useCallback(() => {
    stopPolling();
    setIsPolling(true);
    pollStartRef.current = Date.now();

    pollTimerRef.current = setInterval(async () => {
      // Verificar timeout máximo
      if (Date.now() - pollStartRef.current > POLL_MAX_MS) {
        stopPolling();
        return;
      }

      try {
        const runResult = await window.lexatoAPI.externalApp.checkRunning();
        if (!mountedRef.current) return;

        if (runResult.running) {
          stopPolling();
          // Verificar janela
          const windows = await window.lexatoAPI.externalApp.listWindows();
          if (!mountedRef.current) return;

          const whatsappWindow = windows.find((w) =>
            w.name.toLowerCase().includes('whatsapp'),
          );

          if (whatsappWindow) {
            setWindowInfo(whatsappWindow);
            setState('detected');
            onReady(whatsappWindow);
          }
        }
      } catch {
        // Erro no polling — continua tentando
      }
    }, POLL_INTERVAL_MS);
  }, [onReady, stopPolling]);

  /** Abre o WhatsApp Desktop e inicia polling */
  const handleOpenWhatsApp = useCallback(async () => {
    setIsOpening(true);
    try {
      await window.lexatoAPI.externalApp.open();
      // Inicia polling após abrir
      startPolling();
    } catch {
      // Erro ao abrir — usuário pode tentar manualmente
    } finally {
      setIsOpening(false);
    }
  }, [startPolling]);

  // Verificação inicial ao montar
  useEffect(() => {
    mountedRef.current = true;
    checkWhatsApp();
    return () => {
      mountedRef.current = false;
      stopPolling();
    };
  }, [checkWhatsApp, stopPolling]);

  // ─── Renderização por estado ──────────────────────────────────

  if (state === 'loading') {
    return (
      <div className="anim-fade-in space-y-4 p-5 rounded-2xl bg-white/[0.02] border border-white/[0.06]">
        <div className="flex items-center gap-3">
          <Loader2 className="h-5 w-5 text-emerald-400 animate-spin" />
          <span className="text-sm text-white/60">
            Verificando WhatsApp Desktop...
          </span>
        </div>
        <div className="space-y-3">
          <Skeleton variant="rect" className="h-16 w-full rounded-xl" />
          <Skeleton variant="text" width="60%" className="h-4" />
          <Skeleton variant="text" width="40%" className="h-3" />
        </div>
      </div>
    );
  }

  if (state === 'not_installed') {
    return (
      <div className="anim-slide-up opacity-0 space-y-4 p-5 rounded-2xl bg-red-500/[0.04] border border-red-500/15">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-xl bg-red-500/10 flex-shrink-0">
            <XCircle className="h-5 w-5 text-red-400" />
          </div>
          <div>
            <h3 className="text-sm font-medium text-white/80">
              WhatsApp Desktop não encontrado
            </h3>
            <p className="text-xs text-white/40 mt-1 leading-relaxed">
              O WhatsApp Desktop precisa estar instalado no seu computador para
              utilizar este modo de captura.
            </p>
          </div>
        </div>

        <div className="flex gap-3">
          <a
            href="https://www.whatsapp.com/download"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-medium text-emerald-400 bg-emerald-500/[0.08] hover:bg-emerald-500/[0.14] border border-emerald-500/20 hover:border-emerald-500/30 transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <Download className="h-3.5 w-3.5" />
            Baixar WhatsApp Desktop
            <ExternalLink className="h-3 w-3 text-emerald-400/50" />
          </a>
          <Button
            variant="secondary"
            onClick={checkWhatsApp}
            className="text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
            Verificar novamente
          </Button>
        </div>
      </div>
    );
  }

  if (state === 'not_running') {
    return (
      <div className="anim-slide-up opacity-0 space-y-4 p-5 rounded-2xl bg-amber-500/[0.04] border border-amber-500/15">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-xl bg-amber-500/10 flex-shrink-0">
            <Monitor className="h-5 w-5 text-amber-400" />
          </div>
          <div>
            <h3 className="text-sm font-medium text-white/80">
              WhatsApp Desktop não está aberto
            </h3>
            <p className="text-xs text-white/40 mt-1 leading-relaxed">
              Abra o WhatsApp Desktop para continuar. A detecção é automática.
            </p>
            {isPolling && (
              <div className="flex items-center gap-2 mt-2">
                <Loader2 className="h-3 w-3 text-amber-400 animate-spin" />
                <span className="text-[10px] text-amber-400/60">
                  Aguardando abertura...
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex gap-3">
          <Button
            variant="primary"
            onClick={handleOpenWhatsApp}
            disabled={isOpening}
            className="text-xs"
          >
            {isOpening ? (
              <>
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                Abrindo...
              </>
            ) : (
              <>
                <MessageCircle className="h-3.5 w-3.5 mr-1.5" />
                Abrir WhatsApp
              </>
            )}
          </Button>
          <Button
            variant="secondary"
            onClick={checkWhatsApp}
            className="text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
            Verificar novamente
          </Button>
        </div>
      </div>
    );
  }

  // state === 'detected'
  return (
    <div className="anim-slide-up opacity-0 space-y-3 p-5 rounded-2xl bg-emerald-500/[0.04] border border-emerald-500/20">
      <div className="flex items-start gap-4">
        {/* Thumbnail da janela */}
        {windowInfo?.thumbnail && (
          <div className="flex-shrink-0 w-32 h-20 rounded-lg overflow-hidden border border-white/[0.08] bg-black/20">
            <img
              src={windowInfo.thumbnail}
              alt="Janela do WhatsApp Desktop"
              className="w-full h-full object-cover"
            />
          </div>
        )}

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 flex-shrink-0" />
            <h3 className="text-sm font-medium text-white/90">
              WhatsApp Desktop detectado
            </h3>
          </div>
          {windowInfo && (
            <p className="text-xs text-white/40 mt-1">
              Janela: {windowInfo.name}
            </p>
          )}
          <div className="mt-2 flex items-center gap-2">
            <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-[10px] text-emerald-400/70">
              Pronto para captura
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
