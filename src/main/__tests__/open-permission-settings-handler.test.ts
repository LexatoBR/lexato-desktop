/**
 * Testes unitários para o handler IPC desktop:open-permission-settings.
 *
 * Valida: rejeição de origem inválida, rejeição de permissionId inválido,
 * chamada correta de PermissionsChecker.openSystemSettings com permissionId válido.
 *
 * Estratégia: mocka todas as dependências top-level de main.ts, importa o módulo
 * (que registra handlers como side-effect), e captura o callback passado ao
 * ipcMain.handle para testá-lo isoladamente.
 *
 * @see Requisitos 3.3, 3.4
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';

// ─── Mocks de módulos importados por main.ts ───────────────────

const mockIpcMainHandle = vi.fn();

vi.mock('electron', () => ({
  app: {
    commandLine: { appendSwitch: vi.fn() },
    on: vi.fn(),
    whenReady: vi.fn().mockResolvedValue(undefined),
    getVersion: vi.fn().mockReturnValue('1.0.0-test'),
    quit: vi.fn(),
    name: 'Lexato',
  },
  BrowserWindow: {
    getAllWindows: vi.fn().mockReturnValue([]),
    fromWebContents: vi.fn(),
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn().mockReturnValue({}) },
  ipcMain: { on: vi.fn(), handle: mockIpcMainHandle },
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
  getActiveForensicLogger: vi.fn(),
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
      getMainWindow: vi.fn(),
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

vi.mock('../desktop-notification-manager', () => ({
  DesktopNotificationManager: {
    getInstance: vi.fn().mockReturnValue({
      start: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

vi.mock('../diagnostics-runner', () => ({
  DiagnosticsRunner: vi.fn(),
}));

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: vi.fn().mockReturnValue({
      getAdjustedTimestamp: vi.fn().mockReturnValue('2026-01-01T00:00:00Z'),
    }),
  },
}));

vi.mock('../hash-worker', () => ({
  HashWorker: vi.fn(),
}));

vi.mock('../process-scanner', () => ({
  ProcessScanner: vi.fn(),
}));

const mockOpenSystemSettings = vi.fn().mockResolvedValue(undefined);

vi.mock('../permissions-checker', () => ({
  PermissionsChecker: class MockPermissionsChecker {
    openSystemSettings = mockOpenSystemSettings;
  },
}));

vi.mock('../logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('../env-validator', () => ({
  validateEnvironment: vi.fn().mockReturnValue({ valid: true, missing: [] }),
}));

vi.mock('fs/promises', () => ({
  statfs: vi.fn(),
}));

vi.mock('fs', () => ({
  existsSync: vi.fn().mockReturnValue(false),
}));

// ─── Importa main.ts para registrar os handlers como side-effect ──

// O import dispara os ipcMain.handle() registrados no top-level.
// Capturamos o handler de OPEN_PERMISSION_SETTINGS via mockIpcMainHandle.

let openPermissionSettingsHandler: (event: unknown, permissionId: string) => Promise<void>;

beforeAll(async () => {
  // Importa main.ts — side-effects registram os handlers
  await import('../main');

  // Encontra o handler registrado para 'desktop:open-permission-settings'
  const call = mockIpcMainHandle.mock.calls.find(
    ([channel]: [string]) => channel === 'desktop:open-permission-settings',
  );

  if (!call) {
    throw new Error(
      'Handler desktop:open-permission-settings não foi registrado. ' +
      `Canais registrados: ${mockIpcMainHandle.mock.calls.map(([c]: [string]) => c).join(', ')}`,
    );
  }

  openPermissionSettingsHandler = call[1];
});

// ─── Helpers ────────────────────────────────────────────────────

/** Cria evento IPC simulado com URL de origem válida (your-app-domain.example.com) */
function validEvent() {
  return {
    senderFrame: { url: 'https://your-app-domain.example.com/diagnostico' },
    sender: { send: vi.fn() },
  };
}

/** Cria evento IPC simulado com URL de origem inválida */
function invalidEvent(url = 'https://evil.com/attack') {
  return {
    senderFrame: { url },
    sender: { send: vi.fn() },
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('IPC Handler — desktop:open-permission-settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Validação de origem (Requisito 3.4)', () => {
    it('deve rejeitar requisição de origem inválida (domínio diferente)', async () => {
      await openPermissionSettingsHandler(invalidEvent('https://evil.com'), 'screen_recording');

      expect(mockOpenSystemSettings).not.toHaveBeenCalled();
    });

    it('deve rejeitar requisição de subdomínio não autorizado', async () => {
      await openPermissionSettingsHandler(
        invalidEvent('https://sub.your-app-domain.example.com'),
        'screen_recording',
      );

      expect(mockOpenSystemSettings).not.toHaveBeenCalled();
    });

    it('deve rejeitar requisição com senderFrame.url vazio', async () => {
      await openPermissionSettingsHandler(invalidEvent(''), 'screen_recording');

      expect(mockOpenSystemSettings).not.toHaveBeenCalled();
    });

    it('deve rejeitar requisição com URL malformada', async () => {
      await openPermissionSettingsHandler(invalidEvent('not-a-url'), 'screen_recording');

      expect(mockOpenSystemSettings).not.toHaveBeenCalled();
    });

    it('deve rejeitar requisição de domínio similar (typosquatting)', async () => {
      await openPermissionSettingsHandler(
        invalidEvent('https://your-app-domain.example.com.evil.com'),
        'screen_recording',
      );

      expect(mockOpenSystemSettings).not.toHaveBeenCalled();
    });
  });

  describe('Validação de permissionId (Requisito 3.3)', () => {
    it('deve rejeitar permissionId inválido (string arbitrária)', async () => {
      await openPermissionSettingsHandler(validEvent(), 'invalid_permission');

      expect(mockOpenSystemSettings).not.toHaveBeenCalled();
    });

    it('deve rejeitar permissionId vazio', async () => {
      await openPermissionSettingsHandler(validEvent(), '');

      expect(mockOpenSystemSettings).not.toHaveBeenCalled();
    });

    it('deve rejeitar permissionId com injeção de path', async () => {
      await openPermissionSettingsHandler(validEvent(), '../../../etc/passwd');

      expect(mockOpenSystemSettings).not.toHaveBeenCalled();
    });
  });

  describe('Chamada correta de openSystemSettings (Requisitos 3.3, 3.4)', () => {
    const validPermissionIds = [
      'screen_recording',
      'accessibility',
      'notifications',
      'screen_capture',
      'uac',
      'geolocation',
    ] as const;

    for (const permissionId of validPermissionIds) {
      it(`deve chamar openSystemSettings com permissionId válido: ${permissionId}`, async () => {
        await openPermissionSettingsHandler(validEvent(), permissionId);

        expect(mockOpenSystemSettings).toHaveBeenCalledOnce();
        expect(mockOpenSystemSettings).toHaveBeenCalledWith(permissionId);
      });
    }

    it('deve aceitar origem com path diferente no domínio permitido', async () => {
      const event = {
        senderFrame: { url: 'https://your-app-domain.example.com/settings/permissions' },
        sender: { send: vi.fn() },
      };

      await openPermissionSettingsHandler(event, 'screen_recording');

      expect(mockOpenSystemSettings).toHaveBeenCalledOnce();
      expect(mockOpenSystemSettings).toHaveBeenCalledWith('screen_recording');
    });

    it('deve tratar erro do openSystemSettings sem propagar exceção', async () => {
      mockOpenSystemSettings.mockRejectedValueOnce(new Error('Falha ao abrir configurações'));

      // Não deve lançar exceção — o handler captura o erro internamente
      await expect(
        openPermissionSettingsHandler(validEvent(), 'screen_recording'),
      ).resolves.not.toThrow();
    });
  });
});
