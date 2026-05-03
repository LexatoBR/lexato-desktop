// @vitest-environment jsdom
/**
 * Testes unitários — Skeleton
 *
 * Valida renderização de variantes (text, circle, rect), aplicação de
 * width/height customizados, presença de classes de animação e acessibilidade.
 *
 * @see Requisitos 6.1, 6.2, 6.3, 6.4, 6.5, 15.1 do spec desktop-ux-polish
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Skeleton } from '../../components/ui/Skeleton';

// ─── 1. Variante padrão (text) ──────────────────────────────────

describe('Skeleton — variante text (padrão)', () => {
  it('renderiza com rounded-md e h-4 quando variant não é informado', () => {
    const { container } = render(<Skeleton />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toContain('rounded-md');
    expect(el.className).toContain('h-4');
  });

  it('renderiza com rounded-md e h-4 quando variant="text"', () => {
    const { container } = render(<Skeleton variant="text" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toContain('rounded-md');
    expect(el.className).toContain('h-4');
  });
});

// ─── 2. Variante circle ─────────────────────────────────────────

describe('Skeleton — variante circle', () => {
  it('renderiza com rounded-full', () => {
    const { container } = render(<Skeleton variant="circle" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toContain('rounded-full');
    expect(el.className).not.toContain('rounded-md');
  });
});

// ─── 3. Variante rect ───────────────────────────────────────────

describe('Skeleton — variante rect', () => {
  it('renderiza com rounded-lg', () => {
    const { container } = render(<Skeleton variant="rect" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toContain('rounded-lg');
    expect(el.className).not.toContain('rounded-md');
  });
});

// ─── 4. Classe de animação anim-skeleton ─────────────────────────

describe('Skeleton — animação', () => {
  it('anim-skeleton está presente em todas as variantes', () => {
    const variants = ['text', 'circle', 'rect'] as const;
    for (const variant of variants) {
      const { container, unmount } = render(<Skeleton variant={variant} />);
      const el = container.firstElementChild as HTMLElement;
      expect(el.className).toContain('anim-skeleton');
      unmount();
    }
  });
});

// ─── 5. Classe bg-white/[0.06] ──────────────────────────────────

describe('Skeleton — cor base', () => {
  it('bg-white/[0.06] está presente em todas as variantes', () => {
    const variants = ['text', 'circle', 'rect'] as const;
    for (const variant of variants) {
      const { container, unmount } = render(<Skeleton variant={variant} />);
      const el = container.firstElementChild as HTMLElement;
      expect(el.className).toContain('bg-white/[0.06]');
      unmount();
    }
  });
});

// ─── 6. Width customizado como string ────────────────────────────

describe('Skeleton — width customizado', () => {
  it('aplica width como string via style (ex: "80%")', () => {
    const { container } = render(<Skeleton width="80%" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.style.width).toBe('80%');
  });
});

// ─── 7. Height customizado como número ───────────────────────────

describe('Skeleton — height customizado', () => {
  it('aplica height como número convertido para px (ex: 20 -> "20px")', () => {
    const { container } = render(<Skeleton height={20} />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.style.height).toBe('20px');
  });
});

// ─── 8. className customizada e mesclada ─────────────────────────

describe('Skeleton — merge de className', () => {
  it('className customizada é adicionada às classes do componente', () => {
    const { container } = render(<Skeleton className="w-full mt-2" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toContain('w-full');
    expect(el.className).toContain('mt-2');
    // Classes base ainda presentes
    expect(el.className).toContain('anim-skeleton');
    expect(el.className).toContain('bg-white/[0.06]');
  });
});

// ─── 9. Acessibilidade ──────────────────────────────────────────

describe('Skeleton — acessibilidade', () => {
  it('aria-hidden="true" e role="presentation" estão definidos', () => {
    const { container } = render(<Skeleton />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.getAttribute('role')).toBe('presentation');
  });
});
