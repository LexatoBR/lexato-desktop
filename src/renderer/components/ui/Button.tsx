/**
 * Button — Componente unificado de botão do Lexato Desktop.
 *
 * Centraliza todas as variantes visuais (primary, secondary, destructive,
 * ghost, icon) com estados hover, active, disabled, loading e focus.
 * Usa exclusivamente tokens CSS do design system (@theme em globals.css).
 *
 * Integra RippleEffect na variante primary para feedback tátil via
 * Web Animations API (Material Design 3).
 *
 * @see Requisitos 1, 2, 4, 8, 9 do spec desktop-ux-polish
 */
import React from 'react';
import { Loader2 } from 'lucide-react';
import { RippleEffect } from './RippleEffect';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Variante visual do botão */
  variant: 'primary' | 'secondary' | 'destructive' | 'ghost' | 'icon';
  /** Tamanho do botão. Padrão: 'md' */
  size?: 'sm' | 'md' | 'lg';
  /** Exibe spinner e desabilita interação */
  isLoading?: boolean;
  /** Texto exibido durante loading (substitui children) */
  loadingText?: string;
  /** Icone renderizado antes do texto */
  leftIcon?: React.ReactNode;
  /** Icone renderizado depois do texto */
  rightIcon?: React.ReactNode;
}

/** Classes base compartilhadas por todas as variantes */
const baseClasses =
  'relative overflow-hidden inline-flex items-center justify-center font-medium rounded-lg transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

/** Classes de estado desabilitado */
const disabledClasses = 'opacity-50 cursor-not-allowed pointer-events-none';

/** Mapa de classes por variante — estado normal */
const variantClasses: Record<ButtonProps['variant'], string> = {
  primary:
    'bg-primary text-primary-foreground hover:bg-primary-hover hover:-translate-y-px hover:shadow-glow-sm active:scale-[0.97] active:brightness-90',
  secondary:
    'bg-white/[0.04] text-white/60 border border-white/[0.08] hover:bg-white/[0.06] hover:text-white/80 active:scale-[0.98]',
  destructive:
    'bg-destructive/10 text-destructive border border-destructive/20 hover:bg-destructive/15 active:scale-[0.97] active:border-destructive/40',
  ghost:
    'bg-transparent text-white/60 hover:bg-white/[0.04] active:scale-[0.98]',
  icon:
    'p-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] hover:text-white/80 active:scale-[0.90]',
};

/** Mapa de classes de tamanho — variantes não-icon */
const sizeClasses: Record<NonNullable<ButtonProps['size']>, string> = {
  sm: 'h-8 px-3 text-xs gap-1.5',
  md: 'h-10 px-4 text-sm gap-2',
  lg: 'h-12 px-6 text-base gap-2.5',
};

/** Mapa de classes de tamanho — variante icon */
const iconSizeClasses: Record<NonNullable<ButtonProps['size']>, string> = {
  sm: 'h-8 w-8',
  md: 'h-10 w-10',
  lg: 'h-12 w-12',
};

/** Tamanho do spinner por size */
const spinnerSizeClasses: Record<NonNullable<ButtonProps['size']>, string> = {
  sm: 'h-3 w-3',
  md: 'h-4 w-4',
  lg: 'h-5 w-5',
};

/**
 * Botão unificado do Lexato Desktop.
 *
 * @param props - Props do botão incluindo variant, size, isLoading, etc.
 * @returns Elemento button com estilos e comportamento aplicados.
 */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant,
      size = 'md',
      isLoading = false,
      loadingText,
      leftIcon,
      rightIcon,
      disabled,
      className,
      children,
      ...rest
    },
    ref,
  ) => {
    const isDisabled = disabled || isLoading;

    const classes = [
      baseClasses,
      variantClasses[variant],
      variant === 'icon' ? iconSizeClasses[size] : sizeClasses[size],
      isDisabled ? disabledClasses : '',
      className ?? '',
    ]
      .filter(Boolean)
      .join(' ');

    const spinnerSize = spinnerSizeClasses[size];

    return (
      <button
        ref={ref}
        disabled={isDisabled}
        className={classes}
        aria-busy={isLoading || undefined}
        {...rest}
      >
        {/* Ripple effect — apenas na variante primary quando habilitado */}
        {variant === 'primary' && !isDisabled && (
          <RippleEffect
            color="var(--color-primary)"
            opacity={0.20}
            duration={400}
            disabled={isDisabled}
          />
        )}
        {isLoading ? (
          <Loader2 className={`animate-spin ${spinnerSize}`} aria-hidden="true" />
        ) : (
          leftIcon
        )}
        {isLoading && loadingText ? loadingText : children}
        {!isLoading && rightIcon}
      </button>
    );
  },
);

Button.displayName = 'Button';
