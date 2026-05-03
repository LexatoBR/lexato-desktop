/**
 * WhatsAppIllustration — Ilustração animada de conversa WhatsApp Desktop.
 *
 * SVG inline com animações motion/react simulando:
 * - Interface do WhatsApp Desktop com sidebar e área de chat
 * - Bolhas de mensagem aparecendo progressivamente
 * - Indicador de digitação animado
 *
 * Usa cores do design system Lexato (emerald/primary tones).
 * Respeita prefers-reduced-motion via motion.
 */
import React from 'react';
import { motion } from 'motion/react';

interface WhatsAppIllustrationProps {
  /** Se o card está selecionado */
  selected?: boolean;
}

/**
 * Ilustração animada de conversa WhatsApp para o card de captura WhatsApp Desktop.
 *
 * @param props.selected - Indica se o card está selecionado (intensifica cores)
 */
export default function WhatsAppIllustration({
  selected = false,
}: WhatsAppIllustrationProps): React.JSX.Element {
  const accent = selected ? 'rgba(0, 222, 165, 0.5)' : 'rgba(0, 222, 165, 0.2)';
  const accentBubble = selected ? 'rgba(0, 222, 165, 0.12)' : 'rgba(0, 222, 165, 0.06)';
  const lineColor = selected ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.06)';
  const bubbleReceived = selected ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.035)';

  return (
    <svg
      viewBox="0 0 280 180"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="w-full h-full"
      aria-hidden="true"
    >
      {/* Janela principal */}
      <motion.rect
        x="20"
        y="16"
        width="240"
        height="148"
        rx="10"
        fill="rgba(255,255,255,0.03)"
        stroke={selected ? 'rgba(0, 222, 165, 0.2)' : 'rgba(255,255,255,0.06)'}
        strokeWidth="1"
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
      />

      {/* Sidebar de contatos */}
      <motion.rect
        x="20"
        y="16"
        width="80"
        height="148"
        rx="10"
        fill="rgba(255,255,255,0.02)"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.4, delay: 0.1 }}
      />
      {/* Recorte para cantos retos à direita da sidebar */}
      <motion.rect
        x="90"
        y="16"
        width="10"
        height="148"
        fill="rgba(255,255,255,0.02)"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.4, delay: 0.1 }}
      />

      {/* Separador vertical sidebar */}
      <motion.line
        x1="100"
        y1="16"
        x2="100"
        y2="164"
        stroke="rgba(255,255,255,0.06)"
        strokeWidth="0.5"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.5, delay: 0.2 }}
      />

      {/* Header da sidebar — busca */}
      <motion.rect
        x="28"
        y="24"
        width="64"
        height="10"
        rx="5"
        fill="rgba(255,255,255,0.04)"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, delay: 0.2 }}
      />

      {/* Contatos na sidebar */}
      {[0, 1, 2, 3].map((i) => (
        <motion.g
          key={`contact-${i}`}
          initial={{ opacity: 0, x: -8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.3, delay: 0.3 + i * 0.08 }}
        >
          {/* Avatar */}
          <circle
            cx="36"
            cy={50 + i * 28}
            r="8"
            fill={i === 0 ? accent : 'rgba(255,255,255,0.04)'}
          />
          {/* Nome */}
          <rect
            x="48"
            y={46 + i * 28}
            width={i === 0 ? 38 : 30 + (i % 2) * 10}
            height="3"
            rx="1.5"
            fill={i === 0 ? 'rgba(255,255,255,0.2)' : 'rgba(255,255,255,0.08)'}
          />
          {/* Preview da mensagem */}
          <rect
            x="48"
            y={52 + i * 28}
            width={25 + (i % 3) * 8}
            height="2.5"
            rx="1.25"
            fill="rgba(255,255,255,0.04)"
          />
          {/* Indicador de contato ativo */}
          {i === 0 && (
            <rect
              x="20"
              y={40 + i * 28}
              width="80"
              height="22"
              rx="0"
              fill="rgba(0, 222, 165, 0.04)"
            />
          )}
        </motion.g>
      ))}

      {/* Header do chat */}
      <motion.g
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, delay: 0.3 }}
      >
        <rect
          x="100"
          y="16"
          width="160"
          height="24"
          fill="rgba(255,255,255,0.02)"
        />
        {/* Avatar no header */}
        <circle cx="116" cy="28" r="6" fill={accent} />
        {/* Nome no header */}
        <rect x="126" y="24" width="50" height="3.5" rx="1.75" fill="rgba(255,255,255,0.15)" />
        {/* Status online */}
        <rect x="126" y="30" width="25" height="2.5" rx="1.25" fill="rgba(0, 222, 165, 0.3)" />
        {/* Separador */}
        <line x1="100" y1="40" x2="260" y2="40" stroke="rgba(255,255,255,0.04)" strokeWidth="0.5" />
      </motion.g>

      {/* Bolhas de mensagem recebida */}
      <motion.g
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.5 }}
      >
        <rect x="108" y="48" width="80" height="18" rx="8" fill={bubbleReceived} />
        <rect x="114" y="53" width="50" height="3" rx="1.5" fill={lineColor} />
        <rect x="114" y="59" width="30" height="2.5" rx="1.25" fill="rgba(255,255,255,0.04)" />
      </motion.g>

      {/* Bolha de mensagem enviada */}
      <motion.g
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.7 }}
      >
        <rect x="170" y="72" width="78" height="18" rx="8" fill={accentBubble} />
        <rect x="176" y="77" width="55" height="3" rx="1.5" fill={accent} />
        <rect x="176" y="83" width="25" height="2.5" rx="1.25" fill="rgba(0, 222, 165, 0.15)" />
        {/* Check duplo */}
        <motion.g
          initial={{ opacity: 0, scale: 0 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.3, delay: 1.0 }}
        >
          <path
            d="M238 84 L240 86 L244 82"
            stroke="rgba(0, 222, 165, 0.4)"
            strokeWidth="1"
            fill="none"
            strokeLinecap="round"
          />
        </motion.g>
      </motion.g>

      {/* Bolha recebida 2 */}
      <motion.g
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.9 }}
      >
        <rect x="108" y="96" width="95" height="24" rx="8" fill={bubbleReceived} />
        <rect x="114" y="101" width="70" height="3" rx="1.5" fill={lineColor} />
        <rect x="114" y="107" width="55" height="3" rx="1.5" fill={lineColor} />
        <rect x="114" y="113" width="20" height="2.5" rx="1.25" fill="rgba(255,255,255,0.04)" />
      </motion.g>

      {/* Indicador de digitação */}
      <motion.g
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, delay: 1.3 }}
      >
        <rect x="108" y="126" width="42" height="14" rx="7" fill={bubbleReceived} />
        {[0, 1, 2].map((i) => (
          <motion.circle
            key={`typing-${i}`}
            cx={120 + i * 8}
            cy="133"
            r="2"
            fill={selected ? 'rgba(255,255,255,0.2)' : 'rgba(255,255,255,0.1)'}
            animate={{
              y: [0, -3, 0],
              opacity: [0.4, 0.8, 0.4],
            }}
            transition={{
              duration: 1,
              delay: 1.5 + i * 0.15,
              repeat: Infinity,
              ease: 'easeInOut',
            }}
          />
        ))}
      </motion.g>

      {/* Barra de input */}
      <motion.g
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, delay: 0.4 }}
      >
        <rect x="108" y="148" width="144" height="16" fill="rgba(255,255,255,0.02)" />
        <rect x="114" y="152" width="100" height="8" rx="4" fill="rgba(255,255,255,0.03)" />
        {/* Ícone de microfone */}
        <circle cx="244" cy="156" r="5" fill="rgba(255,255,255,0.04)" />
        <rect x="243" y="152" width="2" height="5" rx="1" fill="rgba(255,255,255,0.1)" />
      </motion.g>

      {/* Flash de captura sutil */}
      <motion.rect
        x="20"
        y="16"
        width="240"
        height="148"
        rx="10"
        fill="rgba(0, 222, 165, 0.08)"
        initial={{ opacity: 0 }}
        animate={{ opacity: [0, 0.15, 0] }}
        transition={{
          duration: 1.5,
          delay: 6,
          repeat: Infinity,
          repeatDelay: 7,
        }}
      />
    </svg>
  );
}
