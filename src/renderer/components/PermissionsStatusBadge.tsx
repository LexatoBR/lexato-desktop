/**
 * PermissionsStatusBadge — Indicador compacto de status de permissões.
 *
 * Substitui o PermissionsChecklist completo na tela de pré-captura.
 * Comportamento condicional:
 * - Todas concedidas: badge discreto verde com link para abrir sheet lateral
 * - Pendências: alerta inline com contagem e botão para abrir sheet lateral
 *
 * Reduz significativamente o espaço vertical ocupado na tela principal,
 * mantendo a informação acessível via sheet lateral sob demanda.
 *
 * @see Requisito 6 — Checklist de Permissões (refatoração UX)
 */
import React from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  ChevronRight,
  Loader2,
} from 'lucide-react';
import { usePermissionsStore } from '../stores/permissions-store';

// ─── Props ──────────────────────────────────────────────────────

interface PermissionsStatusBadgeProps {
  /** Callback para abrir o sheet lateral de permissões */
  onOpenSheet: () => void;
}

// ─── Componente principal ───────────────────────────────────────

/**
 * Badge compacto que indica o status das permissões do sistema.
 *
 * - Quando todas as permissões obrigatórias estão concedidas, exibe um
 *   indicador verde discreto clicável para consultar detalhes.
 * - Quando há permissões pendentes, exibe um alerta inline com contagem
 *   e botão para abrir o sheet lateral.
 *
 * @param props.onOpenSheet - Callback para abrir o PermissionsSheet
 */
export default function PermissionsStatusBadge({
  onOpenSheet,
}: PermissionsStatusBadgeProps): React.JSX.Element {
  const { permissions, allRequiredGranted, isChecking } = usePermissionsStore();

  const requiredPendingCount = permissions.filter(
    (p) => !p.granted && p.level === 'required',
  ).length;

  // Estado de carregamento inicial
  if (isChecking && permissions.length === 0) {
    return (
      <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.02] border border-white/[0.04]">
        <Loader2 className="h-4 w-4 text-primary animate-spin" aria-hidden="true" />
        <span className="text-xs text-white/40">Verificando permissões...</span>
      </div>
    );
  }

  // Todas as permissões obrigatórias concedidas — badge discreto
  if (allRequiredGranted) {
    return (
      <button
        type="button"
        onClick={onOpenSheet}
        className="w-full flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-emerald-500/[0.04] border border-emerald-500/10 hover:bg-emerald-500/[0.08] hover:border-emerald-500/20 transition-all cursor-pointer text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background group"
        aria-label="Permissões do sistema — todas concedidas. Clique para ver detalhes."
      >
        <CheckCircle2 className="h-4 w-4 text-emerald-400/70 flex-shrink-0" aria-hidden="true" />
        <span className="flex-1 text-xs text-emerald-400/60">
          Permissões do sistema verificadas
        </span>
        <ChevronRight className="h-3.5 w-3.5 text-emerald-400/30 group-hover:text-emerald-400/50 transition-colors" aria-hidden="true" />
      </button>
    );
  }

  // Permissões pendentes — alerta inline
  return (
    <button
      type="button"
      onClick={onOpenSheet}
      className="w-full flex items-center gap-2.5 px-4 py-3 rounded-xl bg-red-500/[0.06] border border-red-500/20 hover:bg-red-500/[0.10] hover:border-red-500/30 transition-all cursor-pointer text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background group"
      aria-label={`${requiredPendingCount} permissão(ões) obrigatória(s) pendente(s). Clique para resolver.`}
    >
      <AlertTriangle className="h-4 w-4 text-red-400 flex-shrink-0" aria-hidden="true" />
      <div className="flex-1 min-w-0">
        <span className="text-xs font-medium text-red-400/90">
          {requiredPendingCount} {requiredPendingCount === 1 ? 'permissão obrigatória pendente' : 'permissões obrigatórias pendentes'}
        </span>
        <span className="block text-[10px] text-red-400/50 mt-0.5">
          Resolva antes de iniciar a captura
        </span>
      </div>
      <ChevronRight className="h-3.5 w-3.5 text-red-400/40 group-hover:text-red-400/60 transition-colors" aria-hidden="true" />
    </button>
  );
}
