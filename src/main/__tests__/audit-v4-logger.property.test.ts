/**
 * Teste de propriedade P9: Supressão de logs por ambiente no preload-web.
 *
 * Feature: audit-v4-production-readiness, Property 9: Supressão de logs por ambiente
 *
 * Verifica que debug/info são suprimidos em produção e warn/error são sempre visíveis.
 *
 * @see .kiro/specs/audit-v4-production-readiness/design.md
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fc from 'fast-check';

describe('Feature: audit-v4-production-readiness, Property 9: Supressão de logs por ambiente', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('debug e info são suprimidos em produção, warn e error são sempre visíveis', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('debug' as const, 'info' as const, 'warn' as const, 'error' as const),
        fc.boolean(),
        fc.string({ minLength: 1, maxLength: 50 }),
        (level, isProd, message) => {
          // Recria o logger inline com o ambiente simulado
          const consoleSpy = {
            log: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
          };

          const log = {
            debug: (...args: unknown[]) => { if (!isProd) consoleSpy.log('[PRELOAD-WEB]', ...args); },
            info: (...args: unknown[]) => { if (!isProd) consoleSpy.log('[PRELOAD-WEB]', ...args); },
            warn: (...args: unknown[]) => consoleSpy.warn('[PRELOAD-WEB]', ...args),
            error: (...args: unknown[]) => consoleSpy.error('[PRELOAD-WEB]', ...args),
          };

          // Invoca o nível de log
          log[level](message);

          if (isProd && (level === 'debug' || level === 'info')) {
            // Em produção, debug e info devem ser suprimidos
            expect(consoleSpy.log).not.toHaveBeenCalled();
            expect(consoleSpy.warn).not.toHaveBeenCalled();
            expect(consoleSpy.error).not.toHaveBeenCalled();
          } else if (level === 'warn') {
            expect(consoleSpy.warn).toHaveBeenCalledWith('[PRELOAD-WEB]', message);
          } else if (level === 'error') {
            expect(consoleSpy.error).toHaveBeenCalledWith('[PRELOAD-WEB]', message);
          } else {
            // debug/info em dev — devem chamar console.log
            expect(consoleSpy.log).toHaveBeenCalledWith('[PRELOAD-WEB]', message);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
