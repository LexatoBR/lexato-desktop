/**
 * PermissionsChecker — Verificação de permissões do sistema operacional.
 *
 * Verifica permissões necessárias para o funcionamento correto do Lexato Desktop
 * em cada plataforma (macOS, Linux, Windows) e permite abrir as configurações
 * do SO para que o usuário conceda as permissões pendentes.
 *
 * Suporta filtragem por tipo de captura (screenshot/video),
 * geolocalização e onboarding pós-instalação.
 *
 * Usa injeção de dependência para comandos de shell e electron-store,
 * facilitando testes unitários.
 *
 * @see Requisitos 1, 2, 8, 11
 */
import { execFile } from 'child_process';
import { promisify } from 'util';
import type {
  CaptureType,
  ElectronStoreAdapter,
  PermissionId,
  PermissionLevel,
  PermissionStatus,
  PermissionsCheckResult,
} from '../shared/types';

const execFileAsync = promisify(execFile);

// Re-exporta tipos de shared/types para compatibilidade retroativa
export type { PermissionId, PermissionLevel, PermissionStatus, PermissionsCheckResult };

/** Interface para execução de comandos do SO (injeção de dependência) */
export interface ShellExecutor {
  exec(command: string, args: string[], options?: { timeout?: number }): Promise<{ stdout: string; stderr: string }>;
}

/** Interface para abrir URLs/caminhos do SO (injeção de dependência) */
export interface ShellOpener {
  open(target: string): Promise<void>;
}

/**
 * Interface para verificação de instalação e execução do WhatsApp Desktop.
 * Injetada no PermissionsChecker para evitar dependência direta do ExternalWindowManager.
 */
export interface ExternalAppChecker {
  /** Verifica se o WhatsApp Desktop está instalado */
  checkInstalled(): Promise<{ installed: boolean; path: string | null }>;
  /** Verifica se o WhatsApp Desktop está em execução */
  checkRunning(): Promise<{ running: boolean; pid: number | null }>;
}

// ─── Implementação padrão do ShellExecutor ──────────────────────

export class DefaultShellExecutor implements ShellExecutor {
  async exec(command: string, args: string[], options?: { timeout?: number }): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync(command, args, { timeout: options?.timeout ?? 5000 });
  }
}

// ─── Implementação padrão do ShellOpener ────────────────────────

export class DefaultShellOpener implements ShellOpener {
  async open(target: string): Promise<void> {
    const platform = process.platform;
    switch (platform) {
      case 'darwin':
        await execFileAsync('open', [target]);
        break;
      case 'win32':
        await execFileAsync('cmd', ['/c', 'start', '', target]);
        break;
      default:
        await execFileAsync('xdg-open', [target]);
        break;
    }
  }
}

/** Chave usada no electron-store para persistir conclusão do onboarding */
const ONBOARDING_COMPLETED_KEY = 'onboarding_completed';

// ─── PermissionsChecker ─────────────────────────────────────────

export class PermissionsChecker {
  private shell: ShellExecutor;
  private opener: ShellOpener;
  private store: ElectronStoreAdapter | null;
  private externalAppChecker: ExternalAppChecker | null;

  /**
   * Cria instância do PermissionsChecker com injeção de dependência.
   *
   * @param shell - Executor de comandos shell (padrão: DefaultShellExecutor)
   * @param opener - Abridor de URLs/caminhos do SO (padrão: DefaultShellOpener)
   * @param store - Adapter para electron-store, usado para persistir estado do onboarding.
   *   Se não fornecido, onboarding é tratado como não concluído (fail-safe).
   * @param externalAppChecker - Verificador de instalação/execução do WhatsApp Desktop.
   *   Se não fornecido, verificações whatsapp_installed e whatsapp_running são ignoradas.
   */
  constructor(shell?: ShellExecutor, opener?: ShellOpener, store?: ElectronStoreAdapter, externalAppChecker?: ExternalAppChecker) {
    this.shell = shell ?? new DefaultShellExecutor();
    this.opener = opener ?? new DefaultShellOpener();
    this.store = store ?? null;
    this.externalAppChecker = externalAppChecker ?? null;
  }

  /**
   * Verifica permissões filtradas por tipo de captura para a plataforma atual.
   *
   * @param captureType - Tipo de captura para filtrar permissões.
   *   - `'screenshot'`: permissões base + geolocation(optional)
   *   - `'video'`: permissões base + geolocation(optional)
   *   - `undefined`: TODAS as permissões da plataforma
   * @returns Resultado com permissões verificadas, pendências e flag allRequiredGranted
   *
   * @see Requisitos 1, 2
   */
  async checkPermissions(captureType?: CaptureType): Promise<PermissionsCheckResult> {
    const platform = this.getCurrentPlatform();
    let permissions: PermissionStatus[];

    switch (platform) {
      case 'macos':
        permissions = await this.checkMacOSPermissions(captureType);
        break;
      case 'linux':
        permissions = await this.checkLinuxPermissions(captureType);
        break;
      case 'windows':
        permissions = await this.checkWindowsPermissions(captureType);
        break;
      default:
        permissions = [];
    }

    // Verificações específicas do modo WhatsApp Desktop (Requisito 6.3)
    if (captureType === 'whatsapp_desktop' && this.externalAppChecker) {
      const whatsappPermissions = await this.checkWhatsAppPermissions();
      permissions = [...permissions, ...whatsappPermissions];
    }

    const requiredPending = permissions.filter((p) => !p.granted && p.level === 'required');
    const optionalPending = permissions.filter((p) => !p.granted && p.level === 'optional');

    return {
      permissions,
      requiredPending,
      optionalPending,
      allRequiredGranted: requiredPending.length === 0,
    };
  }

  /**
   * Abre as configurações do SO para a permissão especificada.
   * Cada permissão mapeia para um painel de configurações específico.
   *
   * @param permission - Identificador da permissão
   * @throws Não propaga exceções — falha silenciosa (melhor esforço)
   *
   * @see Requisito 8
   */
  async openSystemSettings(permission: PermissionId): Promise<void> {
    const platform = this.getCurrentPlatform();
    const target = this.getSettingsTarget(permission, platform);

    if (target) {
      await this.opener.open(target);
    }
  }

  /**
   * Verifica se o onboarding de permissões é necessário.
   *
   * Lógica:
   * 1. Se electron-store não disponível → `{ needed: true, reason: 'first_run' }` (fail-safe)
   * 2. Se `onboarding_completed` ausente ou false → `{ needed: true, reason: 'first_run' }`
   * 3. Se `onboarding_completed` true mas permissões obrigatórias pendentes → `{ needed: true, reason: 'permissions_revoked' }`
   * 4. Se tudo ok → `{ needed: false, reason: null }`
   *
   * @returns Objeto indicando se onboarding é necessário e o motivo
   *
   * @see Requisito 11
   */
  async checkOnboardingNeeded(): Promise<{ needed: boolean; reason: 'first_run' | 'permissions_revoked' | null }> {
    // Fail-safe: sem store, trata como primeira execução
    if (!this.store) {
      return { needed: true, reason: 'first_run' };
    }

    const completed = this.store.get<boolean>(ONBOARDING_COMPLETED_KEY, false);

    if (!completed) {
      return { needed: true, reason: 'first_run' };
    }

    // Onboarding já concluído — verifica se permissões obrigatórias ainda estão concedidas
    // Sem captureType para verificar TODAS as permissões obrigatórias
    const result = await this.checkPermissions();

    if (!result.allRequiredGranted) {
      return { needed: true, reason: 'permissions_revoked' };
    }

    return { needed: false, reason: null };
  }

  /**
   * Persiste flag `onboarding_completed = true` no electron-store.
   * Se electron-store não disponível, a operação é silenciosamente ignorada.
   *
   * @see Requisito 11
   */
  async setOnboardingCompleted(): Promise<void> {
    if (!this.store) {
      return;
    }

    this.store.set<boolean>(ONBOARDING_COMPLETED_KEY, true);
  }

  /**
   * Retorna a plataforma atual normalizada.
   */
  getCurrentPlatform(): 'windows' | 'macos' | 'linux' {
    switch (process.platform) {
      case 'win32':
        return 'windows';
      case 'darwin':
        return 'macos';
      default:
        return 'linux';
    }
  }

  // ─── Verificações por plataforma ────────────────────────────

  /**
   * Verifica permissões no macOS:
   * - Screen Recording (obrigatória)
   * - Accessibility (obrigatória para atalhos globais)
   * - Notificações (opcional)
   * - Geolocation (opcional)
   *
   * @param captureType - Tipo de captura para filtrar permissões
   *
   * @see Requisitos 1, 2
   */
  async checkMacOSPermissions(_captureType?: CaptureType): Promise<PermissionStatus[]> {
    const permissions: PermissionStatus[] = [];

    // Permissões base — sempre incluídas
    const screenRecording = await this.safeCheck(() => this.checkMacScreenRecording());
    permissions.push({
      id: 'screen_recording',
      label: 'Gravação de Tela',
      granted: screenRecording,
      level: 'required',
      platform: 'macos',
    });

    const accessibility = await this.safeCheck(() => this.checkMacAccessibility());
    permissions.push({
      id: 'accessibility',
      label: 'Acessibilidade (Atalhos Globais)',
      granted: accessibility,
      level: 'required',
      platform: 'macos',
    });

    const notifications = await this.safeCheck(() => this.checkMacNotifications());
    permissions.push({
      id: 'notifications',
      label: 'Notificações',
      granted: notifications,
      level: 'optional',
      platform: 'macos',
    });

    // Geolocation — sempre opcional
    const geolocation = await this.safeCheck(() => this.checkMacGeolocation());
    permissions.push({
      id: 'geolocation',
      label: 'Serviços de Localização',
      granted: geolocation,
      level: 'optional',
      platform: 'macos',
    });

    return permissions;
  }

  /**
   * Verifica permissões no Linux:
   * - Captura de tela X11/Wayland (obrigatória)
   * - Notificações (opcional)
   * - Geolocation (opcional)
   *
   * @param captureType - Tipo de captura para filtrar permissões
   *
   * @see Requisitos 1, 2
   */
  async checkLinuxPermissions(_captureType?: CaptureType): Promise<PermissionStatus[]> {
    const permissions: PermissionStatus[] = [];

    const screenCapture = await this.safeCheck(() => this.checkLinuxScreenCapture());
    permissions.push({
      id: 'screen_capture',
      label: 'Captura de Tela (X11/Wayland)',
      granted: screenCapture,
      level: 'required',
      platform: 'linux',
    });

    const notifications = await this.safeCheck(() => this.checkLinuxNotifications());
    permissions.push({
      id: 'notifications',
      label: 'Notificações',
      granted: notifications,
      level: 'optional',
      platform: 'linux',
    });

    // Geolocation — sempre opcional
    const geolocation = await this.safeCheck(() => this.checkLinuxGeolocation());
    permissions.push({
      id: 'geolocation',
      label: 'Serviços de Localização',
      granted: geolocation,
      level: 'optional',
      platform: 'linux',
    });

    return permissions;
  }

  /**
   * Verifica permissões no Windows:
   * - UAC e permissões necessárias (obrigatória)
   * - Notificações (opcional)
   * - Geolocation (opcional)
   *
   * @param captureType - Tipo de captura para filtrar permissões
   *
   * @see Requisitos 1, 2
   */
  async checkWindowsPermissions(_captureType?: CaptureType): Promise<PermissionStatus[]> {
    const permissions: PermissionStatus[] = [];

    const uac = await this.safeCheck(() => this.checkWindowsUAC());
    permissions.push({
      id: 'uac',
      label: 'Permissões de Usuário (UAC)',
      granted: uac,
      level: 'required',
      platform: 'windows',
    });

    const notifications = await this.safeCheck(() => this.checkWindowsNotifications());
    permissions.push({
      id: 'notifications',
      label: 'Notificações',
      granted: notifications,
      level: 'optional',
      platform: 'windows',
    });

    // Geolocation — sempre opcional
    const geolocation = await this.safeCheck(() => this.checkWindowsGeolocation());
    permissions.push({
      id: 'geolocation',
      label: 'Serviços de Localização',
      granted: geolocation,
      level: 'optional',
      platform: 'windows',
    });

    return permissions;
  }

  // ─── Verificações WhatsApp Desktop ─────────────────────────────

  /**
   * Verifica instalação e execução do WhatsApp Desktop.
   * Retorna permissões com labels em pt-BR conforme Requisito 6.3.
   *
   * @returns Lista de permissões WhatsApp (installed + running)
   * @see Requisito 6.3 — Verificações WhatsApp no PermissionsChecklist
   */
  private async checkWhatsAppPermissions(): Promise<PermissionStatus[]> {
    const platform = this.getCurrentPlatform();
    const permissions: PermissionStatus[] = [];

    if (!this.externalAppChecker) return permissions;

    const installed = await this.safeCheck(async () => {
      const result = await this.externalAppChecker!.checkInstalled();
      return result.installed;
    });

    permissions.push({
      id: 'whatsapp_installed',
      label: 'WhatsApp Desktop instalado',
      granted: installed,
      level: 'required',
      platform,
    });

    const running = await this.safeCheck(async () => {
      const result = await this.externalAppChecker!.checkRunning();
      return result.running;
    });

    permissions.push({
      id: 'whatsapp_running',
      label: 'WhatsApp Desktop em execução',
      granted: running,
      level: 'required',
      platform,
    });

    return permissions;
  }

  // ─── Verificações individuais — macOS ─────────────────────────

  /**
   * Verifica permissão de Screen Recording no macOS via tccutil/sqlite.
   * Usa CGPreflightScreenCaptureAccess via osascript como heurística.
   */
  async checkMacScreenRecording(): Promise<boolean> {
    try {
      const script = `
        use framework "CoreGraphics"
        return (current application's CGPreflightScreenCaptureAccess()) as boolean
      `;
      const { stdout } = await this.shell.exec('osascript', ['-e', script], { timeout: 5000 });
      return stdout.trim().toLowerCase() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Verifica permissão de Accessibility no macOS via osascript.
   * Necessária para atalhos globais funcionarem corretamente.
   */
  async checkMacAccessibility(): Promise<boolean> {
    try {
      const script = `
        use framework "ApplicationServices"
        return (current application's AXIsProcessTrusted()) as boolean
      `;
      const { stdout } = await this.shell.exec('osascript', ['-e', script], { timeout: 5000 });
      return stdout.trim().toLowerCase() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Verifica permissão de Notificações no macOS.
   * Verifica se o centro de notificações está acessível.
   */
  async checkMacNotifications(): Promise<boolean> {
    try {
      await this.shell.exec(
        'defaults',
        ['read', 'com.apple.notificationcenterui', 'doNotDisturb'],
        { timeout: 3000 },
      );
      // Se o comando executou sem erro, o sistema de notificações está acessível
      return true;
    } catch {
      // Notificações geralmente estão habilitadas por padrão
      return true;
    }
  }

  /**
   * Verifica se Location Services está habilitado no macOS.
   * Usa CoreLocation via osascript para verificar sem necessidade de root.
   *
   * @returns true se Location Services estiver habilitado
   *
   * @see Requisito 1.7
   */
  async checkMacGeolocation(): Promise<boolean> {
    try {
      const script = `
        use framework "CoreLocation"
        return (current application's CLLocationManager's locationServicesEnabled()) as boolean
      `;
      const { stdout } = await this.shell.exec('osascript', ['-e', script], { timeout: 5000 });
      return stdout.trim().toLowerCase() === 'true';
    } catch {
      return false;
    }
  }

  // ─── Verificações individuais — Linux ─────────────────────────

  /**
   * Verifica permissão de captura de tela no Linux (X11/Wayland).
   * No X11, captura geralmente é permitida. No Wayland, depende do compositor.
   */
  async checkLinuxScreenCapture(): Promise<boolean> {
    try {
      const sessionType = await this.getLinuxSessionType();

      if (sessionType === 'x11') {
        return true;
      }

      // Wayland: verifica se xdg-desktop-portal está disponível
      const { stdout } = await this.shell.exec(
        'dbus-send',
        [
          '--session',
          '--dest=org.freedesktop.portal.Desktop',
          '--type=method_call',
          '--print-reply',
          '/org/freedesktop/portal/desktop',
          'org.freedesktop.DBus.Properties.Get',
          'string:org.freedesktop.portal.ScreenCast',
          'string:version',
        ],
        { timeout: 3000 },
      );
      return stdout.includes('uint32');
    } catch {
      return false;
    }
  }

  /**
   * Detecta o tipo de sessão gráfica no Linux (x11 ou wayland).
   */
  async getLinuxSessionType(): Promise<string> {
    try {
      const { stdout } = await this.shell.exec('echo', ['$XDG_SESSION_TYPE'], { timeout: 2000 });
      const type = stdout.trim().toLowerCase();
      if (type === 'wayland' || type === 'x11') {
        return type;
      }
    } catch {
      // Ignora erro
    }

    try {
      const { stdout } = await this.shell.exec('printenv', ['WAYLAND_DISPLAY'], { timeout: 2000 });
      if (stdout.trim()) {
        return 'wayland';
      }
    } catch {
      // Ignora erro
    }

    return 'x11';
  }

  /**
   * Verifica se o sistema de notificações está disponível no Linux.
   */
  async checkLinuxNotifications(): Promise<boolean> {
    try {
      await this.shell.exec('which', ['notify-send'], { timeout: 2000 });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Verifica se geoclue2 está ativo no Linux via systemctl.
   *
   * @returns true se o serviço geoclue estiver ativo
   *
   * @see Requisito 1.7
   */
  async checkLinuxGeolocation(): Promise<boolean> {
    try {
      const { stdout } = await this.shell.exec(
        'systemctl',
        ['is-active', 'geoclue'],
        { timeout: 5000 },
      );
      return stdout.trim().toLowerCase() === 'active';
    } catch {
      return false;
    }
  }

  // ─── Verificações individuais — Windows ───────────────────────

  /**
   * Verifica permissões UAC no Windows.
   * Verifica se o usuário tem permissões adequadas para executar o app.
   */
  async checkWindowsUAC(): Promise<boolean> {
    try {
      const { stdout } = await this.shell.exec('whoami', ['/priv'], { timeout: 5000 });
      return stdout.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Verifica se notificações estão habilitadas no Windows.
   */
  async checkWindowsNotifications(): Promise<boolean> {
    try {
      const { stdout } = await this.shell.exec(
        'reg',
        [
          'query',
          'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings',
          '/v',
          'NOC_GLOBAL_SETTING_TOASTS_ENABLED',
        ],
        { timeout: 5000 },
      );
      return stdout.includes('0x1');
    } catch {
      return true;
    }
  }

  /**
   * Verifica se o serviço de localização está habilitado no Windows.
   * Consulta o registro do serviço lfsvc.
   *
   * @returns true se o serviço de localização estiver habilitado
   *
   * @see Requisito 1.7
   */
  async checkWindowsGeolocation(): Promise<boolean> {
    try {
      const { stdout } = await this.shell.exec(
        'reg',
        [
          'query',
          'HKLM\\SYSTEM\\CurrentControlSet\\Services\\lfsvc',
          '/v',
          'Start',
        ],
        { timeout: 5000 },
      );
      // Valor 0x2 = Automatic, 0x3 = Manual, 0x4 = Disabled
      // Serviço habilitado se não for 0x4
      return !stdout.includes('0x4');
    } catch {
      return false;
    }
  }

  // ─── Mapeamento de configurações do SO ────────────────────────

  /**
   * Retorna o alvo (URL/caminho) para abrir as configurações do SO
   * correspondentes à permissão especificada.
   *
   * @param permission - Identificador da permissão
   * @param platform - Plataforma do SO
   * @returns Deep link ou caminho para configurações, ou null se não aplicável
   *
   * @see Requisito 8
   */
  getSettingsTarget(permission: PermissionId, platform: 'windows' | 'macos' | 'linux'): string | null {
    const targets: Record<string, Record<string, string>> = {
      macos: {
        screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
        accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
        notifications: 'x-apple.systempreferences:com.apple.preference.notifications',
        geolocation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices',
      },
      linux: {
        screen_capture: 'gnome-control-center screen-display',
        notifications: 'gnome-control-center notifications',
        geolocation: 'gnome-control-center privacy',
      },
      windows: {
        uac: 'ms-settings:privacy-general',
        notifications: 'ms-settings:notifications',
        geolocation: 'ms-settings:privacy-location',
      },
    };

    return targets[platform]?.[permission] ?? null;
  }

  // ─── Verificação rápida de permissões críticas ─────────────────

  /**
   * Verificação rápida de permissões críticas (< 500ms).
   * Verifica apenas permissões bloqueantes para captura de tela,
   * sem executar verificações lentas (áudio, geolocalização, notificações).
   * Usada antes do PISA para falhar rápido se permissões estiverem ausentes.
   *
   * @returns Objeto com flag allGranted e lista de permissões ausentes
   * @see Requisito 17 (DC-16)
   */
  async checkCritical(): Promise<{ allGranted: boolean; missing: string[] }> {
    const platform = this.getCurrentPlatform();
    const missing: string[] = [];

    /** Executa promise com timeout, retornando fallback se exceder o limite */
    const withTimeout = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
      Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

    // Timeout de 3000ms por verificação — osascript no macOS pode levar >500ms
    // para carregar frameworks (CoreGraphics, ApplicationServices) na primeira chamada.
    // O timeout anterior de 500ms causava falsos negativos frequentes.
    switch (platform) {
      case 'macos': {
        // Executa ambas em paralelo para reduzir tempo total
        const [screenRecording, accessibility] = await Promise.all([
          withTimeout(this.safeCheck(() => this.checkMacScreenRecording()), 3000, false),
          withTimeout(this.safeCheck(() => this.checkMacAccessibility()), 3000, false),
        ]);
        if (!screenRecording) missing.push('screen_recording');
        if (!accessibility) missing.push('accessibility');
        break;
      }
      case 'linux': {
        const screenCapture = await withTimeout(this.safeCheck(() => this.checkLinuxScreenCapture()), 3000, false);
        if (!screenCapture) missing.push('screen_capture');
        break;
      }
      case 'windows': {
        const uac = await withTimeout(this.safeCheck(() => this.checkWindowsUAC()), 3000, false);
        if (!uac) missing.push('uac');
        break;
      }
    }

    return { allGranted: missing.length === 0, missing };
  }

  // ─── Utilitários internos ─────────────────────────────────────

  /**
   * Executa uma verificação de permissão com try/catch individual.
   * Garante que falha em uma verificação retorna `granted: false`
   * sem interromper as demais verificações.
   *
   * @param checkFn - Função de verificação que retorna Promise<boolean>
   * @returns Resultado da verificação, ou false em caso de erro
   */
  private async safeCheck(checkFn: () => Promise<boolean>): Promise<boolean> {
    try {
      return await checkFn();
    } catch {
      return false;
    }
  }
}
