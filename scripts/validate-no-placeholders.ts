/**
 * Script de validação pré-build: detecta placeholders em arquivos fonte.
 *
 * Escaneia arquivos .ts em desktop/src/ por padrões que indicam
 * valores placeholder que NÃO devem chegar a produção:
 *   - Chave RSA placeholder (`0placeholder0`)
 *   - Fingerprints repetitivos (ex: sha256/AAAA...=)
 *   - URLs contendo "placeholder"
 *
 * Falha com exit code 1 se qualquer padrão for encontrado.
 * Executado automaticamente via `npm run prebuild`.
 */

import * as fs from 'fs';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Padrões de detecção
// ---------------------------------------------------------------------------

/** Chave RSA placeholder embarcada no binário */
const PLACEHOLDER_KEY_RE = /0placeholder0/;

/** Fingerprints SHA-256 compostos por uma única letra repetida (ex: AAAA..., BBBB...) */
const PLACEHOLDER_PIN_RE = /sha256\/([A-Z])\1+={0,2}/;

/** URLs contendo a palavra "placeholder" (case-insensitive) */
const PLACEHOLDER_URL_RE = /https?:\/\/[^\s'"]*placeholder[^\s'"]*/i;

/**
 * Regex para extrair pins SHA-256 e validar comprimento mínimo.
 * Um pin SHA-256 base64 válido tem exatamente 44 caracteres (32 bytes em base64).
 * Pins com comprimento inferior indicam placeholders ou valores inválidos.
 */
const SHA256_PIN_RE = /sha256\/([A-Za-z0-9+/]+=*)/g;

/** Comprimento mínimo esperado para um pin SHA-256 base64 (32 bytes = 44 chars) */
const MIN_SHA256_PIN_LENGTH = 44;

interface Finding {
  file: string;
  line: number;
  pattern: string;
  content: string;
}

// ---------------------------------------------------------------------------
// Funções auxiliares
// ---------------------------------------------------------------------------

/**
 * Coleta recursivamente todos os arquivos fonte de um diretório.
 * Inclui .ts, .tsx, .json e .js (exceto node_modules e __tests__).
 */
function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];

  if (!fs.existsSync(dir)) {
    return results;
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      // Ignorar diretórios de teste e node_modules
      if (entry.name === 'node_modules' || entry.name === '__tests__') {
        continue;
      }
      results.push(...collectSourceFiles(fullPath));
    } else if (
      entry.name.endsWith('.ts') ||
      entry.name.endsWith('.tsx') ||
      entry.name.endsWith('.json') ||
      entry.name.endsWith('.js')
    ) {
      results.push(fullPath);
    }
  }

  return results;
}

/**
 * Escaneia um arquivo em busca de padrões placeholder.
 * Para arquivos .json, escaneia todas as linhas (sem ignorar comentários).
 */
function scanFile(filePath: string): Finding[] {
  const findings: Finding[] = [];
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');
  const isJsonOrJs = filePath.endsWith('.json') || filePath.endsWith('.js');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;

    const trimmed = line.trim();

    // Em .ts/.tsx: ignorar linhas que são apenas comentários explicativos
    // Em .json/.js: escanear todas as linhas (comentários podem conter atribuições)
    if (!isJsonOrJs && (trimmed.startsWith('//') || trimmed.startsWith('*'))) {
      continue;
    }

    if (PLACEHOLDER_KEY_RE.test(line)) {
      findings.push({
        file: filePath,
        line: lineNumber,
        pattern: 'Chave RSA placeholder (0placeholder0)',
        content: trimmed,
      });
    }

    if (PLACEHOLDER_PIN_RE.test(line)) {
      findings.push({
        file: filePath,
        line: lineNumber,
        pattern: 'Fingerprint placeholder (letra repetida)',
        content: trimmed,
      });
    }

    if (PLACEHOLDER_URL_RE.test(line)) {
      findings.push({
        file: filePath,
        line: lineNumber,
        pattern: 'URL placeholder',
        content: trimmed,
      });
    }

    // Validação de comprimento mínimo de pins SHA-256 base64
    // Um pin válido tem exatamente 44 caracteres; pins curtos indicam placeholders
    let pinMatch: RegExpExecArray | null;
    SHA256_PIN_RE.lastIndex = 0;
    while ((pinMatch = SHA256_PIN_RE.exec(line)) !== null) {
      const pinValue = pinMatch[1];
      if (pinValue.length < MIN_SHA256_PIN_LENGTH) {
        findings.push({
          file: filePath,
          line: lineNumber,
          pattern: `Pin SHA-256 com comprimento inválido (${pinValue.length} chars, mínimo esperado: ${MIN_SHA256_PIN_LENGTH})`,
          content: trimmed,
        });
      }
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Execução principal
// ---------------------------------------------------------------------------

function main(): void {
  const srcDir = path.resolve(__dirname, '..', 'src');
  const scriptsDir = path.resolve(__dirname, '..', 'scripts');

  console.log(`[validate-no-placeholders] Escaneando arquivos em ${srcDir} e ${scriptsDir}...\n`);

  const files = [
    ...collectSourceFiles(srcDir),
    ...collectSourceFiles(scriptsDir),
  ];

  if (files.length === 0) {
    console.log('[validate-no-placeholders] Nenhum arquivo fonte encontrado para escanear.');
    process.exit(0);
  }

  const allFindings: Finding[] = [];

  // O próprio script de validação contém padrões placeholder nas definições de regex — excluir
  const selfPath = path.resolve(__filename);

  for (const file of files) {
    if (path.resolve(file) === selfPath) continue;
    const findings = scanFile(file);
    allFindings.push(...findings);
  }

  if (allFindings.length === 0) {
    console.log(
      `[validate-no-placeholders] ${files.length} arquivo(s) escaneado(s). Nenhum placeholder encontrado.\n`,
    );
    process.exit(0);
  }

  // Reportar achados
  console.error(
    `[validate-no-placeholders] FALHA: ${allFindings.length} placeholder(s) encontrado(s) em ${files.length} arquivo(s):\n`,
  );

  for (const finding of allFindings) {
    const relativePath = path.relative(path.resolve(__dirname, '..'), finding.file);
    console.error(`  ${relativePath}:${finding.line}`);
    console.error(`    Padrão: ${finding.pattern}`);
    console.error(`    Conteúdo: ${finding.content}\n`);
  }

  console.error(
    '[validate-no-placeholders] Substitua todos os placeholders por valores reais antes do build de produção.\n',
  );

  process.exit(1);
}

main();
