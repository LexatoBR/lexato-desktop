/**
 * PermissionsChecklist — Checklist visual de permissões do SO.
 *
 * Exibe o status de cada permissão necessária com indicadores visuais,
 * botões para abrir configurações do SO e opção de re-verificação.
 * Reutilizado tanto na PreCapturePage (filtrado por captureType)
 * quanto no OnboardingPermissionsPage (todas as permissões, com descrições).
 *
 * @see Requisito 6 — Criar componente Checklist de Permissões
 * @see Design — Seção 10 (PermissionsChecklist)
 */
import React, { useEffect } from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertCircle,
  RefreshCw,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { usePermissionsStore } from '../stores/permissions-store';
import { Skeleton } from './ui/Skeleton';
import type { CaptureType, PermissionId, PermissionStatus } from '../../shared/types';

// ─── Props ──────────────────────────────────────────────────────

interface PermissionsChecklistProps {
  /** Tipo de captura para filtrar permissões (opcional no onboarding) */
  captureType?: CaptureType;
  /** Se true, exibe explicações detalhadas para cada permissão (modo onboarding) */
  showDescriptions?: boolean;
}

// ─── Descrições por permissão (modo onboarding) ─────────────────

const PERMISSION_DESCRIPTIONS: Record<PermissionId, string> = {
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

/**
 * Renderiza o ícone de status adequado para a permissão.
 *
 * @param permission - Status da permissão verificada
 * @returns Ícone Lucide com cor correspondente ao estado
 */
function StatusIcon({ permission }: { permission: PermissionStatus }): React.JSX.Element {
  if (permission.granted) {
    return <CheckCircle2 className="h-5 w-5 flex-shrink-0 text-success" aria-hidden="true" />;
  }
  if (permission.level === 'required') {
    return <XCircle className="h-5 w-5 flex-shrink-0 text-error" aria-hidden="true" />;
  }
  return <AlertCircle className="h-5 w-5 flex-shrink-0 text-warning" aria-hidden="true" />;
}

// ─── Skeleton de carregamento ───────────────────────────────────

export function PermissionSkeleton(): React.JSX.Element {
  return (
    <div className="flex items-center gap-3 px-4 py-3 rounded-lg border border-white/[0.06] bg-white/[0.015]">
      <Skeleton variant="circle" width={20} height={20} className="flex-shrink-0" />
      <div className="flex-1 space-y-1.5">
        <Skeleton variant="text" className="h-3.5" width="60%" />
        <Skeleton variant="text" className="h-2.5" width="80%" />
      </div>
    </div>
  );
}


// ─── Item de permissão ──────────────────────────────────────────

interface PermissionItemProps {
  permission: PermissionStatus;
  showDescription: boolean;
  onOpenSettings: (id: PermissionId) => void;
}

/**
 * Renderiza um item individual do checklist de permissões.
 *
 * @param props.permission - Status da permissão verificada
 * @param props.showDescription - Se deve exibir texto explicativo
 * @param props.onOpenSettings - Callback para abrir configurações do SO
 */
function PermissionItem({ permission, showDescription, onOpenSettings }: PermissionItemProps): React.JSX.Element {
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
          <span className="text-sm font-medium text-white/90">
            {permission.label}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded-md text-[9px] font-medium ${
              permission.level === 'required'
                ? 'bg-white/[0.06] text-white/40'
                : 'bg-white/[0.04] text-white/25'
            }`}
          >
            {statusLabel}
          </span>
        </div>

        {showDescription && (
          <p className="text-[11px] text-white/40 mt-0.5 leading-relaxed">
            {PERMISSION_DESCRIPTIONS[permission.id]}
          </p>
        )}
      </div>

      {isPending && (
        <button
          type="button"
          onClick={() => onOpenSettings(permission.id)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-primary hover:text-primary-hover bg-primary/[0.08] hover:bg-primary/[0.14] border border-primary/20 hover:border-primary/30 transition-all flex-shrink-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          aria-label={`Abrir configurações para ${permission.label}`}
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          Abrir Configurações
        </button>
      )}
    </li>
  );
}

// ─── Componente principal ───────────────────────────────────────

/**
 * Checklist visual de permissões do sistema operacional.
 *
 * Exibe lista de permissões com ícones de status, botões para abrir
 * configurações do SO e botão de re-verificação. Suporta modo onboarding
 * com descrições explicativas por permissão.
 *
 * @param props.captureType - Tipo de captura para filtrar permissões.
 *   Se omitido, verifica TODAS as permissões da plataforma.
 * @param props.showDescriptions - Se true, exibe texto explicativo
 *   por permissão (modo onboarding).
 */
export default function PermissionsChecklist({
  captureType,
  showDescriptions = false,
}: PermissionsChecklistProps): React.JSX.Element {
  const {
    permissions,
    isChecking,
    error,
    checkPermissions,
    openSettings,
  } = usePermissionsStore();

  // Verificação inicial ao montar (e quando captureType muda)
  useEffect(() => {
    checkPermissions(captureType);
  }, [captureType, checkPermissions]);

  // Estado de carregamento — skeleton com 3 linhas pulsantes (Req 6.4)
  if (isChecking && permissions.length === 0) {
    return (
      <section
        className="space-y-3"
        aria-label="Verificando permissões"
        aria-busy="true"
      >
        <div className="flex items-center gap-2 mb-3">
          <Loader2 className="h-4 w-4 text-primary animate-spin" aria-hidden="true" />
          <span className="text-xs font-medium text-white/50 uppercase tracking-wider">
            Verificando permissões
          </span>
        </div>
        <div className="space-y-2">
          <Skeleton variant="text" width="80%" className="h-10" />
          <Skeleton variant="text" width="65%" className="h-10" />
          <Skeleton variant="text" width="90%" className="h-10" />
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-3 anim-fade-in" aria-label="Permissões do sistema">
      {/* Cabeçalho */}
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-white/50 uppercase tracking-wider">
          Permissões do sistema
        </span>
        {isChecking && (
          <Loader2
            className="h-3.5 w-3.5 text-primary animate-spin"
            aria-label="Verificando"
          />
        )}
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
            showDescription={showDescriptions}
            onOpenSettings={openSettings}
          />
        ))}
      </ul>

      {/* Botão "Verificar Novamente" */}
      <div className="pt-1">
        <button
          type="button"
          onClick={() => checkPermissions(captureType)}
          disabled={isChecking}
          className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium text-white/60 hover:text-white/80 bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.06] hover:border-white/[0.12] transition-all disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          aria-label="Verificar permissões novamente"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${isChecking ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          Verificar Novamente
        </button>
      </div>
    </section>
  );
}
