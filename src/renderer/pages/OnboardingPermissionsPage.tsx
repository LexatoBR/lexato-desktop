/**
 * OnboardingPermissionsPage — Página de onboarding de permissões do SO.
 *
 * Exibida na primeira execução do app (ou quando permissões obrigatórias
 * foram revogadas). Guia o usuário na concessão de todas as permissões
 * necessárias antes de usar o Lexato Desktop.
 *
 * Reutiliza o componente PermissionsChecklist com `showDescriptions = true`
 * e sem `captureType` para verificar TODAS as permissões da plataforma.
 *
 * @see Requisito 12 — Criar wizard de onboarding de permissões
 * @see Requisito 13 — Permitir pular o onboarding de permissões
 * @see Design — Seção 11 (OnboardingPermissionsPage)
 */
import React, { useState, useCallback } from 'react';
import { Shield, SkipForward, CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { useNavigationStore } from '../stores/navigation-store';
import { useOnboardingStore } from '../stores/onboarding-store';
import { usePermissionsStore } from '../stores/permissions-store';
import PermissionsChecklist from '../components/PermissionsChecklist';
import lexatoLogo from '../assets/lexato-logo.svg';

// ─── Dialog de aviso ao pular ───────────────────────────────────

interface SkipWarningDialogProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Dialog modal de aviso exibido quando o usuário tenta pular o onboarding.
 * Informa que permissões pendentes serão necessárias antes da primeira captura.
 *
 * @param props.open - Se o dialog está visível
 * @param props.onConfirm - Callback ao confirmar que deseja pular
 * @param props.onCancel - Callback ao cancelar e voltar ao onboarding
 */
function SkipWarningDialog({ open, onConfirm, onCancel }: SkipWarningDialogProps): React.JSX.Element | null {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="skip-warning-title"
    >
      <div className="relative w-full max-w-md mx-4 rounded-2xl border border-white/[0.08] bg-[#12151A] shadow-2xl">
        {/* Header */}
        <div className="px-6 pt-6 pb-4">
          <div className="flex items-center gap-3 mb-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-warning/10 border border-warning/20">
              <AlertTriangle className="h-5 w-5 text-warning" aria-hidden="true" />
            </div>
            <h2 id="skip-warning-title" className="text-lg font-semibold text-white">
              Pular configuração?
            </h2>
          </div>
        </div>

        {/* Conteúdo */}
        <div className="px-6 pb-4">
          <p className="text-sm text-white/60 leading-relaxed">
            As permissões pendentes serão necessárias antes da primeira captura.
            O botão "Iniciar Captura" ficará desabilitado até que todas as
            permissões obrigatórias sejam concedidas.
          </p>
          <p className="text-sm text-white/40 mt-3 leading-relaxed">
            Você poderá conceder as permissões a qualquer momento na tela de
            pré-captura.
          </p>
        </div>

        {/* Ações */}
        <div className="flex items-center justify-end gap-3 px-6 pb-6 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2.5 rounded-xl border border-white/[0.08] text-sm text-white/60 hover:bg-white/[0.04] hover:text-white/80 transition-all"
          >
            Voltar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-4 py-2.5 rounded-xl border border-warning/20 bg-warning/10 text-sm font-medium text-warning hover:bg-warning/20 transition-all"
          >
            Pular por Agora
          </button>
        </div>

        {/* Botão fechar */}
        <button
          type="button"
          onClick={onCancel}
          className="absolute top-4 right-4 p-1.5 rounded-lg text-white/30 hover:text-white/60 hover:bg-white/[0.04] transition-all"
          aria-label="Fechar"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

// ─── Componente principal ───────────────────────────────────────

/**
 * Página de onboarding de permissões do Lexato Desktop.
 *
 * Exibe tela de boas-vindas com logo, explicação sobre permissões
 * necessárias e o checklist completo de permissões da plataforma.
 * Oferece dois caminhos de saída: "Concluir Setup" (quando todas as
 * permissões obrigatórias estão concedidas) e "Pular por Agora"
 * (com dialog de aviso).
 *
 * @returns Página de onboarding renderizada
 */
export default function OnboardingPermissionsPage(): React.JSX.Element {
  const navigate = useNavigationStore((s) => s.navigate);
  const completeOnboarding = useOnboardingStore((s) => s.completeOnboarding);
  const allRequiredGranted = usePermissionsStore((s) => s.allRequiredGranted);

  const [showSkipWarning, setShowSkipWarning] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);

  /** Conclui o onboarding e navega para pré-captura */
  const handleComplete = useCallback(async () => {
    setIsCompleting(true);
    try {
      await completeOnboarding();
      navigate('pre-capture');
    } finally {
      setIsCompleting(false);
    }
  }, [completeOnboarding, navigate]);

  /** Confirma pular o onboarding após aviso */
  const handleSkipConfirm = useCallback(async () => {
    setShowSkipWarning(false);
    setIsCompleting(true);
    try {
      await completeOnboarding();
      navigate('pre-capture');
    } finally {
      setIsCompleting(false);
    }
  }, [completeOnboarding, navigate]);

  return (
    <div className="min-h-screen flex flex-col bg-[#0D0F11]">
      {/* Background sutil */}
      <div className="fixed inset-0 z-0 overflow-hidden" aria-hidden="true">
        <div className="absolute inset-0 bg-[#0D0F11]" />
        <div
          className="absolute rounded-full blur-[140px] w-[50vw] h-[50vw] max-w-[700px] max-h-[700px] top-[-10%] left-[50%] -translate-x-1/2"
          style={{ background: 'radial-gradient(circle, hsla(160,80%,45%,0.06) 0%, transparent 70%)' }}
        />
      </div>

      {/* Conteúdo */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-6 py-10">
        <div className="w-full max-w-lg space-y-8">
          {/* Header — Logo e boas-vindas */}
          <header className="text-center space-y-4">
            <img
              src={lexatoLogo}
              alt="Lexato"
              className="h-8 w-auto mx-auto"
            />
            <div className="space-y-2">
              <h1 className="text-xl font-semibold text-white">
                Configuração de Permissões
              </h1>
              <p className="text-sm text-white/50 leading-relaxed max-w-md mx-auto">
                O Lexato precisa de algumas permissões do sistema operacional
                para capturar e certificar evidências digitais com validade
                jurídica.
              </p>
            </div>
          </header>

          {/* Checklist de permissões — todas, com descrições */}
          <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-5">
            <PermissionsChecklist showDescriptions />
          </div>

          {/* Ações */}
          <div className="flex flex-col gap-3">
            {/* Botão "Concluir Setup" */}
            <button
              type="button"
              onClick={handleComplete}
              disabled={!allRequiredGranted || isCompleting}
              className="w-full flex items-center justify-center gap-2 px-5 py-3.5 rounded-xl bg-primary text-background font-semibold text-sm hover:bg-primary-hover shadow-lg shadow-primary/20 disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none transition-all"
              aria-label="Concluir configuração de permissões"
            >
              {isCompleting ? (
                <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
              ) : (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              )}
              Concluir Setup
            </button>

            {/* Botão "Pular por Agora" */}
            <button
              type="button"
              onClick={() => setShowSkipWarning(true)}
              disabled={isCompleting}
              className="w-full flex items-center justify-center gap-2 px-5 py-3 rounded-xl border border-white/[0.08] text-sm text-white/50 hover:bg-white/[0.04] hover:text-white/70 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
              aria-label="Pular configuração de permissões"
            >
              <SkipForward className="h-4 w-4" aria-hidden="true" />
              Pular por Agora
            </button>
          </div>

          {/* Nota de segurança */}
          <div className="flex items-start gap-2.5 px-4 py-3 rounded-xl bg-white/[0.02] border border-white/[0.04]">
            <Shield className="h-4 w-4 text-primary/50 mt-0.5 flex-shrink-0" aria-hidden="true" />
            <p className="text-[11px] text-white/30 leading-relaxed">
              As permissões são usadas exclusivamente para captura de evidências.
              Nenhum dado pessoal é coletado ou transmitido sem sua autorização.
            </p>
          </div>
        </div>
      </main>

      {/* Dialog de aviso ao pular */}
      <SkipWarningDialog
        open={showSkipWarning}
        onConfirm={handleSkipConfirm}
        onCancel={() => setShowSkipWarning(false)}
      />
    </div>
  );
}
