/**
 * Testes de propriedade (PBT) para formatação de atalhos de teclado.
 *
 * **Valida: Requisitos 11.1, 11.3**
 * Property 5: Formatação de atalho por OS correta
 *
 * Para qualquer string de atalho com modificadores (Ctrl, Alt, Shift, Meta)
 * e qualquer plataforma (mac, win, linux), `formatShortcutForOS` substitui
 * Ctrl por Cmd quando platform === 'mac', mantém Ctrl quando platform !== 'mac',
 * retorna array não vazio e preserva ordem das teclas.
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { formatShortcutForOS } from '../Tooltip';

/** Modificadores possíveis em atalhos */
const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;

/** Teclas finais possíveis em atalhos */
const KEYS = ['A', 'B', 'C', 'Z', 'S', 'F', 'Left', 'Right', 'Up', 'Down', 'Enter', 'Escape', 'Delete', 'F1', 'F5', 'F12'] as const;

/** Plataformas suportadas */
const PLATFORMS = ['mac', 'win', 'linux'] as const;

/**
 * Gerador de atalhos: 1-3 modificadores + 1 tecla final, unidos por '+'.
 */
const shortcutArb = fc
  .tuple(
    fc.subarray([...MODIFIERS], { minLength: 1, maxLength: 3 }),
    fc.constantFrom(...KEYS),
  )
  .map(([mods, key]) => [...mods, key].join('+'));

describe('Property 5: Formatação de atalho por OS correta', () => {
  /**
   * **Validates: Requirements 11.3**
   *
   * No macOS, 'Ctrl' é substituído por 'Cmd'.
   */
  it('no macOS, Ctrl é substituído por Cmd', () => {
    fc.assert(
      fc.property(shortcutArb, (shortcut) => {
        const result = formatShortcutForOS(shortcut, 'mac');
        // Se o atalho original continha 'Ctrl', o resultado deve conter 'Cmd' no lugar
        const originalKeys = shortcut.split('+').map((k) => k.trim());
        const hadCtrl = originalKeys.includes('Ctrl');

        if (hadCtrl) {
          expect(result).toContain('Cmd');
          expect(result).not.toContain('Ctrl');
        }
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 11.3**
   *
   * No macOS, 'Meta' é substituído por 'Cmd'.
   */
  it('no macOS, Meta é substituído por Cmd', () => {
    fc.assert(
      fc.property(shortcutArb, (shortcut) => {
        const result = formatShortcutForOS(shortcut, 'mac');
        const originalKeys = shortcut.split('+').map((k) => k.trim());
        const hadMeta = originalKeys.includes('Meta');

        if (hadMeta) {
          expect(result).toContain('Cmd');
          expect(result).not.toContain('Meta');
        }
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 11.1**
   *
   * Em Windows e Linux, 'Ctrl' é mantido inalterado.
   */
  it('em Windows e Linux, Ctrl é mantido inalterado', () => {
    fc.assert(
      fc.property(
        shortcutArb,
        fc.constantFrom('win' as const, 'linux' as const),
        (shortcut, platform) => {
          const result = formatShortcutForOS(shortcut, platform);
          const originalKeys = shortcut.split('+').map((k) => k.trim());
          const hadCtrl = originalKeys.includes('Ctrl');

          if (hadCtrl) {
            expect(result).toContain('Ctrl');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 11.1**
   *
   * O resultado é sempre um array não vazio.
   */
  it('resultado é sempre um array não vazio', () => {
    fc.assert(
      fc.property(
        shortcutArb,
        fc.constantFrom(...PLATFORMS),
        (shortcut, platform) => {
          const result = formatShortcutForOS(shortcut, platform);
          expect(Array.isArray(result)).toBe(true);
          expect(result.length).toBeGreaterThan(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 11.1**
   *
   * A ordem das teclas é preservada (apenas substituições in-place).
   */
  it('ordem das teclas é preservada após formatação', () => {
    fc.assert(
      fc.property(
        shortcutArb,
        fc.constantFrom(...PLATFORMS),
        (shortcut, platform) => {
          const originalKeys = shortcut.split('+').map((k) => k.trim());
          const result = formatShortcutForOS(shortcut, platform);

          // Mesmo número de teclas
          expect(result.length).toBe(originalKeys.length);

          // Para cada posição, a tecla é a mesma ou uma substituição válida
          for (let i = 0; i < originalKeys.length; i++) {
            const original = originalKeys[i];
            const formatted = result[i];

            if (platform === 'mac' && (original === 'Ctrl' || original === 'Meta')) {
              expect(formatted).toBe('Cmd');
            } else {
              expect(formatted).toBe(original);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
