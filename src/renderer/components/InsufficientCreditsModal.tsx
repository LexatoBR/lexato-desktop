/**
 * InsufficientCreditsModal — Modal exibido quando o usuário tenta iniciar
 * uma captura sem créditos suficientes.
 *
 * Oferece opção de comprar créditos (redireciona para a página web)
 * ou cancelar e voltar ao formulário.
 */
import React, { useEffect, useRef } from 'react';
import { Zap as ZapIcon, ShoppingCart as ShoppingCartIcon, X as XIcon } from 'lucide-react';

interface InsufficientCreditsModalProps {
  open: boolean;
  balance: number;
  onClose: () => void;
  onBuyCredits: () => void;
}

export default function InsufficientCreditsModal({
  open,
  balance,
  onClose,
  onBuyCredits,
}: InsufficientCreditsModalProps): React.JSX.Element | null {
  const dialogRef = useRef<HTMLDivElement>(null);

  // Focus trap + Esc para fechar
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    if (dialogRef.current) {
      const firstBtn = dialogRef.current.querySelector('button');
      firstBtn?.focus();
    }
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 anim-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="insufficient-credits-title"
    >
      <div
        ref={dialogRef}
        className="bg-[#0d0c10]/95 border border-white/10 rounded-2xl max-w-md w-full mx-4 shadow-2xl anim-scale-in"
      >
        {/* Header */}
        <div className="px-6 pt-6 pb-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-red-500/10 border border-red-500/20">
                <ZapIcon className="h-5 w-5 text-red-400" />
              </div>
              <h2 id="insufficient-credits-title" className="text-lg font-semibold text-white">
                Créditos insuficientes
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar"
              className="text-white/30 hover:text-white/60 transition-colors rounded-lg p-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <XIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Conteúdo */}
        <div className="px-6 space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-red-500/20 bg-red-500/5 p-4">
            <ZapIcon className="h-5 w-5 shrink-0 text-red-400 mt-0.5" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-red-400">
                Saldo atual: {balance} {balance === 1 ? 'crédito' : 'créditos'}
              </p>
              <p className="text-xs text-white/50">
                Você precisa de pelo menos 1 crédito para iniciar uma captura.
                O crédito só será consumido após você revisar e aprovar a evidência.
              </p>
            </div>
          </div>

          <p className="text-sm text-white/40">
            Adquira créditos para continuar utilizando o Lexato Desktop.
            Cada captura aprovada consome 1 crédito.
          </p>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-3 px-6 py-5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-lg border border-white/[0.08] bg-white/[0.02] text-white/50 text-sm hover:bg-white/[0.05] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-colors"
          >
            Voltar
          </button>
          <button
            type="button"
            onClick={onBuyCredits}
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-background font-semibold text-sm hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background shadow-lg shadow-primary/20 transition-all"
          >
            <ShoppingCartIcon className="h-4 w-4" />
            Comprar créditos
          </button>
        </div>
      </div>

    </div>
  );
}
