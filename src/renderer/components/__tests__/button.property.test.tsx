// @vitest-environment jsdom
/**
 * Teste de propriedade — Resolução de classes CSS do Button por variante e estado.
 *
 * Propriedade 1: Para qualquer combinação válida de props do Button
 * (variant, size, disabled, isLoading), o componente deve renderizar
 * as classes CSS corretas para a variante, estados disabled/loading
 * e focus-visible ring.
 *
 * **Valida: Requisitos 1.1, 1.2, 1.3, 1.4, 1.6, 2.1, 2.2, 2.3, 2.4, 2.6,
 *           4.1, 4.2, 4.3, 4.4, 8.1, 9.1, 9.2, 9.3, 9.4**
 *
 * @module button.property.test
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import fc from 'fast-check';
import { Button } from '../../components/ui/Button';
import type { ButtonProps } from '../../components/ui/Button';

// ─── Geradores ──────────────────────────────────────────────────

/** Variantes válidas do Button */
const arbVariant: fc.Arbitrary<ButtonProps['variant']> = fc.oneof(
  fc.constant('primary' as const),
  fc.constant('secondary' as const),
  fc.constant('destructive' as const),
  fc.constant('ghost' as const),
  fc.constant('icon' as const),
);

/** Tamanhos válidos do Button */
const arbSize: fc.Arbitrary<NonNullable<ButtonProps['size']>> = fc.oneof(
  fc.constant('sm' as const),
  fc.constant('md' as const),
  fc.constant('lg' as const),
);

// ─── Mapa de classes esperadas por variante ─────────────────────

/** Classes base que identificam cada variante (sem prefixo hover:/active:) */
const variantBaseClasses: Record<ButtonProps['variant'], string[]> = {
  primary: ['bg-primary', 'text-primary-foreground'],
  secondary: ['bg-white/[0.04]', 'text-white/60', 'border-white/[0.08]'],
  destructive: ['bg-destructive/10', 'text-destructive', 'border-destructive/20'],
  ghost: ['bg-transparent', 'text-white/60'],
  icon: ['bg-white/[0.04]'],
};

/** Classes hover esperadas por variante */
const variantHoverClasses: Record<ButtonProps['variant'], string[]> = {
  primary: ['hover:bg-primary-hover', 'hover:-translate-y-px', 'hover:shadow-glow-sm'],
  secondary: ['hover:bg-white/[0.06]', 'hover:text-white/80'],
  destructive: ['hover:bg-destructive/15'],
  ghost: ['hover:bg-white/[0.04]'],
  icon: ['hover:bg-white/[0.08]', 'hover:text-white/80'],
};

/** Classes active esperadas por variante */
const variantActiveClasses: Record<ButtonProps['variant'], string[]> = {
  primary: ['active:scale-[0.97]', 'active:brightness-90'],
  secondary: ['active:scale-[0.98]'],
  destructive: ['active:scale-[0.97]', 'active:border-destructive/40'],
  ghost: ['active:scale-[0.98]'],
  icon: ['active:scale-[0.90]'],
};

/** Classes de tamanho esperadas por size (variantes não-icon) */
const sizeClassMap: Record<NonNullable<ButtonProps['size']>, string[]> = {
  sm: ['h-8', 'px-3', 'text-xs'],
  md: ['h-10', 'px-4', 'text-sm'],
  lg: ['h-12', 'px-6', 'text-base'],
};

/** Classes de tamanho esperadas para variante icon */
const iconSizeClassMap: Record<NonNullable<ButtonProps['size']>, string[]> = {
  sm: ['h-8', 'w-8'],
  md: ['h-10', 'w-10'],
  lg: ['h-12', 'w-12'],
};

/** Classes de focus-visible que devem estar sempre presentes */
const focusRingClasses = [
  'focus-visible:ring-2',
  'focus-visible:ring-ring',
  'focus-visible:ring-offset-2',
  'focus-visible:ring-offset-background',
];

/** Classes de disabled */
const disabledClasses = ['opacity-50', 'cursor-not-allowed', 'pointer-events-none'];

// ─── Helpers ────────────────────────────────────────────────────

/**
 * Verifica se todas as classes esperadas estão presentes no className.
 * Usa busca por substring para lidar com classes Tailwind que contém
 * caracteres especiais (colchetes, barras).
 */
function hasAllClasses(className: string, expected: string[]): boolean {
  return expected.every((cls) => className.includes(cls));
}

// ─── Teste de Propriedade ───────────────────────────────────────

describe('Button — Teste de Propriedade: Resolução de classes CSS', () => {
  /**
   * Propriedade 1: Resolução de classes CSS do Button por variante e estado
   *
   * Para qualquer combinação arbitrária de variant, size, disabled e isLoading,
   * o componente Button deve renderizar as classes CSS corretas.
   *
   * **Valida: Requisitos 1.1, 1.2, 1.3, 1.4, 1.6, 2.1, 2.2, 2.3, 2.4, 2.6,
   *           4.1, 4.2, 4.3, 4.4, 8.1, 9.1, 9.2, 9.3, 9.4**
   */
  it('deve resolver classes CSS corretas para qualquer combinação de variant, size, disabled e isLoading', () => {
    fc.assert(
      fc.property(
        arbVariant,
        arbSize,
        fc.boolean(),
        fc.boolean(),
        (variant, size, disabled, isLoading) => {
          const { container } = render(
            <Button
              variant={variant}
              size={size}
              disabled={disabled}
              isLoading={isLoading}
            >
              Test
            </Button>,
          );

          const button = container.querySelector('button')!;
          const className = button.className;

          // 1. Classes base da variante devem estar presentes
          expect(hasAllClasses(className, variantBaseClasses[variant])).toBe(true);

          // 2. Classes hover da variante devem estar presentes
          expect(hasAllClasses(className, variantHoverClasses[variant])).toBe(true);

          // 3. Classes active da variante devem estar presentes
          expect(hasAllClasses(className, variantActiveClasses[variant])).toBe(true);

          // 4. Classes de tamanho corretas
          if (variant === 'icon') {
            expect(hasAllClasses(className, iconSizeClassMap[size])).toBe(true);
          } else {
            expect(hasAllClasses(className, sizeClassMap[size])).toBe(true);
          }

          // 5. Focus-visible ring classes devem estar SEMPRE presentes
          expect(hasAllClasses(className, focusRingClasses)).toBe(true);

          // 6. Quando disabled OU isLoading: classes de disabled presentes
          if (disabled || isLoading) {
            expect(hasAllClasses(className, disabledClasses)).toBe(true);
            expect(button.disabled).toBe(true);
          }

          // 7. Quando NEM disabled NEM isLoading: classes de disabled ausentes
          if (!disabled && !isLoading) {
            disabledClasses.forEach((cls) => {
              expect(className.includes(cls)).toBe(false);
            });
            expect(button.disabled).toBe(false);
          }

          // 8. Quando isLoading: spinner Loader2 com animate-spin renderizado
          if (isLoading) {
            const spinner = button.querySelector('.animate-spin');
            expect(spinner).not.toBeNull();
            expect(button.getAttribute('aria-busy')).toBe('true');
          }

          // 9. Quando NÃO isLoading: sem spinner
          if (!isLoading) {
            const spinner = button.querySelector('.animate-spin');
            expect(spinner).toBeNull();
          }

          // Cleanup para evitar acúmulo de DOM entre iterações
          container.remove();
        },
      ),
      { numRuns: 100 },
    );
  });
});
