/**
 * Testes unitários para o PermissionsChecker.
 *
 * Testa verificação de permissões por plataforma (macOS, Linux, Windows),
 * abertura de configurações do SO, tratamento de erros, filtragem por
 * captureType, onboarding e verificações de geolocation.
 *
 * @see Requisitos 1, 2, 8, 11
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  PermissionsChecker,
  type ShellExecutor,
  type ShellOpener,
} from '../permissions-checker';
import type { ElectronStoreAdapter } from '../../shared/types';

// ─── Helpers ────────────────────────────────────────────────────

/** Cria um ShellExecutor mock com respostas configuráveis */
function createMockShell() {
  return {
    exec: vi.fn<ShellExecutor['exec']>(),
  };
}

/** Cria um ShellOpener mock */
function createMockOpener() {
  return {
    open: vi.fn<ShellOpener['open']>().mockResolvedValue(undefined),
  };
}

/** Cria um ElectronStoreAdapter mock */
function createMockStore(data: Record<string, unknown> = {}): ElectronStoreAdapter & {
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
} {
  const store: Record<string, unknown> = { ...data };
  const mockGet = vi.fn((key: string, defaultValue?: unknown): unknown => {
    return key in store ? store[key] : defaultValue;
  });
  const mockSet = vi.fn((key: string, value: unknown): void => {
    store[key] = value;
  });
  return { get: mockGet, set: mockSet } as unknown as ElectronStoreAdapter & {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
  };
}

/**
 * Configura mocks macOS para checkPermissions() sem captureType (superset).
 * Ordem: screenRecording, accessibility, notifications, geolocation
 */
function mockMacAllPermissions(
  shell: ReturnType<typeof createMockShell>,
  opts: {
    screenRecording?: string;
    accessibility?: string;
    notifications?: string;
    geolocation?: string;
  } = {},
) {
  // Screen Recording
  if (opts.screenRecording === 'error') {
    shell.exec.mockRejectedValueOnce(new Error('osascript falhou'));
  } else {
    shell.exec.mockResolvedValueOnce({ stdout: opts.screenRecording ?? 'true\n', stderr: '' });
  }
  // Accessibility
  if (opts.accessibility === 'error') {
    shell.exec.mockRejectedValueOnce(new Error('osascript falhou'));
  } else {
    shell.exec.mockResolvedValueOnce({ stdout: opts.accessibility ?? 'true\n', stderr: '' });
  }
  // Notifications
  if (opts.notifications === 'error') {
    shell.exec.mockRejectedValueOnce(new Error('defaults read falhou'));
  } else {
    shell.exec.mockResolvedValueOnce({ stdout: opts.notifications ?? '0\n', stderr: '' });
  }
  // Geolocation (osascript CoreLocation)
  if (opts.geolocation === 'error') {
    shell.exec.mockRejectedValueOnce(new Error('osascript falhou'));
  } else {
    shell.exec.mockResolvedValueOnce({ stdout: opts.geolocation ?? 'true\n', stderr: '' });
  }
}

/**
 * Configura mocks macOS para checkPermissions('screenshot').
 * Ordem: screenRecording, accessibility, notifications, geolocation (sem systemAudio)
 */
function mockMacScreenshot(
  shell: ReturnType<typeof createMockShell>,
  opts: {
    screenRecording?: string;
    accessibility?: string;
    notifications?: string;
    geolocation?: string;
  } = {},
) {
  shell.exec.mockResolvedValueOnce({ stdout: opts.screenRecording ?? 'true\n', stderr: '' });
  shell.exec.mockResolvedValueOnce({ stdout: opts.accessibility ?? 'true\n', stderr: '' });
  shell.exec.mockResolvedValueOnce({ stdout: opts.notifications ?? '0\n', stderr: '' });
  shell.exec.mockResolvedValueOnce({ stdout: opts.geolocation ?? 'LocationServicesEnabled = 1\n', stderr: '' });
}

describe('PermissionsChecker', () => {
  let shell: ReturnType<typeof createMockShell>;
  let opener: ReturnType<typeof createMockOpener>;
  let checker: PermissionsChecker;
  const originalPlatform = process.platform;

  beforeEach(() => {
    shell = createMockShell();
    opener = createMockOpener();
    checker = new PermissionsChecker(shell, opener);
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  // ─── getCurrentPlatform() ─────────────────────────────────────

  describe('getCurrentPlatform()', () => {
    it('deve retornar "windows" para win32', () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      expect(checker.getCurrentPlatform()).toBe('windows');
    });

    it('deve retornar "macos" para darwin', () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      expect(checker.getCurrentPlatform()).toBe('macos');
    });

    it('deve retornar "linux" para linux', () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(checker.getCurrentPlatform()).toBe('linux');
    });
  });

  // ─── macOS ────────────────────────────────────────────────────

  describe('checkPermissions() — macOS', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
    });

    it('deve retornar 4 permissões sem captureType (superset)', async () => {
      mockMacAllPermissions(shell);

      const result = await checker.checkPermissions();

      expect(result.permissions).toHaveLength(4);
      expect(result.permissions.map((p) => p.id)).toEqual([
        'screen_recording',
        'accessibility',
        'notifications',
        'geolocation',
      ]);
      expect(result.allRequiredGranted).toBe(true);
    });

    it('deve retornar 4 permissões para screenshot', async () => {
      mockMacScreenshot(shell);

      const result = await checker.checkPermissions('screenshot');

      expect(result.permissions).toHaveLength(4);
      expect(result.permissions.map((p) => p.id)).toEqual([
        'screen_recording',
        'accessibility',
        'notifications',
        'geolocation',
      ]);
    });

    it('deve retornar 4 permissões para video', async () => {
      mockMacAllPermissions(shell);

      const result = await checker.checkPermissions('video');

      expect(result.permissions).toHaveLength(4);
      expect(result.permissions.map((p) => p.id)).toEqual([
        'screen_recording',
        'accessibility',
        'notifications',
        'geolocation',
      ]);
    });

    it('deve marcar Screen Recording como obrigatória', async () => {
      mockMacAllPermissions(shell, { screenRecording: 'false\n' });

      const result = await checker.checkPermissions();

      const sr = result.permissions.find((p) => p.id === 'screen_recording');
      expect(sr?.granted).toBe(false);
      expect(sr?.level).toBe('required');
      expect(result.allRequiredGranted).toBe(false);
    });

    it('deve marcar Accessibility como obrigatória', async () => {
      mockMacAllPermissions(shell, { accessibility: 'false\n' });

      const result = await checker.checkPermissions();

      const acc = result.permissions.find((p) => p.id === 'accessibility');
      expect(acc?.granted).toBe(false);
      expect(acc?.level).toBe('required');
      expect(result.allRequiredGranted).toBe(false);
    });

    it('deve marcar Notifications como opcional', async () => {
      mockMacAllPermissions(shell, { notifications: 'error' });

      const result = await checker.checkPermissions();

      const notif = result.permissions.find((p) => p.id === 'notifications');
      expect(notif?.level).toBe('optional');
      // Notificações retornam true mesmo em caso de erro (habilitadas por padrão no macOS)
      expect(result.allRequiredGranted).toBe(true);
    });

    it('deve retornar granted=false para Screen Recording quando osascript falha', async () => {
      mockMacAllPermissions(shell, { screenRecording: 'error' });

      const result = await checker.checkPermissions();

      const sr = result.permissions.find((p) => p.id === 'screen_recording');
      expect(sr?.granted).toBe(false);
    });

    it('deve retornar granted=false para Accessibility quando osascript falha', async () => {
      mockMacAllPermissions(shell, { accessibility: 'error' });

      const result = await checker.checkPermissions();

      const acc = result.permissions.find((p) => p.id === 'accessibility');
      expect(acc?.granted).toBe(false);
    });

    it('deve marcar geolocation como optional independente do captureType', async () => {
      mockMacAllPermissions(shell);

      const result = await checker.checkPermissions('video');

      const geo = result.permissions.find((p) => p.id === 'geolocation');
      expect(geo?.level).toBe('optional');
    });

    it('deve marcar geolocation como optional para screenshot', async () => {
      mockMacScreenshot(shell);

      const result = await checker.checkPermissions('screenshot');

      const geo = result.permissions.find((p) => p.id === 'geolocation');
      expect(geo?.level).toBe('optional');
    });
  });

  // ─── Linux ────────────────────────────────────────────────────

  describe('checkPermissions() — Linux', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
    });

    it('deve retornar 3 permissões sem captureType (superset)', async () => {
      // screenCapture: getLinuxSessionType echo → x11
      shell.exec.mockResolvedValueOnce({ stdout: 'x11\n', stderr: '' });
      // notifications: which notify-send
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      // geolocation: systemctl is-active geoclue
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions();

      expect(result.permissions).toHaveLength(3);
      expect(result.permissions.map((p) => p.id)).toEqual([
        'screen_capture',
        'notifications',
        'geolocation',
      ]);
      expect(result.allRequiredGranted).toBe(true);
    });

    it('deve retornar 3 permissões para screenshot', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'x11\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      // geolocation
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions('screenshot');

      expect(result.permissions).toHaveLength(3);
    });

    it('deve retornar 3 permissões para video', async () => {
      // screenCapture: getLinuxSessionType echo → x11
      shell.exec.mockResolvedValueOnce({ stdout: 'x11\n', stderr: '' });
      // notifications: which notify-send
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      // geolocation: systemctl is-active geoclue
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions('video');

      expect(result.permissions).toHaveLength(3);
      expect(result.permissions.map((p) => p.id)).toEqual([
        'screen_capture',
        'notifications',
        'geolocation',
      ]);
    });

    it('deve marcar geolocation como optional para video', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'x11\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions('video');

      const geo = result.permissions.find((p) => p.id === 'geolocation');
      expect(geo?.level).toBe('optional');
    });

    it('deve marcar geolocation como optional para screenshot', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'x11\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions('screenshot');

      const geo = result.permissions.find((p) => p.id === 'geolocation');
      expect(geo?.level).toBe('optional');
    });

    it('deve retornar granted=true para X11 (captura geralmente permitida)', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'x11\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions();

      const sc = result.permissions.find((p) => p.id === 'screen_capture');
      expect(sc?.granted).toBe(true);
    });

    it('deve verificar portal ScreenCast no Wayland', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'wayland\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'variant uint32 4\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions();

      const sc = result.permissions.find((p) => p.id === 'screen_capture');
      expect(sc?.granted).toBe(true);
    });

    it('deve retornar granted=false no Wayland quando portal não está disponível', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'wayland\n', stderr: '' });
      shell.exec.mockRejectedValueOnce(new Error('dbus-send falhou'));
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions();

      const sc = result.permissions.find((p) => p.id === 'screen_capture');
      expect(sc?.granted).toBe(false);
      expect(result.allRequiredGranted).toBe(false);
    });

    it('deve retornar granted=false para notificações quando notify-send não existe', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'x11\n', stderr: '' });
      shell.exec.mockRejectedValueOnce(new Error('which: no notify-send'));
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions();

      const notif = result.permissions.find((p) => p.id === 'notifications');
      expect(notif?.granted).toBe(false);
      expect(notif?.level).toBe('optional');
      expect(result.allRequiredGranted).toBe(true);
    });

    it('deve usar fallback WAYLAND_DISPLAY quando echo falha', async () => {
      shell.exec.mockRejectedValueOnce(new Error('echo falhou'));
      shell.exec.mockResolvedValueOnce({ stdout: 'wayland-0\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'variant uint32 4\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions();

      const sc = result.permissions.find((p) => p.id === 'screen_capture');
      expect(sc?.granted).toBe(true);
    });

    it('deve assumir X11 quando detecção de sessão falha completamente', async () => {
      shell.exec.mockRejectedValueOnce(new Error('echo falhou'));
      shell.exec.mockRejectedValueOnce(new Error('printenv falhou'));
      shell.exec.mockResolvedValueOnce({ stdout: '/usr/bin/notify-send\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions();

      const sc = result.permissions.find((p) => p.id === 'screen_capture');
      expect(sc?.granted).toBe(true);
    });
  });

  // ─── Windows ──────────────────────────────────────────────────

  describe('checkPermissions() — Windows', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
    });

    it('deve retornar 3 permissões sem captureType (superset)', async () => {
      // UAC: whoami /priv
      shell.exec.mockResolvedValueOnce({ stdout: 'PRIVILEGES INFORMATION\nSeShutdownPrivilege\n', stderr: '' });
      // Notifications: reg query
      shell.exec.mockResolvedValueOnce({ stdout: 'NOC_GLOBAL_SETTING_TOASTS_ENABLED    REG_DWORD    0x1\n', stderr: '' });
      // Geolocation: reg query lfsvc
      shell.exec.mockResolvedValueOnce({ stdout: 'Start    REG_DWORD    0x2\n', stderr: '' });

      const result = await checker.checkPermissions();

      expect(result.permissions).toHaveLength(3);
      expect(result.permissions.map((p) => p.id)).toEqual([
        'uac',
        'notifications',
        'geolocation',
      ]);
      expect(result.allRequiredGranted).toBe(true);
    });

    it('deve retornar 3 permissões para screenshot', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'PRIVILEGES\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x1\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'Start    REG_DWORD    0x2\n', stderr: '' });

      const result = await checker.checkPermissions('screenshot');

      expect(result.permissions).toHaveLength(3);
    });

    it('deve retornar 3 permissões para video', async () => {
      // UAC: whoami /priv
      shell.exec.mockResolvedValueOnce({ stdout: 'PRIVILEGES INFORMATION\n', stderr: '' });
      // Notifications: reg query
      shell.exec.mockResolvedValueOnce({ stdout: 'NOC_GLOBAL_SETTING_TOASTS_ENABLED    REG_DWORD    0x1\n', stderr: '' });
      // Geolocation: reg query lfsvc
      shell.exec.mockResolvedValueOnce({ stdout: 'Start    REG_DWORD    0x2\n', stderr: '' });

      const result = await checker.checkPermissions('video');

      expect(result.permissions).toHaveLength(3);
      expect(result.permissions.map((p) => p.id)).toEqual([
        'uac',
        'notifications',
        'geolocation',
      ]);
    });

    it('deve marcar geolocation como optional para video', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'PRIVILEGES\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x1\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x2\n', stderr: '' });

      const result = await checker.checkPermissions('video');

      const geo = result.permissions.find((p) => p.id === 'geolocation');
      expect(geo?.level).toBe('optional');
    });

    it('deve marcar geolocation como optional para screenshot', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'PRIVILEGES\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x1\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x2\n', stderr: '' });

      const result = await checker.checkPermissions('screenshot');

      const geo = result.permissions.find((p) => p.id === 'geolocation');
      expect(geo?.level).toBe('optional');
    });

    it('deve retornar granted=false para UAC quando whoami falha', async () => {
      shell.exec.mockRejectedValueOnce(new Error('whoami falhou'));
      shell.exec.mockResolvedValueOnce({ stdout: '0x1\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x2\n', stderr: '' });

      const result = await checker.checkPermissions();

      const uac = result.permissions.find((p) => p.id === 'uac');
      expect(uac?.granted).toBe(false);
      expect(uac?.level).toBe('required');
      expect(result.allRequiredGranted).toBe(false);
    });

    it('deve retornar granted=true para notificações quando chave de registro não existe', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'PRIVILEGES INFORMATION\n', stderr: '' });
      shell.exec.mockRejectedValueOnce(new Error('reg query falhou'));
      shell.exec.mockResolvedValueOnce({ stdout: '0x2\n', stderr: '' });

      const result = await checker.checkPermissions();

      const notif = result.permissions.find((p) => p.id === 'notifications');
      expect(notif?.granted).toBe(true);
    });

    it('deve retornar granted=false para notificações quando desabilitadas no registro', async () => {
      shell.exec.mockResolvedValueOnce({ stdout: 'PRIVILEGES INFORMATION\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: 'NOC_GLOBAL_SETTING_TOASTS_ENABLED    REG_DWORD    0x0\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x2\n', stderr: '' });

      const result = await checker.checkPermissions();

      const notif = result.permissions.find((p) => p.id === 'notifications');
      expect(notif?.granted).toBe(false);
    });
  });

  // ─── openSystemSettings() ─────────────────────────────────────

  describe('openSystemSettings()', () => {
    it('deve abrir configurações de Screen Recording no macOS', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      await checker.openSystemSettings('screen_recording');
      expect(opener.open).toHaveBeenCalledWith(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
      );
    });

    it('deve abrir configurações de Accessibility no macOS', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      await checker.openSystemSettings('accessibility');
      expect(opener.open).toHaveBeenCalledWith(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      );
    });

    it('deve abrir configurações de Notificações no macOS', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      await checker.openSystemSettings('notifications');
      expect(opener.open).toHaveBeenCalledWith(
        'x-apple.systempreferences:com.apple.preference.notifications',
      );
    });

    it('deve abrir configurações de geolocation no macOS', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      await checker.openSystemSettings('geolocation');
      expect(opener.open).toHaveBeenCalledWith(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices',
      );
    });

    it('deve abrir configurações de UAC no Windows', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      await checker.openSystemSettings('uac');
      expect(opener.open).toHaveBeenCalledWith('ms-settings:privacy-general');
    });

    it('deve abrir configurações de Notificações no Windows', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      await checker.openSystemSettings('notifications');
      expect(opener.open).toHaveBeenCalledWith('ms-settings:notifications');
    });

    it('deve abrir configurações de geolocation no Windows', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      await checker.openSystemSettings('geolocation');
      expect(opener.open).toHaveBeenCalledWith('ms-settings:privacy-location');
    });

    it('deve abrir configurações de captura de tela no Linux', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      await checker.openSystemSettings('screen_capture');
      expect(opener.open).toHaveBeenCalledWith('gnome-control-center screen-display');
    });

    it('deve abrir configurações de geolocation no Linux', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      await checker.openSystemSettings('geolocation');
      expect(opener.open).toHaveBeenCalledWith('gnome-control-center privacy');
    });

    it('não deve chamar opener quando permissão não tem alvo mapeado', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      await checker.openSystemSettings('uac');
      expect(opener.open).not.toHaveBeenCalled();
    });
  });

  // ─── getSettingsTarget() ──────────────────────────────────────

  describe('getSettingsTarget()', () => {
    it('deve retornar null para permissão não mapeada', () => {
      expect(checker.getSettingsTarget('uac', 'linux')).toBeNull();
    });

    it('deve retornar alvo correto para cada combinação plataforma/permissão', () => {
      expect(checker.getSettingsTarget('screen_recording', 'macos')).toContain('ScreenCapture');
      expect(checker.getSettingsTarget('accessibility', 'macos')).toContain('Accessibility');
      expect(checker.getSettingsTarget('uac', 'windows')).toBe('ms-settings:privacy-general');
      expect(checker.getSettingsTarget('screen_capture', 'linux')).toContain('screen-display');
    });

    it('deve retornar deep links corretos para geolocation', () => {
      expect(checker.getSettingsTarget('geolocation', 'macos')).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices');
      expect(checker.getSettingsTarget('geolocation', 'windows')).toBe('ms-settings:privacy-location');
      expect(checker.getSettingsTarget('geolocation', 'linux')).toBe('gnome-control-center privacy');
    });
  });

  // ─── Resultado agregado ───────────────────────────────────────

  describe('Resultado agregado', () => {
    it('deve separar permissões obrigatórias e opcionais pendentes', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      mockMacAllPermissions(shell, { screenRecording: 'false\n' });

      const result = await checker.checkPermissions();

      expect(result.requiredPending).toHaveLength(1);
      expect(result.requiredPending[0].id).toBe('screen_recording');
      expect(result.allRequiredGranted).toBe(false);
    });

    it('deve retornar allRequiredGranted=true quando todas obrigatórias concedidas', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      shell.exec.mockResolvedValueOnce({ stdout: 'PRIVILEGES\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x1\n', stderr: '' });
      shell.exec.mockResolvedValueOnce({ stdout: '0x2\n', stderr: '' });

      const result = await checker.checkPermissions();

      expect(result.allRequiredGranted).toBe(true);
    });
  });

  // ─── safeCheck / try-catch individual (3.13) ──────────────────

  describe('safeCheck — falha individual não interrompe demais', () => {
    it('deve retornar granted=false para permissão que falha sem afetar as demais (macOS)', async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      // screenRecording falha
      mockMacAllPermissions(shell, { screenRecording: 'error' });

      const result = await checker.checkPermissions();

      // screenRecording falhou, mas as demais continuaram
      expect(result.permissions).toHaveLength(4);
      const sr = result.permissions.find((p) => p.id === 'screen_recording');
      expect(sr?.granted).toBe(false);
      // accessibility e notifications devem estar ok
      const acc = result.permissions.find((p) => p.id === 'accessibility');
      expect(acc?.granted).toBe(true);
    });

    it('deve retornar granted=false para permissão que falha sem afetar as demais (Linux)', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      // screenCapture: getLinuxSessionType echo → x11 (ok)
      shell.exec.mockResolvedValueOnce({ stdout: 'x11\n', stderr: '' });
      // notifications: which notify-send → falha
      shell.exec.mockRejectedValueOnce(new Error('which falhou'));
      // geolocation: systemctl → ok
      shell.exec.mockResolvedValueOnce({ stdout: 'active\n', stderr: '' });

      const result = await checker.checkPermissions();

      expect(result.permissions).toHaveLength(3);
      const sc = result.permissions.find((p) => p.id === 'screen_capture');
      expect(sc?.granted).toBe(true);
      const notif = result.permissions.find((p) => p.id === 'notifications');
      expect(notif?.granted).toBe(false);
      const geo = result.permissions.find((p) => p.id === 'geolocation');
      expect(geo?.granted).toBe(true);
    });

    it('deve retornar granted=false para permissão que falha sem afetar as demais (Windows)', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      // UAC: whoami → falha
      shell.exec.mockRejectedValueOnce(new Error('whoami falhou'));
      // Notifications: reg query → ok
      shell.exec.mockResolvedValueOnce({ stdout: 'NOC_GLOBAL_SETTING_TOASTS_ENABLED    REG_DWORD    0x1\n', stderr: '' });
      // Geolocation: reg query → ok
      shell.exec.mockResolvedValueOnce({ stdout: 'Start    REG_DWORD    0x2\n', stderr: '' });

      const result = await checker.checkPermissions();

      expect(result.permissions).toHaveLength(3);
      const uac = result.permissions.find((p) => p.id === 'uac');
      expect(uac?.granted).toBe(false);
      const notif = result.permissions.find((p) => p.id === 'notifications');
      expect(notif?.granted).toBe(true);
      const geo = result.permissions.find((p) => p.id === 'geolocation');
      expect(geo?.granted).toBe(true);
    });
  });

  // ─── Onboarding ───────────────────────────────────────────────

  describe('checkOnboardingNeeded()', () => {
    it('deve retornar needed=true reason=first_run quando store não disponível', async () => {
      // checker sem store (padrão)
      const result = await checker.checkOnboardingNeeded();

      expect(result.needed).toBe(true);
      expect(result.reason).toBe('first_run');
    });

    it('deve retornar needed=true reason=first_run quando onboarding_completed é false', async () => {
      const store = createMockStore({ onboarding_completed: false });
      const checkerWithStore = new PermissionsChecker(shell, opener, store);
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      const result = await checkerWithStore.checkOnboardingNeeded();

      expect(result.needed).toBe(true);
      expect(result.reason).toBe('first_run');
    });

    it('deve retornar needed=true reason=first_run quando chave não existe no store', async () => {
      const store = createMockStore({});
      const checkerWithStore = new PermissionsChecker(shell, opener, store);

      const result = await checkerWithStore.checkOnboardingNeeded();

      expect(result.needed).toBe(true);
      expect(result.reason).toBe('first_run');
    });

    it('deve retornar needed=true reason=permissions_revoked quando onboarding concluído mas permissões pendentes', async () => {
      const store = createMockStore({ onboarding_completed: true });
      const checkerWithStore = new PermissionsChecker(shell, opener, store);
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      // checkPermissions() será chamado internamente — screenRecording falha
      mockMacAllPermissions(shell, { screenRecording: 'false\n' });

      const result = await checkerWithStore.checkOnboardingNeeded();

      expect(result.needed).toBe(true);
      expect(result.reason).toBe('permissions_revoked');
    });

    it('deve retornar needed=false quando onboarding concluído e todas permissões ok', async () => {
      const store = createMockStore({ onboarding_completed: true });
      const checkerWithStore = new PermissionsChecker(shell, opener, store);
      Object.defineProperty(process, 'platform', { value: 'darwin' });

      mockMacAllPermissions(shell);

      const result = await checkerWithStore.checkOnboardingNeeded();

      expect(result.needed).toBe(false);
      expect(result.reason).toBeNull();
    });
  });

  describe('setOnboardingCompleted()', () => {
    it('deve persistir onboarding_completed=true no store', async () => {
      const store = createMockStore({});
      const checkerWithStore = new PermissionsChecker(shell, opener, store);

      await checkerWithStore.setOnboardingCompleted();

      expect(store.set).toHaveBeenCalledWith('onboarding_completed', true);
    });

    it('não deve falhar quando store não disponível', async () => {
      // checker sem store
      await expect(checker.setOnboardingCompleted()).resolves.toBeUndefined();
    });
  });
});
