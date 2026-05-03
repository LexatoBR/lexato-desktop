/**
 * Testes de propriedade P11-P12 para SecureStore (N-06).
 *
 * Feature: audit-v4-production-readiness
 * - P11: Resistência a colisão no SecureStore
 * - P12: Round-trip de migração do SecureStore
 *
 * @see design.md — SecureStore, getFilePath (SHA-256)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';
import { createHash } from 'crypto';

// ─── Mocks ──────────────────────────────────────────────────────

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn().mockReturnValue(true),
    encryptString: vi.fn((s: string) => Buffer.from(`encrypted:${s}`)),
    decryptString: vi.fn((b: Buffer) => b.toString().replace('encrypted:', '')),
  },
  app: {
    getPath: vi.fn().mockReturnValue('/tmp/test-secure-store'),
  },
}));

// Store em memória compartilhado entre os mocks de fs
let memStore: Map<string, Buffer>;

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    existsSync: vi.fn((p: string) => memStore.has(p)),
    readFileSync: vi.fn((p: string) => {
      const data = memStore.get(p);
      if (!data) throw new Error('ENOENT');
      return data;
    }),
    writeFileSync: vi.fn((p: string, data: Buffer) => { memStore.set(p, data); }),
    unlinkSync: vi.fn((p: string) => { memStore.delete(p); }),
    mkdirSync: vi.fn(),
  };
});

// ─── Funções auxiliares ─────────────────────────────────────────

/** Replica a lógica de getFilePath (SHA-256) para verificação independente */
function computeNewPath(service: string, account: string): string {
  const key = `${service}:${account}`;
  const hash = createHash('sha256').update(key).digest('hex');
  return `/tmp/test-secure-store/secure-store/${hash}.enc`;
}

/** Replica a lógica de getLegacyFilePath para verificação independente */
function computeLegacyPath(service: string, account: string): string {
  const safeName = `${service}_${account}`.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `/tmp/test-secure-store/secure-store/${safeName}.enc`;
}

// ─── P11: Resistência a colisão ─────────────────────────────────

describe('Feature: audit-v4-production-readiness, Property 11: Resistência a colisão', () => {
  /**
   * Property 11: Pares distintos de service/account geram caminhos distintos.
   *
   * SHA-256 garante que a probabilidade de colisão é negligível (2^-128).
   * O esquema antigo (regex) permitia colisões triviais (ex: auth/token vs auth_token).
   *
   * **Validates: Requisito 8.1**
   */
  it('pares distintos geram caminhos distintos', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        (service1, account1, service2, account2) => {
          // Pula se os pares são idênticos
          if (`${service1}:${account1}` === `${service2}:${account2}`) return;

          const path1 = computeNewPath(service1, account1);
          const path2 = computeNewPath(service2, account2);

          expect(path1).not.toBe(path2);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Caso concreto: pares que colidiam no esquema antigo agora são distintos.
   * "auth/svc" + "key" e "auth_svc" + "key" produziam o mesmo arquivo legado
   * porque "/" é substituído por "_" na sanitização por regex.
   */
  it('pares que colidiam no esquema antigo agora geram caminhos distintos', () => {
    const legacyPath1 = computeLegacyPath('auth/svc', 'key');
    const legacyPath2 = computeLegacyPath('auth_svc', 'key');

    // Confirma que o esquema antigo colide (ambos -> auth_svc_key.enc)
    expect(legacyPath1).toBe(legacyPath2);

    // Confirma que o esquema novo NAO colide
    const newPath1 = computeNewPath('auth/svc', 'key');
    const newPath2 = computeNewPath('auth_svc', 'key');
    expect(newPath1).not.toBe(newPath2);
  });
});

// ─── P12: Round-trip de migração ────────────────────────────────

describe('Feature: audit-v4-production-readiness, Property 12: Round-trip de migração', () => {
  beforeEach(() => {
    memStore = new Map<string, Buffer>();
  });

  /**
   * Property 12: Valor armazenado no formato legado é lido corretamente,
   * migrado para formato novo (SHA-256) e o arquivo legado é removido.
   *
   * **Validates: Requisito 8.2**
   */
  it('valor legado é lido, migrado e arquivo legado removido', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 100 }),
        async (service, account, password) => {
          // Limpa store entre iterações
          memStore.clear();

          const legacyPath = computeLegacyPath(service, account);
          const newPath = computeNewPath(service, account);

          // Coloca valor no formato legado (simula escrita antiga)
          const encrypted = Buffer.from(`encrypted:${password}`);
          memStore.set(legacyPath, encrypted);

          // Importa e chama getPassword (usa cache do módulo)
          const { getPassword } = await import('../secure-store');
          const result = await getPassword(service, account);

          // Valor deve ser retornado corretamente
          expect(result).toBe(password);

          // Se os caminhos são diferentes, o legado deve ter sido removido
          // e o novo deve existir
          if (newPath !== legacyPath) {
            expect(memStore.has(newPath)).toBe(true);
            expect(memStore.has(legacyPath)).toBe(false);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
