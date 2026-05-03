/**
 * PageTransition — Wrapper de transição de página do Lexato Desktop.
 *
 * Detecta mudanças de `routeKey` e aplica animações de entrada/saída:
 * - Entrada: opacity 0->1, translateY(12px)->0 em 400ms (cubic-bezier(0.16, 1, 0.3, 1))
 * - Saída: opacity 1->0, translateY(0)->-8px em 200ms
 * - Bloqueia interações durante a transição via pointer-events: none
 * - Duração total < 600ms
 *
 * Fases internas:
 * 1. `idle` — sem animação, interações normais
 * 2. `exiting` — animação de saída (200ms)
 * 3. `entering` — animação de entrada (400ms)
 *
 * @see Requisitos 5.1, 5.2, 5.3, 5.4 do spec desktop-ux-polish
 */
import React, { useState, useRef, useEffect, useCallback } from 'react';

export interface PageTransitionProps {
  /** Chave que identifica a rota atual. Mudanças disparam a transição. */
  routeKey: string;
  /** Conteúdo da página a ser animado */
  children: React.ReactNode;
}

/** Duração da animação de saída em ms */
const EXIT_DURATION = 200;
/** Duração da animação de entrada em ms */
const ENTER_DURATION = 400;

/** Easing de entrada — desaceleração suave */
const ENTER_EASING = 'cubic-bezier(0.16, 1, 0.3, 1)';
/** Easing de saída — aceleração rápida */
const EXIT_EASING = 'ease-in';

type Phase = 'idle' | 'exiting' | 'entering';

/** Estilos inline por fase de transição */
const phaseStyles: Record<Phase, React.CSSProperties> = {
  idle: {
    opacity: 1,
    transform: 'translateY(0)',
    pointerEvents: 'auto',
  },
  exiting: {
    opacity: 0,
    transform: 'translateY(-8px)',
    transition: `opacity ${EXIT_DURATION}ms ${EXIT_EASING}, transform ${EXIT_DURATION}ms ${EXIT_EASING}`,
    pointerEvents: 'none',
  },
  entering: {
    opacity: 0,
    transform: 'translateY(12px)',
    pointerEvents: 'none',
  },
};

/** Estilos aplicados no frame seguinte após entrar na fase `entering` */
const enteringActiveStyles: React.CSSProperties = {
  opacity: 1,
  transform: 'translateY(0)',
  transition: `opacity ${ENTER_DURATION}ms ${ENTER_EASING}, transform ${ENTER_DURATION}ms ${ENTER_EASING}`,
  pointerEvents: 'none',
};

/**
 * Wrapper de transição de página.
 *
 * @param props - routeKey para detectar navegação e children para o conteúdo.
 * @returns Div wrapper com animações de entrada/saída aplicadas.
 */
export function PageTransition({ routeKey, children }: PageTransitionProps) {
  const [phase, setPhase] = useState<Phase>('entering');
  const [displayedChildren, setDisplayedChildren] = useState(children);
  const [activeStyle, setActiveStyle] = useState<React.CSSProperties>(phaseStyles.entering);

  const prevRouteKeyRef = useRef(routeKey);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafRef = useRef<number | null>(null);

  /** Limpa todos os timers e rafs pendentes */
  const cleanup = useCallback(() => {
    if (exitTimerRef.current !== null) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (enterTimerRef.current !== null) {
      clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  // Animação de entrada inicial ao montar
  useEffect(() => {
    rafRef.current = requestAnimationFrame(() => {
      setActiveStyle(enteringActiveStyles);
      enterTimerRef.current = setTimeout(() => {
        setPhase('idle');
        setActiveStyle(phaseStyles.idle);
      }, ENTER_DURATION);
    });

    return cleanup;
    // Executa apenas na montagem
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Detecta mudança de routeKey e dispara ciclo exit -> enter
  useEffect(() => {
    if (routeKey === prevRouteKeyRef.current) return;
    prevRouteKeyRef.current = routeKey;

    cleanup();

    // Fase 1: saída
    setPhase('exiting');
    setActiveStyle(phaseStyles.exiting);

    exitTimerRef.current = setTimeout(() => {
      // Atualiza conteúdo após saída completar
      setDisplayedChildren(children);

      // Fase 2: prepara entrada (posição inicial)
      setPhase('entering');
      setActiveStyle(phaseStyles.entering);

      // Próximo frame: dispara animação de entrada
      rafRef.current = requestAnimationFrame(() => {
        setActiveStyle(enteringActiveStyles);

        enterTimerRef.current = setTimeout(() => {
          setPhase('idle');
          setActiveStyle(phaseStyles.idle);
        }, ENTER_DURATION);
      });
    }, EXIT_DURATION);
  }, [routeKey, children, cleanup]);

  // Atualiza children quando não está em transição
  useEffect(() => {
    if (phase === 'idle') {
      setDisplayedChildren(children);
    }
  }, [children, phase]);

  return (
    <div style={activeStyle} data-transition-phase={phase}>
      {displayedChildren}
    </div>
  );
}
