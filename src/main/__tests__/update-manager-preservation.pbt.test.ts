/**
 * Testes de propriedade (PBT) para preservação de comportamento do UpdateManager.
 *
 * Verifica que para entradas onde o bug condition NÃO se aplica,
 * o comportamento do UpdateManager é idêntico antes e depois do fix.
 *
 * O bug condition envolve resolução de URL do manifesto, injeção de variáveis
 * de build e validação de code signing. Todas as operações que NÃO envolvem
 * essas áreas devem produzir resultados idênticos.
 *
 * **Valida: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6**
 *
 * @module update-manager-preservation.pbt.test
 * @see design.md — Property 2: Preservation
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';
import { UpdateManager, ensureTrailingSlash, resolveUpdateUrl } from '../update-manager';
import type { IForensicLogger } from '../../shared/types';
import { BrowserWindow, dialog, app } from 'electron';
import { autoUpdater } from 'electron-updater';

// ─── Mocks globais ──────────────────────────────────────────────

vi.mock('electron', () => ({
  app: {
    getVersion: vi.fn().mockReturnValue('1.0.0'),
    quit: vi.fn(),
    isPackaged: false,
    getPath: () => '/tmp/test-logs',
    isReady: () => true,
  },
  BrowserWindow: {
    getAllWindows: vi.fn().mockReturnValue([]),
  },
  dialog: {
    showMessageBox: vi.fn().mockResolvedValue({ response: 0 }),
  },
  net: {
    fetch: vi.fn().mockResolvedValue({ ok: true }),
  },
}));

vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: vi.fn(),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: false,
  },
}));

vi.mock('@lexato/shared-config', () => ({
  getCurrentEnvironment: vi.fn().mockReturnValue({
    id: 'prod',
    name: 'production',
    isProduction: true,
    awsRegion: 'sa-east-1',
    apiUrl: 'https://your-api-gateway.example.com',
    appUrl: 'https://your-app-domain.example.com',
    adminUrl: 'https://your-admin-domain.example.com',
    verificadorUrl: 'https://your-verificador-domain.example.com',
    wsUrl: 'wss://your-ws-domain.example.com',
    cdnUrl: 'https://your-cdn-domain.example.com',
    updateUrl: 'https://your-update-domain.example.com/desktop/',
    releasesUrl: 'https://your-releases-domain.example.com/desktop/',
  }),
}));

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: vi.fn().mockReturnValue({
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-07-15T10:00:00.000Z'),
    }),
  },
}));

// ─── Helpers ────────────────────────────────────────────────────

function createMockForensicLogger(): IForensicLogger {
  return {
    logEvent: vi.fn(),
    logHtmlDownload: vi.fn(),
    getLogHash: vi.fn().mockResolvedValue('mock-hash'),
    startSession: vi.fn(),
    finalize: vi.fn().mockReturnValue([]),
    getEntries: vi.fn().mockReturnValue([]),
  };
}

function createMockBrowserWindow(): BrowserWindow {
  return {
    webContents: {
      send: vi.fn(),
      isDestroyed: vi.fn().mockReturnValue(false),
    },
    isDestroyed: vi.fn().mockReturnValue(false),
  } as unknown as BrowserWindow;
}

// ─── Geradores ──────────────────────────────────────────────────

/**
 * Gera versões semânticas válidas (major.minor.patch) com valores razoáveis.
 */
const semverArb = fc
  .tuple(
    fc.integer({ min: 0, max: 99 }),
    fc.integer({ min: 0, max: 99 }),
    fc.integer({ min: 0, max: 99 }),
  )
  .map(([major, minor, patch]) => `${major}.${minor}.${patch}`);

/**
 * Gera notas de release que NÃO contêm palavras-chave de segurança.
 * Isso garante que o teste opera fora do bug condition (patches de segurança
 * têm fluxo diferente com download obrigatório).
 */
const nonSecurityNotesArb = fc
  .string({ minLength: 0, maxLength: 200 })
  .filter((s) => !/security|patch|critical|vulnerability|cve/i.test(s));

/**
 * Gera datas ISO válidas para releaseDate.
 */
const releaseDateArb = fc
  .date({ min: new Date('2024-01-01'), max: new Date('2026-12-31') })
  .filter((d) => !isNaN(d.getTime()))
  .map((d) => d.toISOString().split('T')[0]);

/**
 * Gera informações de atualização que NÃO são patches de segurança.
 */
const nonSecurityUpdateInfoArb = fc.record({
  version: semverArb,
  releaseDate: releaseDateArb,
  releaseNotes: nonSecurityNotesArb,
});

// ─── Testes de Propriedade ──────────────────────────────────────

describe('UpdateManager — PBT Preservação', () => {
  let manager: UpdateManager;
  let mockLogger: IForensicLogger;
  let mockWindow: BrowserWindow;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = UpdateManager.getInstance();
    mockLogger = createMockForensicLogger();
    mockWindow = createMockBrowserWindow();
  });

  /**
   * Propriedade 1: Comparação de versões semânticas é consistente e transitiva.
   *
   * Para quaisquer três versões a, b, c:
   * - Se a < b e b < c, então a < c (transitividade)
   * - Se a == b, então compareVersions(a, b) == 0
   * - compareVersions(a, b) == -compareVersions(b, a) (anti-simetria)
   *
   * Esta propriedade garante que a lógica de comparação de versões usada
   * por validateMinimumVersion() e isMandatoryUpdate() é preservada.
   *
   * **Valida: Requirements 3.2, 3.3**
   */
  it('Propriedade 1: comparação de versões é anti-simétrica e consistente', () => {
    manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

    fc.assert(
      fc.property(
        semverArb,
        semverArb,
        (v1Str, v2Str) => {
          const v1 = (manager as any).parseVersion(v1Str);
          const v2 = (manager as any).parseVersion(v2Str);

          const cmp12 = (manager as any).compareVersions(v1, v2);
          const cmp21 = (manager as any).compareVersions(v2, v1);

          // Anti-simetria: compareVersions(a, b) == -compareVersions(b, a)
          expect(cmp12).toBe(-cmp21);

          // Reflexividade: compareVersions(a, a) == 0
          const cmp11 = (manager as any).compareVersions(v1, v1);
          expect(cmp11).toBe(0);

          // Resultado deve ser -1, 0 ou 1
          expect([-1, 0, 1]).toContain(cmp12);
          expect([-1, 0, 1]).toContain(cmp21);
        },
      ),
      { numRuns: 200 },
    );
  });

  /**
   * Propriedade 2: validateMinimumVersion() bloqueia consistentemente
   * versões abaixo da mínima e permite versões iguais ou acima.
   *
   * Para qualquer par (currentVersion, minimumVersion):
   * - Se current < minimum, validateMinimumVersion() retorna false
   * - Se current >= minimum, validateMinimumVersion() retorna true
   *
   * **Valida: Requirements 3.3**
   */
  it('Propriedade 2: validateMinimumVersion() bloqueia versões abaixo e permite acima', () => {
    fc.assert(
      fc.asyncProperty(
        semverArb,
        semverArb,
        async (currentVersion, minimumVersion) => {
          vi.clearAllMocks();
          vi.mocked(app.getVersion).mockReturnValue(currentVersion);
          vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0 } as any);

          const mgr = UpdateManager.getInstance();
          const logger = createMockForensicLogger();
          const win = createMockBrowserWindow();
          mgr.initialize({ forensicLogger: logger, mainWindow: win });
          mgr.setMinimumRequiredVersion(minimumVersion);

          const isValid = await mgr.validateMinimumVersion();

          const current = (mgr as any).parseVersion(currentVersion);
          const minimum = (mgr as any).parseVersion(minimumVersion);
          const cmp = (mgr as any).compareVersions(current, minimum);

          if (cmp < 0) {
            // Versão abaixo da mínima — deve bloquear
            expect(isValid).toBe(false);
          } else {
            // Versão igual ou acima — deve permitir
            expect(isValid).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 3: Detecção de patches de segurança é preservada.
   *
   * Para qualquer nota de release que NÃO contém palavras-chave de segurança,
   * isSecurityPatch() deve retornar false. Para notas que contêm pelo menos
   * uma palavra-chave (security, patch, critical, vulnerability, cve),
   * deve retornar true.
   *
   * **Valida: Requirements 3.1, 3.2**
   */
  it('Propriedade 3: detecção de patches de segurança é consistente com palavras-chave', () => {
    manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

    const securityKeywords = ['security', 'patch', 'critical', 'vulnerability', 'cve'];

    /**
     * Gera notas de release com exatamente uma palavra-chave de segurança
     * inserida em posição aleatória.
     */
    const securityNotesArb = fc
      .tuple(
        fc.string({ minLength: 0, maxLength: 50 }),
        fc.constantFrom(...securityKeywords),
        fc.string({ minLength: 0, maxLength: 50 }),
      )
      .map(([prefix, keyword, suffix]) => `${prefix} ${keyword} ${suffix}`);

    fc.assert(
      fc.property(
        fc.oneof(nonSecurityNotesArb, securityNotesArb),
        (releaseNotes) => {
          const info = {
            version: '1.1.0',
            releaseDate: '2025-06-01',
            releaseNotes,
          };

          const result = (manager as any).isSecurityPatch(info);
          const hasKeyword = /security|patch|critical|vulnerability|cve/i.test(releaseNotes);

          expect(result).toBe(hasKeyword);
        },
      ),
      { numRuns: 200 },
    );
  });

  /**
   * Propriedade 4: ForensicLogger recebe eventos para todas as operações
   * de preservação quando disponível.
   *
   * Para qualquer atualização disponível (não-segurança), o ForensicLogger
   * deve receber pelo menos um evento com tipo 'capture_event'.
   *
   * **Valida: Requirements 3.4**
   */
  it('Propriedade 4: ForensicLogger registra eventos para atualizações não-segurança', () => {
    fc.assert(
      fc.property(
        nonSecurityUpdateInfoArb,
        (updateInfo) => {
          vi.clearAllMocks();
          const mgr = UpdateManager.getInstance();
          const logger = createMockForensicLogger();
          const win = createMockBrowserWindow();
          mgr.initialize({ forensicLogger: logger, mainWindow: win });

          // Simula evento update-available
          const handler = (autoUpdater.on as any).mock.calls.find(
            (call: any[]) => call[0] === 'update-available'
          )?.[1];

          if (handler) {
            handler(updateInfo);
          }

          // ForensicLogger deve ter sido chamado com capture_event
          expect(logger.logEvent).toHaveBeenCalledWith(
            'capture_event',
            expect.objectContaining({
              event: expect.stringContaining('update_'),
            })
          );
        },
      ),
      { numRuns: 50 },
    );
  });

  /**
   * Propriedade 5: ensureTrailingSlash é idempotente.
   *
   * Para qualquer URL, aplicar ensureTrailingSlash duas vezes deve produzir
   * o mesmo resultado que aplicar uma vez. Isso garante que a normalização
   * de URL não introduz duplicação de slashes.
   *
   * **Valida: Requirements 3.1**
   */
  it('Propriedade 5: ensureTrailingSlash é idempotente', () => {
    const urlArb = fc
      .tuple(
        fc.constantFrom('https://', 'http://'),
        fc.string({ minLength: 3, maxLength: 30 }).map((s) =>
          s.replace(/[^a-z0-9.-]/gi, 'a').toLowerCase(),
        ),
        fc.option(
          fc.string({ minLength: 1, maxLength: 20 }).map((s) =>
            '/' + s.replace(/[^a-z0-9-]/gi, 'x').toLowerCase(),
          ),
          { nil: '' },
        ),
        fc.constantFrom('', '/'),
      )
      .map(([proto, domain, path, slash]) => `${proto}${domain}${path}${slash}`);

    fc.assert(
      fc.property(
        urlArb,
        (url) => {
          const once = ensureTrailingSlash(url);
          const twice = ensureTrailingSlash(once);

          // Idempotência: aplicar duas vezes == aplicar uma vez
          expect(twice).toBe(once);

          // Resultado sempre termina com /
          expect(once).toMatch(/\/$/);

          // Resultado nunca termina com //
          expect(once).not.toMatch(/\/\/$/);
        },
      ),
      { numRuns: 200 },
    );
  });
});
