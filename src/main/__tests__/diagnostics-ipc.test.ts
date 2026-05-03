/**
 * Testes de propriedade e unitários para validação de origem IPC.
 *
 * Propriedade 2: Validação de origem aceita apenas domínio permitido
 * Testes unitários: handler IPC de diagnóstico (isAllowedWebOrigin)
 *
 * @see design.md — Propriedade 2, Seção "IPC Handler"
 * @see Requisitos 2.3, 2.4
 */
import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';

// ─── Mocks de módulos importados por main.ts ───────────────────
// main.ts executa side-effects no top-level (registra handlers IPC,
// configura protocolo, etc.). Precisamos mockar todas as dependências
// para isolar a função pura isAllowedWebOrigin.

vi.mock('electron', () => ({
  app: {
    commandLine: { appendSwitch: vi.fn() },
    on: vi.fn(),
    whenReady: vi.fn().mockResolvedValue(undefined),
    getVersion: vi.fn().mockReturnValue('1.0.0-test'),
    quit: vi.fn(),
  },
  BrowserWindow: { getAllWindows: vi.fn().mockReturnValue([]) },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn().mockReturnValue({}) },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  session: {
    defaultSession: {
      webRequest: { onHeadersReceived: vi.fn() },
      setPermissionRequestHandler: vi.fn(),
      setDisplayMediaRequestHandler: vi.fn(),
    },
  },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  net: { fetch: vi.fn() },
  desktopCapturer: { getSources: vi.fn() },
}));

vi.mock('../ipc-handlers', () => ({
  registerIpcHandlers: vi.fn(),
  getActiveCaptureView: vi.fn(),
}));

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: vi.fn().mockReturnValue({
      registerProtocol: vi.fn(),
      restoreSession: vi.fn().mockResolvedValue(null),
      getToken: vi.fn(),
    }),
  },
}));

vi.mock('../certificate-pinning-manager', () => ({
  CertificatePinningManager: {
    getInstance: vi.fn().mockReturnValue({
      initialize: vi.fn(),
      getActivePinList: vi.fn(),
    }),
  },
}));

vi.mock('../window-mode-manager', () => ({
  WindowModeManager: {
    getInstance: vi.fn().mockReturnValue({
      onWindowCreated: vi.fn(),
      switchToWeb: vi.fn().mockResolvedValue(undefined),
      switchToNative: vi.fn(),
      validateOrigin: vi.fn(),
    }),
  },
}));

vi.mock('../session-sync-manager', () => ({
  SessionSyncManager: {
    getInstance: vi.fn().mockReturnValue({
      startMonitoring: vi.fn(),
      syncNow: vi.fn(),
    }),
  },
}));

vi.mock('../diagnostics-runner', () => ({
  DiagnosticsRunner: vi.fn(),
}));

vi.mock('../ntp-client', () => ({
  NTPClient: { getInstance: vi.fn() },
}));

vi.mock('../hash-worker', () => ({
  HashWorker: vi.fn(),
}));

vi.mock('../process-scanner', () => ({
  ProcessScanner: vi.fn(),
}));

vi.mock('../permissions-checker', () => ({
  PermissionsChecker: vi.fn(),
}));

vi.mock('../logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('fs/promises', () => ({
  statfs: vi.fn(),
}));

// Importa após os mocks para evitar side-effects
import { isAllowedWebOrigin } from '../main';

// ─── Constantes ─────────────────────────────────────────────────

const ALLOWED_HOSTNAME = 'your-app-domain.example.com';

// ─── Geradores reutilizáveis ────────────────────────────────────

/** Gerador de hostnames aleatórios que NÃO são o domínio permitido */
const arbRandomHostname = fc
  .stringMatching(/^[a-z][a-z0-9-]{0,19}\.(com|net|org|io|dev)$/)
  .filter((h) => h !== ALLOWED_HOSTNAME);

/** Gerador de protocolos HTTP válidos */
const arbProtocol = fc.constantFrom('http', 'https');

/** Gerador de paths aleatórios */
const arbPath = fc
  .array(fc.stringMatching(/^[a-z0-9-]{1,15}$/), { minLength: 0, maxLength: 3 })
  .map((segments) => (segments.length > 0 ? '/' + segments.join('/') : ''));

// ─── Testes de Propriedade ──────────────────────────────────────

describe('isAllowedWebOrigin — Testes de Propriedade', () => {
  /**
   * Propriedade 2: Validação de origem aceita apenas domínio permitido
   *
   * Para qualquer URL de origem, a validação deve aceitar apenas URLs
   * cujo hostname seja exatamente your-app-domain.example.com, rejeitando todas as demais.
   *
   * Feature: system-diagnostics, Property 2: Validação de origem aceita apenas domínio permitido
   * **Valida: Requisitos 2.3, 2.4**
   */
  it('Feature: system-diagnostics, Property 2: Validação de origem aceita apenas domínio permitido', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          // Caso 1: URLs com hostname aleatório (devem ser rejeitadas)
          fc.tuple(arbProtocol, arbRandomHostname, arbPath).map(
            ([proto, host, p]) => ({ url: `${proto}://${host}${p}`, expected: false }),
          ),
          // Caso 2: URLs com hostname permitido (devem ser aceitas)
          fc.tuple(arbProtocol, arbPath).map(
            ([proto, p]) => ({ url: `${proto}://${ALLOWED_HOSTNAME}${p}`, expected: true }),
          ),
          // Caso 3: Strings vazias (devem ser rejeitadas)
          fc.constant({ url: '', expected: false }),
          // Caso 4: Strings inválidas que não são URLs (devem ser rejeitadas)
          fc.string({ minLength: 1, maxLength: 30 })
            .filter((s) => !s.includes('://'))
            .map((s) => ({ url: s, expected: false })),
          // Caso 5: Hostnames similares mas diferentes (devem ser rejeitadas)
          fc.constantFrom(
            { url: 'https://evil-your-app-domain.example.com', expected: false },
            { url: 'https://your-app-domain.example.com.evil.com', expected: false },
            { url: 'https://xyour-app-domain.example.com', expected: false },
            { url: 'https://your-app-domain.example.com.evil.com/path', expected: false },
            { url: 'https://sub.your-app-domain.example.com', expected: false },
            { url: 'https://app-lexato.com.br', expected: false },
          ),
        ),
        ({ url, expected }) => {
          expect(isAllowedWebOrigin(url)).toBe(expected);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─── Testes Unitários ───────────────────────────────────────────

describe('isAllowedWebOrigin — Testes Unitários', () => {
  /**
   * Origem válida: domínio exato your-app-domain.example.com
   * Valida: Requisito 2.3
   */
  it('deve aceitar origem válida https://your-app-domain.example.com', () => {
    expect(isAllowedWebOrigin('https://your-app-domain.example.com')).toBe(true);
  });

  /**
   * Origem válida com path: domínio correto + path arbitrário
   * Valida: Requisito 2.3
   */
  it('deve aceitar origem válida com path https://your-app-domain.example.com/diagnostics', () => {
    expect(isAllowedWebOrigin('https://your-app-domain.example.com/diagnostics')).toBe(true);
  });

  /**
   * Origem inválida: domínio diferente
   * Valida: Requisito 2.4
   */
  it('deve rejeitar origem inválida https://evil.com', () => {
    expect(isAllowedWebOrigin('https://evil.com')).toBe(false);
  });

  /**
   * String vazia: não é URL válida
   * Valida: Requisito 2.4
   */
  it('deve rejeitar string vazia', () => {
    expect(isAllowedWebOrigin('')).toBe(false);
  });

  /**
   * URL malformada: não pode ser parseada
   * Valida: Requisito 2.4
   */
  it('deve rejeitar URL malformada', () => {
    expect(isAllowedWebOrigin('not-a-valid-url')).toBe(false);
  });
});
