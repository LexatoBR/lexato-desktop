/**
 * PermissionsSheet — Sheet lateral de permissões do sistema.
 *
 * Exibe a lista completa de permissões em um painel lateral (slide-in da direita),
 * seguindo o mesmo padrão visual do GuidelinesModal (sheet lateral).
 *
 * Comportamento:
 * - Abre via botão discreto na PreCapturePage (quando todas concedidas)
 *   ou via alerta inline (quando há pendências)
 * - Permite abrir configurações do SO para cada permissão pendente
 * - Botão "Verificar Novamente" para re-checar permissões
 * - Escape fecha e retorna foco ao elemento anterior
 *
 * @see Requisito 6 — Checklist de Permissões
 */
import React, { useCallback, useEffect, useRef } from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertCircle,
  RefreshCw,
  ExternalLink,
  Loader2,
  X as XIcon,
  ShieldCheck,
} from 'lucide-react';
import { usePermissionsStore } from '../stores/permissions-store';
import type { CaptureType, PermissionId, PermissionStatus } from '../../shared/types';

// ─── Props ──────────────────────────────────────────────────────

interface PermissionsSheetProps {
  /** Controla visibilidade do sheet */
  open: boolean;
  /** Callback para fechar o sheet */
  onClose: () => void;
  /** Tipo de captura para filtrar permissões */
  captureType?: CaptureType;
}

// ─── Descrições por permissão ───────────────────────────────────

const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  screen_recording: 'Necessária para capturar evidências da tela do computador',
  accessibility: 'Necessária para atalhos globais e controle de janelas',
  notifications: 'Permite notificações sobre status de capturas e uploads',
  screen_capture: 'Necessária para capturar evidências da tela (X11/Wayland)',
  uac: 'Permissões de usuário necessárias para executar o aplicativo',
  system_audio: 'Necessária para capturar áudio do sistema durante gravação de vídeo',
  geolocation: 'Permite registrar localização geográfica nas evidências capturadas',
  whatsapp_installed: 'O WhatsApp Desktop precisa estar instalado no computador',
  whatsapp_running: 'O WhatsApp Desktop precisa estar aberto e em execução',
};

// ─── Ícone de status ────────────────────────────────────────────

function StatusIcon({ permission }: { permission: PermissionStatus }): React.JSX.Element {
  if (permission.granted) {
    return <CheckCircle2 className="h-5 w-5 flex-shrink-0 text-success" aria-hidden="true" />;
  }
  if (permission.level === 'required') {
    return <XCircle className="h-5 w-5 flex-shrink-0 text-error" aria-hidden="true" />;
  }
  return <AlertCircle className="h-5 w-5 flex-shrink-0 text-warning" aria-hidden="true" />;
}

// ─── Item de permissão ──────────────────────────────────────────

function PermissionItem({
  permission,
  onOpenSettings,
}: {
  permission: PermissionStatus;
  onOpenSettings: (id: PermissionId) => void;
}): React.JSX.Element {
  const isPending = !permission.granted;
  const statusLabel = permission.granted
    ? 'Concedida'
    : permission.level === 'required'
      ? 'Obrigatória'
      : 'Opcional';

  return (
    <li
      className={`flex items-start gap-3 px-4 py-3 rounded-lg border transition-colors ${
        permission.granted
          ? 'border-white/[0.06] bg-white/[0.015]'
          : permission.level === 'required'
            ? 'border-error/20 bg-error/[0.04]'
            : 'border-warning/20 bg-warning/[0.04]'
      }`}
      aria-label={`${permission.label}: ${statusLabel}`}
    >
      <StatusIcon permission={permission} />

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-white/90">{permission.label}</span>
          <span
            className={`px-1.5 py-0.5 rounded-md text-[9px] font-medium ${
              permission.granted
                ? 'bg-success/10 text-success/70'
                : permission.level === 'required'
                  ? 'bg-error/10 text-error/70'
                  : 'bg-warning/10 text-warning/70'
            }`}
          >
            {statusLabel}
          </span>
        </div>
        <p className="text-[11px] text-white/40 mt-0.5 leading-relaxed">
          {PERMISSION_DESCRIPTIONS[permission.id] ?? ''}
        </p>
      </div>

      {isPending && (
        <button
          type="button"
          onClick={() => onOpenSettings(permission.id)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-primary hover:text-primary-hover bg-primary/[0.08] hover:bg-primary/[0.14] border border-primary/20 hover:border-primary/30 transition-all flex-shrink-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          aria-label={`Abrir configurações para ${permission.label}`}
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          Configurar
        </button>
      )}
    </li>
  );
}

// ─── Componente principal ───────────────────────────────────────

/**
 * Sheet lateral de permissões do sistema operacional.
 *
 * Exibe a lista completa de permissões com status, descrições e ações.
 * Segue o padrão visual do GuidelinesModal (sheet lateral com slide-in).
 *
 * @param props.open - Controla visibilidade
 * @param props.onClose - Callback para fechar
 * @param props.captureType - Tipo de captura para filtrar permissões
 */
export default function PermissionsSheet({
  open,
  onClose,
  captureType,
}: PermissionsSheetProps): React.JSX.Element | null {
  const {
    permissions,
    isChecking,
    allRequiredGranted,
    error,
    checkPermissions,
    openSettings,
  } = usePermissionsStore();

  const [isClosing, setIsClosing] = React.useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  /** Captura foco ao abrir e reseta estado */
  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setIsClosing(false);
    }
  }, [open]);

  /** Escape fecha sheet */
  useEffect(() => {
    if (!open || isClosing) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, isClosing]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Animação de fechamento antes de chamar onClose */
  const handleClose = useCallback(() => {
    setIsClosing(true);
    setTimeout(() => {
      previousFocusRef.current?.focus();
      onClose();
    }, 200);
  }, [onClose]);

  if (!open) return null;

  const pendingCount = permissions.filter((p) => !p.granted).length;
  const requiredPendingCount = permissions.filter((p) => !p.granted && p.level === 'required').length;

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-sm transition-opacity duration-200 ${isClosing ? 'opacity-0' : 'opacity-100'}`}
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label="Permissões do sistema"
    >
      {/* Sheet lateral — slide da direita */}
      <div
        className={`bg-[#0d0c10]/98 border-l border-white/10 w-full max-w-md h-full shadow-2xl flex flex-col transition-transform duration-300 ease-out ${isClosing ? 'translate-x-full' : 'translate-x-0'}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b border-white/[0.06] flex-shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className={`p-2 rounded-xl ${allRequiredGranted ? 'bg-emerald-500/10' : 'bg-red-500/10'}`}>
                <ShieldCheck className={`h-5 w-5 ${allRequiredGranted ? 'text-emerald-400' : 'text-red-400'}`} />
              </div>
              <div>
                <h2 className="text-base font-semibold text-white">Permissões do sistema</h2>
                <p className="text-xs text-white/40 mt-0.5">
                  {allRequiredGranted
                    ? 'Todas as permissões obrigatórias concedidas'
                    : `${requiredPendingCount} permissão(ões) obrigatória(s) pendente(s)`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="p-1.5 rounded-lg hover:bg-white/[0.06] transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              aria-label="Fechar"
            >
              <XIcon className="h-4 w-4 text-white/40" />
            </button>
          </div>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {/* Resumo */}
          <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${
            allRequiredGranted
              ? 'bg-emerald-500/[0.06] border-emerald-500/20'
              : 'bg-red-500/[0.06] border-red-500/20'
          }`}>
            {allRequiredGranted ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            ) : (
              <XCircle className="h-4 w-4 text-red-400" aria-hidden="true" />
            )}
            <span className={`text-xs font-medium ${allRequiredGranted ? 'text-emerald-400/80' : 'text-red-400/80'}`}>
              {allRequiredGranted
                ? `${permissions.length} permissões verificadas — tudo certo`
                : `${pendingCount} pendência(s) — resolva antes de iniciar`}
            </span>
          </div>

          {/* Erro */}
          {error && (
            <p role="alert" className="text-xs text-error px-3 py-2 rounded-lg bg-error/[0.06] border border-error/20">
              {error}
            </p>
          )}

          {/* Lista de permissões */}
          <ul className="space-y-2" role="list">
            {permissions.map((permission) => (
              <PermissionItem
                key={permission.id}
                permission={permission}
                onOpenSettings={openSettings}
              />
            ))}
          </ul>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.06] flex-shrink-0">
          <button
            type="button"
            onClick={() => checkPermissions(captureType)}
            disabled={isChecking}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-medium text-white/70 hover:text-white/90 bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] hover:border-white/[0.14] transition-all disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            aria-label="Verificar permissões novamente"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isChecking ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {isChecking ? 'Verificando...' : 'Verificar Novamente'}
          </button>
        </div>
      </div>
    </div>
  );
}
