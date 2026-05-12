/**
 * GuidelinesSheet — Sheet lateral de orientações de segurança pré-captura.
 *
 * Redesenhado de modal central para sheet lateral (slide-in da direita).
 * Exibe apenas os 3 pontos principais de forma compacta, sem necessidade
 * de scroll. O checkbox é habilitado imediatamente.
 *
 * Vantagens sobre o modal anterior:
 * - Não bloqueia visão da tela principal
 * - Sem necessidade de scroll (conteúdo reduzido e essencial)
 * - Checkbox habilitado imediatamente (sem "rolar até o final")
 * - Animação suave de slide-in/out
 * - Mais espaço vertical disponível
 *
 * Animações:
 * - Abertura: overlay fade-in 200ms + sheet slide-in 300ms (ease-out)
 * - Fechamento: sheet slide-out 200ms + overlay fade-out 150ms
 * - Escape fecha e retorna foco ao elemento anterior
 *
 * Valida: Requisitos 8.4, 10.4, 10.5, 7.2
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Shield as ShieldIcon,
  Lock as LockIcon,
  Zap as ZapIcon,
  CheckCircle as CheckCircleIcon,
  X as XIcon,
} from 'lucide-react';
import { Button } from './ui/Button';

interface GuidelinesModalProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Variante: 'web' (padrão) ou 'whatsapp_desktop' */
  variant?: 'web' | 'whatsapp_desktop';
}

function GuidelineItem({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3 p-3 rounded-xl bg-white/[0.02] border border-white/[0.04]">
      <div className="p-1.5 rounded-lg bg-white/[0.04] mt-0.5 flex-shrink-0">{icon}</div>
      <div>
        <p className="text-sm font-medium text-white/80">{title}</p>
        <p className="text-xs text-white/40 mt-1 leading-relaxed">{text}</p>
      </div>
    </div>
  );
}

export default function GuidelinesModal({ open, onConfirm, onCancel, variant = 'web' }: GuidelinesModalProps): React.JSX.Element | null {
  const [acknowledged, setAcknowledged] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  /** Captura o elemento focado ao abrir e reseta estado ao fechar */
  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setAcknowledged(false);
      setIsClosing(false);
    }
  }, [open]);

  /** Escape fecha sheet e retorna foco (Req 8.4) */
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

  /** Dispara animação de fechamento antes de chamar onCancel */
  const handleClose = useCallback(() => {
    setIsClosing(true);
    setTimeout(() => {
      previousFocusRef.current?.focus();
      onCancel();
    }, 200);
  }, [onCancel]);

  /** Confirma e retorna foco */
  const handleConfirm = useCallback(() => {
    previousFocusRef.current?.focus();
    onConfirm();
  }, [onConfirm]);

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-sm transition-opacity duration-200 ${isClosing ? 'opacity-0' : 'opacity-100'}`}
      onClick={handleClose}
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
              <div className="p-2 rounded-xl bg-emerald-500/10">
                <ShieldIcon className="h-5 w-5 text-emerald-400" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-white">Orientações de segurança</h2>
                <p className="text-xs text-white/40 mt-0.5">Leia antes de prosseguir</p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="p-1.5 rounded-lg hover:bg-white/[0.06] transition-colors"
              aria-label="Fechar"
            >
              <XIcon className="h-4 w-4 text-white/40" />
            </button>
          </div>
        </div>

        {/* Conteúdo — sem necessidade de scroll na maioria dos casos */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-3">
          {variant === 'whatsapp_desktop' ? (
            <>
              <GuidelineItem
                icon={<ShieldIcon className="h-4 w-4 text-emerald-400" />}
                title="Ambiente forense controlado"
                text="Qualquer tentativa de manipulação será detectada e impedirá o prosseguimento da captura."
              />
              <GuidelineItem
                icon={<LockIcon className="h-4 w-4 text-emerald-400" />}
                title="Mantenha a janela visível"
                text="Não minimize o WhatsApp Desktop e evite sobrepor outras janelas durante a gravação."
              />
              <GuidelineItem
                icon={<ZapIcon className="h-4 w-4 text-emerald-400" />}
                title="Coleta automática de rede"
                text="Metadados de rede (certificados TLS, ASN) são coletados automaticamente para comprovar autenticidade."
              />
              <GuidelineItem
                icon={<ShieldIcon className="h-4 w-4 text-emerald-400" />}
                title="Crédito só após confirmação"
                text="Você revisará a captura na prévia. Só consumirá 1 crédito ao aprovar a evidência."
              />
            </>
          ) : (
            <>
              <GuidelineItem
                icon={<LockIcon className="h-4 w-4 text-emerald-400" />}
                title="Modo Lockdown ativo"
                text="Teclado físico, clipboard e DevTools serão bloqueados. Use o Teclado Virtual integrado para digitar."
              />
              <GuidelineItem
                icon={<ShieldIcon className="h-4 w-4 text-emerald-400" />}
                title="Registro forense completo"
                text="Toda navegação é registrada com timestamp NTP. Ferramentas de manipulação são detectadas automaticamente."
              />
              <GuidelineItem
                icon={<ZapIcon className="h-4 w-4 text-emerald-400" />}
                title="Crédito só após confirmação"
                text="Revise a captura na prévia. Só consumirá 1 crédito ao aprovar. A janela ficará com tamanho fixo durante a captura."
              />
            </>
          )}
        </div>

        {/* Footer — fixo no fundo */}
        <div className="px-6 py-5 border-t border-white/[0.06] space-y-4 flex-shrink-0">
          <label
            htmlFor="guidelines-ack"
            className="flex items-start gap-3 cursor-pointer p-3 rounded-xl hover:bg-white/[0.02] transition-colors"
          >
            <input
              id="guidelines-ack"
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-white/20 bg-white/[0.04] text-emerald-500 accent-emerald-500"
            />
            <span className="text-xs text-white/60 leading-relaxed">
              Li e estou ciente das orientações. Entendo que o ambiente será controlado durante a captura.
            </span>
            {acknowledged && (
              <CheckCircleIcon className="h-5 w-5 text-primary shrink-0 anim-check-scale" />
            )}
          </label>

          <div className="flex gap-3">
            <Button type="button" variant="secondary" onClick={handleClose} className="flex-1">
              Cancelar
            </Button>
            <Button type="button" variant="primary" onClick={handleConfirm} disabled={!acknowledged} className="flex-1">
              Entendi, prosseguir
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
