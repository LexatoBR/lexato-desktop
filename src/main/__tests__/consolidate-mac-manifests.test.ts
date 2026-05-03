/**
 * Testes para consolidação de manifestos macOS do electron-builder.
 *
 * Verifica que o manifesto `latest-mac.yml` final contém referências
 * para ambas as arquiteturas (arm64 e x64) após a consolidação.
 *
 * **Validates: Requirements 2.5**
 *
 * @module consolidate-mac-manifests.test
 * @see design.md — Propriedade de Corretude 5 (Manifest Integrity)
 */
import { describe, it, expect } from 'vitest';
import {
  parseManifest,
  serializeManifest,
  consolidateManifests,
  validateConsolidatedManifest,
} from '../../../scripts/consolidate-mac-manifests';

// ─── Fixtures: manifestos simulados do electron-builder ─────────────

const ARM64_MANIFEST = `version: 1.0.19
files:
  - url: Lexato Desktop-1.0.19-arm64.dmg
    sha512: abc123arm64dmgsha512hash
    size: 95000000
  - url: Lexato Desktop-1.0.19-arm64-mac.zip
    sha512: def456arm64zipsha512hash
    size: 92000000
path: Lexato Desktop-1.0.19-arm64.dmg
sha512: abc123arm64dmgsha512hash
releaseDate: 2025-01-15T10:30:00.000Z
`;

const X64_MANIFEST = `version: 1.0.19
files:
  - url: Lexato Desktop-1.0.19.dmg
    sha512: ghi789x64dmgsha512hash
    size: 98000000
  - url: Lexato Desktop-1.0.19-mac.zip
    sha512: jkl012x64zipsha512hash
    size: 96000000
path: Lexato Desktop-1.0.19.dmg
sha512: ghi789x64dmgsha512hash
releaseDate: 2025-01-15T10:35:00.000Z
`;

const SINGLE_FILE_MANIFEST = `version: 1.0.19
files:
  - url: Lexato Desktop-1.0.19-arm64.dmg
    sha512: abc123sha512
    size: 95000000
path: Lexato Desktop-1.0.19-arm64.dmg
sha512: abc123sha512
releaseDate: 2025-01-15T10:30:00.000Z
`;

// ─── Testes ─────────────────────────────────────────────────────────

describe('parseManifest', () => {
  it('deve parsear manifesto arm64 corretamente', () => {
    const result = parseManifest(ARM64_MANIFEST);

    expect(result.version).toBe('1.0.19');
    expect(result.files).toHaveLength(2);
    expect(result.files[0].url).toBe('Lexato Desktop-1.0.19-arm64.dmg');
    expect(result.files[0].sha512).toBe('abc123arm64dmgsha512hash');
    expect(result.files[0].size).toBe(95000000);
    expect(result.files[1].url).toBe('Lexato Desktop-1.0.19-arm64-mac.zip');
    expect(result.path).toBe('Lexato Desktop-1.0.19-arm64.dmg');
    expect(result.sha512).toBe('abc123arm64dmgsha512hash');
    expect(result.releaseDate).toBe('2025-01-15T10:30:00.000Z');
  });

  it('deve parsear manifesto x64 corretamente', () => {
    const result = parseManifest(X64_MANIFEST);

    expect(result.version).toBe('1.0.19');
    expect(result.files).toHaveLength(2);
    expect(result.files[0].url).toBe('Lexato Desktop-1.0.19.dmg');
    expect(result.files[1].url).toBe('Lexato Desktop-1.0.19-mac.zip');
    expect(result.path).toBe('Lexato Desktop-1.0.19.dmg');
  });

  it('deve lidar com manifesto vazio', () => {
    const result = parseManifest('');

    expect(result.version).toBe('');
    expect(result.files).toHaveLength(0);
  });
});

describe('serializeManifest', () => {
  it('deve serializar e re-parsear produzindo o mesmo resultado', () => {
    const original = parseManifest(ARM64_MANIFEST);
    const serialized = serializeManifest(original);
    const reparsed = parseManifest(serialized);

    expect(reparsed.version).toBe(original.version);
    expect(reparsed.files).toHaveLength(original.files.length);
    expect(reparsed.path).toBe(original.path);
    expect(reparsed.sha512).toBe(original.sha512);
    expect(reparsed.releaseDate).toBe(original.releaseDate);

    for (let i = 0; i < original.files.length; i++) {
      expect(reparsed.files[i].url).toBe(original.files[i].url);
      expect(reparsed.files[i].sha512).toBe(original.files[i].sha512);
      expect(reparsed.files[i].size).toBe(original.files[i].size);
    }
  });
});

describe('consolidateManifests', () => {
  it('deve consolidar manifestos arm64 e x64 em um único manifesto', () => {
    const result = consolidateManifests(ARM64_MANIFEST, X64_MANIFEST);

    // Deve conter arquivos de ambas as arquiteturas
    expect(result.files).toHaveLength(4);

    // Deve conter arquivos arm64
    const arm64Files = result.files.filter((f) => f.url.includes('arm64'));
    expect(arm64Files.length).toBeGreaterThanOrEqual(1);

    // Deve conter arquivos x64 (sem sufixo arm64)
    const x64Files = result.files.filter((f) => !f.url.includes('arm64'));
    expect(x64Files.length).toBeGreaterThanOrEqual(1);
  });

  it('deve usar metadados do x64 como base', () => {
    const result = consolidateManifests(ARM64_MANIFEST, X64_MANIFEST);

    // Metadados devem vir do x64 (último build)
    expect(result.path).toBe('Lexato Desktop-1.0.19.dmg');
    expect(result.sha512).toBe('ghi789x64dmgsha512hash');
    expect(result.releaseDate).toBe('2025-01-15T10:35:00.000Z');
  });

  it('deve manter a versão consistente', () => {
    const result = consolidateManifests(ARM64_MANIFEST, X64_MANIFEST);

    expect(result.version).toBe('1.0.19');
  });

  it('deve remover duplicatas por URL', () => {
    // Simular cenário onde ambos os manifestos têm o mesmo arquivo
    const duplicateManifest = `version: 1.0.19
files:
  - url: Lexato Desktop-1.0.19-arm64.dmg
    sha512: abc123arm64dmgsha512hash
    size: 95000000
path: Lexato Desktop-1.0.19-arm64.dmg
sha512: abc123arm64dmgsha512hash
releaseDate: 2025-01-15T10:30:00.000Z
`;

    const result = consolidateManifests(duplicateManifest, duplicateManifest);

    // Deve ter apenas 1 arquivo (duplicata removida)
    expect(result.files).toHaveLength(1);
  });

  it('deve preservar todos os campos de cada arquivo', () => {
    const result = consolidateManifests(ARM64_MANIFEST, X64_MANIFEST);

    for (const file of result.files) {
      expect(file.url).toBeTruthy();
      expect(file.sha512).toBeTruthy();
      expect(file.size).toBeGreaterThan(0);
    }
  });
});

describe('validateConsolidatedManifest', () => {
  it('deve validar manifesto consolidado com ambas as arquiteturas', () => {
    const manifest = consolidateManifests(ARM64_MANIFEST, X64_MANIFEST);
    const validation = validateConsolidatedManifest(manifest);

    expect(validation.valid).toBe(true);
    expect(validation.hasArm64).toBe(true);
    expect(validation.hasX64).toBe(true);
    expect(validation.totalFiles).toBe(4);
    expect(validation.errors).toHaveLength(0);
  });

  it('deve rejeitar manifesto sem referências arm64', () => {
    const manifest = parseManifest(X64_MANIFEST);
    const validation = validateConsolidatedManifest(manifest);

    expect(validation.valid).toBe(false);
    expect(validation.hasArm64).toBe(false);
    expect(validation.errors).toContain('Manifesto não contém referências para arm64');
  });

  it('deve rejeitar manifesto com menos de 2 arquivos', () => {
    const manifest = parseManifest(SINGLE_FILE_MANIFEST);
    const validation = validateConsolidatedManifest(manifest);

    // Tem arm64 mas apenas 1 arquivo
    expect(validation.totalFiles).toBe(1);
    expect(validation.errors).toContain(
      'Manifesto contém apenas 1 arquivo(s) — esperado pelo menos 2',
    );
  });

  it('deve rejeitar manifesto sem versão', () => {
    const manifest = consolidateManifests(ARM64_MANIFEST, X64_MANIFEST);
    manifest.version = '';
    const validation = validateConsolidatedManifest(manifest);

    expect(validation.valid).toBe(false);
    expect(validation.errors).toContain('Manifesto não contém versão');
  });

  it('deve rejeitar manifesto sem data de release', () => {
    const manifest = consolidateManifests(ARM64_MANIFEST, X64_MANIFEST);
    manifest.releaseDate = '';
    const validation = validateConsolidatedManifest(manifest);

    expect(validation.valid).toBe(false);
    expect(validation.errors).toContain('Manifesto não contém data de release');
  });
});

describe('fluxo completo: serialização -> parse -> consolidação -> validação', () => {
  it('deve produzir manifesto válido após ciclo completo', () => {
    // 1. Parse dos manifestos originais
    const arm64 = parseManifest(ARM64_MANIFEST);
    const x64 = parseManifest(X64_MANIFEST);

    // 2. Serializar (simula escrita em disco)
    const arm64Yaml = serializeManifest(arm64);
    const x64Yaml = serializeManifest(x64);

    // 3. Consolidar a partir dos YAMLs serializados
    const consolidated = consolidateManifests(arm64Yaml, x64Yaml);

    // 4. Validar
    const validation = validateConsolidatedManifest(consolidated);
    expect(validation.valid).toBe(true);
    expect(validation.totalFiles).toBe(4);

    // 5. Serializar o consolidado (simula escrita do latest-mac.yml final)
    const finalYaml = serializeManifest(consolidated);

    // 6. Re-parsear e validar novamente
    const reparsed = parseManifest(finalYaml);
    const revalidation = validateConsolidatedManifest(reparsed);
    expect(revalidation.valid).toBe(true);
    expect(revalidation.totalFiles).toBe(4);
  });
});
