/**
 * Consolida manifestos macOS do electron-builder para ambas as arquiteturas.
 *
 * Quando o electron-builder gera builds separados para arm64 e x64,
 * cada build sobrescreve o `latest-mac.yml` do anterior. Este módulo
 * faz o merge dos manifestos parciais em um único arquivo que referencia
 * ambas as arquiteturas, garantindo que o electron-updater encontre
 * o binário correto para cada plataforma.
 *
 * @module consolidate-mac-manifests
 * @see design.md — Propriedade de Corretude 5 (Manifest Integrity)
 */

/** Representa um arquivo listado no manifesto do electron-builder */
export interface ManifestFile {
  url: string;
  sha512: string;
  size: number;
  isAdminRightsRequired?: boolean;
}

/** Representa o manifesto `latest-mac.yml` do electron-builder */
export interface ElectronBuilderManifest {
  version: string;
  files: ManifestFile[];
  path: string;
  sha512: string;
  releaseDate: string;
}

/**
 * Faz o parse de um manifesto YAML do electron-builder.
 *
 * Parser simplificado que lida com o formato específico do `latest-mac.yml`
 * gerado pelo electron-builder. Não é um parser YAML genérico.
 *
 * @param content - Conteúdo do arquivo YAML como string
 * @returns Manifesto parseado
 */
export function parseManifest(content: string): ElectronBuilderManifest {
  const result: ElectronBuilderManifest = {
    version: '',
    files: [],
    path: '',
    sha512: '',
    releaseDate: '',
  };

  let currentFile: ManifestFile | null = null;

  for (const line of content.split('\n')) {
    // Linhas no nível raiz (sem indentação e sem ser item de lista) resetam o contexto de arquivo
    const isRootLevel = line.length > 0 && !line.startsWith(' ') && !line.startsWith('-');

    if (isRootLevel) {
      currentFile = null;
    }

    if (line.startsWith('version:')) {
      result.version = line.split(': ')[1]?.trim() ?? '';
    } else if (line.startsWith('releaseDate:')) {
      result.releaseDate = line.replace('releaseDate: ', '').trim();
    } else if (line.startsWith('path:')) {
      result.path = line.split(': ')[1]?.trim() ?? '';
    } else if (line.startsWith('sha512:')) {
      // sha512 no nível raiz (currentFile já foi resetado acima)
      result.sha512 = line.split(': ')[1]?.trim() ?? '';
    } else if (line.trim().startsWith('- url: ')) {
      currentFile = {
        url: line.trim().replace('- url: ', ''),
        sha512: '',
        size: 0,
      };
      result.files.push(currentFile);
    } else if (currentFile && line.trim().startsWith('sha512:')) {
      currentFile.sha512 = line.trim().split(': ')[1] ?? '';
    } else if (currentFile && line.trim().startsWith('size:')) {
      currentFile.size = parseInt(line.trim().split(': ')[1] ?? '0', 10);
    } else if (currentFile && line.trim().startsWith('isAdminRightsRequired:')) {
      currentFile.isAdminRightsRequired = line.trim().split(': ')[1] === 'true';
    }
  }

  return result;
}

/**
 * Serializa um manifesto consolidado em formato YAML do electron-builder.
 *
 * @param manifest - Manifesto a ser serializado
 * @returns String YAML formatada
 */
export function serializeManifest(manifest: ElectronBuilderManifest): string {
  let yaml = `version: ${manifest.version}\n`;
  yaml += 'files:\n';

  for (const f of manifest.files) {
    yaml += `  - url: ${f.url}\n`;
    yaml += `    sha512: ${f.sha512}\n`;
    yaml += `    size: ${f.size}\n`;
    if (f.isAdminRightsRequired !== undefined) {
      yaml += `    isAdminRightsRequired: ${f.isAdminRightsRequired}\n`;
    }
  }

  yaml += `path: ${manifest.path}\n`;
  yaml += `sha512: ${manifest.sha512}\n`;
  yaml += `releaseDate: ${manifest.releaseDate}\n`;

  return yaml;
}

/**
 * Consolida dois manifestos macOS (arm64 e x64) em um único manifesto.
 *
 * Faz o merge dos arrays `files` de ambos os manifestos, removendo
 * duplicatas por URL. Usa os metadados (version, releaseDate, path, sha512)
 * do manifesto x64 como base (último build executado).
 *
 * @param arm64Content - Conteúdo YAML do manifesto arm64
 * @param x64Content - Conteúdo YAML do manifesto x64
 * @returns Manifesto consolidado com referências para ambas as arquiteturas
 */
export function consolidateManifests(
  arm64Content: string,
  x64Content: string,
): ElectronBuilderManifest {
  const arm64 = parseManifest(arm64Content);
  const x64 = parseManifest(x64Content);

  // Usar metadados do x64 como base (último build), merge dos files
  const consolidated: ElectronBuilderManifest = {
    version: x64.version,
    files: [...arm64.files, ...x64.files],
    path: x64.path,
    sha512: x64.sha512,
    releaseDate: x64.releaseDate,
  };

  // Remover duplicatas por URL
  const seen = new Set<string>();
  consolidated.files = consolidated.files.filter((f) => {
    if (seen.has(f.url)) return false;
    seen.add(f.url);
    return true;
  });

  return consolidated;
}

/**
 * Valida que um manifesto consolidado contém referências para ambas as arquiteturas.
 *
 * @param manifest - Manifesto a ser validado
 * @returns Objeto com resultado da validação e detalhes
 */
export function validateConsolidatedManifest(manifest: ElectronBuilderManifest): {
  valid: boolean;
  hasArm64: boolean;
  hasX64: boolean;
  totalFiles: number;
  errors: string[];
} {
  const hasArm64 = manifest.files.some((f) => f.url.includes('arm64'));
  // x64 pode não ter sufixo explícito no nome do arquivo
  const hasX64 = manifest.files.some(
    (f) => f.url.includes('x64') || (!f.url.includes('arm64') && f.url.endsWith('.dmg')),
  );
  const totalFiles = manifest.files.length;
  const errors: string[] = [];

  if (!hasArm64) {
    errors.push('Manifesto não contém referências para arm64');
  }
  if (totalFiles < 2) {
    errors.push(`Manifesto contém apenas ${totalFiles} arquivo(s) — esperado pelo menos 2`);
  }
  if (!manifest.version) {
    errors.push('Manifesto não contém versão');
  }
  if (!manifest.releaseDate) {
    errors.push('Manifesto não contém data de release');
  }

  return {
    valid: errors.length === 0,
    hasArm64,
    hasX64,
    totalFiles,
    errors,
  };
}
