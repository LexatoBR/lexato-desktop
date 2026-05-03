/**
 * PreviewPage — Página de pré-visualização da captura (Lexato Desktop).
 *
 * Layout inspirado em your-app-domain.example.com:
 * - Área principal com player/imagem maximizado (largura total)
 * - Sidebar permanente à direita com metadados e ações
 * - Para vídeos: player customizado com frames na timeline
 * - Timestamps com milissegundos (MM:SS.mmm) — alinhado com FFmpeg (-ss position.toFixed(3))
 * - Sem marca d'água (watermark removido)
 * - Fullscreen disponível
 *
 * Fluxo: sem prazo de 24h. Se o usuário não confirmar na sessão, a captura é descartada.
 *
 * Acessibilidade:
 * - Navegação por teclado (Tab, Enter, Esc, Space, C, F)
 * - Focus visível, ARIA labels, roles e live regions
 * - Modal com aria-modal e aria-labelledby
 *
 * Valida: Requisitos 10.1–10.7, 13.3–13.5, 25.1–25.4
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { useCaptureStore } from '../stores/capture-store';
import { useFrameStore } from '../stores/frame-store';
import { useCreditsStore } from '../stores/credits-store';
import { useAuthStore } from '../stores/auth-store';
import { useConnectivityStore } from '../stores/connectivity-store';
import { Button } from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import type { NavigationEntry } from '../../shared/types';
import {
  Shield as ShieldIcon,
  Camera as CameraIcon,
  Video as VideoIcon,
  CheckCircle as CheckCircleIcon,
  Trash2 as Trash2Icon,
  AlertTriangle as AlertTriangleIcon,
  Hash as HashIcon,
  Globe as GlobeIcon,
  Upload as UploadIcon,
  Plus as PlusIcon,
  X as XIcon,
  XCircle as XCircleIcon,
  ChevronDown as ChevronDownIcon,
  ChevronRight as ChevronRightIcon,
  ChevronUp as ChevronUpIcon,
  Film as FilmIcon,
  Clock as ClockIcon,
  FileCheck as FileCheckIcon,
  Loader as LoaderIcon,
  Tag as TagIcon,
  User as UserIcon,
  Mail as MailIcon,
  ZoomIn as ZoomInIcon,
  ZoomOut as ZoomOutIcon,
  Maximize2 as FitIcon,
  Copy as CopyIcon,
  Check as CheckIcon,
  Info as InfoIcon,
} from 'lucide-react';
import lexatoLogo from '../assets/lexato-logo.svg';
import { PreviewPageSkeleton } from '../components/preview/PreviewPageSkeleton';

// =============================================================================
// UTILITÁRIOS
// =============================================================================

/**
 * Formata segundos para HH:MM:SS (precisão interna mantida com .mmm para FFmpeg).
 * Exibição no player usa formato sem centésimos conforme solicitado.
 */
function formatTime(secs: number): string {
  if (secs < 0) return '00:00:00';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

/**
 * Formato com milissegundos para dados internos (FFmpeg, payload).
 * Alinhado com o backend que usa position.toFixed(3) para extração de frames.
 */
function formatTimePrecise(secs: number): string {
  if (secs < 0) return '00:00:00.000';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  const ms = Math.round((secs % 1) * 1000);
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
}

/** Formato curto sem milissegundos para exibição compacta */
function formatTimeShort(secs: number): string {
  if (secs < 0) return '0:00';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function truncateUrl(url: string, max = 60): string {
  if (url.length <= max) return url;
  try {
    const u = new URL(url);
    const path = u.pathname.length > 20 ? u.pathname.slice(0, 20) + '...' : u.pathname;
    return u.hostname + path;
  } catch {
    return url.slice(0, max - 3) + '...';
  }
}

/**
 * Calcula o timestamp relativo de uma NavigationEntry a partir do capturedAt ISO.
 * Retorna segundos desde a primeira entrada (índice 0).
 */
function calcNavigationTimestamp(entry: NavigationEntry, firstEntry: NavigationEntry | undefined): number {
  if (!firstEntry) return 0;
  try {
    const t0 = new Date(firstEntry.capturedAt).getTime();
    const t1 = new Date(entry.capturedAt).getTime();
    return Math.max(0, (t1 - t0) / 1000);
  } catch {
    return 0;
  }
}

/** Gera URL do favicon via Google Favicons API a partir de uma URL */
function getFaviconUrl(url: string): string {
  try {
    const hostname = new URL(url).hostname;
    return `https://www.google.com/s2/favicons?domain=${hostname}&sz=16`;
  } catch {
    return '';
  }
}

/** Máscara parcial de CPF para exibição segura: 000.***.***-00 */
export function maskCpf(cpf: string): string {
  const digits = cpf.replace(/\D/g, '');
  if (digits.length !== 11) return cpf;
  return `${digits.slice(0, 3)}.***.***-${digits.slice(9, 11)}`;
}

/** Gera título padrão da evidência com data/hora atual */
function generateDefaultTitle(): string {
  const now = new Date();
  const meses = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const dia = now.getDate().toString().padStart(2, '0');
  const mes = meses[now.getMonth()];
  const ano = now.getFullYear();
  const hora = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `Capturado em ${dia} de ${mes} de ${ano} às ${hora}`;
}

// =============================================================================
// CONSTANTES DOS MODAIS (replicando lógica do web app)
// =============================================================================

/** Texto dos termos de aceite — hash SHA-256 gerado para auditoria */
const TERMS_TEXT = `Ao confirmar esta captura, declaro que:
1. A captura foi realizada por mim ou sob minha supervisão.
2. Autorizo a certificação digital com assinatura ML-DSA-87 e registro em blockchain.
3. Compreendo que 1 crédito será debitado da minha conta.
4. Entendo que a evidência certificada terá validade jurídica conforme Art. 422 do CPC.`;

/** Gera hash SHA-256 dos termos para auditoria */
async function generateTermsHash(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Motivos de descarte aceitos pelo backend */
type DiscardReason = 'QUALITY_ISSUE' | 'WRONG_PAGE' | 'TEST_CAPTURE' | 'OTHER';

const REASON_LABELS: Record<DiscardReason, string> = {
  QUALITY_ISSUE: 'Problema de qualidade',
  WRONG_PAGE: 'Página errada',
  TEST_CAPTURE: 'Captura de teste',
  OTHER: 'Outro motivo',
};

const REASON_DESCRIPTIONS: Record<DiscardReason, string> = {
  QUALITY_ISSUE: 'A imagem está borrada, cortada ou com problemas visuais',
  WRONG_PAGE: 'A página capturada não é a que eu pretendia',
  TEST_CAPTURE: 'Esta foi apenas uma captura de teste',
  OTHER: 'Outro motivo não listado acima',
};

/** Regex para validação do formato CNJ: NNNNNNN-DD.AAAA.J.TR.OOOO */
const CNJ_REGEX = /^\d{7}-\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}$/;

/** Aplica máscara CNJ ao valor digitado */
function applyCnjMask(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 20);
  let masked = '';
  for (let i = 0; i < digits.length; i++) {
    if (i === 7) masked += '-';
    if (i === 9) masked += '.';
    if (i === 13) masked += '.';
    if (i === 14) masked += '.';
    if (i === 16) masked += '.';
    masked += digits[i];
  }
  return masked;
}

const MAX_TITLE_LENGTH = 200;
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 50;
const MAX_NOTES_LENGTH = 1000;

// =============================================================================
// COMPONENTES VISUAIS — BADGES
// =============================================================================

export function IntegrityBadge() {
  return (
    <div className="absolute left-4 top-4 z-30 flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary backdrop-blur-sm anim-scale-in">
      <ShieldIcon className="h-3.5 w-3.5" />
      <span>Integridade verificada</span>
    </div>
  );
}

export function CaptureTypeBadge({ type }: { type: 'screenshot' | 'video' }) {
  return (
    <div className="absolute right-4 top-4 z-30 flex items-center gap-1.5 rounded-full border border-white/20 bg-card px-3 py-1.5 text-xs font-medium text-white/80 anim-scale-in">
      {type === 'screenshot' ? (
        <><CameraIcon className="h-3.5 w-3.5" /><span>Um clique</span></>
      ) : (
        <><VideoIcon className="h-3.5 w-3.5" /><span>Navegação</span></>
      )}
    </div>
  );
}

// =============================================================================
// SIDEBAR — METADADOS
// =============================================================================

function MetadataItem({ icon, label, value, mono, copyable }: {
  icon: React.ReactNode; label: string; value: string; mono?: boolean; copyable?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    if (!value || copied) return;
    const copyPromise = navigator.clipboard.writeText(value);
    toast.promise(copyPromise, {
      loading: 'Copiando...',
      success: 'Copiado para a área de transferência',
      error: 'Não foi possível copiar',
    });
    try {
      await copyPromise;
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Erro já tratado pelo toast.promise
    }
  }, [value, copied]);

  return (
    <div className="flex items-start gap-3 py-2.5 group/meta">
      <div className="mt-0.5 text-primary/60 shrink-0">{icon}</div>
      <div className="min-w-0 flex-1">
        <span className="text-[11px] uppercase tracking-wider text-white/30 font-medium">{label}</span>
        <p className={`mt-0.5 text-sm text-white/80 truncate ${mono ? 'font-mono text-xs' : ''}`}>{value || '—'}</p>
      </div>
      {copyable && value && (
        <button
          type="button"
          onClick={handleCopy}
          className="mt-1 shrink-0 p-1 rounded-md hover:bg-white/[0.06] transition-colors opacity-0 group-hover/meta:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          aria-label={`Copiar ${label}`}
          title={`Copiar ${label}`}
        >
          <div className="relative h-3.5 w-3.5">
            <CopyIcon
              className={`h-3.5 w-3.5 text-white/40 hover:text-white/60 absolute inset-0 transition-all duration-300 ${
                copied ? 'opacity-0 rotate-180' : 'opacity-100 rotate-0'
              }`}
            />
            <CheckIcon
              className={`h-3.5 w-3.5 text-primary absolute inset-0 transition-all duration-300 ${
                copied ? 'opacity-100 rotate-0' : 'opacity-0 -rotate-180'
              }`}
            />
          </div>
        </button>
      )}
    </div>
  );
}


// =============================================================================
// SIDEBAR — TRAIL DE NAVEGAÇÃO (com timestamps exatos)
// =============================================================================

export function NavigationTrail({ entries }: { entries: NavigationEntry[] }) {
  const [expanded, setExpanded] = useState(false);

  if (entries.length === 0) return null;

  const firstEntry = entries[0];
  const firstUrl = firstEntry?.url ?? '';
  const hasMore = entries.length > 1;

  return (
    <div className="border-t border-white/[0.06] pt-3">
      <button
        type="button"
        onClick={() => hasMore && setExpanded(!expanded)}
        className="w-full flex items-center gap-2 text-left hover:bg-white/[0.03] rounded-lg px-2 py-1.5 -mx-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        aria-expanded={expanded}
        disabled={!hasMore}
      >
        <GlobeIcon className="h-3.5 w-3.5 text-primary/60 shrink-0" />
        <div className="min-w-0 flex-1">
          <span className="text-[11px] uppercase tracking-wider text-white/30 font-medium">Navegação</span>
          <p className="text-xs text-white/60 truncate">{truncateUrl(firstUrl, 40)}</p>
        </div>
        {hasMore && (
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-[10px] text-white/20">{entries.length}</span>
            <ChevronRightIcon className={`h-3 w-3 text-white/20 transition-transform duration-200 ${expanded ? 'rotate-90' : 'rotate-0'}`} />
          </div>
        )}
      </button>

      {expanded && hasMore && (
        <div className="mt-1 ml-5 space-y-0 border-l border-white/[0.06] pl-3 anim-slide-down">
          {entries.map((entry, i) => {
            const relativeSeconds = calcNavigationTimestamp(entry, firstEntry);
            return (
              <div key={i} className="flex items-center gap-2 py-1.5">
                <div className={`w-1.5 h-1.5 rounded-full shrink-0 -ml-[0.4375rem] ${i === 0 ? 'bg-primary' : 'bg-white/20'}`} />
                <span className="text-[10px] font-mono text-primary/50 shrink-0 w-[5.5rem] text-right tabular-nums">
                  {formatTime(relativeSeconds)}
                </span>
                <p className="text-[11px] text-white/50 truncate flex-1">{truncateUrl(entry.url, 35)}</p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}


// =============================================================================
// PLAYER DE VÍDEO CUSTOMIZADO COM FRAMES NA TIMELINE + FULLSCREEN
// =============================================================================

interface VideoPlayerProps {
  src: string;
  captureId: string;
  videoDuration: number;
  onTimeUpdate: (time: number) => void;
  currentTime: number;
  /** Sinal de pausa externo — incrementa para pausar o vídeo */
  pauseSignal?: number;
}

function VideoPlayer({ src, captureId: _captureId, videoDuration, onTimeUpdate, currentTime, pauseSignal = 0 }: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [activeTooltipId, setActiveTooltipId] = useState<string | null>(null);
  const [videoLoaded, setVideoLoaded] = useState(false);
  const hideTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Ref para delay de 300ms no tooltip dos marcadores de frame */
  const hideTooltipTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Último valor de currentTime prop processado — evita re-seek desnecessário */
  const lastExternalSeek = useRef(0);

  const { frames, addFrame, removeFrame, canAddFrame, isTimestampTooClose, generateAutoFrames } = useFrameStore();
  const userId = 'desktop-user';

  // Gerar frames automáticos na primeira renderização
  useEffect(() => {
    if (frames.length === 0 && videoDuration > 0) {
      generateAutoFrames(videoDuration, userId);
    }
  }, [videoDuration]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sincronizar vídeo com seeks externos (NavigationTimeline, sidebar).
  // Só aplica quando o valor mudou significativamente E é diferente do último seek processado.
  useEffect(() => {
    if (!videoRef.current) return;
    // Ignora se é o mesmo seek que já processamos
    if (Math.abs(currentTime - lastExternalSeek.current) < 0.01) return;
    // Ignora se o vídeo já está próximo (update veio do próprio onTimeUpdate)
    if (Math.abs(videoRef.current.currentTime - currentTime) < 0.3) return;
    videoRef.current.currentTime = currentTime;
    lastExternalSeek.current = currentTime;
  }, [currentTime]);

  // Pausar quando sinal externo muda (ex: clique em frame na NavigationTimeline)
  useEffect(() => {
    if (pauseSignal > 0 && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
      setIsPlaying(false);
    }
  }, [pauseSignal]);

  // Fullscreen controlado via estado local (CSS-first)

  const duration = videoDuration > 0 ? videoDuration : 0;
  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;

  const togglePlay = useCallback(() => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play();
      setIsPlaying(true);
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
    }
  }, []);

  const seekTo = useCallback((time: number) => {
    if (videoRef.current) {
      videoRef.current.currentTime = time;
      lastExternalSeek.current = time;
      onTimeUpdate(time);
    }
  }, [onTimeUpdate]);

  const skip = useCallback((seconds: number) => {
    if (videoRef.current) {
      const t = Math.max(0, Math.min(duration, videoRef.current.currentTime + seconds));
      seekTo(t);
    }
  }, [duration, seekTo]);

  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => !prev);
  }, []);

  const toggleMute = useCallback(() => {
    if (videoRef.current) {
      const newMuted = !isMuted;
      videoRef.current.muted = newMuted;
      setIsMuted(newMuted);
    }
  }, [isMuted]);

  const handleVolumeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    setVolume(val);
    if (videoRef.current) {
      videoRef.current.volume = val;
      videoRef.current.muted = val === 0;
      setIsMuted(val === 0);
    }
  }, []);

  const handleProgressClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!progressBarRef.current || duration <= 0) return;
    const rect = progressBarRef.current.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(pct * duration);
  }, [duration, seekTo]);

  const handleCaptureFrame = useCallback(() => {
    if (videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
      setIsPlaying(false);
    }
    addFrame(currentTime, userId);
    toast.success(`Frame registrado em ${formatTimePrecise(currentTime)}`);
  }, [currentTime, addFrame]);

  const canCapture = canAddFrame() && !isTimestampTooClose(currentTime);

  // --- Handlers do tooltip dos marcadores de frame (delay 300ms) ---

  /** Exibe tooltip do marcador, cancelando qualquer ocultação pendente */
  const handleMarkerMouseEnter = useCallback((frameId: string) => {
    if (hideTooltipTimeoutRef.current) {
      clearTimeout(hideTooltipTimeoutRef.current);
      hideTooltipTimeoutRef.current = null;
    }
    setActiveTooltipId(frameId);
  }, []);

  /** Agenda ocultação do tooltip com delay de 300ms */
  const handleMarkerMouseLeave = useCallback(() => {
    hideTooltipTimeoutRef.current = setTimeout(() => {
      setActiveTooltipId(null);
      hideTooltipTimeoutRef.current = null;
    }, 300);
  }, []);

  /** Toggle do tooltip por clique no marcador */
  const handleMarkerClick = useCallback((frameId: string) => {
    setActiveTooltipId((prev) => (prev === frameId ? null : frameId));
    // Limpa timeout pendente ao clicar
    if (hideTooltipTimeoutRef.current) {
      clearTimeout(hideTooltipTimeoutRef.current);
      hideTooltipTimeoutRef.current = null;
    }
  }, []);

  // Limpar timeout do tooltip ao desmontar
  useEffect(() => {
    return () => {
      if (hideTooltipTimeoutRef.current) clearTimeout(hideTooltipTimeoutRef.current);
    };
  }, []);

  // Auto-hide controles
  const resetTimer = useCallback(() => {
    setShowControls(true);
    if (hideTimeout.current) clearTimeout(hideTimeout.current);
    if (isPlaying) {
      hideTimeout.current = setTimeout(() => setShowControls(false), 3000);
    }
  }, [isPlaying]);

  useEffect(() => {
    if (!isPlaying) {
      setShowControls(true);
      if (hideTimeout.current) clearTimeout(hideTimeout.current);
    }
  }, [isPlaying]);

  useEffect(() => {
    return () => { if (hideTimeout.current) clearTimeout(hideTimeout.current); };
  }, []);

  // Atalhos de teclado
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      switch (e.key) {
        case ' ':
        case 'k': e.preventDefault(); togglePlay(); break;
        case 'ArrowLeft': e.preventDefault(); skip(-5); break;
        case 'ArrowRight': e.preventDefault(); skip(5); break;
        case 'j': e.preventDefault(); skip(-10); break;
        case 'l': e.preventDefault(); skip(10); break;
        case 'f':
        case 'F': e.preventDefault(); toggleFullscreen(); break;
        case 'Escape':
          e.preventDefault();
          if (isFullscreen) setIsFullscreen(false);
          break;
        case 'm':
        case 'M': e.preventDefault(); toggleMute(); break;
        case 'c':
        case 'C':
          e.preventDefault();
          if (canCapture) handleCaptureFrame();
          break;
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [togglePlay, skip, toggleFullscreen, toggleMute, canCapture, handleCaptureFrame, isFullscreen]);

  // Bloco de controles reutilizável — sempre renderizado como overlay sobre o vídeo
  const renderControls = () => (
    <div className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-4 pb-3 pt-10 transition-opacity ${showControls || !isPlaying ? 'duration-200 opacity-100' : 'duration-500 opacity-0 pointer-events-none'}`}>
        {/* Timeline com marcadores de frames */}
        <div className="mb-3 relative">
          <div
            ref={progressBarRef}
            className="group/bar relative h-1.5 w-full cursor-pointer rounded-full bg-white/20 transition-all hover:h-2.5"
            onClick={handleProgressClick}
          >
            {/* Progresso */}
            <div className="pointer-events-none absolute inset-0 h-full rounded-full bg-primary transition-all origin-left"
              style={{ transform: `scaleX(${progressPct / 100})` }} />

            {/* Scrubber */}
            <div className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary shadow-lg shadow-primary/50 transition-all group-hover/bar:scale-110 z-20"
              style={{ left: `${progressPct}%` }} />

            {/* Marcadores de frames na timeline — com delay de 300ms no tooltip */}
            {frames.map((frame, idx) => {
              const pct = duration > 0 ? (frame.timestamp / duration) * 100 : 0;
              const isTooltipOpen = activeTooltipId === frame.id;
              return (
                <div key={frame.id} className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-10 p-2"
                  style={{ left: `${pct}%` }}
                  onMouseEnter={() => handleMarkerMouseEnter(frame.id)}
                  onMouseLeave={handleMarkerMouseLeave}
                >
                  <button
                    className={`rounded-full transition-all duration-200 hover:scale-150 focus-visible:ring-2 focus-visible:ring-ring ${
                      frame.isAutomatic
                        ? 'h-2 w-2 bg-black/60 border border-white/30 hover:bg-black'
                        : 'h-2.5 w-2.5 bg-black border border-white/40 hover:bg-black'
                    }`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleMarkerClick(frame.id);
                      // Pausar e ir ao frame exato para preview da captura
                      if (videoRef.current && !videoRef.current.paused) {
                        videoRef.current.pause();
                        setIsPlaying(false);
                      }
                      seekTo(frame.timestamp);
                    }}
                    title=""
                  />
                  {/* Tooltip rico — cancela hide ao receber hover */}
                  {isTooltipOpen && (
                    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-48 rounded-lg bg-card border border-white/10 p-2.5 shadow-xl text-xs z-30"
                      onClick={(e) => e.stopPropagation()}
                      onMouseEnter={() => handleMarkerMouseEnter(frame.id)}
                      onMouseLeave={handleMarkerMouseLeave}>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="font-medium text-white">Frame #{idx + 1}</span>
                        {frame.isAutomatic && <span className="text-[9px] text-white/30 bg-white/[0.06] px-1 py-0.5 rounded">auto</span>}
                      </div>
                      <div className="space-y-1 text-white/50">
                        <p><span className="text-white/30">Tempo:</span> {formatTimePrecise(frame.timestamp)}</p>
                        <p><span className="text-white/30">Selecionado:</span> {new Date(frame.selectedAt).toLocaleTimeString('pt-BR')}</p>
                      </div>
                      <button
                        onClick={(e) => { e.stopPropagation(); removeFrame(frame.id); setActiveTooltipId(null); }}
                        className="mt-2 w-full flex items-center justify-center gap-1 px-2 py-1 rounded-md bg-red-500/10 border border-red-500/20 text-red-400 hover:bg-red-500/20 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
                        <Trash2Icon className="h-3 w-3" /> Remover
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-[10px] text-white/20 mt-1 font-mono">
            <span>{formatTime(0)}</span>
            <span>{formatTime(duration)}</span>
          </div>
        </div>

        {/* Botões de controle */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {/* Skip back */}
            <button onClick={() => skip(-10)} title="Voltar 10s (J)"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/80 transition-all hover:bg-white/20 hover:text-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M1 4v6h6M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
            </button>

            {/* Play/Pause */}
            <button onClick={togglePlay} title={isPlaying ? 'Pausar (Space)' : 'Reproduzir (Space)'}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-background shadow-lg shadow-primary/30 transition-transform duration-150 hover:scale-110 active:scale-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              {isPlaying ? (
                <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>
              ) : (
                <svg className="h-5 w-5 ml-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
              )}
            </button>

            {/* Skip forward */}
            <button onClick={() => skip(10)} title="Avançar 10s (L)"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/80 transition-all hover:bg-white/20 hover:text-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M23 4v6h-6M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>

            {/* Volume */}
            <div className="flex items-center gap-1 group/vol">
              <button onClick={toggleMute} title={isMuted ? 'Ativar som (M)' : 'Silenciar (M)'}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/80 transition-all hover:bg-white/20 hover:text-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
                {isMuted || volume === 0 ? (
                  <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>
                ) : volume < 0.5 ? (
                  <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
                ) : (
                  <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
                )}
              </button>
              <input type="range" min="0" max="1" step="0.05" value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                className="w-0 group-hover/vol:w-16 transition-all duration-200 accent-primary h-1 cursor-pointer opacity-0 group-hover/vol:opacity-100"
                aria-label="Volume" />
            </div>

            {/* Tempo */}
            <div className="flex items-center gap-1.5 rounded-md bg-black/40 px-2.5 py-1 ml-1">
              <span className="font-mono text-sm font-medium text-white tabular-nums">{formatTime(currentTime)}</span>
              <span className="text-white/40">/</span>
              <span className="font-mono text-sm text-white/50 tabular-nums">{formatTime(duration)}</span>
            </div>

            {/* Separador */}
            <div className="h-5 w-px bg-white/15 mx-1" />

            {/* Botão de captura de frame */}
            <button onClick={handleCaptureFrame} disabled={!canCapture}
              title={canCapture ? `Marcar frame em ${formatTime(currentTime)} (C)` : 'Limite atingido ou timestamp próximo'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 disabled:opacity-30 disabled:cursor-not-allowed transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              <PlusIcon className="h-3.5 w-3.5" />
              <span>Frame</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {/* Contador de frames */}
            {frames.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs text-white/40">
                <FilmIcon className="h-3.5 w-3.5 text-primary/50" />
                <span className="font-mono">{frames.length}/100</span>
              </div>
            )}

            {/* Fullscreen */}
            <button onClick={toggleFullscreen} title={isFullscreen ? 'Sair da tela cheia (F)' : 'Tela cheia (F)'}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/80 transition-all hover:bg-white/20 hover:text-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              {isFullscreen ? (
                <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>
              ) : (
                <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
              )}
            </button>
          </div>
        </div>

        {/* Barra de atalhos de teclado */}
        <div className="flex items-center justify-center gap-4 mt-2 text-[10px] text-white/25">
          <span><kbd className="px-1 py-0.5 rounded bg-white/10 text-white/40 font-mono">Space</kbd> Play/Pause</span>
          <span><kbd className="px-1 py-0.5 rounded bg-white/10 text-white/40 font-mono">J</kbd>/<kbd className="px-1 py-0.5 rounded bg-white/10 text-white/40 font-mono">L</kbd> -10s/+10s</span>
          <span><kbd className="px-1 py-0.5 rounded bg-white/10 text-white/40 font-mono">C</kbd> Frame</span>
          <span><kbd className="px-1 py-0.5 rounded bg-white/10 text-white/40 font-mono">F</kbd> Tela cheia</span>
          <span><kbd className="px-1 py-0.5 rounded bg-white/10 text-white/40 font-mono">M</kbd> Mudo</span>
        </div>
    </div>
  );

  return (
    <div
      ref={containerRef}
      className={`group transition-all duration-300 ${isFullscreen ? 'fixed inset-0 z-50 bg-black flex flex-col' : 'w-full flex flex-col'}`}
      onMouseMove={resetTimer}
      onMouseEnter={() => setShowControls(true)}
      onMouseLeave={() => isPlaying && setShowControls(false)}
    >
      {/* Área do vídeo */}
      <div className={`relative ${isFullscreen ? 'flex-1 flex items-center justify-center' : 'flex-1 min-h-0 flex items-center justify-center bg-black'}`}>
        <div className="pointer-events-none absolute inset-0 z-10 ring-1 ring-inset ring-primary/10" />

        <video
          ref={videoRef}
          src={src}
          className={`max-h-full max-w-full object-contain cursor-pointer bg-black`}
          data-testid="preview-video"
          preload="metadata"
          playsInline
          controlsList="nodownload nofullscreen noremoteplayback"
          disablePictureInPicture
          onLoadedData={() => setVideoLoaded(true)}
          onTimeUpdate={() => {
            if (videoRef.current) onTimeUpdate(videoRef.current.currentTime);
          }}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          onClick={togglePlay}
          onContextMenu={(e) => e.preventDefault()}
        >
          <track kind="captions" />
        </video>

        {/* Skeleton de carregamento do vídeo */}
        {!videoLoaded && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-[#0a0a0c] z-20">
            {/* Ícone de vídeo com pulso */}
            <div className="relative">
              <div className="w-16 h-16 rounded-2xl bg-primary/[0.08] border border-primary/20 flex items-center justify-center">
                <svg className="h-7 w-7 text-primary/60" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="m15.75 10.5 4.72-4.72a.75.75 0 0 1 1.28.53v11.38a.75.75 0 0 1-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 0 0 2.25-2.25v-9a2.25 2.25 0 0 0-2.25-2.25h-9A2.25 2.25 0 0 0 2.25 7.5v9a2.25 2.25 0 0 0 2.25 2.25Z" />
                </svg>
              </div>
              <div className="absolute inset-0 rounded-2xl border border-primary/10 animate-ping" style={{ animationDuration: '2s' }} />
            </div>
            <div className="text-center space-y-1.5">
              <p className="text-sm font-medium text-white/70">Carregando vídeo</p>
              <p className="text-xs text-white/30">Preparando a prévia da captura...</p>
            </div>
            <svg className="animate-spin h-5 w-5 text-primary/50" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
          </div>
        )}

        {/* Play overlay quando pausado */}
        {!isPlaying && (
          <button onClick={togglePlay}
            className="absolute inset-0 flex items-center justify-center bg-black/10 transition-opacity hover:bg-black/20 z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-primary/80 shadow-lg shadow-primary/30 transition-transform duration-150 hover:scale-110 active:scale-90 animate-pulse-subtle">
              <svg className="h-9 w-9 text-background ml-1" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
            </div>
          </button>
        )}

        {/* Controles overlay — auto-hide quando o mouse fica parado */}
        {renderControls()}
      </div>
    </div>
  );
}


// =============================================================================
// TIMELINE DE NAVEGAÇÃO (abaixo do vídeo, estilo accordion)
// =============================================================================

interface NavigationTimelineProps {
  entries: NavigationEntry[];
  frames: ReturnType<typeof useFrameStore.getState>['frames'];
  onSeek: (t: number) => void;
  /** Seek + pausa — usado ao clicar em frames para preview exato */
  onSeekAndPause: (t: number) => void;
  onRemoveFrame: (id: string) => void;
}

function NavigationTimeline({ entries, frames, onSeek, onSeekAndPause, onRemoveFrame }: NavigationTimelineProps) {
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  if (entries.length === 0) return null;

  const firstEntry = entries[0];

  // Agrupa frames entre navegações
  const getFramesBetween = (startSec: number, endSec: number) => {
    return frames.filter((f) => f.timestamp >= startSec && f.timestamp < endSec);
  };

  return (
    <div className="shrink-0 w-full border-t border-white/[0.06] bg-card/50">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full px-4 py-2 flex items-center gap-2 text-[11px] uppercase tracking-wider text-white/30 font-medium hover:bg-white/[0.03] transition-colors"
      >
        <GlobeIcon className="h-3.5 w-3.5 text-primary/50" />
        <span>Timeline de navegação</span>
        <span className="text-white/15 ml-auto font-mono">{entries.length} páginas</span>
        {isOpen
          ? <ChevronDownIcon className="h-3.5 w-3.5 text-white/30 ml-2" />
          : <ChevronRightIcon className="h-3.5 w-3.5 text-white/30 ml-2" />
        }
      </button>
      {isOpen && (
        <>
      {frames.length > 0 && (
        <div className="mx-4 mb-2 flex items-start gap-2 rounded-lg border border-primary/10 bg-primary/[0.04] px-3 py-2">
          <FilmIcon className="h-3.5 w-3.5 text-primary/40 mt-0.5 shrink-0" />
          <p className="text-[11px] text-white/40 leading-relaxed">
            Os <span className="text-primary/70 font-medium">{frames.length} marcadores</span> indicam os frames que serão extraídos como capturas de tela e adicionados ao PDF da certificação.
          </p>
        </div>
      )}
      <div className="max-h-48 overflow-y-auto">
        {entries.map((entry, i) => {
          const relSec = calcNavigationTimestamp(entry, firstEntry);
          const nextEntry = entries[i + 1];
          const nextSec = nextEntry ? calcNavigationTimestamp(nextEntry, firstEntry) : Infinity;
          const entryFrames = getFramesBetween(relSec, nextSec);
          const isExpanded = expandedIdx === i;
          const faviconSrc = getFaviconUrl(entry.url);

          return (
            <div key={i} className="border-t border-white/[0.04]">
              <button
                type="button"
                onClick={() => { setExpandedIdx(isExpanded ? null : i); onSeek(relSec); }}
                className="w-full flex items-center gap-2.5 px-4 py-2 text-left hover:bg-white/[0.03] transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                {/* Thumbnail ou Favicon */}
                <div className="w-8 h-6 shrink-0 rounded overflow-hidden bg-white/5 flex items-center justify-center border border-white/[0.06]">
                  {entry.thumbnail ? (
                    <img src={entry.thumbnail} alt="" className="w-full h-full object-cover" />
                  ) : faviconSrc ? (
                    <img src={faviconSrc} alt="" className="w-4 h-4" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                  ) : (
                    <GlobeIcon className="h-3 w-3 text-white/20" />
                  )}
                </div>

                {/* Info: título da página + URL completa */}
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-white/70 truncate">{entry.pageTitle || truncateUrl(entry.url, 60)}</p>
                  <p className="text-[10px] text-white/30 truncate" title={entry.url}>{entry.url}</p>
                </div>

                {/* Timestamp + frames count */}
                <span className="text-[10px] font-mono text-primary/50 shrink-0 tabular-nums">{formatTime(relSec)}</span>
                {entryFrames.length > 0 && (
                  <span className="text-[9px] text-white/20 bg-white/[0.04] px-1.5 py-0.5 rounded-full shrink-0">{entryFrames.length} frames</span>
                )}
                {isExpanded
                  ? <ChevronDownIcon className="h-3 w-3 text-white/20 shrink-0" />
                  : <ChevronRightIcon className="h-3 w-3 text-white/20 shrink-0" />
                }
              </button>

              {/* Frames expandidos */}
              {isExpanded && entryFrames.length > 0 && (
                <div className="bg-white/[0.02] border-t border-white/[0.04] px-4 py-1.5">
                  {entryFrames.map((frame, fi) => (
                    <div key={frame.id}
                      className="flex items-center gap-2 py-1 rounded hover:bg-white/[0.03] px-2 -mx-2 cursor-pointer group"
                      onClick={() => onSeekAndPause(frame.timestamp)}>
                      <div className={`w-2 h-2 rounded-full shrink-0 ${frame.isAutomatic ? 'bg-black/60 border border-white/20' : 'bg-black border border-white/30'}`} />
                      <span className="text-[10px] text-white/30 font-mono w-4 text-right">{fi + 1}</span>
                      <span className="text-[10px] font-mono text-white/50 tabular-nums">{formatTimePrecise(frame.timestamp)}</span>
                      {frame.isAutomatic && <span className="text-[8px] text-white/15 bg-white/[0.04] px-1 rounded">auto</span>}
                      <button
                        onClick={(e) => { e.stopPropagation(); onRemoveFrame(frame.id); }}
                        className="ml-auto opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-red-500/10 text-white/20 hover:text-red-400 transition-all focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                        title="Excluir seleção de frame"
                        aria-label={`Excluir seleção do frame em ${formatTimePrecise(frame.timestamp)}`}>
                        <Trash2Icon className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {isExpanded && entryFrames.length === 0 && (
                <div className="bg-white/[0.02] border-t border-white/[0.04] px-4 py-2">
                  <p className="text-[10px] text-white/20 italic">Nenhum frame neste trecho</p>
                </div>
              )}
            </div>
          );
        })}
      </div>
        </>
      )}
    </div>
  );
}


// =============================================================================
// SIDEBAR — ACCORDION DE CATALOGAÇÃO
// =============================================================================

interface SidebarCatalogAccordionProps {
  defaultTitle: string;
  catalogTitle: string;
  setCatalogTitle: (v: string) => void;
  tags: string[];
  setTags: (v: string[] | ((prev: string[]) => string[])) => void;
  caseNumber: string;
  setCaseNumber: (v: string) => void;
  notes: string;
  setNotes: (v: string) => void;
}

function SidebarCatalogAccordion({
  defaultTitle, catalogTitle, setCatalogTitle, tags, setTags, caseNumber, setCaseNumber, notes, setNotes,
}: SidebarCatalogAccordionProps) {
  const [open, setOpen] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [cnjError, setCnjError] = useState('');

  const addTag = useCallback((value: string) => {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed || trimmed.length > MAX_TAG_LENGTH || tags.length >= MAX_TAGS || tags.includes(trimmed)) return;
    setTags((prev: string[]) => [...prev, trimmed]);
    setTagInput('');
  }, [tags, setTags]);

  const removeTag = useCallback((index: number) => {
    setTags((prev: string[]) => prev.filter((_, i) => i !== index));
  }, [setTags]);

  const handleTagKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(tagInput); }
    if (e.key === 'Backspace' && !tagInput && tags.length > 0) removeTag(tags.length - 1);
  }, [tagInput, tags, addTag, removeTag]);

  const handleCaseNumberChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const masked = applyCnjMask(e.target.value);
    setCaseNumber(masked);
    setCnjError(masked && masked.length === 25 && !CNJ_REGEX.test(masked) ? 'Formato inválido' : '');
  }, [setCaseNumber]);

  return (
    <div className="border-t border-white/[0.06] mt-2">
      <button type="button" onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between py-2.5 text-left hover:bg-white/[0.03] rounded-lg px-1 -mx-1 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        <div className="flex items-center gap-2">
          <TagIcon className="h-3.5 w-3.5 text-primary/60" />
          <span className="text-[11px] uppercase tracking-wider text-white/30 font-medium">Catalogação</span>
        </div>
        {open ? <ChevronUpIcon className="h-3 w-3 text-white/20" /> : <ChevronDownIcon className="h-3 w-3 text-white/20" />}
      </button>

      {open && (
        <div className="space-y-3 pb-2">
          {/* Título pré-preenchido */}
          <div className="space-y-1">
            <label htmlFor="sidebar-title" className="text-[10px] text-white/40 font-medium">Título</label>
            <div className="relative">
              <input id="sidebar-title" type="text" value={catalogTitle}
                onChange={(e) => setCatalogTitle(e.target.value.slice(0, MAX_TITLE_LENGTH))}
                placeholder={defaultTitle}
                className="w-full rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-white placeholder:text-white/20 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/20 pr-7" />
              {catalogTitle && (
                <button type="button" onClick={() => setCatalogTitle('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-white/20 hover:text-white/50 focus-visible:ring-2 focus-visible:ring-ring rounded">
                  <XIcon className="h-3 w-3" />
                </button>
              )}
            </div>
            <p className="text-right text-[9px] text-white/20">{catalogTitle.length}/{MAX_TITLE_LENGTH}</p>
          </div>

          {/* Tags */}
          <div className="space-y-1">
            <label htmlFor="sidebar-tags" className="text-[10px] text-white/40 font-medium">Tags ({tags.length}/{MAX_TAGS})</label>
            <div className="flex min-h-[30px] flex-wrap items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-1 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary/20">
              {tags.map((tag, i) => (
                <span key={tag} className="inline-flex items-center gap-0.5 rounded bg-primary/10 border border-primary/20 px-1.5 py-0.5 text-[10px] text-primary">
                  {tag}
                  <button type="button" onClick={() => removeTag(i)} className="text-primary/50 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring rounded"><XIcon className="h-2.5 w-2.5" /></button>
                </span>
              ))}
              <input id="sidebar-tags" type="text" value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={handleTagKeyDown}
                onBlur={() => { if (tagInput.trim()) addTag(tagInput); }}
                placeholder={tags.length === 0 ? 'Enter para adicionar' : ''}
                disabled={tags.length >= MAX_TAGS}
                className="min-w-[60px] flex-1 border-none bg-transparent text-[10px] text-white outline-none placeholder:text-white/20" />
            </div>
          </div>

          {/* CNJ */}
          <div className="space-y-1">
            <label htmlFor="sidebar-cnj" className="text-[10px] text-white/40 font-medium">Processo (CNJ)</label>
            <input id="sidebar-cnj" type="text" value={caseNumber}
              onChange={handleCaseNumberChange}
              placeholder="NNNNNNN-DD.AAAA.J.TR.OOOO"
              className={`w-full rounded-md border px-2.5 py-1.5 text-xs text-white placeholder:text-white/20 focus:outline-none focus:ring-1 ${
                cnjError ? 'border-red-500/50 bg-red-500/5 focus:ring-red-500/20' : 'border-white/10 bg-white/5 focus:border-primary focus:ring-primary/20'
              }`} />
            {cnjError && <p className="text-[9px] text-red-400">{cnjError}</p>}
          </div>

          {/* Notas */}
          <div className="space-y-1">
            <label htmlFor="sidebar-notes" className="text-[10px] text-white/40 font-medium">Notas</label>
            <textarea id="sidebar-notes" value={notes}
              onChange={(e) => setNotes(e.target.value.slice(0, MAX_NOTES_LENGTH))}
              placeholder="Observações..." rows={2}
              className="w-full resize-none rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-white placeholder:text-white/20 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/20" />
            <p className="text-right text-[9px] text-white/20">{notes.length}/{MAX_NOTES_LENGTH}</p>
          </div>
        </div>
      )}
    </div>
  );
}


// =============================================================================
// SIDEBAR — ACCORDION DE RESPONSÁVEL PELA CAPTURA
// =============================================================================

function SidebarResponsibleAccordion() {
  const user = useAuthStore((s) => s.user);
  const [open, setOpen] = useState(false);

  return (
    <div className="border-t border-white/[0.06]">
      <button type="button" onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between py-2.5 text-left hover:bg-white/[0.03] rounded-lg px-1 -mx-1 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        <div className="flex items-center gap-2">
          <UserIcon className="h-3.5 w-3.5 text-primary/60" />
          <span className="text-[11px] uppercase tracking-wider text-white/30 font-medium">Responsável pela Captura</span>
        </div>
        {open ? <ChevronUpIcon className="h-3 w-3 text-white/20" /> : <ChevronDownIcon className="h-3 w-3 text-white/20" />}
      </button>

      {open && (
        <div className="space-y-2 pb-2">
          {/* Nome */}
          <div className="flex items-center gap-2 px-1">
            <UserIcon className="h-3 w-3 text-white/20 shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="text-[9px] text-white/25 uppercase tracking-wider">Nome</span>
              <p className="text-xs text-white/70 truncate">{user?.fullName || '—'}</p>
            </div>
          </div>

          {/* Email */}
          <div className="flex items-center gap-2 px-1">
            <MailIcon className="h-3 w-3 text-white/20 shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="text-[9px] text-white/25 uppercase tracking-wider">Email</span>
              <p className="text-xs text-white/70 truncate font-mono">{user?.email || '—'}</p>
            </div>
          </div>

          {/* ID do usuário */}
          <div className="flex items-center gap-2 px-1">
            <HashIcon className="h-3 w-3 text-white/20 shrink-0" />
            <div className="min-w-0 flex-1">
              <span className="text-[9px] text-white/25 uppercase tracking-wider">ID</span>
              <p className="text-[10px] text-white/40 truncate font-mono">{user?.userId || '—'}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


// =============================================================================
// SIDEBAR — LISTA DE FRAMES (compacta, com milissegundos)
// =============================================================================

function FrameList({ onSeek }: { onSeek: (t: number) => void }) {
  const { frames, removeFrame } = useFrameStore();

  if (frames.length === 0) return null;

  return (
    <div className="border-t border-white/[0.06] pt-3">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5">
          <FilmIcon className="h-3.5 w-3.5 text-primary/60" />
          <span className="text-[11px] uppercase tracking-wider text-white/30 font-medium">Frames</span>
        </div>
        <span className="text-[10px] text-white/20 font-mono">{frames.length}/100</span>
      </div>
      <div className="max-h-40 overflow-y-auto space-y-0.5">
        {frames.map((frame, i) => (
          <div key={frame.id}
            className="flex items-center gap-2 px-2 py-1 rounded-md hover:bg-white/[0.04] transition-colors group cursor-pointer"
            onClick={() => onSeek(frame.timestamp)}
          >
            <span className="text-[9px] text-white/15 font-mono w-4 text-right shrink-0">{i + 1}</span>
            <ClockIcon className="h-3 w-3 text-white/20 shrink-0" />
            <span className="text-[11px] font-mono text-white/60 flex-1 tabular-nums">{formatTime(frame.timestamp)}</span>
            {frame.isAutomatic && (
              <span className="text-[9px] text-white/15 bg-white/[0.04] px-1 py-0.5 rounded">auto</span>
            )}
            <button
              onClick={(e) => { e.stopPropagation(); removeFrame(frame.id); }}
              className="p-0.5 rounded text-white/25 hover:bg-red-500/10 hover:text-red-400 transition-all focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`Remover frame em ${formatTime(frame.timestamp)}`}
            >
              <Trash2Icon className="h-3 w-3" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// =============================================================================
// MODAL DE CONFIRMAÇÃO (replica lógica do web app)
// =============================================================================

interface ConfirmationModalProps {
  open: boolean;
  onClose: () => void;
  captureType: 'screenshot' | 'video';
  captureMode: string | null;
  framePayload?: ReturnType<typeof useFrameStore.getState>['generatePayload'] extends () => infer R ? R : never;
  onConfirm: (termsHash: string) => Promise<void>;
}

function ConfirmationModal({ open, onClose, captureType, captureMode, framePayload, onConfirm }: ConfirmationModalProps) {
  const { balance } = useCreditsStore();
  const dialogRef = useRef<HTMLDivElement>(null);

  // Estado principal
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const hasEnoughCredits = balance >= 1;

  // Reset ao abrir + captura foco anterior (Req 8.4)
  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setTermsAccepted(false);
      setIsConfirming(false);
      setError(null);
      setIsClosing(false);
    }
  }, [open]);

  /** Dispara animação de fechamento antes de chamar onClose */
  const handleAnimatedClose = useCallback(() => {
    if (isConfirming) return;
    setIsClosing(true);
    setTimeout(() => {
      previousFocusRef.current?.focus();
      onClose();
    }, 200);
  }, [isConfirming, onClose]);

  // Focus trap + Esc com retorno de foco (Req 8.4)
  useEffect(() => {
    if (!open || isClosing) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isConfirming) handleAnimatedClose();
    };
    document.addEventListener('keydown', handleKey);
    if (dialogRef.current) {
      const firstBtn = dialogRef.current.querySelector('button, input');
      (firstBtn as HTMLElement)?.focus();
    }
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, isConfirming, isClosing, handleAnimatedClose]);

  // Confirmação principal
  const handleConfirm = async () => {
    if (!termsAccepted || !hasEnoughCredits || isConfirming) return;

    setIsConfirming(true);
    setError(null);

    try {
      const termsHash = await generateTermsHash(TERMS_TEXT);
      await onConfirm(termsHash);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao confirmar captura. Tente novamente.');
      setIsConfirming(false);
    }
  };

  if (!open) return null;

  return createPortal(
    <div className={`fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 ${isClosing ? 'anim-fade-out' : 'anim-fade-in'}`}
      role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title" data-testid="confirmation-modal">
      <div ref={dialogRef} className={`bg-card border border-white/10 rounded-2xl max-w-lg w-full mx-4 shadow-2xl max-h-[90vh] overflow-y-auto ${isClosing ? 'anim-scale-out' : 'anim-scale-in'}`}>
        {/* Header */}
        <div className="px-6 pt-6 pb-4">
          <div className="flex items-center gap-3 mb-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 border border-primary/20">
              <FileCheckIcon className="h-5 w-5 text-primary" />
            </div>
            <h2 id="confirm-dialog-title" className="text-lg font-semibold text-white">Confirmar Captura</h2>
          </div>
          <p className="text-sm text-white/50">Revise os detalhes e confirme a certificação digital desta evidência.</p>
        </div>

        <div className="px-6 space-y-4">
          {/* Resumo de custo */}
          <div className="flex items-start gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10">
              <FileCheckIcon className="h-4 w-4 text-primary" />
            </div>
            <div className="space-y-1 text-sm">
              <p className="font-medium text-primary">1 crédito será debitado</p>
              <p className="text-white/50">
                Tipo: {captureMode === 'whatsapp_desktop' ? 'Captura WhatsApp Desktop' : captureType === 'video' ? 'Captura com navegação' : 'Captura em um clique'} | Saldo: {balance} créditos
              </p>
            </div>
          </div>

          {/* Aviso de créditos insuficientes */}
          {!hasEnoughCredits && (
            <div className="flex items-start gap-3 rounded-xl border border-red-500/20 bg-red-500/5 p-4">
              <AlertTriangleIcon className="h-5 w-5 shrink-0 text-red-400" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-red-400">Créditos insuficientes</p>
                <p className="text-xs text-white/50">Você precisa de 1 crédito, mas possui apenas {balance}.</p>
              </div>
            </div>
          )}

          {/* Frame payload info para vídeos */}
          {captureType === 'video' && framePayload && (
            <div className="rounded-xl border border-white/10 bg-white/5 p-3">
              <p className="text-xs text-white/50">
                {framePayload.selectedTimestamps.length} frames selecionados ({framePayload.extractionMode})
              </p>
            </div>
          )}

          {/* Termos */}
          <div className="rounded-xl border border-white/10 bg-white/5 p-4">
            <p className="mb-3 text-xs leading-relaxed text-white/60 whitespace-pre-line">{TERMS_TEXT}</p>
            <label className="flex cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                disabled={isConfirming}
                className="h-4 w-4 rounded border-white/20 bg-white/5 accent-primary"
                data-testid="terms-checkbox"
              />
              <span className="text-sm text-white/70">Li e aceito os termos acima</span>
            </label>
          </div>

          {/* Erro */}
          {error && (
            <div className="flex items-start gap-3 rounded-xl border border-red-500/20 bg-red-500/5 p-4">
              <XCircleIcon className="h-5 w-5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-3 px-6 py-5">
          <Button variant="secondary" onClick={handleAnimatedClose} disabled={isConfirming}>
            Cancelar
          </Button>
          <Button
            variant="primary"
            onClick={handleConfirm}
            disabled={!termsAccepted || !hasEnoughCredits}
            isLoading={isConfirming}
            loadingText="Certificando..."
            leftIcon={<FileCheckIcon className="h-4 w-4" />}
            data-testid="confirm-approve-button"
            className="shadow-lg shadow-primary/20 font-semibold"
          >
            Aprovar e Certificar
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}


// =============================================================================
// MODAL DE DESCARTE (replica lógica do web app)
// =============================================================================

interface DiscardModalProps {
  open: boolean;
  onClose: () => void;
  onDiscard: (reason?: string, comment?: string) => Promise<void>;
}

function DiscardModal({ open, onClose, onDiscard }: DiscardModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState<DiscardReason | ''>('');
  const [comment, setComment] = useState('');
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Reset ao abrir + captura foco anterior (Req 8.4)
  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setReason('');
      setComment('');
      setIsDiscarding(false);
      setError(null);
      setIsSuccess(false);
      setIsClosing(false);
    }
  }, [open]);

  /** Dispara animação de fechamento antes de chamar onClose */
  const handleAnimatedClose = useCallback(() => {
    if (isDiscarding) return;
    setIsClosing(true);
    setTimeout(() => {
      previousFocusRef.current?.focus();
      onClose();
    }, 200);
  }, [isDiscarding, onClose]);

  // Focus trap + Esc com retorno de foco (Req 8.4)
  useEffect(() => {
    if (!open || isClosing) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDiscarding) handleAnimatedClose();
    };
    document.addEventListener('keydown', handleKey);
    if (dialogRef.current) {
      const firstBtn = dialogRef.current.querySelector('button');
      firstBtn?.focus();
    }
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, isDiscarding, isClosing, handleAnimatedClose]);

  const handleDiscard = async () => {
    setIsDiscarding(true);
    setError(null);
    try {
      await onDiscard(reason || undefined, comment.trim() || undefined);
      setIsSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao descartar captura. Tente novamente.');
    } finally {
      setIsDiscarding(false);
    }
  };

  if (!open) return null;

  return createPortal(
    <div className={`fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 ${isClosing ? 'anim-fade-out' : 'anim-fade-in'}`}
      role="dialog" aria-modal="true" aria-labelledby="discard-dialog-title" data-testid="discard-modal">
      <div ref={dialogRef} className={`bg-card border border-white/10 rounded-2xl max-w-md w-full mx-4 shadow-2xl ${isClosing ? 'anim-scale-out' : 'anim-scale-in'}`}>
        {!isSuccess ? (
          <>
            {/* Header */}
            <div className="px-6 pt-6 pb-4">
              <div className="flex items-center gap-3 mb-2">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-red-500/10 border border-red-500/20">
                  <Trash2Icon className="h-5 w-5 text-red-400" />
                </div>
                <h2 id="discard-dialog-title" className="text-lg font-semibold text-white">Descartar Captura</h2>
              </div>
              <p className="text-sm text-white/50">Tem certeza que deseja descartar esta captura? Esta ação não pode ser desfeita.</p>
            </div>

            <div className="px-6 space-y-4">
              {/* Card informativo */}
              <div className="flex items-start gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10">
                  <ShieldIcon className="h-4 w-4 text-primary" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-primary">Nenhum crédito será debitado</p>
                  <p className="text-xs text-white/50">Ao descartar, você pode realizar uma nova captura sem custo adicional.</p>
                </div>
              </div>

              {/* Seleção de motivo */}
              <div className="space-y-2">
                <label htmlFor="discard-reason" className="text-sm font-medium text-white/70">
                  Motivo do descarte <span className="text-white/40">(opcional)</span>
                </label>
                <select id="discard-reason" value={reason}
                  onChange={(e) => setReason(e.target.value as DiscardReason | '')}
                  disabled={isDiscarding}
                  className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/20 appearance-none cursor-pointer"
                  data-testid="discard-reason-select">
                  <option value="" className="bg-card text-white/50">Selecione um motivo</option>
                  {(Object.keys(REASON_LABELS) as DiscardReason[]).map((key) => (
                    <option key={key} value={key} className="bg-card text-white">{REASON_LABELS[key]}</option>
                  ))}
                </select>
                {reason && (
                  <p className="text-xs text-white/40">{REASON_DESCRIPTIONS[reason]}</p>
                )}
              </div>

              {/* Comentário */}
              <div className="space-y-2">
                <label htmlFor="discard-comment" className="text-sm font-medium text-white/70">
                  Comentário adicional <span className="text-white/40">(opcional)</span>
                </label>
                <textarea id="discard-comment" value={comment}
                  onChange={(e) => setComment(e.target.value.slice(0, 500))}
                  placeholder="Descreva o motivo do descarte..." disabled={isDiscarding} rows={3}
                  className="w-full resize-none rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-white/30 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/20" />
                <p className="text-right text-xs text-white/40">{comment.length}/500 caracteres</p>
              </div>

              {/* Erro */}
              {error && (
                <div className="flex items-start gap-3 rounded-xl border border-red-500/20 bg-red-500/5 p-4">
                  <XCircleIcon className="h-5 w-5 shrink-0 text-red-400" />
                  <p className="text-sm text-red-400">{error}</p>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex justify-end gap-3 px-6 py-5">
              <Button variant="secondary" onClick={handleAnimatedClose} disabled={isDiscarding}>
                Cancelar
              </Button>
              <Button
                variant="destructive"
                onClick={handleDiscard}
                disabled={false}
                isLoading={isDiscarding}
                loadingText="Descartando..."
                leftIcon={<Trash2Icon className="h-4 w-4" />}
                data-testid="confirm-discard-button"
              >
                Descartar
              </Button>
            </div>
          </>
        ) : (
          <>
            {/* Tela de sucesso */}
            <div className="px-6 pt-6 pb-4">
              <div className="flex items-center gap-3 mb-2">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 border border-primary/20">
                  <CheckCircleIcon className="h-5 w-5 text-primary" />
                </div>
                <h2 className="text-lg font-semibold text-white">Captura Descartada</h2>
              </div>
              <p className="text-sm text-white/50">A captura foi descartada com sucesso. Nenhum crédito foi debitado.</p>
            </div>

            <div className="px-6 py-4">
              <div className="flex items-start gap-4 rounded-xl border border-primary/20 bg-primary/5 p-5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/20">
                  <CheckCircleIcon className="h-6 w-6 text-primary" />
                </div>
                <div className="space-y-2">
                  <p className="font-medium text-primary">Descarte concluído</p>
                  <p className="text-sm text-white/50">Você pode realizar uma nova captura a qualquer momento.</p>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-3 px-6 py-5">
              <Button variant="secondary" onClick={handleAnimatedClose}>
                Fechar
              </Button>
              <Button
                variant="primary"
                onClick={handleAnimatedClose}
                leftIcon={<CameraIcon className="h-4 w-4" />}
                className="shadow-lg shadow-primary/20 font-semibold"
              >
                Nova Captura
              </Button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}


// =============================================================================
// SCREENSHOT VIEWER COM ZOOM + PAN/DRAG + MINIMAP
// =============================================================================

const ZOOM_STEP = 0.15;
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 5;

/**
 * ScreenshotViewer — Visualizador profissional de capturas fullpage.
 *
 * Funcionalidades:
 * - Pan/drag com cursor de mao (grab/grabbing)
 * - Zoom via Ctrl+scroll, botoes e atalhos (+/-)
 * - Fit-to-width: ajusta a imagem a largura do container
 * - Minimap: indicador de posicao para imagens longas
 * - Atalhos de teclado: +/- zoom, 0 reset
 */
function ScreenshotViewer({ src }: { src: string }) {
  const [zoom, setZoom] = useState(1);
  const [loaded, setLoaded] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [imgNaturalSize, setImgNaturalSize] = useState({ w: 0, h: 0 });

  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragStart = useRef({ x: 0, y: 0, scrollLeft: 0, scrollTop: 0 });

  /** Calcula zoom para fit-to-width baseado no container */
  const calcFitZoom = useCallback(() => {
    if (!containerRef.current || imgNaturalSize.w === 0) return 0.5;
    const containerWidth = containerRef.current.clientWidth - 32;
    return Math.min(containerWidth / imgNaturalSize.w, ZOOM_MAX);
  }, [imgNaturalSize.w]);

  /** Inicializa com fit-to-width quando a imagem carrega */
  const handleImageLoad = useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    setImgNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
    setLoaded(true);
    requestAnimationFrame(() => {
      if (containerRef.current) {
        const containerWidth = containerRef.current.clientWidth - 32;
        const fitZoom = Math.min(containerWidth / img.naturalWidth, ZOOM_MAX);
        setZoom(fitZoom);
      }
    });
  }, []);

  const zoomIn = useCallback(() => setZoom((z) => Math.min(z + ZOOM_STEP, ZOOM_MAX)), []);
  const zoomOut = useCallback(() => setZoom((z) => Math.max(z - ZOOM_STEP, ZOOM_MIN)), []);
  const zoomFit = useCallback(() => setZoom(calcFitZoom()), [calcFitZoom]);

  // Zoom via Ctrl+scroll (ou Cmd+scroll no macOS)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoom((z) => {
          const delta = e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP;
          return Math.min(Math.max(z + delta, ZOOM_MIN), ZOOM_MAX);
        });
      }
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, []);

  // Atalhos de teclado
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      switch (e.key) {
        case '+':
        case '=': e.preventDefault(); zoomIn(); break;
        case '-': e.preventDefault(); zoomOut(); break;
        case '0': e.preventDefault(); zoomFit(); break;
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [zoomIn, zoomOut, zoomFit]);

  // Pan/drag handlers
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const el = containerRef.current;
    if (!el) return;
    setIsDragging(true);
    dragStart.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
  }, []);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isDragging) return;
    const el = containerRef.current;
    if (!el) return;
    el.scrollLeft = dragStart.current.scrollLeft - (e.clientX - dragStart.current.x);
    el.scrollTop = dragStart.current.scrollTop - (e.clientY - dragStart.current.y);
  }, [isDragging]);

  const handleMouseUp = useCallback(() => setIsDragging(false), []);

  // Minimap: viewport visivel sobre a imagem total
  const [minimapViewport, setMinimapViewport] = useState({ top: 0, height: 100 });
  const showMinimap = loaded && imgNaturalSize.h > 0 && zoom * imgNaturalSize.h > (containerRef.current?.clientHeight ?? 0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !loaded || imgNaturalSize.h === 0) return;
    const updateMinimap = () => {
      const scaledHeight = imgNaturalSize.h * zoom;
      const viewportHeight = el.clientHeight;
      if (scaledHeight <= viewportHeight) {
        setMinimapViewport({ top: 0, height: 100 });
        return;
      }
      const topPct = (el.scrollTop / scaledHeight) * 100;
      const heightPct = (viewportHeight / scaledHeight) * 100;
      setMinimapViewport({ top: topPct, height: Math.min(heightPct, 100) });
    };
    updateMinimap();
    el.addEventListener('scroll', updateMinimap, { passive: true });
    return () => el.removeEventListener('scroll', updateMinimap);
  }, [loaded, zoom, imgNaturalSize.h]);

  const handleMinimapClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickPct = (e.clientY - rect.top) / rect.height;
    el.scrollTop = clickPct * imgNaturalSize.h * zoom - el.clientHeight / 2;
  }, [zoom, imgNaturalSize.h]);

  const zoomPercent = Math.round(zoom * 100);

  return (
    <div className="relative w-full h-full flex flex-col anim-scale-in">
      {/* Barra de ferramentas — topo direito */}
      <div className="absolute top-3 right-3 z-20 flex items-center gap-1 bg-black/70 backdrop-blur-sm rounded-lg px-1.5 py-1 shadow-lg border border-white/10">
        <button onClick={zoomOut} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/80 hover:text-white focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Diminuir zoom (-)" title="Diminuir zoom (-)">
          <ZoomOutIcon className="h-4 w-4" />
        </button>
        <span className="px-2 py-1 text-white/70 text-xs font-mono min-w-[3.5rem] text-center select-none">{zoomPercent}%</span>
        <button onClick={zoomIn} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/80 hover:text-white focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Aumentar zoom (+)" title="Aumentar zoom (+)">
          <ZoomInIcon className="h-4 w-4" />
        </button>
        <div className="w-px h-4 bg-white/15 mx-0.5" />
        <button onClick={zoomFit} className="p-1.5 rounded hover:bg-white/10 transition-colors text-white/80 hover:text-white focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Ajustar a largura (0)" title="Ajustar a largura (0)">
          <FitIcon className="h-4 w-4" />
        </button>
      </div>

      {/* Area scrollavel com pan/drag — scrollbar nativa oculta, minimap substitui */}
      <div
        ref={containerRef}
        className={`flex-1 overflow-auto rounded-xl select-none ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        style={{ scrollbarWidth: 'none' }}
        data-testid="screenshot-viewer"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      >
        <div className="min-w-full min-h-full flex items-start justify-center p-4">
          <img
            ref={imgRef}
            src={src}
            alt="Prévia da captura fullpage"
            className="rounded-xl shadow-2xl transition-[width] duration-150 ease-out pointer-events-none max-w-none"
            style={{ width: imgNaturalSize.w > 0 ? imgNaturalSize.w * zoom : 'auto' }}
            data-testid="preview-image"
            draggable={false}
            onContextMenu={(e) => e.preventDefault()}
            onLoad={handleImageLoad}
          />
        </div>
      </div>

      {/* Minimap — lateral direita, visivel apenas em imagens longas */}
      {showMinimap && (
        <div
          className="absolute right-3 top-14 bottom-4 w-[6px] z-20 rounded-full bg-white/[0.08] cursor-pointer transition-all hover:w-2 hover:bg-white/[0.12]"
          onClick={handleMinimapClick}
          title="Clique para navegar"
          aria-hidden="true"
        >
          <div
            className="absolute left-0 right-0 rounded-full bg-primary/50 transition-all"
            style={{ top: `${minimapViewport.top}%`, height: `${Math.max(minimapViewport.height, 4)}%` }}
          />
        </div>
      )}

      {/* Skeleton de carregamento — simula layout da imagem */}
      {!loaded && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 rounded-xl overflow-hidden">
          {/* Simula a imagem fullpage com skeleton pulsante */}
          <div className="w-[60%] max-w-[600px] flex flex-col gap-3">
            <Skeleton variant="rect" width="100%" height="40px" className="rounded-lg" />
            <Skeleton variant="rect" width="100%" height="200px" className="rounded-lg" />
            <Skeleton variant="rect" width="80%" height="16px" />
            <Skeleton variant="rect" width="100%" height="120px" className="rounded-lg" />
            <Skeleton variant="rect" width="60%" height="16px" />
            <Skeleton variant="rect" width="100%" height="80px" className="rounded-lg" />
          </div>
          <div className="flex items-center gap-2 mt-2">
            <LoaderIcon className="h-4 w-4 text-primary animate-spin" />
            <span className="text-xs text-white/40">Carregando prévia...</span>
          </div>
        </div>
      )}

      {/* Dica de atalhos */}
      {loaded && (
        <div className="absolute bottom-4 left-4 z-20 flex items-center gap-3 text-[10px] text-white/20 pointer-events-none">
          <span><kbd className="px-1 py-0.5 rounded bg-white/10 text-white/30 font-mono">Ctrl</kbd>+scroll zoom</span>
          <span>arrastar para mover</span>
          <span><kbd className="px-1 py-0.5 rounded bg-white/10 text-white/30 font-mono">0</kbd> ajustar</span>
        </div>
      )}
    </div>
  );
}


// =============================================================================
// BANNER ORIENTATIVO DE REVISÃO
// =============================================================================

interface ReviewGuideBannerProps {
  captureType: 'screenshot' | 'video';
}

function ReviewGuideBanner({ captureType }: ReviewGuideBannerProps) {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm anim-fade-in"
         role="dialog" aria-modal="true" aria-label="Orientação de revisão">
      <div className="max-w-md w-full mx-4 rounded-2xl border border-primary/20 bg-card p-6 shadow-2xl shadow-black/40">
        <div className="flex flex-col items-center text-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
            <InfoIcon className="h-6 w-6 text-primary" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white/90">
              Revise sua captura antes de prosseguir
            </h2>
            <p className="text-sm text-white/50 mt-2 leading-relaxed">
              Confira o conteúdo capturado. Ao aprovar, a captura será enviada para
              certificação. Se houver problemas, você pode rejeitar e refazer.
              {captureType === 'video' && (
                <> Você também pode revisar e ajustar os frames marcados na timeline
                antes de aprovar.</>
              )}
            </p>
          </div>
          <button
            onClick={() => setDismissed(true)}
            className="mt-2 w-full rounded-xl bg-primary px-6 py-2.5 text-sm font-medium text-background transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            autoFocus
          >
            Entendi
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}


// =============================================================================
// COMPONENTE PRINCIPAL
// =============================================================================

export default function PreviewPage(): React.JSX.Element {
  // PERF-06: Seletores atômicos com useShallow — evita re-renders quando campos
  // não utilizados mudam (ex: recordingDuration, isLockdownActive, pisaResult)
  const {
    status,
    captureType,
    captureMode,
    targetUrl,
    captureResult,
    uploadProgress,
    error,
    approveCapture,
    rejectCapture,
  } = useCaptureStore(useShallow((s) => ({
    status: s.status,
    captureType: s.captureType,
    captureMode: s.captureMode,
    targetUrl: s.targetUrl,
    captureResult: s.captureResult,
    uploadProgress: s.uploadProgress,
    error: s.error,
    approveCapture: s.approveCapture,
    rejectCapture: s.rejectCapture,
  })));

  const frameStore = useFrameStore();
  const creditsStore = useCreditsStore();
  const connectivityStatus = useConnectivityStore((s) => s.status);
  const isOffline = connectivityStatus !== 'online';

  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showDiscardModal, setShowDiscardModal] = useState(false);
  const [videoCurrentTime, setVideoCurrentTime] = useState(0);

  // Estado da catalogação na sidebar (pré-preenchido, sincronizado com modal)
  const [sidebarCatalogTitle, setSidebarCatalogTitle] = useState(() => generateDefaultTitle());
  const [sidebarTags, setSidebarTags] = useState<string[]>([]);
  const [sidebarCaseNumber, setSidebarCaseNumber] = useState('');
  const [sidebarNotes, setSidebarNotes] = useState('');

  const captureId = captureResult?.captureId ?? '';
  const isScreenshot = captureType === 'screenshot';
  const isVideo = captureType === 'video';
  const previewSrc = captureId ? `lexato-capture://${captureId}` : '';
  const videoDuration = captureResult?.videoDurationSeconds ?? 0;
  const navigationHistory = captureResult?.navigationHistory ?? [];

  // Carregar saldo de créditos ao montar
  useEffect(() => {
    creditsStore.fetchBalance();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Limpar frame-store ao desmontar
  useEffect(() => {
    return () => { frameStore.reset(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSeek = useCallback((timestamp: number) => {
    setVideoCurrentTime(timestamp);
  }, []);

  /** Sinal de pausa — incrementa para que o VideoPlayer pause */
  const [pauseSignal, setPauseSignal] = useState(0);

  /** Seek + pausa: usado ao clicar em frames na NavigationTimeline */
  const handleSeekAndPause = useCallback((timestamp: number) => {
    setVideoCurrentTime(timestamp);
    setPauseSignal((prev) => prev + 1);
  }, []);

  const handleConfirmApprove = useCallback(async (_termsHash: string) => {
    const framePayload = isVideo ? frameStore.generatePayload() : undefined;
    await approveCapture(framePayload);
    setShowConfirmModal(false);
    // Navegação para 'processing' é feita pelo useEffect no App.tsx
    // ao detectar status === 'uploading' (Req 6.1, 6.2)
  }, [approveCapture, isVideo, frameStore]);

  const handleConfirmDiscard = useCallback(async (reason?: string, comment?: string) => {
    await rejectCapture(reason, comment);
    // Não fecha o modal — mostra tela de sucesso
  }, [rejectCapture]);

  const handleDiscardClose = useCallback(() => {
    setShowDiscardModal(false);
    if (status === 'rejected') {
      window.lexatoAPI.window.switchToWeb();
    }
  }, [status]);

  const isUploading = status === 'uploading';
  const uploadPercent = uploadProgress?.percentage ?? 0;

  return (
    <>
    {/* Skeleton enquanto captureResult não está disponível */}
    {!captureResult ? (
      <PreviewPageSkeleton />
    ) : (
    <div className="h-screen flex bg-background text-foreground overflow-hidden anim-fade-in">

      {/* ================================================================= */}
      {/* ÁREA PRINCIPAL — Mídia (ocupa toda a largura restante)            */}
      {/* ================================================================= */}
      <main className="flex-1 relative flex flex-col overflow-hidden min-w-0 anim-scale-in">
        {/* Header com logo e status */}
        <div className="px-4 py-2.5 border-b border-white/[0.06] flex items-center gap-3 shrink-0" style={{ paddingLeft: 80 }}>
          <img src={lexatoLogo} alt="Lexato" className="h-6 w-auto" />
          <div className="h-4 w-px bg-white/10" />
          <h1 className="text-sm font-medium text-white/70">Prévia de captura</h1>
          {status === 'preview' && (
            <div className="flex items-center gap-1.5 ml-auto text-[11px] text-primary/80">
              <div className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
              Aguardando confirmação
            </div>
          )}
          {status === 'completed' && (
            <div className="flex items-center gap-1.5 ml-auto text-[11px] text-primary">
              <CheckCircleIcon className="h-3.5 w-3.5" />
              Captura aprovada
            </div>
          )}
          {status === 'rejected' && (
            <div className="flex items-center gap-1.5 ml-auto text-[11px] text-white/35">
              <Trash2Icon className="h-3.5 w-3.5" />
              Captura rejeitada
            </div>
          )}
          {status === 'uploading' && (
            <div className="flex items-center gap-1.5 ml-auto text-[11px] text-primary/80">
              <LoaderIcon className="h-3.5 w-3.5 animate-spin" />
              Enviando...
            </div>
          )}
        </div>

        {/* Banner orientativo de revisão */}
        {status === 'preview' && <ReviewGuideBanner captureType={captureType ?? 'screenshot'} />}

        {/* Conteúdo centralizado — sem padding lateral para maximizar largura */}
        <div className="relative flex-1 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-hidden">
          {isScreenshot ? (
            /* Viewer fullpage com zoom e scroll */
            <ScreenshotViewer src={previewSrc} />
          ) : (
            /* Player de vídeo customizado — largura total */
            <div className="w-full flex-1 min-h-0 flex flex-col overflow-hidden anim-scale-in">
              <VideoPlayer
                src={previewSrc}
                captureId={captureId}
                videoDuration={videoDuration}
                currentTime={videoCurrentTime}
                onTimeUpdate={setVideoCurrentTime}
                pauseSignal={pauseSignal}
              />
            </div>
          )}
          </div>

          {/* Timeline de navegação — colapsável para não sobrepor o vídeo */}
          {isVideo && navigationHistory.length > 0 && (
            <NavigationTimeline
              entries={navigationHistory}
              frames={frameStore.frames}
              onSeek={handleSeek}
              onSeekAndPause={handleSeekAndPause}
              onRemoveFrame={frameStore.removeFrame}
            />
          )}
        </div>

        {/* Barra de progresso do upload */}
        {isUploading && (
          <div className="absolute bottom-0 inset-x-0 px-4 pb-3 z-30 anim-fade-in"
            role="progressbar" aria-valuenow={uploadPercent} aria-valuemin={0} aria-valuemax={100} aria-label="Progresso do upload">
            <div className="bg-card/90 backdrop-blur-sm rounded-xl border border-white/[0.06] p-4">
              <div className="flex justify-between text-sm text-white/60 mb-2">
                <span className="flex items-center gap-2">
                  <UploadIcon className="h-4 w-4 text-primary" />
                  Enviando captura para certificação...
                </span>
                <span className="font-mono tabular-nums">{uploadPercent}%</span>
              </div>
              <div className="h-1.5 bg-white/[0.06] rounded-full overflow-hidden">
                <div className="h-full bg-primary rounded-full transition-all duration-300" style={{ width: `${uploadPercent}%` }} />
              </div>
              {uploadProgress && (
                <p className="text-[10px] text-white/25 mt-1.5 font-mono">{uploadProgress.completedParts}/{uploadProgress.totalParts} partes</p>
              )}
            </div>
          </div>
        )}
      </main>

      {/* ================================================================= */}
      {/* SIDEBAR DIREITA — Metadados + Ações                              */}
      {/* ================================================================= */}
      <aside className="w-80 shrink-0 h-screen bg-card border-l border-white/[0.06] flex flex-col overflow-hidden opacity-0 anim-slide-in-right">
        {/* Conteúdo scrollável */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-0.5">
          {/* Skeleton loaders enquanto captureResult não está disponível */}
          {!captureResult ? (
            <div className="space-y-4 py-2">
              {/* Skeleton — ID da Captura */}
              <div className="flex items-start gap-3">
                <Skeleton variant="circle" width={14} height={14} />
                <div className="flex-1 space-y-1.5">
                  <Skeleton variant="text" width="40%" />
                  <Skeleton variant="text" width="70%" />
                </div>
              </div>
              {/* Skeleton — Tipo */}
              <div className="flex items-start gap-3">
                <Skeleton variant="circle" width={14} height={14} />
                <div className="flex-1 space-y-1.5">
                  <Skeleton variant="text" width="30%" />
                  <Skeleton variant="text" width="50%" />
                </div>
              </div>
              {/* Skeleton — URL */}
              <div className="flex items-start gap-3">
                <Skeleton variant="circle" width={14} height={14} />
                <div className="flex-1 space-y-1.5">
                  <Skeleton variant="text" width="35%" />
                  <Skeleton variant="text" width="90%" />
                </div>
              </div>
              {/* Skeleton — Merkle Root */}
              <div className="flex items-start gap-3">
                <Skeleton variant="circle" width={14} height={14} />
                <div className="flex-1 space-y-1.5">
                  <Skeleton variant="text" width="45%" />
                  <Skeleton variant="text" width="60%" />
                </div>
              </div>
            </div>
          ) : (
            <div className="anim-fade-in">
              <MetadataItem icon={<HashIcon className="h-3.5 w-3.5" />} label="ID da Captura" value={captureId} mono copyable />
              <MetadataItem
                icon={isScreenshot ? <CameraIcon className="h-3.5 w-3.5" /> : <VideoIcon className="h-3.5 w-3.5" />}
                label="Tipo"
                value={
                  captureMode === 'whatsapp_desktop'
                    ? `Captura WhatsApp Desktop (WebM) — ${formatTimeShort(videoDuration)}`
                    : isScreenshot
                      ? 'Captura em um clique (PNG)'
                      : `Captura com navegação (WebM) — ${formatTimeShort(videoDuration)}`
                }
              />
              <MetadataItem icon={<GlobeIcon className="h-3.5 w-3.5" />} label="URL Inicial" value={targetUrl} />
              {navigationHistory.length > 1 && (
                <MetadataItem icon={<GlobeIcon className="h-3.5 w-3.5" />} label="URL Final" value={navigationHistory[navigationHistory.length - 1]?.url ?? targetUrl} />
              )}
              {isVideo && videoDuration > 0 && (
                <MetadataItem icon={<ClockIcon className="h-3.5 w-3.5" />} label="Duração" value={formatTime(videoDuration)} />
              )}
              <MetadataItem icon={<ShieldIcon className="h-3.5 w-3.5" />} label="Merkle Root" value={captureResult?.merkleRoot ?? ''} mono copyable />
              {navigationHistory.length > 0 && (
                <MetadataItem icon={<GlobeIcon className="h-3.5 w-3.5" />} label="Páginas navegadas" value={`${navigationHistory.length}`} />
              )}
            </div>
          )}

          {/* Badge de créditos */}
          <div className="border-t border-white/[0.06] pt-3">
            {creditsStore.isLoading ? (
              <Skeleton variant="rect" width={60} height={20} />
            ) : (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/5 px-2.5 py-1 text-xs font-medium text-primary/80 anim-fade-in">
                <TagIcon className="h-3 w-3" />
                <span>{creditsStore.balance} crédito{creditsStore.balance !== 1 ? 's' : ''}</span>
              </div>
            )}
          </div>

          {/* Accordion — Catalogação */}
          <SidebarCatalogAccordion
            defaultTitle={generateDefaultTitle()}
            catalogTitle={sidebarCatalogTitle}
            setCatalogTitle={setSidebarCatalogTitle}
            tags={sidebarTags}
            setTags={setSidebarTags}
            caseNumber={sidebarCaseNumber}
            setCaseNumber={setSidebarCaseNumber}
            notes={sidebarNotes}
            setNotes={setSidebarNotes}
          />

          {/* Accordion — Responsável pela captura */}
          <SidebarResponsibleAccordion />

          {/* Lista de frames na sidebar (vídeo) */}
          {isVideo && <FrameList onSeek={handleSeek} />}

          {/* Navegação — agora exibida na timeline abaixo do vídeo */}

          {/* Erro */}
          {error && (
            <div className="flex items-start gap-2.5 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2.5 text-xs text-red-300 mt-3"
              role="alert" aria-live="polite">
              <AlertTriangleIcon className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Botões de ação (fixos no rodapé) */}
        {status === 'preview' && (
          <div className="px-4 py-3.5 border-t border-white/[0.06] space-y-2">
            <Button
              variant="primary"
              onClick={() => setShowConfirmModal(true)}
              disabled={isOffline}
              leftIcon={<CheckCircleIcon className="h-4 w-4" />}
              data-testid="approve-button"
              aria-label="Aprovar Captura"
              className="w-full rounded-xl font-semibold anim-glow-pulse"
              title={isOffline ? 'Sem conexão com a internet' : undefined}
            >
              Aprovar Captura
            </Button>
            <Button
              variant="destructive"
              onClick={() => setShowDiscardModal(true)}
              disabled={isOffline}
              leftIcon={<Trash2Icon className="h-4 w-4" />}
              data-testid="reject-button"
              aria-label="Rejeitar Captura"
              className="w-full rounded-xl font-medium"
              title={isOffline ? 'Sem conexão com a internet' : undefined}
            >
              Rejeitar
            </Button>
          </div>
        )}

        {/* Status de conclusão */}
        {status === 'completed' && (
          <div className="px-4 py-3.5 border-t border-white/[0.06]">
            <div className="flex items-center gap-2 text-primary font-medium text-sm anim-scale-in">
              <CheckCircleIcon className="h-4 w-4" />Captura aprovada e enviada.
            </div>
          </div>
        )}
        {status === 'rejected' && (
          <div className="px-4 py-3.5 border-t border-white/[0.06]">
            <div className="flex items-center gap-2 text-white/35 font-medium text-sm anim-fade-in">
              <Trash2Icon className="h-4 w-4" />Captura rejeitada.
            </div>
          </div>
        )}
        {status === 'upload_failed' && (
          <div className="px-4 py-3.5 border-t border-white/[0.06]">
            <div className="flex items-center gap-2 text-red-400 font-medium text-sm anim-fade-in">
              <AlertTriangleIcon className="h-4 w-4" />Falha no envio. Tente novamente.
            </div>
          </div>
        )}
      </aside>

      {/* ================================================================= */}
      {/* MODAIS DE CONFIRMAÇÃO E DESCARTE                                 */}
      {/* ================================================================= */}
      <ConfirmationModal
        open={showConfirmModal}
        onClose={() => setShowConfirmModal(false)}
        captureType={captureType ?? 'screenshot'}
        captureMode={captureMode ?? null}
        framePayload={isVideo ? frameStore.generatePayload() : undefined}
        onConfirm={handleConfirmApprove}
      />
      <DiscardModal
        open={showDiscardModal}
        onClose={handleDiscardClose}
        onDiscard={handleConfirmDiscard}
      />
    </div>
    )}
    </>
  );
}
