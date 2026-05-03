/**
 * CaptureModeCards — Seleção de modo de captura (web ou WhatsApp Desktop).
 *
 * Exibido como primeiro passo na PreCapturePage. O usuário escolhe entre
 * capturar conteúdo online (websites) ou capturar o WhatsApp Desktop.
 *
 * Layout horizontal (grid 2 colunas) com ilustrações animadas via motion/react
 * dentro de cada card, simulando visualmente o tipo de captura.
 *
 * Quando um modo é selecionado, os cards colapsam em um indicador compacto
 * para otimizar espaço, permitindo trocar o modo com um clique.
 *
 * Acessibilidade: role="radio", aria-checked, focus-visible.
 * Animações: motion/react com prefers-reduced-motion automático.
 *
 * @see Requisito 1.1 — Dois cards de seleção de modo
 */
import React, { useState, useEffect, useRef } from 'react';
import { Globe, MessageCircle, ChevronDown } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import BrowserIllustration from './illustrations/BrowserIllustration';
import WhatsAppIllustration from './illustrations/WhatsAppIllustration';

/** Modo de captura selecionável */
export type CaptureMode = 'web' | 'whatsapp_desktop';

/** Metadados de cada modo para reutilização no estado colapsado */
const MODE_META: Record<CaptureMode, { label: string; description: string; tags: string[] }> = {
  web: {
    label: 'Conteúdo Online / Websites',
    description: 'Capture páginas web, redes sociais, e-mails e qualquer conteúdo acessível por navegador.',
    tags: ['Screenshot', 'Vídeo', 'HTML + TLS'],
  },
  whatsapp_desktop: {
    label: 'WhatsApp Desktop',
    description: 'Capture conversas do WhatsApp diretamente do aplicativo instalado no seu computador.',
    tags: ['Vídeo', 'Metadados de rede', 'Forense'],
  },
};

interface CaptureModeCardsProps {
  /** Modo atualmente selecionado */
  captureMode: CaptureMode | null;
  /** Callback ao selecionar um modo */
  onSelect: (mode: CaptureMode) => void;
  /** Se deve exibir mensagem de erro */
  showError: boolean;
  /** Mensagem de erro a exibir */
  errorMessage?: string;
  /** Callback para limpar a seleção e voltar à escolha de modo */
  onClear?: () => void;
}

interface ModeCardProps {
  mode: CaptureMode;
  selected: boolean;
  justSelected: boolean;
  onSelect: () => void;
  icon: React.ReactNode;
  label: string;
  description: string;
  tags: string[];
  illustration: React.ReactNode;
  /** Índice para stagger de animação */
  index: number;
}

/**
 * Card individual de modo de captura com ilustração animada.
 * Layout vertical: ilustração no topo, informações embaixo.
 */
function ModeCard({
  mode: _mode,
  selected,
  justSelected,
  onSelect,
  icon,
  label,
  description,
  tags,
  illustration,
  index,
}: ModeCardProps): React.JSX.Element {
  return (
    <motion.button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      aria-label={`Modo de captura: ${label}`}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.45,
        delay: index * 0.1,
        ease: [0.16, 1, 0.3, 1],
      }}
      whileHover={{ scale: 1.015, transition: { duration: 0.2 } }}
      whileTap={{ scale: 0.98 }}
      className={`relative flex flex-col w-full text-left rounded-2xl border overflow-hidden transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
        justSelected
          ? 'anim-border-pulse-emerald'
          : ''
      } ${
        selected
          ? 'border-emerald-500/40 bg-emerald-500/[0.04] shadow-[0_0_24px_rgba(0,222,165,0.08)]'
          : 'border-white/[0.06] bg-white/[0.015] hover:border-white/[0.15] hover:bg-white/[0.025]'
      }`}
    >
      {/* Área da ilustração */}
      <div
        className={`relative w-full h-[140px] flex items-center justify-center overflow-hidden transition-colors duration-300 ${
          selected
            ? 'bg-emerald-500/[0.03]'
            : 'bg-white/[0.01]'
        }`}
      >
        {/* Gradiente sutil no fundo */}
        <div
          className={`absolute inset-0 transition-opacity duration-500 ${
            selected ? 'opacity-100' : 'opacity-0'
          }`}
          style={{
            background: 'radial-gradient(ellipse at center, rgba(0, 222, 165, 0.06) 0%, transparent 70%)',
          }}
        />
        <div className="relative w-full h-full p-2">
          {illustration}
        </div>
      </div>

      {/* Separador */}
      <div
        className={`w-full h-px transition-colors duration-200 ${
          selected ? 'bg-emerald-500/20' : 'bg-white/[0.04]'
        }`}
      />

      {/* Informações do modo */}
      <div className="flex items-start gap-3 px-4 py-3.5">
        <div
          className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors duration-200 ${
            selected ? 'bg-emerald-500/15' : 'bg-white/[0.04]'
          }`}
        >
          {icon}
        </div>
        <div className="flex-1 min-w-0">
          <span
            className={`text-[13px] font-medium leading-tight transition-colors duration-200 ${
              selected ? 'text-white' : 'text-white/70'
            }`}
          >
            {label}
          </span>
          <p className="text-[10.5px] text-white/30 mt-0.5 leading-relaxed line-clamp-2">
            {description}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <span
                key={tag}
                className={`px-1.5 py-0.5 rounded-md text-[9px] transition-colors duration-200 ${
                  selected
                    ? 'bg-emerald-500/[0.08] text-emerald-400/40'
                    : 'bg-white/[0.03] text-white/20'
                }`}
              >
                {tag}
              </span>
            ))}
          </div>
        </div>
        {/* Indicador de seleção (radio button visual) */}
        <div
          className={`w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0 mt-0.5 transition-colors duration-200 ${
            selected
              ? 'border-emerald-400 bg-emerald-500'
              : 'border-white/15 bg-transparent'
          }`}
        >
          <AnimatePresence>
            {selected && (
              <motion.div
                className="w-1.5 h-1.5 rounded-full bg-white"
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                exit={{ scale: 0 }}
                transition={{ duration: 0.2, ease: [0.34, 1.56, 0.64, 1] }}
              />
            )}
          </AnimatePresence>
        </div>
      </div>
    </motion.button>
  );
}

/**
 * Indicador compacto do modo selecionado (estado colapsado).
 * Exibe ícone, nome do modo e botão para trocar.
 */
function CollapsedModeIndicator({
  mode,
  onClear,
}: {
  mode: CaptureMode;
  onClear: () => void;
}): React.JSX.Element {
  const meta = MODE_META[mode];
  const Icon = mode === 'web' ? Globe : MessageCircle;

  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
      className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.04]"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-8 h-8 rounded-lg bg-emerald-500/15 flex items-center justify-center flex-shrink-0">
          <Icon className="h-4 w-4 text-emerald-400" />
        </div>
        <div className="min-w-0">
          <span className="text-xs font-medium text-white/50 uppercase tracking-wider">Modo de captura</span>
          <p className="text-sm font-medium text-white/90 truncate">{meta.label}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onClear}
        aria-label="Alterar modo de captura"
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-emerald-400/70 hover:text-emerald-400 hover:bg-emerald-500/[0.08] border border-transparent hover:border-emerald-500/20 transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background flex-shrink-0"
      >
        Alterar
        <ChevronDown className="h-3.5 w-3.5" />
      </button>
    </motion.div>
  );
}

/**
 * Cards de seleção de modo de captura.
 *
 * Layout horizontal (grid 2 colunas) com ilustrações animadas.
 * Quando nenhum modo está selecionado, exibe os dois cards expandidos.
 * Quando um modo é selecionado, colapsa em um indicador compacto.
 *
 * @param props.captureMode - Modo atualmente selecionado (null = nenhum)
 * @param props.onSelect - Callback ao selecionar um modo
 * @param props.showError - Se deve exibir mensagem de erro
 * @param props.errorMessage - Mensagem de erro a exibir
 * @param props.onClear - Callback para limpar a seleção e voltar à escolha de modo
 */
export default function CaptureModeCards({
  captureMode,
  onSelect,
  showError,
  errorMessage,
  onClear,
}: CaptureModeCardsProps): React.JSX.Element {
  const [justSelected, setJustSelected] = useState<CaptureMode | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Limpa o estado justSelected após 300ms (duração da animação scale)
  useEffect(() => {
    if (justSelected) {
      timerRef.current = setTimeout(() => setJustSelected(null), 300);
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [justSelected]);

  const handleSelect = (mode: CaptureMode) => {
    setJustSelected(mode);
    onSelect(mode);
  };

  // Estado colapsado: modo já selecionado
  if (captureMode !== null && onClear) {
    return (
      <section>
        <CollapsedModeIndicator mode={captureMode} onClear={onClear} />
      </section>
    );
  }

  return (
    <section>
      <fieldset>
        <legend className="block text-xs font-medium text-white/50 uppercase tracking-wider mb-3">
          Modo de captura{' '}
          <span aria-label="obrigatório" className="text-red-400 ml-1">
            *
          </span>
        </legend>
        <div className="grid grid-cols-2 gap-4">
          <ModeCard
            mode="web"
            selected={captureMode === 'web'}
            justSelected={justSelected === 'web'}
            onSelect={() => handleSelect('web')}
            icon={
              <Globe
                className={`h-4.5 w-4.5 transition-colors duration-200 ${
                  captureMode === 'web'
                    ? 'text-emerald-400'
                    : 'text-emerald-400/40'
                }`}
              />
            }
            label={MODE_META.web.label}
            description={MODE_META.web.description}
            tags={MODE_META.web.tags}
            illustration={<BrowserIllustration selected={captureMode === 'web'} />}
            index={0}
          />
          <ModeCard
            mode="whatsapp_desktop"
            selected={captureMode === 'whatsapp_desktop'}
            justSelected={justSelected === 'whatsapp_desktop'}
            onSelect={() => handleSelect('whatsapp_desktop')}
            icon={
              <MessageCircle
                className={`h-4.5 w-4.5 transition-colors duration-200 ${
                  captureMode === 'whatsapp_desktop'
                    ? 'text-emerald-400'
                    : 'text-emerald-400/40'
                }`}
              />
            }
            label={MODE_META.whatsapp_desktop.label}
            description={MODE_META.whatsapp_desktop.description}
            tags={MODE_META.whatsapp_desktop.tags}
            illustration={<WhatsAppIllustration selected={captureMode === 'whatsapp_desktop'} />}
            index={1}
          />
        </div>

        {showError && errorMessage && (
          <motion.div
            initial={{ opacity: 0, y: -6, height: 0 }}
            animate={{ opacity: 1, y: 0, height: 'auto' }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
          >
            <p role="alert" className="mt-2 text-xs text-red-400">
              {errorMessage}
            </p>
          </motion.div>
        )}
      </fieldset>
    </section>
  );
}
