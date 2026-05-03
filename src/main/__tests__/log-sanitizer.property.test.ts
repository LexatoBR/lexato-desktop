/**
 * Teste de propriedade para sanitizeLogLines.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 9: Sanitização de logs remove padrões sensíveis
 *
 * Verifica que para qualquer string contendo JWT, Bearer token, cookie Supabase
 * ou password, a função sanitizeLogLines substitui o valor sensível por [REDACTED].
 *
 * **Validates: Requirements 12.4**
 *
 * @see design.md — Property 9
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { sanitizeLogLines } from '../log-sanitizer';

/** Caracteres válidos para tokens base64url */
const BASE64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.split('');

/** Caracteres válidos para Bearer tokens */
const BEARER_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-'.split('');

/** Caracteres minúsculos para nomes de projeto Supabase */
const LOWERCASE_CHARS = 'abcdefghijklmnopqrstuvwxyz'.split('');

/** Caracteres alfanuméricos para valores de cookie */
const ALPHANUM_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.split('');

/** Caracteres para passwords */
const PASSWORD_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.split('');

/**
 * Gera string a partir de um conjunto de caracteres com tamanho controlado.
 */
function stringFromChars(chars: string[], min: number, max: number): fc.Arbitrary<string> {
  return fc.array(fc.constantFrom(...chars), { minLength: min, maxLength: max })
    .map((arr) => arr.join(''));
}

/**
 * Gera um token JWT falso no formato header.payload (base64url).
 */
function jwtArbitrary(): fc.Arbitrary<string> {
  return fc
    .tuple(
      stringFromChars(BASE64URL_CHARS, 12, 30),
      stringFromChars(BASE64URL_CHARS, 12, 30),
    )
    .map(([header, payload]) => `eyJ${header}.eyJ${payload}`);
}

/**
 * Gera um Bearer token falso.
 */
function bearerArbitrary(): fc.Arbitrary<string> {
  return stringFromChars(BEARER_CHARS, 10, 40)
    .map((token) => `Bearer ${token}`);
}

/**
 * Gera um cookie Supabase falso.
 */
function supabaseCookieArbitrary(): fc.Arbitrary<string> {
  return fc
    .tuple(
      stringFromChars(LOWERCASE_CHARS, 3, 10),
      stringFromChars(ALPHANUM_CHARS, 10, 30),
    )
    .map(([project, value]) => `sb-${project}-auth-token=${value}`);
}

/**
 * Gera um padrão password=valor.
 */
function passwordArbitrary(): fc.Arbitrary<string> {
  return stringFromChars(PASSWORD_CHARS, 5, 20)
    .map((pwd) => `password=${pwd}`);
}

describe('sanitizeLogLines — Teste de Propriedade', () => {
  /**
   * Property 9: Sanitização de logs remove padrões sensíveis
   *
   * Para qualquer string contendo JWT, Bearer token, cookie Supabase ou password,
   * sanitizeLogLines deve substituir o valor sensível por [REDACTED].
   *
   * **Validates: Requirements 12.4**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 9: Sanitização de logs remove padrões sensíveis — JWT', () => {
    fc.assert(
      fc.property(
        jwtArbitrary(),
        fc.string({ minLength: 0, maxLength: 20 }),
        (jwt, prefix) => {
          const line = `${prefix} token=${jwt} fim`;
          const [sanitized] = sanitizeLogLines([line]);
          expect(sanitized).not.toContain(jwt);
          expect(sanitized).toContain('[REDACTED]');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Feature: autoupdate-diagnostics-redesign, Property 9: Sanitização de logs remove padrões sensíveis — Bearer', () => {
    fc.assert(
      fc.property(
        bearerArbitrary(),
        fc.string({ minLength: 0, maxLength: 20 }),
        (bearer, prefix) => {
          const line = `${prefix} ${bearer} fim`;
          const [sanitized] = sanitizeLogLines([line]);
          expect(sanitized).not.toContain(bearer);
          expect(sanitized).toContain('[REDACTED]');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Feature: autoupdate-diagnostics-redesign, Property 9: Sanitização de logs remove padrões sensíveis — Cookie Supabase', () => {
    fc.assert(
      fc.property(
        supabaseCookieArbitrary(),
        fc.string({ minLength: 0, maxLength: 20 }),
        (cookie, prefix) => {
          const line = `${prefix} ${cookie} fim`;
          const [sanitized] = sanitizeLogLines([line]);
          expect(sanitized).not.toContain(cookie);
          expect(sanitized).toContain('[REDACTED]');
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Feature: autoupdate-diagnostics-redesign, Property 9: Sanitização de logs remove padrões sensíveis — Password', () => {
    fc.assert(
      fc.property(
        passwordArbitrary(),
        fc.string({ minLength: 0, maxLength: 20 }),
        (password, prefix) => {
          const line = `${prefix} ${password} fim`;
          const [sanitized] = sanitizeLogLines([line]);
          expect(sanitized).not.toContain(password);
          expect(sanitized).toContain('[REDACTED]');
        },
      ),
      { numRuns: 100 },
    );
  });
});
