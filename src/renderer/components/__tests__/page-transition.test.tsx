// @vitest-environment jsdom
/**
 * Testes unitários — PageTransition
 *
 * Valida ciclo de fases (entering -> idle), bloqueio de pointer-events
 * durante transições e disparo correto de animações ao trocar routeKey.
 *
 * @see Requisitos 5.1, 5.2, 5.3, 5.4, 10 do spec desktop-ux-polish
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { PageTransition } from '../../components/ui/PageTransition';

/** Duração da animação de saída (deve espelhar o componente) */
const EXIT_DURATION = 200;
/** Duração da animação de entrada (deve espelhar o componente) */
const ENTER_DURATION = 400;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── Helpers ─────────────────────────────────────────────────────

/** Retorna o wrapper div do PageTransition */
function getWrapper(container: HTMLElement): HTMLElement {
  return container.firstElementChild as HTMLElement;
}

/** Avança requestAnimationFrame + tempo opcional */
function advanceRAFAndTime(ms = 0) {
  // Dispara callbacks de requestAnimationFrame pendentes
  act(() => {
    vi.advanceTimersByTime(16);
  });
  if (ms > 0) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }
}

// ─── 1. Montagem: fase entering -> idle ──────────────────────────

describe('PageTransition — montagem', () => {
  it('inicia na fase "entering" ao montar', () => {
    const { container } = render(
      <PageTransition routeKey="home">
        <p>Conteúdo</p>
      </PageTransition>,
    );
    const wrapper = getWrapper(container);
    expect(wrapper.getAttribute('data-transition-phase')).toBe('entering');
  });

  it('transiciona para "idle" após ENTER_DURATION', () => {
    const { container } = render(
      <PageTransition routeKey="home">
        <p>Conteúdo</p>
      </PageTransition>,
    );

    // Avança rAF + ENTER_DURATION
    advanceRAFAndTime(ENTER_DURATION);

    const wrapper = getWrapper(container);
    expect(wrapper.getAttribute('data-transition-phase')).toBe('idle');
  });
});

// ─── 2. Pointer-events durante entering ─────────────────────────

describe('PageTransition — pointer-events na montagem', () => {
  it('pointer-events é "none" durante a fase entering', () => {
    const { container } = render(
      <PageTransition routeKey="home">
        <p>Conteúdo</p>
      </PageTransition>,
    );
    const wrapper = getWrapper(container);
    expect(wrapper.style.pointerEvents).toBe('none');
  });

  it('pointer-events é "auto" após transição para idle', () => {
    const { container } = render(
      <PageTransition routeKey="home">
        <p>Conteúdo</p>
      </PageTransition>,
    );

    advanceRAFAndTime(ENTER_DURATION);

    const wrapper = getWrapper(container);
    expect(wrapper.style.pointerEvents).toBe('auto');
  });
});

// ─── 3. Mudança de routeKey: exiting -> entering -> idle ─────────

describe('PageTransition — troca de routeKey', () => {
  it('entra na fase "exiting" ao mudar routeKey', () => {
    const { container, rerender } = render(
      <PageTransition routeKey="home">
        <p>Home</p>
      </PageTransition>,
    );

    // Completa animação de montagem
    advanceRAFAndTime(ENTER_DURATION);

    // Muda routeKey
    rerender(
      <PageTransition routeKey="preview">
        <p>Preview</p>
      </PageTransition>,
    );

    const wrapper = getWrapper(container);
    expect(wrapper.getAttribute('data-transition-phase')).toBe('exiting');
  });

  it('transiciona exiting -> entering após EXIT_DURATION', () => {
    const { container, rerender } = render(
      <PageTransition routeKey="home">
        <p>Home</p>
      </PageTransition>,
    );

    advanceRAFAndTime(ENTER_DURATION);

    rerender(
      <PageTransition routeKey="preview">
        <p>Preview</p>
      </PageTransition>,
    );

    // Avança EXIT_DURATION para completar saída
    act(() => {
      vi.advanceTimersByTime(EXIT_DURATION);
    });

    const wrapper = getWrapper(container);
    expect(wrapper.getAttribute('data-transition-phase')).toBe('entering');
  });

  it('transiciona entering -> idle após EXIT_DURATION + rAF + ENTER_DURATION', () => {
    const { container, rerender } = render(
      <PageTransition routeKey="home">
        <p>Home</p>
      </PageTransition>,
    );

    advanceRAFAndTime(ENTER_DURATION);

    rerender(
      <PageTransition routeKey="preview">
        <p>Preview</p>
      </PageTransition>,
    );

    // EXIT_DURATION -> entering
    act(() => {
      vi.advanceTimersByTime(EXIT_DURATION);
    });

    // rAF + ENTER_DURATION -> idle
    advanceRAFAndTime(ENTER_DURATION);

    const wrapper = getWrapper(container);
    expect(wrapper.getAttribute('data-transition-phase')).toBe('idle');
  });
});

// ─── 4. Pointer-events durante exiting ──────────────────────────

describe('PageTransition — pointer-events durante exiting', () => {
  it('pointer-events é "none" durante a fase exiting', () => {
    const { container, rerender } = render(
      <PageTransition routeKey="home">
        <p>Home</p>
      </PageTransition>,
    );

    advanceRAFAndTime(ENTER_DURATION);

    rerender(
      <PageTransition routeKey="preview">
        <p>Preview</p>
      </PageTransition>,
    );

    const wrapper = getWrapper(container);
    expect(wrapper.style.pointerEvents).toBe('none');
  });
});

// ─── 5. Pointer-events durante entering (após routeKey change) ──

describe('PageTransition — pointer-events durante entering (troca de rota)', () => {
  it('pointer-events é "none" durante entering após troca de routeKey', () => {
    const { container, rerender } = render(
      <PageTransition routeKey="home">
        <p>Home</p>
      </PageTransition>,
    );

    advanceRAFAndTime(ENTER_DURATION);

    rerender(
      <PageTransition routeKey="preview">
        <p>Preview</p>
      </PageTransition>,
    );

    // Avança para entering
    act(() => {
      vi.advanceTimersByTime(EXIT_DURATION);
    });

    const wrapper = getWrapper(container);
    expect(wrapper.style.pointerEvents).toBe('none');
  });
});

// ─── 6. Pointer-events auto após transição completa ─────────────

describe('PageTransition — pointer-events após transição completa', () => {
  it('pointer-events é "auto" após ciclo completo exiting -> entering -> idle', () => {
    const { container, rerender } = render(
      <PageTransition routeKey="home">
        <p>Home</p>
      </PageTransition>,
    );

    advanceRAFAndTime(ENTER_DURATION);

    rerender(
      <PageTransition routeKey="preview">
        <p>Preview</p>
      </PageTransition>,
    );

    // Ciclo completo: EXIT + rAF + ENTER
    act(() => {
      vi.advanceTimersByTime(EXIT_DURATION);
    });
    advanceRAFAndTime(ENTER_DURATION);

    const wrapper = getWrapper(container);
    expect(wrapper.style.pointerEvents).toBe('auto');
  });
});

// ─── 7. Children são renderizados ────────────────────────────────

describe('PageTransition — renderização de children', () => {
  it('renderiza children corretamente', () => {
    const { getByText } = render(
      <PageTransition routeKey="home">
        <p>Conteúdo da página</p>
      </PageTransition>,
    );
    expect(getByText('Conteúdo da página')).toBeTruthy();
  });
});
