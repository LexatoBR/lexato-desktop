/**
 * Testes de propriedade e unitários para o validador de variáveis de ambiente.
 *
 * Cobre a Propriedade 4 do design e cenários específicos de validação
 * após a migração para esbuild com injeção via `define`.
 *
 * @module env-validator.test
 * @see design.md — Propriedade de Corretude 4
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import {
  validateEnvironment,
  isInvalidEnvValue,
  EnvSchema,
} from '../env-validator';

// -- Constantes auxiliares --

/** Nomes das variáveis obrigatórias */
const REQUIRED_VARS = EnvSchema.required;

/** Nomes das variáveis opcionais */
const OPTIONAL_VARS = EnvSchema.optional;

// -- Helpers --

/**
 * Salva e restaura process.env entre testes para evitar contaminação.
 */
function withCleanEnv(fn: () => void): void {
  const originalEnv = { ...process.env };
  try {
    // Limpa variáveis relevantes antes do teste
    for (const varName of [...REQUIRED_VARS, ...OPTIONAL_VARS]) {
      delete process.env[varName];
    }
    fn();
  } finally {
    // Restaura o estado original
    for (const varName of [...REQUIRED_VARS, ...OPTIONAL_VARS]) {
      if (originalEnv[varName] !== undefined) {
        process.env[varName] = originalEnv[varName];
      } else {
        delete process.env[varName];
      }
    }
  }
}

// -- Geradores auxiliares --

/**
 * Gera um valor válido para variável de ambiente (não vazio, não "undefined",
 * não apenas whitespace).
 */
const validEnvValueArb = fc
  .oneof(
    // URLs típicas
    fc
      .tuple(
        fc.string({ minLength: 3, maxLength: 15 }).map((s) =>
          s.replace(/[^a-z0-9]/gi, 'a').toLowerCase(),
        ),
        fc.constantFrom('.com', '.com.br', '.io', '.dev'),
      )
      .map(([domain, tld]) => `https://${domain}${tld}`),
    // Strings JWT-like
    fc
      .tuple(
        fc.string({ minLength: 5, maxLength: 20 }).map((s) =>
          s.replace(/[^A-Za-z0-9]/g, 'X'),
        ),
        fc.string({ minLength: 5, maxLength: 30 }).map((s) =>
          s.replace(/[^A-Za-z0-9]/g, 'Y'),
        ),
      )
      .map(([a, b]) => `${a}.${b}`),
    // Strings alfanuméricas simples
    fc.string({ minLength: 1, maxLength: 50 }).filter(
      (s) => s.trim().length > 0 && s !== 'undefined',
    ),
  )
  .filter((s) => s.trim().length > 0 && s !== 'undefined');

/**
 * Gera um valor inválido para variável de ambiente:
 * string vazia, "undefined" (string literal), ou apenas whitespace.
 */
const invalidEnvValueArb = fc.oneof(
  fc.constant(''),
  fc.constant('undefined'),
  // Apenas whitespace (1 a 10 espaços/tabs)
  fc
    .array(fc.constantFrom(' ', '\t', '\n'), { minLength: 1, maxLength: 10 })
    .map((chars) => chars.join('')),
);

// -- Testes de Propriedade --

describe('validateEnvironment — Testes de Propriedade', () => {
  /**
   * Propriedade 4: Validador detecta corretamente valores inválidos após injeção
   *
   * Para qualquer combinação de valores atribuídos às variáveis obrigatórias
   * (incluindo strings vazias, "undefined", strings com apenas whitespace e
   * valores válidos), `validateEnvironment` deve retornar `valid: false` e
   * listar em `missing` exatamente as variáveis cujo valor é inválido.
   *
   * **Valida: Requisitos 5.1, 5.2**
   */
  it('Propriedade 4: detecta exatamente as variáveis com valor inválido após injeção', () => {
    fc.assert(
      fc.property(
        // Para cada variável obrigatória, gera um valor válido ou inválido
        fc.record({
          SUPABASE_URL: fc.oneof(
            validEnvValueArb.map((v) => ({ valid: true as const, value: v })),
            invalidEnvValueArb.map((v) => ({ valid: false as const, value: v })),
          ),
          SUPABASE_ANON_KEY: fc.oneof(
            validEnvValueArb.map((v) => ({ valid: true as const, value: v })),
            invalidEnvValueArb.map((v) => ({ valid: false as const, value: v })),
          ),
          LEXATO_API_URL: fc.oneof(
            validEnvValueArb.map((v) => ({ valid: true as const, value: v })),
            invalidEnvValueArb.map((v) => ({ valid: false as const, value: v })),
          ),
        }),
        (varStates) => {
          withCleanEnv(() => {
            const expectedMissing: string[] = [];

            // Configura process.env com os valores gerados
            for (const varName of REQUIRED_VARS) {
              const state = varStates[varName];
              process.env[varName] = state.value;
              if (!state.valid) {
                expectedMissing.push(varName);
              }
            }

            const result = validateEnvironment();

            // Se há variáveis inválidas, valid deve ser false
            if (expectedMissing.length > 0) {
              expect(result.valid).toBe(false);
            } else {
              expect(result.valid).toBe(true);
            }

            // A lista missing deve conter exatamente as variáveis esperadas
            expect([...result.missing].sort()).toEqual(
              [...expectedMissing].sort(),
            );
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});

// -- Testes Unitários --

describe('validateEnvironment — Testes Unitários', () => {
  /** Backup do process.env original */
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    // Limpa variáveis relevantes
    for (const varName of [...REQUIRED_VARS, ...OPTIONAL_VARS]) {
      delete process.env[varName];
    }
  });

  afterEach(() => {
    // Restaura process.env
    for (const varName of [...REQUIRED_VARS, ...OPTIONAL_VARS]) {
      if (originalEnv[varName] !== undefined) {
        process.env[varName] = originalEnv[varName];
      } else {
        delete process.env[varName];
      }
    }
  });

  /**
   * Cenário: todas as variáveis obrigatórias presentes e válidas.
   *
   * **Valida: Requisitos 5.1, 5.2**
   */
  it('deve retornar valid: true quando todas as variáveis obrigatórias estão presentes', () => {
    process.env.SUPABASE_URL = 'https://your-supabase-domain.example.com';
    process.env.SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
    process.env.LEXATO_API_URL = 'https://your-api-gateway.example.com';

    const result = validateEnvironment();

    expect(result.valid).toBe(true);
    expect(result.missing).toEqual([]);
  });

  /**
   * Cenário: variável com valor "undefined" (string literal injetada pelo esbuild
   * quando a variável não existia no ambiente de build).
   *
   * **Valida: Requisitos 5.1, 5.2**
   */
  it('deve detectar variável com valor "undefined" (string literal) como ausente', () => {
    process.env.SUPABASE_URL = 'https://your-supabase-domain.example.com';
    process.env.SUPABASE_ANON_KEY = 'undefined';
    process.env.LEXATO_API_URL = 'https://your-api-gateway.example.com';

    const result = validateEnvironment();

    expect(result.valid).toBe(false);
    expect(result.missing).toContain('SUPABASE_ANON_KEY');
    expect(result.missing).toHaveLength(1);
  });

  /**
   * Cenário: variável com string vazia.
   *
   * **Valida: Requisitos 5.1, 5.2**
   */
  it('deve detectar variável com string vazia como ausente', () => {
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
    process.env.LEXATO_API_URL = 'https://your-api-gateway.example.com';

    const result = validateEnvironment();

    expect(result.valid).toBe(false);
    expect(result.missing).toContain('SUPABASE_URL');
    expect(result.missing).toHaveLength(1);
  });

  /**
   * Cenário: variável com apenas whitespace.
   *
   * **Valida: Requisitos 5.1, 5.2**
   */
  it('deve detectar variável com apenas whitespace como ausente', () => {
    process.env.SUPABASE_URL = 'https://your-supabase-domain.example.com';
    process.env.SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
    process.env.LEXATO_API_URL = '   \t  ';

    const result = validateEnvironment();

    expect(result.valid).toBe(false);
    expect(result.missing).toContain('LEXATO_API_URL');
    expect(result.missing).toHaveLength(1);
  });

  /**
   * Cenário: variáveis opcionais ausentes não afetam o resultado de validação.
   * Em producao, ausencia de opcionais nao emite warning (e estado esperado).
   * Em dev, emite apenas debug (visivel somente em nivel de log explicito).
   *
   * **Valida: Requisitos 5.3, 12.4**
   */
  it('deve tratar variáveis opcionais ausentes como estado normal sem warning', () => {
    process.env.SUPABASE_URL = 'https://your-supabase-domain.example.com';
    process.env.SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
    process.env.LEXATO_API_URL = 'https://your-api-gateway.example.com';
    // Variáveis opcionais não definidas (já deletadas no beforeEach)

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = validateEnvironment();

    expect(result.valid).toBe(true);
    expect(result.missing).toEqual([]);

    // Nao deve emitir warnings sobre variaveis opcionais — ausencia e o
    // estado esperado em producao (process.env nao recebe as opcionais
    // quando o app e empacotado).
    const warnCalls = warnSpy.mock.calls.map((call) => call.join(' '));
    for (const optVar of OPTIONAL_VARS) {
      expect(warnCalls.some((msg) => msg.includes(optVar))).toBe(false);
    }

    warnSpy.mockRestore();
  });

  /**
   * Cenário: múltiplas variáveis inválidas ao mesmo tempo.
   *
   * **Valida: Requisitos 5.1, 5.2**
   */
  it('deve listar todas as variáveis inválidas quando múltiplas estão ausentes', () => {
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_ANON_KEY = 'undefined';
    process.env.LEXATO_API_URL = '   ';

    const result = validateEnvironment();

    expect(result.valid).toBe(false);
    expect(result.missing).toHaveLength(3);
    expect(result.missing).toContain('SUPABASE_URL');
    expect(result.missing).toContain('SUPABASE_ANON_KEY');
    expect(result.missing).toContain('LEXATO_API_URL');
  });
});

// -- Testes Unitários para isInvalidEnvValue --

describe('isInvalidEnvValue — Testes Unitários', () => {
  it('deve retornar true para undefined', () => {
    expect(isInvalidEnvValue(undefined)).toBe(true);
  });

  it('deve retornar true para string vazia', () => {
    expect(isInvalidEnvValue('')).toBe(true);
  });

  it('deve retornar true para a string literal "undefined"', () => {
    expect(isInvalidEnvValue('undefined')).toBe(true);
  });

  it('deve retornar true para string com apenas whitespace', () => {
    expect(isInvalidEnvValue('   ')).toBe(true);
    expect(isInvalidEnvValue('\t')).toBe(true);
    expect(isInvalidEnvValue(' \t\n ')).toBe(true);
  });

  it('deve retornar false para valor válido', () => {
    expect(isInvalidEnvValue('https://example.com')).toBe(false);
    expect(isInvalidEnvValue('eyJhbGciOiJIUzI1NiJ9')).toBe(false);
    expect(isInvalidEnvValue('algum-valor')).toBe(false);
  });
});
