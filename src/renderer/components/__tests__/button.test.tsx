// @vitest-environment jsdom
/**
 * Testes unitários — Button
 *
 * Valida renderização de variantes, estados (loading, disabled, focus-visible),
 * tamanhos, ícones e merge de className.
 *
 * @see Requisitos 1, 2, 4, 8, 9 do spec desktop-ux-polish
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from '../../components/ui/Button';

// ─── Helpers ────────────────────────────────────────────────────

/** Verifica se todas as classes esperadas estão presentes no className */
function hasClasses(className: string, expected: string[]): boolean {
  return expected.every((cls) => className.includes(cls));
}

// ─── 1. Cada variante renderiza com classes base corretas ───────

describe('Button — variantes', () => {
  it('primary renderiza com bg-primary e text-primary-foreground', () => {
    render(<Button variant="primary">Salvar</Button>);
    const btn = screen.getByRole('button', { name: 'Salvar' });
    expect(hasClasses(btn.className, ['bg-primary', 'text-primary-foreground'])).toBe(true);
    expect(btn.className).toContain('hover:bg-primary-hover');
    expect(btn.className).toContain('active:scale-[0.97]');
  });

  it('secondary renderiza com bg-white/[0.04] e border', () => {
    render(<Button variant="secondary">Cancelar</Button>);
    const btn = screen.getByRole('button', { name: 'Cancelar' });
    expect(hasClasses(btn.className, ['bg-white/[0.04]', 'text-white/60', 'border-white/[0.08]'])).toBe(true);
    expect(btn.className).toContain('hover:bg-white/[0.06]');
    expect(btn.className).toContain('active:scale-[0.98]');
  });

  it('destructive renderiza com bg-destructive/10 e border-destructive/20', () => {
    render(<Button variant="destructive">Excluir</Button>);
    const btn = screen.getByRole('button', { name: 'Excluir' });
    expect(hasClasses(btn.className, ['bg-destructive/10', 'text-destructive', 'border-destructive/20'])).toBe(true);
    expect(btn.className).toContain('hover:bg-destructive/15');
    expect(btn.className).toContain('active:scale-[0.97]');
  });

  it('ghost renderiza com bg-transparent e text-white/60', () => {
    render(<Button variant="ghost">Voltar</Button>);
    const btn = screen.getByRole('button', { name: 'Voltar' });
    expect(hasClasses(btn.className, ['bg-transparent', 'text-white/60'])).toBe(true);
    expect(btn.className).toContain('hover:bg-white/[0.04]');
    expect(btn.className).toContain('active:scale-[0.98]');
  });

  it('icon renderiza com bg-white/[0.04] e active:scale-[0.90]', () => {
    render(<Button variant="icon" aria-label="Zoom">Z</Button>);
    const btn = screen.getByRole('button', { name: 'Zoom' });
    expect(btn.className).toContain('bg-white/[0.04]');
    expect(btn.className).toContain('hover:bg-white/[0.08]');
    expect(btn.className).toContain('active:scale-[0.90]');
  });
});


// ─── 2. Estado loading com spinner e loadingText ────────────────

describe('Button — estado loading', () => {
  it('exibe spinner Loader2 com animate-spin quando isLoading=true', () => {
    render(<Button variant="primary" isLoading>Salvar</Button>);
    const btn = screen.getByRole('button');
    const spinner = btn.querySelector('.animate-spin');
    expect(spinner).not.toBeNull();
    expect(spinner?.getAttribute('aria-hidden')).toBe('true');
  });

  it('exibe loadingText no lugar de children quando isLoading=true', () => {
    render(
      <Button variant="primary" isLoading loadingText="Aprovando...">
        Aprovar
      </Button>,
    );
    const btn = screen.getByRole('button');
    expect(btn.textContent).toContain('Aprovando...');
    expect(btn.textContent).not.toContain('Aprovar');
  });

  it('botão fica desabilitado quando isLoading=true', () => {
    render(<Button variant="primary" isLoading>Salvar</Button>);
    const btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.className).toContain('opacity-50');
    expect(btn.className).toContain('cursor-not-allowed');
  });

  it('define aria-busy="true" quando isLoading=true', () => {
    render(<Button variant="primary" isLoading>Salvar</Button>);
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('aria-busy')).toBe('true');
  });

  it('não define aria-busy quando isLoading=false', () => {
    render(<Button variant="primary">Salvar</Button>);
    const btn = screen.getByRole('button', { name: 'Salvar' });
    expect(btn.getAttribute('aria-busy')).toBeNull();
  });
});

// ─── 3. Estado disabled ─────────────────────────────────────────

describe('Button — estado disabled', () => {
  it('botão tem atributo disabled quando disabled=true', () => {
    render(<Button variant="primary" disabled>Salvar</Button>);
    const btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('aplica opacity-50 e cursor-not-allowed quando disabled', () => {
    render(<Button variant="secondary" disabled>Cancelar</Button>);
    const btn = screen.getByRole('button');
    expect(btn.className).toContain('opacity-50');
    expect(btn.className).toContain('cursor-not-allowed');
    expect(btn.className).toContain('pointer-events-none');
  });

  it('não aplica classes de disabled quando disabled=false', () => {
    render(<Button variant="primary">Salvar</Button>);
    const btn = screen.getByRole('button', { name: 'Salvar' });
    expect(btn.className).not.toContain('opacity-50');
    expect(btn.className).not.toContain('cursor-not-allowed');
    expect((btn as HTMLButtonElement).disabled).toBe(false);
  });
});

// ─── 4. Focus-visible ring ──────────────────────────────────────

describe('Button — focus-visible ring', () => {
  it('inclui classes focus-visible:ring em todas as variantes', () => {
    const variants = ['primary', 'secondary', 'destructive', 'ghost', 'icon'] as const;
    for (const variant of variants) {
      const { unmount } = render(
        <Button variant={variant} aria-label={variant}>
          {variant}
        </Button>,
      );
      const btn = screen.getByRole('button', { name: variant });
      expect(btn.className).toContain('focus-visible:ring-2');
      expect(btn.className).toContain('focus-visible:ring-ring');
      expect(btn.className).toContain('focus-visible:ring-offset-2');
      expect(btn.className).toContain('focus-visible:ring-offset-background');
      unmount();
    }
  });
});

// ─── 5. Tamanhos sm, md, lg ─────────────────────────────────────

describe('Button — tamanhos', () => {
  it('size="sm" aplica h-8, px-3, text-xs', () => {
    render(<Button variant="primary" size="sm">Sm</Button>);
    const btn = screen.getByRole('button', { name: 'Sm' });
    expect(hasClasses(btn.className, ['h-8', 'px-3', 'text-xs'])).toBe(true);
  });

  it('size="md" aplica h-10, px-4, text-sm (padrão)', () => {
    render(<Button variant="primary">Md</Button>);
    const btn = screen.getByRole('button', { name: 'Md' });
    expect(hasClasses(btn.className, ['h-10', 'px-4', 'text-sm'])).toBe(true);
  });

  it('size="lg" aplica h-12, px-6, text-base', () => {
    render(<Button variant="primary" size="lg">Lg</Button>);
    const btn = screen.getByRole('button', { name: 'Lg' });
    expect(hasClasses(btn.className, ['h-12', 'px-6', 'text-base'])).toBe(true);
  });

  it('variante icon com size="sm" aplica h-8 w-8 (sem px)', () => {
    render(<Button variant="icon" size="sm" aria-label="Ícone sm">I</Button>);
    const btn = screen.getByRole('button', { name: 'Ícone sm' });
    expect(hasClasses(btn.className, ['h-8', 'w-8'])).toBe(true);
    expect(btn.className).not.toContain('px-3');
  });

  it('variante icon com size="lg" aplica h-12 w-12', () => {
    render(<Button variant="icon" size="lg" aria-label="Ícone lg">I</Button>);
    const btn = screen.getByRole('button', { name: 'Ícone lg' });
    expect(hasClasses(btn.className, ['h-12', 'w-12'])).toBe(true);
  });
});


// ─── 6. leftIcon e rightIcon renderizam corretamente ────────────

describe('Button — ícones', () => {
  it('renderiza leftIcon antes do texto', () => {
    render(
      <Button variant="primary" leftIcon={<span data-testid="left-icon">L</span>}>
        Texto
      </Button>,
    );
    const btn = screen.getByRole('button');
    const leftIcon = screen.getByTestId('left-icon');
    expect(leftIcon).toBeDefined();
    // leftIcon deve vir antes do texto no DOM
    expect(btn.textContent).toBe('LTexto');
  });

  it('renderiza rightIcon depois do texto', () => {
    render(
      <Button variant="primary" rightIcon={<span data-testid="right-icon">R</span>}>
        Texto
      </Button>,
    );
    const btn = screen.getByRole('button');
    const rightIcon = screen.getByTestId('right-icon');
    expect(rightIcon).toBeDefined();
    expect(btn.textContent).toBe('TextoR');
  });

  it('renderiza leftIcon e rightIcon simultaneamente', () => {
    render(
      <Button
        variant="secondary"
        leftIcon={<span data-testid="left">L</span>}
        rightIcon={<span data-testid="right">R</span>}
      >
        Meio
      </Button>,
    );
    expect(screen.getByTestId('left')).toBeDefined();
    expect(screen.getByTestId('right')).toBeDefined();
    expect(screen.getByRole('button').textContent).toBe('LMeioR');
  });
});

// ─── 7. Loading substitui leftIcon por spinner ──────────────────

describe('Button — loading substitui leftIcon', () => {
  it('spinner substitui leftIcon quando isLoading=true', () => {
    render(
      <Button
        variant="primary"
        isLoading
        leftIcon={<span data-testid="left-icon">L</span>}
      >
        Salvar
      </Button>,
    );
    const btn = screen.getByRole('button');
    // leftIcon não deve estar presente
    expect(screen.queryByTestId('left-icon')).toBeNull();
    // spinner deve estar presente
    expect(btn.querySelector('.animate-spin')).not.toBeNull();
  });

  it('rightIcon não é renderizado quando isLoading=true', () => {
    render(
      <Button
        variant="primary"
        isLoading
        rightIcon={<span data-testid="right-icon">R</span>}
      >
        Salvar
      </Button>,
    );
    expect(screen.queryByTestId('right-icon')).toBeNull();
  });
});

// ─── 8. className prop é mesclada corretamente ──────────────────

describe('Button — merge de className', () => {
  it('className customizada é adicionada às classes do componente', () => {
    render(
      <Button variant="primary" className="my-custom-class w-full">
        Botão
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Botão' });
    expect(btn.className).toContain('my-custom-class');
    expect(btn.className).toContain('w-full');
    // Classes base ainda presentes
    expect(btn.className).toContain('bg-primary');
    expect(btn.className).toContain('inline-flex');
  });

  it('funciona sem className (undefined)', () => {
    render(<Button variant="ghost">Sem classe</Button>);
    const btn = screen.getByRole('button', { name: 'Sem classe' });
    expect(btn.className).toContain('bg-transparent');
    // Não deve ter "undefined" no className
    expect(btn.className).not.toContain('undefined');
  });
});
