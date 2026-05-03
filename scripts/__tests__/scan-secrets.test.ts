/**
 * Testes de propriedade para o scanner de padrões sensíveis.
 *
 * Utiliza fast-check para validar propriedades universais do scanner:
 * - Detecção completa de padrões embutidos
 * - Precisão do relatório (arquivo, linha, padrão)
 * - Ausência de falsos positivos em conteúdo limpo
 *
 * @module scan-secrets.test
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { scanContent, generateReport, Finding } from '../scan-secrets';

/**
 * Padrões sensíveis conhecidos para embutir nos testes.
 * Cada entrada contém o valor literal e o nome esperado no relatório.
 */
const KNOWN_SENSITIVE_PATTERNS: Array<{ value: string; expectedName: string }> = [
  { value: 'eyJhbGciOiJIUzI1NiJ9', expectedName: 'Token JWT' },
  { value: 'your-supabase-domain.example.com', expectedName: 'URL de produção' },
  { value: 'your-api-gateway.example.com', expectedName: 'URL de produção' },
  { value: 'your-releases-domain.example.com', expectedName: 'URL de produção' },
  { value: 'your-update-domain.example.com', expectedName: 'URL de produção' },
  { value: 'your-app-domain.example.com', expectedName: 'URL de produção' },
  { value: 'YOUR_PULL_ZONE_ID', expectedName: 'ID de infraestrutura' },
  { value: 'your-storage-zone', expectedName: 'ID de infraestrutura' },
  { value: 'AKIA1234567890ABCDEF', expectedName: 'Chave AWS' },
  { value: 'sk_live_test123', expectedName: 'Token Stripe' },
  { value: 'pk_live_test123', expectedName: 'Token Stripe' },
  { value: 'ghp_abc123', expectedName: 'Token GitHub' },
  { value: 'gho_abc123', expectedName: 'Token GitHub' },
  { value: 'service_role_key', expectedName: 'Chave Supabase' },
];

/**
 * Arbitrary que gera um padrão sensível aleatório da lista conhecida.
 */
const sensitivePatternArb = fc.integer({ min: 0, max: KNOWN_SENSITIVE_PATTERNS.length - 1 })
  .map((idx) => KNOWN_SENSITIVE_PATTERNS[idx]);

/**
 * Arbitrary que gera texto "seguro" — caracteres que não formam padrões sensíveis.
 * Usa apenas letras minúsculas e espaços para evitar colisões com padrões.
 */
const safeTextArb = fc.stringOf(
  fc.constantFrom(...'abcdfhijlmnopqrtuvwxyz '.split('')),
  { minLength: 0, maxLength: 40 }
);

/**
 * Arbitrary que gera uma linha segura (sem quebras de linha).
 */
const safeLineArb = fc.stringOf(
  fc.constantFrom(...'abcdfhijlmnopqrtuvwxyz '.split('')),
  { minLength: 1, maxLength: 30 }
);

describe('Feature: opensource-desktop-audit, Property 1: Detecção completa de padrões sensíveis', () => {
  /**
   * Propriedade 1: Para qualquer conteúdo que contenha padrões sensíveis embutidos,
   * o scanner SHALL detectar todos os padrões.
   *
   * Estratégia: gerar linhas aleatórias de texto seguro, embutir um ou mais padrões
   * sensíveis em posições aleatórias, e verificar que cada padrão embutido aparece
   * nos achados do scanner.
   *
   * **Valida: Requisitos 3.4, 9.2, 9.3**
   */
  it('deve detectar todos os padrões sensíveis embutidos em conteúdo aleatório', () => {
    fc.assert(
      fc.property(
        // Gerar entre 1 e 5 padrões sensíveis para embutir
        fc.array(sensitivePatternArb, { minLength: 1, maxLength: 5 }),
        // Gerar entre 3 e 10 linhas de texto seguro como base
        fc.array(safeLineArb, { minLength: 3, maxLength: 10 }),
        (patterns, baseLines) => {
          // Embutir cada padrão em uma linha aleatória (distribuição round-robin)
          const lines = [...baseLines];

          // Garantir que temos linhas suficientes
          while (lines.length < patterns.length) {
            lines.push('texto seguro adicional');
          }

          // Embutir padrões em linhas distintas para facilitar a contagem
          const embeddedPatterns: Array<{ value: string; expectedName: string; lineIdx: number }> = [];
          for (let i = 0; i < patterns.length; i++) {
            const lineIdx = i % lines.length;
            lines[lineIdx] = lines[lineIdx] + ' ' + patterns[i].value + ' ';
            embeddedPatterns.push({ ...patterns[i], lineIdx });
          }

          const content = lines.join('\n');
          const findings = scanContent('test-file.ts', content);

          // Verificar que cada padrão embutido foi detectado
          for (const embedded of embeddedPatterns) {
            const found = findings.some(
              (f) => f.pattern === embedded.expectedName && f.line === embedded.lineIdx + 1
            );
            expect(found).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('Feature: opensource-desktop-audit, Property 2: Precisão do relatório de achados', () => {
  /**
   * Propriedade 2: Para qualquer padrão sensível detectado, o relatório SHALL incluir
   * o caminho correto do arquivo, o número da linha e a identificação do padrão.
   *
   * Estratégia: gerar conteúdo com padrões em linhas conhecidas, executar o scanner,
   * e verificar que cada Finding contém os dados corretos. Depois, verificar que
   * generateReport inclui essas informações no texto do relatório.
   *
   * **Valida: Requisito 9.4**
   */
  it('deve reportar caminho do arquivo, número da linha e padrão corretos', () => {
    fc.assert(
      fc.property(
        // Gerar um padrão sensível
        sensitivePatternArb,
        // Gerar um caminho de arquivo aleatório
        fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz/-.'.split('')), { minLength: 5, maxLength: 30 })
          .filter((s) => s.length > 0 && !s.startsWith('/') && !s.endsWith('/')),
        // Gerar linhas antes do padrão (0 a 5 linhas)
        fc.array(safeLineArb, { minLength: 0, maxLength: 5 }),
        // Gerar linhas depois do padrão (0 a 5 linhas)
        fc.array(safeLineArb, { minLength: 0, maxLength: 5 }),
        (pattern, filePath, linesBefore, linesAfter) => {
          // Construir conteúdo com o padrão em uma linha conhecida
          const patternLine = 'prefixo seguro ' + pattern.value + ' sufixo seguro';
          const allLines = [...linesBefore, patternLine, ...linesAfter];
          const content = allLines.join('\n');

          const expectedLineNumber = linesBefore.length + 1;

          // Verificar scanContent
          const findings = scanContent(filePath, content);

          // Deve haver pelo menos um achado na linha esperada com o padrão correto
          const matchingFinding = findings.find(
            (f) =>
              f.filePath === filePath &&
              f.line === expectedLineNumber &&
              f.pattern === pattern.expectedName
          );
          expect(matchingFinding).toBeDefined();

          // Verificar generateReport
          const report = generateReport(findings);

          // O relatório deve conter o caminho do arquivo
          expect(report).toContain(filePath);
          // O relatório deve conter o número da linha
          expect(report).toContain(`:${expectedLineNumber}`);
          // O relatório deve conter o nome do padrão
          expect(report).toContain(pattern.expectedName);
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe('Feature: opensource-desktop-audit, Property 3: Ausência de falsos positivos em conteúdo limpo', () => {
  /**
   * Propriedade 3: Para qualquer conteúdo que NÃO contenha padrões sensíveis,
   * o scanner SHALL retornar zero achados e relatório limpo.
   *
   * Estratégia: gerar strings aleatórias usando apenas caracteres que não podem
   * formar nenhum dos padrões sensíveis da lista. Verificar que o scanner retorna
   * lista vazia e que generateReport indica relatório limpo.
   *
   * **Valida: Requisito 9.5**
   */
  it('deve retornar zero achados para conteúdo sem padrões sensíveis', () => {
    /**
     * Arbitrary que gera conteúdo "limpo" — texto que não pode conter padrões sensíveis.
     *
     * Restrições aplicadas:
     * - Sem letras maiúsculas (evita AKIA, JWT base64)
     * - Sem dígitos longos (evita IDs numéricos)
     * - Sem pontos seguidos de domínio (evita URLs)
     * - Sem underscores (evita service_role_key, sk_live, pk_live)
     * - Sem hífens (evita your-storage-zone)
     * - Linhas curtas (máximo 35 caracteres, evita base64 longo)
     */
    const cleanCharArb = fc.constantFrom(
      ...'abcdfhijlmnopqrtuvwxyz '.split('')
    );

    const cleanLineArb = fc.stringOf(cleanCharArb, { minLength: 1, maxLength: 35 });
    const cleanContentArb = fc.array(cleanLineArb, { minLength: 1, maxLength: 20 })
      .map((lines) => lines.join('\n'));

    fc.assert(
      fc.property(cleanContentArb, (content) => {
        const findings = scanContent('clean-file.ts', content);

        // Deve retornar zero achados
        expect(findings).toHaveLength(0);

        // O relatório deve indicar que está limpo
        const report = generateReport(findings);
        expect(report).toContain('limpo');
      }),
      { numRuns: 100 }
    );
  });
});
