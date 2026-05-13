/**
 * GuidelinesModal — Modal de orientações de segurança pré-captura.
 *
 * O usuário é obrigado a rolar até o final e marcar o checkbox
 * antes de prosseguir. Largura expandida e altura responsiva via
 * max-height em vh com fallback para telas menores.
 *
 * Indicador de scroll animado (seta + texto) aparece quando há
 * conteúdo abaixo da dobra e desaparece ao rolar até o final.
 *
 * Animações:
 * - Abertura: overlay fade-in 200ms + conteúdo scale-in 300ms
 * - Fechamento: conteúdo scale-out 200ms + overlay fade-out 150ms
 * - Checkmark animado (scale-in com bounce) ao confirmar orientações
 * - Seta de scroll com animação bounce vertical
 * - Escape fecha modal e retorna foco ao elemento que o abriu
 *
 * Valida: Requisitos 8.4, 10.4, 10.5, 7.2
 */
import React, { useState, useCallback, useRef, useEffect } from 'react';
import {
  Shield as ShieldIcon,
  Lock as LockIcon,
  Zap as ZapIcon,
  CheckCircle as CheckCircleIcon,
  ChevronDown as ChevronDownIcon,
} from 'lucide-react';
import { Button } from './ui/Button';

interface GuidelinesModalProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Variante do modal: 'web' (padrão) ou 'whatsapp_desktop' */
  variant?: 'web' | 'whatsapp_desktop';
}

function GuidelineItem({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3 p-3 rounded-xl bg-white/[0.02] border border-white/[0.04]">
      <div className="p-1.5 rounded-lg bg-white/[0.04] mt-0.5 flex-shrink-0">{icon}</div>
      <div>
        <p className="text-sm font-medium text-white/70">{title}</p>
        <p className="text-xs text-white/35 mt-1 leading-relaxed">{text}</p>
      </div>
    </div>
  );
}

export default function GuidelinesModal({ open, onConfirm, onCancel, variant = 'web' }: GuidelinesModalProps): React.JSX.Element | null {
  const [acknowledged, setAcknowledged] = useState(false);
  const [hasScrolledToEnd, setHasScrolledToEnd] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [showScrollIndicator, setShowScrollIndicator] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  /** Captura o elemento focado ao abrir e reseta estado ao fechar */
  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setAcknowledged(false);
      setHasScrolledToEnd(false);
      setIsClosing(false);
      setShowScrollIndicator(true);
    }
  }, [open]);

  /** Verifica se o conteúdo precisa de scroll ao abrir */
  useEffect(() => {
    if (!open || isClosing) return;
    // Aguarda o render para medir o conteúdo
    const timer = setTimeout(() => {
      const el = scrollRef.current;
      if (!el) return;
      // Se o conteúdo cabe sem scroll, não mostra indicador
      if (el.scrollHeight <= el.clientHeight + 20) {
        setShowScrollIndicator(false);
        setHasScrolledToEnd(true);
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [open, isClosing]);

  /** Escape fecha modal e retorna foco (Req 8.4) */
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
    // Aguarda a animação de saída mais longa (scale-out 200ms) antes de fechar
    setTimeout(() => {
      previousFocusRef.current?.focus();
      onCancel();
    }, 200);
  }, [onCancel]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Esconde o indicador de scroll assim que o usuário começa a rolar
    if (el.scrollTop > 10 && showScrollIndicator) {
      setShowScrollIndicator(false);
    }
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 20 && !hasScrolledToEnd) {
      setHasScrolledToEnd(true);
      setShowScrollIndicator(false);
    }
  }, [hasScrolledToEnd, showScrollIndicator]);

  /** Confirma e retorna foco */
  const handleConfirm = useCallback(() => {
    previousFocusRef.current?.focus();
    onConfirm();
  }, [onConfirm]);

  if (!open) return null;

  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm ${isClosing ? 'anim-fade-out' : 'anim-fade-in'}`}>
      <div className={`bg-[#0d0c10]/95 border border-white/10 rounded-2xl max-w-2xl w-full mx-4 shadow-2xl flex flex-col ${isClosing ? 'anim-scale-out' : 'anim-scale-in'}`} style={{ maxHeight: 'min(80vh, 640px)' }}>
        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b border-white/[0.06] flex-shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/10">
              <ShieldIcon className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Orientações de segurança</h2>
              <p className="text-xs text-white/40 mt-0.5">Leia atentamente antes de prosseguir</p>
            </div>
          </div>
        </div>

        {/* Área rolável — altura responsiva */}
        <div className="relative flex-1 min-h-0">
          <div ref={scrollRef} onScroll={handleScroll}
            className="overflow-y-auto px-6 py-4 space-y-3 h-full">

          {variant === 'whatsapp_desktop' ? (
            /* Orientações específicas para WhatsApp Desktop (Requisito 9.1) */
            <>
              <GuidelineItem icon={<ShieldIcon className="h-4 w-4 text-emerald-400" />} title="Ambiente isolado e protegido"
                text="A captura ocorre em ambiente forense controlado. Qualquer tentativa de manipulação será detectada, registrada e impedirá o prosseguimento da captura." />
              <GuidelineItem icon={<LockIcon className="h-4 w-4 text-emerald-400" />} title="Mantenha a janela visível"
                text="Mantenha a janela do WhatsApp Desktop visível e não minimizada durante toda a captura. A gravação captura apenas o conteúdo visível da janela." />
              <GuidelineItem icon={<ZapIcon className="h-4 w-4 text-emerald-400" />} title="Não sobreponha com outros aplicativos"
                text="Evite posicionar outras janelas sobre o WhatsApp Desktop. Qualquer sobreposição será registrada na gravação." />
              <GuidelineItem icon={<ShieldIcon className="h-4 w-4 text-emerald-400" />} title="Navegue naturalmente"
                text="Role pelas conversas e mensagens normalmente. Toda a navegação será registrada no vídeo com integridade forense." />
              <GuidelineItem icon={<ZapIcon className="h-4 w-4 text-emerald-400" />} title="Coleta automática de rede"
                text="O sistema coleta automaticamente metadados de rede (conexões, certificados TLS, ASN) para comprovar a autenticidade da comunicação com servidores da Meta." />
              <GuidelineItem icon={<LockIcon className="h-4 w-4 text-emerald-400" />} title="Janela de controle flutuante"
                text="Uma janela flutuante compacta exibirá controles de gravação. Ela não aparece na captura de vídeo — é invisível para a evidência." />
              <GuidelineItem icon={<ShieldIcon className="h-4 w-4 text-emerald-400" />} title="Crédito só após confirmação"
                text="Nenhum crédito será abatido automaticamente. Você revisará a captura na tela de prévia e só consumirá 1 crédito ao aprovar a evidência." />
            </>
          ) : (
            /* Orientações padrão para modo web */
            <>
              <GuidelineItem icon={<LockIcon className="h-4 w-4 text-emerald-400" />} title="Modo Lockdown"
                text="O Modo Lockdown será ativado automaticamente durante a captura, bloqueando teclado físico, clipboard e DevTools. Isso garante a integridade forense da evidência." />
              <GuidelineItem icon={<ShieldIcon className="h-4 w-4 text-emerald-400" />} title="Log forense com timestamp NTP"
                text="Toda a navegação e interação serão registradas em log forense com timestamp verificado via servidor NTP. Cada ação é rastreável e auditável." />
              <GuidelineItem icon={<ZapIcon className="h-4 w-4 text-emerald-400" />} title="Teclado Virtual exclusivo"
                text="A digitação durante a captura será feita exclusivamente pelo Teclado Virtual integrado. O teclado físico ficará bloqueado para garantir que toda entrada seja registrada no log forense." />
              <GuidelineItem icon={<ShieldIcon className="h-4 w-4 text-emerald-400" />} title="Detecção de ferramentas de manipulação"
                text="Ferramentas de gravação de tela, câmeras virtuais e depuradores serão detectados automaticamente. Se encontrados, a captura será bloqueada para preservar a validade da evidência." />
              <GuidelineItem icon={<ZapIcon className="h-4 w-4 text-emerald-400" />} title="Crédito só após confirmação"
                text="Nenhum crédito será abatido automaticamente. Você terá a oportunidade de revisar a captura na tela de prévia e só consumirá 1 crédito se aprovar a evidência." />
              <GuidelineItem icon={<LockIcon className="h-4 w-4 text-emerald-400" />} title="Redimensionamento bloqueado"
                text="O tamanho da janela será travado durante todo o processo de captura para garantir consistência na resolução da evidência. A janela só poderá ser redimensionada após o término." />
            </>
          )}
          {!hasScrolledToEnd && (
            <div className="text-center py-2">
              <span className="text-xs text-white/20">Continue rolando para habilitar a confirmação</span>
            </div>
          )}
        </div>

          {/* Indicador de scroll com seta animada */}
          {showScrollIndicator && !hasScrolledToEnd && (
            <div className="absolute bottom-0 left-0 right-0 pointer-events-none anim-fade-in">
              <div className="h-16 bg-gradient-to-t from-[#0d0c10]/95 to-transparent" />
              <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1">
                <span className="text-[10px] text-white/40 font-medium">Role para ler tudo</span>
                <ChevronDownIcon className="h-4 w-4 text-emerald-400/50 animate-bounce" />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.06] space-y-4 flex-shrink-0">
          <label htmlFor="guidelines-ack"
            className={`flex items-start gap-3 cursor-pointer p-3 rounded-xl transition-colors ${hasScrolledToEnd ? 'hover:bg-white/[0.02]' : 'opacity-40 cursor-not-allowed'}`}>
            <input id="guidelines-ack" type="checkbox" checked={acknowledged} disabled={!hasScrolledToEnd}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-white/20 bg-white/[0.04] text-emerald-500 accent-emerald-500 disabled:opacity-30" />
            <span className="text-xs text-white/50 leading-relaxed">
              Li e estou ciente de todas as orientações acima. Entendo que o ambiente será controlado durante toda a sessão de captura.
            </span>
            {/* Checkmark animado ao confirmar orientações (Req 7.2) */}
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
