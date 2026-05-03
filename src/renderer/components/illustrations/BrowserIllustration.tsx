/**
 * BrowserIllustration — Ilustração animada de um navegador web.
 *
 * SVG inline com animações motion/react simulando:
 * - Janela de navegador com barra de título e endereço
 * - Conteúdo de página carregando progressivamente
 * - Cursor navegando pela página
 *
 * Usa cores do design system Lexato (emerald/primary tones).
 * Respeita prefers-reduced-motion via motion.
 */
import React from 'react';
import { motion } from 'motion/react';

interface BrowserIllustrationProps {
  /** Se o card está selecionado */
  selected?: boolean;
}

/**
 * Ilustração animada de navegador web para o card de captura online.
 *
 * @param props.selected - Indica se o card está selecionado (intensifica cores)
 */
export default function BrowserIllustration({
  selected = false,
}: BrowserIllustrationProps): React.JSX.Element {
  const accent = selected ? 'rgba(0, 222, 165, 0.6)' : 'rgba(0, 222, 165, 0.25)';
  const accentSoft = selected ? 'rgba(0, 222, 165, 0.15)' : 'rgba(0, 222, 165, 0.07)';
  const lineColor = selected ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.06)';
  const lineBright = selected ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.09)';

  return (
    <svg
      viewBox="0 0 280 180"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="w-full h-full"
      aria-hidden="true"
    >
      {/* Janela do navegador */}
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

      {/* Barra de título */}
      <motion.rect
        x="20"
        y="16"
        width="240"
        height="28"
        rx="10"
        fill="rgba(255,255,255,0.04)"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.4, delay: 0.1 }}
      />
      {/* Recorte inferior da barra (cantos retos embaixo) */}
      <motion.rect
        x="20"
        y="34"
        width="240"
        height="10"
        fill="rgba(255,255,255,0.04)"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.4, delay: 0.1 }}
      />

      {/* Separador da barra */}
      <motion.line
        x1="20"
        y1="44"
        x2="260"
        y2="44"
        stroke="rgba(255,255,255,0.06)"
        strokeWidth="0.5"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.6, delay: 0.2 }}
      />

      {/* Botões da janela (semáforo) */}
      {[0, 1, 2].map((i) => (
        <motion.circle
          key={`dot-${i}`}
          cx={34 + i * 14}
          cy="30"
          r="3.5"
          fill={
            i === 0
              ? 'rgba(239, 68, 68, 0.5)'
              : i === 1
                ? 'rgba(250, 204, 21, 0.4)'
                : 'rgba(34, 197, 94, 0.4)'
          }
          initial={{ opacity: 0, scale: 0 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.3, delay: 0.15 + i * 0.08 }}
        />
      ))}

      {/* Barra de endereço */}
      <motion.rect
        x="80"
        y="24"
        width="130"
        height="12"
        rx="6"
        fill="rgba(255,255,255,0.04)"
        stroke="rgba(255,255,255,0.06)"
        strokeWidth="0.5"
        initial={{ opacity: 0, scaleX: 0.5 }}
        animate={{ opacity: 1, scaleX: 1 }}
        transition={{ duration: 0.4, delay: 0.25 }}
      />

      {/* Ícone de cadeado na barra */}
      <motion.rect
        x="86"
        y="27.5"
        width="5"
        height="5"
        rx="1"
        fill={accent}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, delay: 0.5 }}
      />

      {/* Texto da URL (simulado) */}
      <motion.rect
        x="95"
        y="28.5"
        width="60"
        height="3"
        rx="1.5"
        fill="rgba(255,255,255,0.15)"
        initial={{ width: 0 }}
        animate={{ width: 60 }}
        transition={{ duration: 0.8, delay: 0.55, ease: 'easeOut' }}
      />

      {/* Conteúdo da página — Header */}
      <motion.rect
        x="34"
        y="56"
        width="90"
        height="8"
        rx="3"
        fill={lineBright}
        initial={{ opacity: 0, x: -10 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.4, delay: 0.5 }}
      />

      {/* Conteúdo — Subtítulo */}
      <motion.rect
        x="34"
        y="70"
        width="140"
        height="4"
        rx="2"
        fill={lineColor}
        initial={{ opacity: 0, x: -10 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.4, delay: 0.6 }}
      />

      {/* Conteúdo — Linhas de texto */}
      {[0, 1, 2, 3].map((i) => (
        <motion.rect
          key={`line-${i}`}
          x="34"
          y={84 + i * 10}
          width={i === 3 ? 100 : 180 - i * 20}
          height="3"
          rx="1.5"
          fill={lineColor}
          initial={{ opacity: 0, x: -8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.35, delay: 0.7 + i * 0.1 }}
        />
      ))}

      {/* Bloco de imagem placeholder */}
      <motion.rect
        x="34"
        y="124"
        width="70"
        height="30"
        rx="5"
        fill={accentSoft}
        stroke={accent}
        strokeWidth="0.5"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.4, delay: 0.9 }}
      />

      {/* Ícone de imagem dentro do placeholder */}
      <motion.path
        d="M60 135 L65 140 L72 133 L80 143 H48 Z"
        fill={accent}
        initial={{ opacity: 0 }}
        animate={{ opacity: 0.5 }}
        transition={{ duration: 0.3, delay: 1.1 }}
      />

      {/* Linhas ao lado da imagem */}
      {[0, 1, 2].map((i) => (
        <motion.rect
          key={`side-${i}`}
          x="116"
          y={128 + i * 9}
          width={80 - i * 15}
          height="3"
          rx="1.5"
          fill={lineColor}
          initial={{ opacity: 0, x: -5 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.3, delay: 1.0 + i * 0.1 }}
        />
      ))}

      {/* Cursor animado */}
      <motion.g
        initial={{ opacity: 0 }}
        animate={{
          opacity: [0, 1, 1, 1, 0.8],
          x: [180, 120, 80, 60, 60],
          y: [60, 90, 120, 140, 140],
        }}
        transition={{
          duration: 4,
          delay: 1.2,
          repeat: Infinity,
          repeatDelay: 2,
          ease: 'easeInOut',
        }}
      >
        <path
          d="M0 0 L0 14 L4 10 L8 16 L10 15 L6 9 L11 8 Z"
          fill="white"
          fillOpacity="0.7"
          stroke="rgba(0,0,0,0.3)"
          strokeWidth="0.5"
        />
      </motion.g>

      {/* Indicador de captura (flash sutil) */}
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
          delay: 5,
          repeat: Infinity,
          repeatDelay: 6,
        }}
      />
    </svg>
  );
}
