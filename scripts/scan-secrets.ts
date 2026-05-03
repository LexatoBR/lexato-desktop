/**
 * Scanner de padrões sensíveis para auditoria de repositório open source.
 *
 * Busca tokens, credenciais, URLs de produção e outros dados sensíveis
 * que não devem ser expostos publicamente no repositório.
 *
 * Executável via:
 *   npx tsx .github/open_source/desktop/scripts/scan-secrets.ts [diretório]
 *   npx tsx .github/open_source/desktop/scripts/scan-secrets.ts --allowlist <path> [diretório]
 *
 * @module scan-secrets
 */

import * as fs from 'fs';
import * as path from 'path';

/**
 * Representa um achado de padrão sensível em um arquivo.
 */
export interface Finding {
  /** Caminho do arquivo onde o padrão foi encontrado */
  filePath: string;
  /** Número da linha onde o padrão foi encontrado (1-indexed) */
  line: number;
  /** Identificação do padrão detectado */
  pattern: string;
}

/**
 * Definição interna de um padrão sensível a ser buscado.
 */
interface SensitivePattern {
  /** Nome descritivo do padrão */
  name: string;
  /** Expressão regular para detecção */
  regex: RegExp;
}

/**
 * Lista de padrões sensíveis que o scanner deve detectar.
 * Cada padrão possui um nome descritivo e uma regex correspondente.
 *
 * A ordem importa: padrões mais específicos vêm antes dos genéricos
 * (ex: fingerprint SPKI antes de base64 longo) para evitar duplicatas.
 */
const SENSITIVE_PATTERNS: SensitivePattern[] = [
  // Tokens JWT (prefixo base64 do header JSON)
  { name: 'Token JWT', regex: /eyJhbGciOi/g },

  // URLs de produção da Lexato
  { name: 'URL de produção', regex: /supa\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /gateway\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /releases\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /update\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /app\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /cdn\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /admin\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /verificar\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /ws\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /api\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /docs\.lexato\.com\.br/g },
  { name: 'URL de produção', regex: /staging\.lexato\.com\.br/g },

  // IDs de infraestrutura
  { name: 'ID de infraestrutura', regex: /YOUR_PULL_ZONE_ID/g },
  { name: 'ID de infraestrutura', regex: /your-storage-zone/g },

  // Chaves AWS (prefixo de Access Key ID)
  { name: 'Chave AWS', regex: /AKIA[0-9A-Z]{16}/g },

  // Tokens Stripe
  { name: 'Token Stripe', regex: /sk_live/g },
  { name: 'Token Stripe', regex: /pk_live/g },

  // Tokens GitHub
  { name: 'Token GitHub', regex: /ghp_/g },
  { name: 'Token GitHub', regex: /gho_/g },

  // Chaves Supabase privilegiadas
  { name: 'Chave Supabase', regex: /service_role_key/g },

  // Fingerprints SPKI específicos (sha256/ seguido de hash base64 real)
  { name: 'Fingerprint SPKI', regex: /sha256\/[A-Za-z0-9+/=]{43,}/g },

  // Strings base64 longas (mais de 40 caracteres contínuos)
  // Deve vir por último para não sobrepor padrões mais específicos
  { name: 'String base64 longa', regex: /[A-Za-z0-9+/=]{41,}/g },
];

/**
 * Extensões de arquivos binários que devem ser ignorados pelo scanner.
 * Inclui imagens, fontes, executáveis e pacotes de distribuição.
 */
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.ico',
  '.icns',
  '.dmg',
  '.exe',
  '.appimage',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
]);

/**
 * Verifica se um arquivo é binário com base na sua extensão.
 *
 * @param filePath - Caminho do arquivo a verificar
 * @returns true se o arquivo for binário (deve ser ignorado)
 */
function isBinaryFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

/**
 * Escaneia o conteúdo de um arquivo em busca de padrões sensíveis.
 * Função pura que não realiza I/O — recebe o conteúdo como string.
 *
 * Para cada linha do conteúdo, testa todos os padrões da lista.
 * Reporta cada ocorrência com o número da linha (1-indexed) e
 * a identificação do padrão correspondente.
 *
 * @param filePath - Caminho do arquivo (usado apenas para identificação no relatório)
 * @param content - Conteúdo textual do arquivo a ser analisado
 * @returns Lista de achados com localização e identificação do padrão
 */
export function scanContent(filePath: string, content: string): Finding[] {
  const findings: Finding[] = [];
  const lines = content.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const lineContent = lines[i];
    const lineNumber = i + 1;

    for (const pattern of SENSITIVE_PATTERNS) {
      // Resetar o lastIndex da regex global para cada linha
      pattern.regex.lastIndex = 0;
      let regexMatch: RegExpExecArray | null;

      while ((regexMatch = pattern.regex.exec(lineContent)) !== null) {
        findings.push({
          filePath,
          line: lineNumber,
          pattern: pattern.name,
        });
      }
    }
  }

  return findings;
}

/**
 * Percorre recursivamente um diretório e escaneia todos os arquivos
 * em busca de padrões sensíveis.
 *
 * Ignora:
 * - Arquivos binários (por extensão)
 * - Diretório node_modules/
 *
 * @param dirPath - Caminho do diretório raiz a ser escaneado
 * @returns Lista consolidada de achados de todos os arquivos do diretório
 */
export function scanDirectory(dirPath: string): Finding[] {
  const findings: Finding[] = [];

  function walkDirectory(currentPath: string): void {
    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(currentPath, { withFileTypes: true });
    } catch {
      // Se não conseguir ler o diretório, pular silenciosamente
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentPath, entry.name);

      // Ignorar node_modules/ em qualquer nível
      if (entry.name === 'node_modules') {
        continue;
      }

      if (entry.isDirectory()) {
        walkDirectory(fullPath);
      } else if (entry.isFile()) {
        // Ignorar arquivos binários
        if (isBinaryFile(fullPath)) {
          continue;
        }

        try {
          const content = fs.readFileSync(fullPath, 'utf-8');
          const relativePath = path.relative(dirPath, fullPath);
          const fileFindings = scanContent(relativePath, content);
          findings.push(...fileFindings);
        } catch {
          // Se não conseguir ler o arquivo, pular silenciosamente
          // (pode ser binário com extensão não listada ou encoding incompatível)
        }
      }
    }
  }

  walkDirectory(dirPath);
  return findings;
}

/**
 * Gera um relatório textual de conformidade a partir dos achados do scanner.
 *
 * - Se limpo: "Relatório limpo — nenhum padrão sensível encontrado"
 * - Se com achados: lista cada achado com arquivo, linha e padrão
 *
 * @param findings - Lista de achados retornados pelo scanner
 * @returns Relatório formatado como string
 */
export function generateReport(findings: Finding[]): string {
  if (findings.length === 0) {
    return 'Relatório limpo — nenhum padrão sensível encontrado';
  }

  const header = [
    `Relatório de conformidade — ${findings.length} achado(s) encontrado(s)`,
    '',
  ];

  const body = findings.map(
    (f) => `  ${f.filePath}:${f.line} — ${f.pattern}`
  );

  const footer = [
    '',
    'Corrija os achados acima antes de publicar o repositório.',
  ];

  return [...header, ...body, ...footer].join('\n');
}

// ---------------------------------------------------------------------------
// Allowlist — Filtragem de falsos positivos documentados
// ---------------------------------------------------------------------------

/**
 * Regra de allowlist carregada do arquivo JSON de configuração.
 */
export interface AllowlistRule {
  /** Padrão regex (como string) para match no caminho do arquivo */
  pathPattern: string;
  /** Tipos de achado permitidos nesse caminho */
  allowedPatterns: string[];
  /** Justificativa documentada para a exceção */
  reason: string;
}

/**
 * Arquivo ignorado na allowlist.
 */
export interface AllowlistIgnoredFile {
  /** Caminho relativo do arquivo a ignorar completamente */
  path: string;
  /** Justificativa documentada para a exclusão */
  reason: string;
}

/**
 * Estrutura completa da allowlist carregada do JSON.
 */
export interface Allowlist {
  /** Descrição da allowlist */
  description?: string;
  /** Versão do formato */
  version?: string;
  /** Arquivos completamente ignorados pelo scanner */
  ignoredFiles: AllowlistIgnoredFile[];
  /** Regras de exceção por padrão de caminho */
  rules: AllowlistRule[];
}

/**
 * Carrega e valida um arquivo de allowlist JSON.
 *
 * @param allowlistPath - Caminho para o arquivo JSON de allowlist
 * @returns Allowlist parseada ou null se inválida
 */
export function loadAllowlist(allowlistPath: string): Allowlist | null {
  const resolvedPath = path.resolve(allowlistPath);

  if (!fs.existsSync(resolvedPath)) {
    console.error(`Erro: arquivo de allowlist não encontrado: ${resolvedPath}`);
    return null;
  }

  try {
    const content = fs.readFileSync(resolvedPath, 'utf-8');
    const parsed = JSON.parse(content) as Allowlist;

    // Validação básica da estrutura
    if (!Array.isArray(parsed.ignoredFiles)) {
      console.error('Erro: allowlist.ignoredFiles deve ser um array');
      return null;
    }
    if (!Array.isArray(parsed.rules)) {
      console.error('Erro: allowlist.rules deve ser um array');
      return null;
    }

    return parsed;
  } catch (err) {
    console.error(`Erro ao carregar allowlist: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Filtra achados do scanner removendo falsos positivos documentados na allowlist.
 *
 * Para cada achado, verifica:
 * 1. Se o arquivo está na lista de ignorados (remove completamente)
 * 2. Se alguma regra da allowlist cobre o caminho + tipo de padrão
 *
 * @param findings - Lista de achados brutos do scanner
 * @param allowlist - Configuração de allowlist carregada
 * @returns Lista filtrada contendo apenas achados reais
 */
export function filterFindings(findings: Finding[], allowlist: Allowlist): Finding[] {
  return findings.filter((finding) => {
    const normalizedPath = finding.filePath.replace(/\\/g, '/');

    // Verificar se o arquivo está completamente ignorado
    for (const ignored of allowlist.ignoredFiles) {
      if (normalizedPath === ignored.path || normalizedPath.endsWith(`/${ignored.path}`)) {
        return false;
      }
    }

    // Verificar regras de allowlist
    for (const rule of allowlist.rules) {
      try {
        const regex = new RegExp(rule.pathPattern);
        if (regex.test(normalizedPath) && rule.allowedPatterns.includes(finding.pattern)) {
          return false;
        }
      } catch {
        // Regex inválida na allowlist — ignorar regra silenciosamente
      }
    }

    return true;
  });
}

/**
 * Ponto de entrada principal do scanner.
 * Recebe o diretório como argumento CLI (default: diretório atual).
 * Suporta --allowlist <path> para filtrar falsos positivos documentados.
 * Retorna exit code 0 se limpo, 1 se houver achados.
 */
function main(): void {
  const args = process.argv.slice(2);
  let allowlistPath: string | null = null;
  let targetDir = '.';

  // Parsear argumentos CLI
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allowlist' && i + 1 < args.length) {
      allowlistPath = args[i + 1];
      i++; // Pular o próximo argumento (valor do --allowlist)
    } else if (!args[i].startsWith('--')) {
      targetDir = args[i];
    }
  }

  const resolvedDir = path.resolve(targetDir);

  if (!fs.existsSync(resolvedDir)) {
    console.error(`Erro: diretório não encontrado: ${resolvedDir}`);
    process.exit(1);
  }

  if (!fs.statSync(resolvedDir).isDirectory()) {
    console.error(`Erro: o caminho não é um diretório: ${resolvedDir}`);
    process.exit(1);
  }

  // Carregar allowlist se fornecida
  let allowlist: Allowlist | null = null;
  if (allowlistPath) {
    allowlist = loadAllowlist(allowlistPath);
    if (!allowlist) {
      process.exit(1);
    }
    console.log(`Allowlist carregada: ${allowlistPath} (${allowlist.rules.length} regras, ${allowlist.ignoredFiles.length} arquivos ignorados)\n`);
  }

  console.log(`Escaneando diretório: ${resolvedDir}\n`);

  const allFindings = scanDirectory(resolvedDir);

  // Aplicar allowlist se disponível
  let findings: Finding[];
  if (allowlist) {
    findings = filterFindings(allFindings, allowlist);
    const suppressedCount = allFindings.length - findings.length;
    if (suppressedCount > 0) {
      console.log(`Allowlist: ${suppressedCount} falso(s) positivo(s) suprimido(s)\n`);
    }
  } else {
    findings = allFindings;
  }

  const report = generateReport(findings);
  console.log(report);

  if (findings.length > 0) {
    process.exit(1);
  }

  process.exit(0);
}

// Executar apenas quando chamado diretamente (não quando importado para testes)
if (require.main === module) {
  main();
}
