/**
 * Property-based test de exploração para resolução de URL de manifesto.
 *
 * Verifica que a resolução do manifesto sempre produz URL válida
 * com trailing slash antes do nome do arquivo, independente da URL de entrada.
 *
 * **Validates: Requirements 2.1, 2.2**
 *
 * @module update-url-resolution.pbt
 */
import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import { ensureTrailingSlash } from '../update-manager';

// ─── Mocks globais (necessários para importar update-manager) ──

vi.mock('electron', () => ({
  app: {
    getVersion: vi.fn().mockReturnValue('1.0.0'),
    quit: vi.fn(),
    isPackaged: false,
  },
  BrowserWindow: vi.fn().mockImplementation(() => ({
    getAllWindows: vi.fn().mockReturnValue([]),
  })),
  dialog: {
    showMessageBox: vi.fn().mockResolvedValue({ response: 0 }),
  },
}));

vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: vi.fn(),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
  },
}));

vi.mock('@lexato/shared-config', () => ({
  getCurrentEnvironment: vi.fn().mockReturnValue({
    id: 'prod',
    name: 'production',
    isProduction: true,
    updateUrl: 'https://your-update-domain.example.com/desktop/',
  }),
}));

// ─── Geradores ──────────────────────────────────────────────────

/**
 * Gera URLs HTTP/HTTPS aleatórias com paths variados.
 * Restringe ao espaço de entrada relevante: URLs com protocolo válido e domínio.
 */
const urlArbitrary = fc.record({
  protocol: fc.constantFrom('https://', 'http://'),
  domain: fc.constantFrom(
    'your-update-domain.example.com',
    'your-releases-domain.example.com',
    'your-cdn-domain.example.com',
    'example.com',
    'localhost:3001',
  ),
  path: fc.array(
    fc.constantFrom('desktop', 'updates', 'releases', 'v1', 'v2', 'app'),
    { minLength: 0, maxLength: 3 },
  ),
  trailingSlash: fc.boolean(),
}).map(({ protocol, domain, path, trailingSlash }) => {
  const pathStr = path.length > 0 ? `/${path.join('/')}` : '';
  return `${protocol}${domain}${pathStr}${trailingSlash ? '/' : ''}`;
});

/**
 * Nomes de manifesto que o electron-updater pode concatenar à URL base.
 */
const manifestNames = fc.constantFrom(
  'latest-mac.yml',
  'latest.yml',
  'latest-linux.yml',
  'latest-mac-arm64.yml',
  'latest-mac-x64.yml',
);

// ─── Testes PBT ─────────────────────────────────────────────────

describe('[PBT-exploration] Resolução de URL de manifesto', () => {
  it('deve sempre produzir URL com trailing slash após ensureTrailingSlash', () => {
    fc.assert(
      fc.property(urlArbitrary, (url) => {
        const result = ensureTrailingSlash(url);
        expect(result).toMatch(/\/$/);
      }),
      { numRuns: 200 },
    );
  });

  it('deve nunca duplicar trailing slash', () => {
    fc.assert(
      fc.property(urlArbitrary, (url) => {
        const result = ensureTrailingSlash(url);
        expect(result).not.toMatch(/\/\/$/);
      }),
      { numRuns: 200 },
    );
  });

  it('deve sempre produzir URL válida com trailing slash antes do nome do manifesto', () => {
    fc.assert(
      fc.property(urlArbitrary, manifestNames, (baseUrl, manifest) => {
        const normalizedUrl = ensureTrailingSlash(baseUrl);
        const manifestUrl = `${normalizedUrl}${manifest}`;

        // A URL do manifesto deve conter '/' imediatamente antes do nome do arquivo
        const lastSlashIndex = manifestUrl.lastIndexOf('/');
        const afterSlash = manifestUrl.substring(lastSlashIndex + 1);

        expect(afterSlash).toBe(manifest);
        expect(manifestUrl[lastSlashIndex]).toBe('/');

        // Não deve haver concatenação sem separador (ex: "desktoplatest-mac.yml")
        expect(manifestUrl).not.toMatch(/[a-z0-9]latest/i);
      }),
      { numRuns: 200 },
    );
  });

  it('deve preservar o protocolo original da URL', () => {
    fc.assert(
      fc.property(urlArbitrary, (url) => {
        const result = ensureTrailingSlash(url);

        if (url.startsWith('https://')) {
          expect(result).toMatch(/^https:\/\//);
        } else if (url.startsWith('http://')) {
          expect(result).toMatch(/^http:\/\//);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('deve ser idempotente — aplicar ensureTrailingSlash duas vezes produz o mesmo resultado', () => {
    fc.assert(
      fc.property(urlArbitrary, (url) => {
        const once = ensureTrailingSlash(url);
        const twice = ensureTrailingSlash(once);

        expect(twice).toBe(once);
      }),
      { numRuns: 200 },
    );
  });
});
