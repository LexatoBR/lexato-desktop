/**
 * WhatsAppDetectionModal — Modal informativo exibido quando o usuário
 * digita web.whatsapp.com no campo de URL no modo web.
 *
 * Explica a limitação do WhatsApp Web (detecção de navegador) e
 * recomenda o modo WhatsApp Desktop. Oferece botão para alternar
 * automaticamente o modo de captura.
 *
 * Design consistente com GuidelinesModal.
 *
 * @see Requisito 1.4 — Detecção de web.whatsapp.com
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { MessageCircle, AlertTriangle, X as XIcon } from 'lucide-react';
import { Button } from './ui/Button';

interface WhatsAppDetectionModalProps {
  /** Se o modal está aberto */
  open: boolean;
  /** Callback ao clicar "Usar WhatsApp Desktop" — alterna o modo de captura */
  onSwitchMode: () => void;
  /** Callback ao fechar o modal sem alternar */
  onClose: () => void;
}

export default function WhatsAppDetectionModal({
  open,
  onSwitchMode,
  onClose,
}: WhatsAppDetectionModalProps): React.JSX.Element | null {
  const [isClosing, setIsClosing] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Captura o elemento focado ao abrir e reseta estado ao fechar
  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setIsClosing(false);
    }
  }, [open]);

  // Escape fecha modal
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

  const handleClose = useCallback(() => {
    setIsClosing(true);
    setTimeout(() => {
      previousFocusRef.current?.focus();
      onClose();
    }, 200);
  }, [onClose]);

  const handleSwitchMode = useCallback(() => {
    setIsClosing(true);
    setTimeout(() => {
      previousFocusRef.current?.focus();
      onSwitchMode();
    }, 200);
  }, [onSwitchMode]);

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm ${
        isClosing ? 'anim-fade-out' : 'anim-fade-in'
      }`}
    >
      <div
        className={`bg-[#0d0c10]/95 border border-white/10 rounded-2xl max-w-lg w-full mx-4 shadow-2xl ${
          isClosing ? 'anim-scale-out' : 'anim-scale-in'
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="whatsapp-detection-title"
      >
        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b border-white/[0.06]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-amber-500/10">
                <AlertTriangle className="h-5 w-5 text-amber-400" />
              </div>
              <div>
                <h2
                  id="whatsapp-detection-title"
                  className="text-base font-semibold text-white"
                >
                  WhatsApp Web detectado
                </h2>
                <p className="text-xs text-white/40 mt-0.5">
                  Recomendamos usar o modo WhatsApp Desktop
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Fechar"
              className="text-white/30 hover:text-white/60 transition-colors p-1 rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Conteúdo */}
        <div className="px-6 py-5 space-y-4">
          <div className="flex items-start gap-3 p-3 rounded-xl bg-white/[0.02] border border-white/[0.04]">
            <div className="p-1.5 rounded-lg bg-amber-500/[0.08] mt-0.5 flex-shrink-0">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
            </div>
            <div>
              <p className="text-sm font-medium text-white/70">
                Limitação do WhatsApp Web
              </p>
              <p className="text-xs text-white/35 mt-1 leading-relaxed">
                O WhatsApp Web possui detecção avançada de navegador que impede
                o funcionamento correto dentro do Lexato. A captura pode falhar
                ou apresentar conteúdo incompleto.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 p-3 rounded-xl bg-emerald-500/[0.04] border border-emerald-500/15">
            <div className="p-1.5 rounded-lg bg-emerald-500/[0.08] mt-0.5 flex-shrink-0">
              <MessageCircle className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <p className="text-sm font-medium text-white/70">
                Recomendação: WhatsApp Desktop
              </p>
              <p className="text-xs text-white/35 mt-1 leading-relaxed">
                O modo WhatsApp Desktop captura diretamente a janela do
                aplicativo instalado, com coleta forense completa de metadados
                de rede e processo.
              </p>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.06] flex gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={handleClose}
            className="flex-1"
          >
            Fechar
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={handleSwitchMode}
            className="flex-1"
          >
            <MessageCircle className="h-4 w-4 mr-2" />
            Usar WhatsApp Desktop
          </Button>
        </div>
      </div>
    </div>
  );
}
