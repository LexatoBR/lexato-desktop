/**
 * Teste de propriedade para validação de variáveis de ambiente — Auditoria v4.
 *
 * Property 4: Detecção de variáveis de ambiente ausentes
 * Para qualquer subconjunto de variáveis obrigatórias presentes no ambiente,
 * o validador deve reportar EXATAMENTE as variáveis faltantes — nem mais,
 * nem menos. Variáveis vazias ("") são tratadas como ausentes.
 *
 * **Validates: Requisito 3.1**
 *
 * Feature: audit-v4-production-readiness, Property 4: Detecção de variáveis ausentes
 *
 * @see design.md — EnvValidator, EnvSchema
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';

// ─── Mocks ──────────────────────────────────────────────────────

// Mock do electron — app.isPackaged = false para evitar process.exit(1)
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
  },
}));

// Mock do logger para silenciar output durante testes
vi.mock('../logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { validateEnvironment, EnvSchema } from '../env-validator';

// ─── Constantes ─────────────────────────────────────────────────

const REQUIRED_VARS = [...EnvSchema.required];

// ─── Testes de Propriedade ──────────────────────────────────────

describe('EnvValidator — Teste de Propriedade', () => {
  /** Backup do process.env original para restaurar após cada iteração */
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  /**
   * Property 4: Detecção de variáveis de ambiente ausentes
   *
   * Para qualquer subconjunto de variáveis obrigatórias presentes,
   * o validador reporta exatamente o complemento como ausentes.
   *
   * Feature: audit-v4-production-readiness, Property 4
   * **Validates: Requisito 3.1**
   */
  it('deve reportar EXATAMENTE as variáveis obrigatórias faltantes para qualquer subconjunto presente', () => {
    fc.assert(
      fc.property(
        fc.subarray(REQUIRED_VARS, { minLength: 0, maxLength: REQUIRED_VARS.length }),
        (presentVars) => {
          // --- Preparação: limpar todas as variáveis obrigatórias e opcionais ---
          for (const varName of EnvSchema.required) {
            delete process.env[varName];
          }
          for (const varName of EnvSchema.optional) {
            delete process.env[varName];
          }

          // Definir apenas as variáveis do subconjunto gerado
          for (const varName of presentVars) {
            process.env[varName] = `valor-teste-${varName}`;
          }

          // --- Execução ---
          const result = validateEnvironment();

          // --- Cálculo do complemento esperado ---
          const expectedMissing = REQUIRED_VARS.filter(
            (v) => !presentVars.includes(v),
          );

          // --- Asserções ---

          // O resultado deve ser válido somente se todas estão presentes
          expect(result.valid).toBe(expectedMissing.length === 0);

          // A lista de ausentes deve ter exatamente o tamanho esperado
          expect(result.missing).toHaveLength(expectedMissing.length);

          // Cada variável esperada como ausente deve estar na lista
          for (const varName of expectedMissing) {
            expect(result.missing).toContain(varName);
          }

          // Nenhuma variável presente deve aparecer como ausente
          for (const varName of presentVars) {
            expect(result.missing).not.toContain(varName);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade complementar: variáveis vazias ("") são tratadas como ausentes.
   *
   * Para qualquer subconjunto de variáveis definidas como string vazia,
   * o validador deve reportá-las como ausentes.
   */
  it('deve tratar variáveis com valor vazio como ausentes', () => {
    fc.assert(
      fc.property(
        fc.subarray(REQUIRED_VARS, { minLength: 1, maxLength: REQUIRED_VARS.length }),
        (emptyVars) => {
          // --- Preparação: definir todas como presentes ---
          for (const varName of EnvSchema.required) {
            process.env[varName] = `valor-valido-${varName}`;
          }
          for (const varName of EnvSchema.optional) {
            delete process.env[varName];
          }

          // Sobrescrever o subconjunto gerado com string vazia
          for (const varName of emptyVars) {
            process.env[varName] = '';
          }

          // --- Execução ---
          const result = validateEnvironment();

          // --- Asserções ---
          expect(result.valid).toBe(false);
          expect(result.missing).toHaveLength(emptyVars.length);

          for (const varName of emptyVars) {
            expect(result.missing).toContain(varName);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
