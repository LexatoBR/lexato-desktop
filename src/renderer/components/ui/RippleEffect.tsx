/**
 * RippleEffect — Efeito visual de ondulação (ripple) do Lexato Desktop.
 *
 * Componente reutilizável inspirado no Material Design 3, adaptado do
 * `material-design-3-ripple.tsx` do frontend web para os tokens de cor
 * do desktop. Implementa ripple via Web Animations API com camada de
 * hover sutil e suporte a `prefers-reduced-motion`.
 *
 * Renderizado como overlay absoluto (`absolute inset-0`) dentro do
 * elemento pai. Ativado apenas na variante `primary` do Button.
 *
 * @see Requisitos 2.3, 2.4, 2.5 do spec desktop-ux-interactions-polish
 */
import React, { useCallback, useRef, useState } from 'react';

// --- Constantes de física do ripple (Material Design 3) ---

/** Escala inicial do ripple em relação à maior dimensão do container */
const INITIAL_ORIGIN_SCALE = 0.2;

/** Padding adicional para garantir cobertura total */
const PADDING = 10;

/** Tamanho mínimo da borda suave do ripple */
const SOFT_EDGE_MINIMUM_SIZE = 75;

/** Proporção da borda suave em relação à maior dimensão */
const SOFT_EDGE_CONTAINER_RATIO = 0.35;

/** Tempo mínimo de exibição do ripple em ms */
const MINIMUM_PRESS_MS = 300;

/** Easing padrão do Material Design 3 */
const EASING_STANDARD = 'cubic-bezier(0.2, 0, 0, 1)';

/** Fill mode da animação */
const ANIMATION_FILL = 'forwards' as const;

// --- Tipos ---

export interface RippleEffectProps {
  /** Cor CSS do ripple. Padrão: 'var(--color-primary)' */
  color?: string;
  /** Opacidade do ripple quando pressionado. Padrão: 0.20 */
  opacity?: number;
  /** Desabilita o efeito */
  disabled?: boolean;
  /** Duração da animação em ms. Padrão: 400 */
  duration?: number;
}

// --- Funções puras exportadas (testáveis via PBT) ---

/**
 * Calcula tamanho inicial, escala final e duração do ripple para
 * garantir cobertura total do container.
 *
 * O ripple inicia com `initialSize` (fração da maior dimensão) e
 * escala até cobrir a diagonal do container mais a borda suave.
 *
 * @param containerWidth - Largura do container em pixels
 * @param containerHeight - Altura do container em pixels
 * @returns Objeto com `initialSize` (px), `scale` (fator) e `duration` (ms)
 */
export function calculateRippleGeometry(
  containerWidth: number,
  containerHeight: number,
): { initialSize: number; scale: number; duration: number } {
  // Proteção contra dimensões inválidas
  if (containerWidth <= 0 || containerHeight <= 0) {
    return { initialSize: 0, scale: 1, duration: 400 };
  }

  const maxDim = Math.max(containerWidth, containerHeight);
  const initialSize = Math.floor(maxDim * INITIAL_ORIGIN_SCALE);

  // Proteção contra initialSize zero (containers muito pequenos)
  if (initialSize <= 0) {
    return { initialSize: 0, scale: 1, duration: 400 };
  }

  const hypotenuse = Math.sqrt(containerWidth ** 2 + containerHeight ** 2);
  const maxRadius = hypotenuse + PADDING;
  const softEdgeSize = Math.max(
    SOFT_EDGE_CONTAINER_RATIO * maxDim,
    SOFT_EDGE_MINIMUM_SIZE,
  );

  const scale = (maxRadius + softEdgeSize) / initialSize;

  // Duração dinâmica baseada no tamanho do container
  const duration = Math.min(Math.max(400, hypotenuse * 1.5), 1000);

  return { initialSize, scale, duration };
}

/**
 * Calcula coordenadas de tradução do ripple — ponto de origem (clique)
 * e ponto final (centro do container).
 *
 * As coordenadas são relativas ao canto superior esquerdo do container,
 * ajustadas pelo tamanho inicial do ripple para centralizar o elemento.
 *
 * @param clickX - Coordenada X do clique relativa ao container
 * @param clickY - Coordenada Y do clique relativa ao container
 * @param containerWidth - Largura do container em pixels
 * @param containerHeight - Altura do container em pixels
 * @param initialSize - Tamanho inicial do ripple em pixels
 * @returns Objeto com coordenadas de início (startX, startY) e fim (endX, endY)
 */
export function calculateRippleTranslation(
  clickX: number,
  clickY: number,
  containerWidth: number,
  containerHeight: number,
  initialSize: number,
): { startX: number; startY: number; endX: number; endY: number } {
  // Ponto de início: posição do clique centralizada no ripple
  const startX = clickX - initialSize / 2;
  const startY = clickY - initialSize / 2;

  // Ponto final: centro do container centralizado no ripple
  const endX = (containerWidth - initialSize) / 2;
  const endY = (containerHeight - initialSize) / 2;

  return { startX, startY, endX, endY };
}

// --- Componente ---

/**
 * Overlay de efeito ripple para elementos interativos.
 *
 * Deve ser renderizado como filho direto de um elemento com
 * `position: relative` e `overflow: hidden`.
 *
 * @param props - Props do ripple incluindo color, opacity, disabled e duration.
 * @returns Elemento div overlay com camadas de hover e ripple.
 */
export function RippleEffect({
  color = 'var(--color-primary)',
  opacity = 0.2,
  disabled = false,
  duration = 400,
}: RippleEffectProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rippleRef = useRef<HTMLDivElement>(null);
  const growAnimationRef = useRef<Animation | null>(null);

  const [isPressed, setIsPressed] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  /**
   * Verifica se o usuário prefere movimento reduzido.
   * Consultado a cada interação para reagir a mudanças em tempo real.
   */
  const prefersReducedMotion = useCallback(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }, []);

  /** Inicia a animação de ripple a partir do ponto de clique */
  const startPressAnimation = useCallback(
    (event?: React.PointerEvent) => {
      setIsPressed(true);

      // Suprime animação quando prefers-reduced-motion está ativo
      if (prefersReducedMotion() || !rippleRef.current || !containerRef.current) {
        return;
      }

      // Cancela animação anterior se existir
      growAnimationRef.current?.cancel();

      const rect = containerRef.current.getBoundingClientRect();
      const { initialSize, scale } = calculateRippleGeometry(rect.width, rect.height);

      if (initialSize <= 0) return;

      // Coordenadas do clique relativas ao container
      const clickX = event ? event.clientX - rect.left : rect.width / 2;
      const clickY = event ? event.clientY - rect.top : rect.height / 2;

      const { startX, startY, endX, endY } = calculateRippleTranslation(
        clickX,
        clickY,
        rect.width,
        rect.height,
        initialSize,
      );

      // Define tamanho do elemento ripple
      rippleRef.current.style.width = `${initialSize}px`;
      rippleRef.current.style.height = `${initialSize}px`;

      // Anima via Web Animations API
      growAnimationRef.current = rippleRef.current.animate(
        {
          top: [0, 0],
          left: [0, 0],
          transform: [
            `translate(${startX}px, ${startY}px) scale(1)`,
            `translate(${endX}px, ${endY}px) scale(${scale})`,
          ],
        },
        { duration, easing: EASING_STANDARD, fill: ANIMATION_FILL },
      );
    },
    [duration, prefersReducedMotion],
  );

  /** Finaliza a animação de ripple com tempo mínimo de exibição */
  const endPressAnimation = useCallback(async () => {
    const animation = growAnimationRef.current;
    let pressAnimationPlayState = Infinity;

    if (animation && typeof animation.currentTime === 'number') {
      pressAnimationPlayState = animation.currentTime;
    }

    // Garante tempo mínimo de exibição do ripple
    if (pressAnimationPlayState < MINIMUM_PRESS_MS) {
      await new Promise((resolve) => {
        setTimeout(resolve, MINIMUM_PRESS_MS - pressAnimationPlayState);
      });
    }

    // Verifica se a animação não foi substituída durante a espera
    if (growAnimationRef.current !== animation) return;

    setIsPressed(false);
  }, []);

  // --- Handlers de evento ---

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (disabled || !event.isPrimary || event.buttons !== 1) return;
      startPressAnimation(event);
    },
    [disabled, startPressAnimation],
  );

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (disabled || !event.isPrimary) return;
      endPressAnimation();
    },
    [disabled, endPressAnimation],
  );

  const handlePointerEnter = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (disabled || !event.isPrimary || event.pointerType === 'touch') return;
      setIsHovered(true);
    },
    [disabled],
  );

  const handlePointerLeave = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!event.isPrimary || event.pointerType === 'touch') return;
      setIsHovered(false);
      if (isPressed) {
        endPressAnimation();
      }
    },
    [isPressed, endPressAnimation],
  );

  const handleClick = useCallback(() => {
    if (disabled) return;
    // Se o ripple não foi iniciado via pointerdown (ex: ativação por teclado)
    if (!isPressed) {
      startPressAnimation();
      endPressAnimation();
    }
  }, [disabled, isPressed, startPressAnimation, endPressAnimation]);

  if (disabled) return null;

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 overflow-hidden rounded-[inherit] z-0"
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onClick={handleClick}
      aria-hidden="true"
    >
      {/* Camada de hover — opacidade sutil ao passar o mouse */}
      <div
        className="absolute inset-0 transition-opacity duration-200 ease-linear pointer-events-none"
        style={{
          backgroundColor: color,
          opacity: isHovered ? 0.08 : 0,
        }}
      />

      {/* Elemento ripple — animado via Web Animations API */}
      <div
        ref={rippleRef}
        className="absolute rounded-full pointer-events-none"
        style={{
          background: `radial-gradient(closest-side, ${color} max(calc(100% - 70px), 65%), transparent 100%)`,
          transition: 'opacity 375ms linear',
          opacity: isPressed ? opacity : 0,
          transitionDuration: isPressed ? '105ms' : '375ms',
        }}
      />
    </div>
  );
}
