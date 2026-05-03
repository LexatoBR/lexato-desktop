/**
 * Teste de propriedade para classifyTLS.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 7: classifyTLS respeita validade de certificados
 *
 * Verifica que para qualquer lista de TLSCheckResult, classifyTLS
 * retorna o status correto conforme a validade dos certificados.
 *
 * **Validates: Requirements 16.2, 16.3, 16.4**
 *
 * @see design.md — Property 7
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { classifyTLS, type TLSCheckResult } from '../diagnostics-runner';

/** Dias mínimos de validade TLS para status 'ok' */
const TLS_WARNING_DAYS = 30;

describe('classifyTLS — Teste de Propriedade', () => {
  /**
   * Property 7: classifyTLS respeita validade de certificados
   *
   * Para qualquer lista de TLSCheckResult:
   * - algum certificado inválido ou expirado (daysUntilExpiry <= 0) => 'erro'
   * - algum certificado expira em menos de 30 dias => 'aviso'
   * - todos válidos com mais de 30 dias => 'ok'
   *
   * **Validates: Requirements 16.2, 16.3, 16.4**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 7: classifyTLS respeita validade de certificados', () => {
    // Feature: autoupdate-diagnostics-redesign, Property 7: classifyTLS respeita validade

    /** Gerador de TLSCheckResult individual */
    const arbTLSResult: fc.Arbitrary<TLSCheckResult> = fc.record({
      domain: fc.constantFrom(
        'your-api-gateway.example.com',
        'your-app-domain.example.com',
        'your-update-domain.example.com',
      ),
      valid: fc.boolean(),
      daysUntilExpiry: fc.integer({ min: -365, max: 365 }),
    });

    /** Gerador de lista de TLSCheckResult (1 a 5 resultados) */
    const arbTLSResults = fc.array(arbTLSResult, { minLength: 1, maxLength: 5 });

    fc.assert(
      fc.property(arbTLSResults, (results: TLSCheckResult[]) => {
        const status = classifyTLS(results);

        const hasInvalidOrExpired = results.some(r => !r.valid || r.daysUntilExpiry <= 0);
        const hasExpiringSoon = results.some(r => r.valid && r.daysUntilExpiry > 0 && r.daysUntilExpiry < TLS_WARNING_DAYS);

        if (hasInvalidOrExpired) {
          expect(status).toBe('erro');
        } else if (hasExpiringSoon) {
          expect(status).toBe('aviso');
        } else {
          expect(status).toBe('ok');
        }
      }),
      { numRuns: 100 },
    );
  });
});
