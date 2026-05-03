/**
 * Skeleton — Componente de placeholder animado do Lexato Desktop.
 *
 * Exibe um bloco pulsante que simula o layout do conteúdo durante
 * carregamento assíncrono. Usa a animação `anim-skeleton` definida
 * em globals.css (skeleton-pulse 1.5s ease-in-out infinite) com
 * cor base `white/[0.06]`.
 *
 * Variantes:
 * - `text` (padrão): rounded-md, h-4 — simula uma linha de texto
 * - `circle`: rounded-full — simula avatar ou ícone circular
 * - `rect`: rounded-lg — simula card ou bloco retangular
 *
 * @see Requisitos 6.1, 6.2, 6.3, 6.4, 6.5, 15.1 do spec desktop-ux-polish
 */

export interface SkeletonProps {
  /** Classes CSS adicionais */
  className?: string;
  /** Largura customizada (string CSS ou número em px) */
  width?: string | number;
  /** Altura customizada (string CSS ou número em px) */
  height?: string | number;
  /** Variante visual. Padrão: 'text' */
  variant?: 'text' | 'circle' | 'rect';
}

/** Classes por variante */
const variantClasses: Record<NonNullable<SkeletonProps['variant']>, string> = {
  text: 'rounded-md h-4',
  circle: 'rounded-full',
  rect: 'rounded-lg',
};

/**
 * Placeholder animado para estados de carregamento.
 *
 * @param props - Props do skeleton incluindo variant, width, height e className.
 * @returns Elemento div decorativo com animação pulse.
 */
export function Skeleton({
  className,
  width,
  height,
  variant = 'text',
}: SkeletonProps) {
  const classes = [
    'bg-white/[0.06] anim-skeleton',
    variantClasses[variant],
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const style: React.CSSProperties | undefined =
    width !== undefined || height !== undefined
      ? {
          width: typeof width === 'number' ? `${width}px` : width,
          height: typeof height === 'number' ? `${height}px` : height,
        }
      : undefined;

  return (
    <div
      className={classes}
      style={style}
      aria-hidden="true"
      role="presentation"
    />
  );
}
