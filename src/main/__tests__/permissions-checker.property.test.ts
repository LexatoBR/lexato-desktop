/**
 * Testes property-based para o PermissionsChecker.
 *
 * Usa fast-check para verificar propriedades universais do sistema de
 * permissões, independente de plataforma ou estado de shell.
 *
 * Propriedades testadas:
 * - C4: geolocation.level é sempre 'optional' para qualquer captureType
 * - C1: screenshot nunca retorna system_audio (removido do checker)
 * - C3: checkPermissions() sem parâmetro retorna superset de screenshot e video
 * - Invariante: allRequiredGranted é true sse nenhuma required tem granted: false
 *
 * @see .kiro/specs/precapture-permissions-check/design.md
 * @see Requisitos 1, 2
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';
import {
  PermissionsChecker,
  type ShellExecutor,
  type ShellOpener,
} from '../permissions-checker';
import type { CaptureType } from '../../shared/types';

// ─── Helpers ────────────────────────────────────────────────────

/** Cria um ShellExecutor mock */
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

/**
 * Tipo de plataforma suportada pelo PermissionsChecker.
 * Mapeia para process.platform: darwin, linux, win32.
 */
type SupportedPlatform = 'darwin' | 'linux' | 'win32';

/**
 * Configura mocks de shell para uma plataforma e conjunto de respostas booleanas.
 *
 * Cada booleano controla se a respectiva chamada shell retorna sucesso ou falha.
 * A ordem das chamadas segue a implementação do PermissionsChecker por plataforma.
 */
function configureMocks(
  shell: ReturnType<typeof createMockShell>,
  platform: SupportedPlatform,
  captureType: CaptureType | undefined,
  responses: boolean[],
): void {
  let idx = 0;

  const next = (): boolean => responses[idx++] ?? true;

  switch (platform) {
    case 'darwin': {
      // screenRecording
      mockShellResponse(shell, next(), 'true\n', 'false\n');
      // accessibility
      mockShellResponse(shell, next(), 'true\n', 'false\n');
      // notifications
      mockShellResponse(shell, next(), '0\n', '1\n');
      // geolocation
      mockShellResponse(shell, next(), 'LocationServicesEnabled = 1\n', '');
      break;
    }
    case 'linux': {
      // screenCapture: getLinuxSessionType → x11
      mockShellResponse(shell, next(), 'x11\n', 'x11\n');
      // notifications
      mockShellResponse(shell, next(), '/usr/bin/notify-send\n', '');
      // geolocation
      mockShellResponse(shell, next(), 'active\n', 'inactive\n');
      break;
    }
    case 'win32': {
      // uac
      mockShellResponse(shell, next(), 'PRIVILEGES INFORMATION\n', '');
      // notifications
      mockShellResponse(shell, next(), 'NOC_GLOBAL_SETTING_TOASTS_ENABLED    REG_DWORD    0x1\n', '0x0\n');
      // geolocation
      mockShellResponse(shell, next(), 'Start    REG_DWORD    0x2\n', '0x4\n');
      break;
    }
  }
}

/**
 * Adiciona uma resposta mock ao shell.
 * Se granted=true, retorna stdout de sucesso; caso contrário, rejeita com erro.
 */
function mockShellResponse(
  shell: ReturnType<typeof createMockShell>,
  granted: boolean,
  successStdout: string,
  failStdout: string,
): void {
  if (granted) {
    shell.exec.mockResolvedValueOnce({ stdout: successStdout, stderr: '' });
  } else {
    shell.exec.mockRejectedValueOnce(new Error('mock shell error'));
  }
}

/**
 * Calcula quantas respostas de shell são necessárias para uma combinação
 * de plataforma e captureType.
 */
function getExpectedShellCalls(
  platform: SupportedPlatform,
  captureType: CaptureType | undefined,
): number {
  switch (platform) {
    case 'darwin':
      // screenRecording, accessibility, notifications, geolocation
      return 4;
    case 'linux':
      // screenCapture, notifications, geolocation
      return 3;
    case 'win32':
      // uac, notifications, geolocation
      return 3;
  }
}

// ─── Arbitrários (Generators) ───────────────────────────────────

/** Gera plataformas suportadas */
const arbPlatform = fc.constantFrom<SupportedPlatform>('darwin', 'linux', 'win32');

/** Gera captureType incluindo undefined (superset) */
const arbCaptureType = fc.constantFrom<CaptureType | undefined>('screenshot', 'video', undefined);

/** Gera captureType definido (sem undefined) */
const arbDefinedCaptureType = fc.constantFrom<CaptureType>('screenshot', 'video');

// ─── Testes ─────────────────────────────────────────────────────

describe('PermissionsChecker — Testes Property-Based', () => {
  const originalPlatform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    vi.restoreAllMocks();
  });

  /**
   * C4: Para qualquer captureType (screenshot, video ou undefined),
   * geolocation.level é sempre 'optional'.
   *
   * **Validates: Requirements 1.7**
   */
  it('C4: geolocation.level é sempre optional para qualquer captureType', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbPlatform,
        arbCaptureType,
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        async (platform, captureType, responses) => {
          const shell = createMockShell();
          const opener = createMockOpener();
          const checker = new PermissionsChecker(shell, opener);

          Object.defineProperty(process, 'platform', { value: platform });
          configureMocks(shell, platform, captureType, responses);

          const result = await checker.checkPermissions(captureType);

          const geo = result.permissions.find((p) => p.id === 'geolocation');
          expect(geo).toBeDefined();
          expect(geo!.level).toBe('optional');
        },
      ),
      { numRuns: 80 },
    );
  });

  /**
   * C1: system_audio não é retornado para nenhum captureType
   * (removido do checker — loopback nativo via Electron).
   *
   * **Validates: Remoção de system_audio**
   */
  it('C1: system_audio nunca é retornado para nenhum captureType', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbPlatform,
        arbCaptureType,
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        async (platform, captureType, responses) => {
          const shell = createMockShell();
          const opener = createMockOpener();
          const checker = new PermissionsChecker(shell, opener);

          Object.defineProperty(process, 'platform', { value: platform });
          configureMocks(shell, platform, captureType, responses);

          const result = await checker.checkPermissions(captureType);

          const systemAudio = result.permissions.find((p) => p.id === 'system_audio');
          expect(systemAudio).toBeUndefined();
        },
      ),
      { numRuns: 80 },
    );
  });

  /**
   * C3: checkPermissions() sem parâmetro retorna um superset dos IDs
   * de permissão de screenshot e video combinados.
   *
   * **Validates: Requirements 2.4, 2.5**
   */
  it('C3: sem captureType retorna superset de screenshot e video', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbPlatform,
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        async (platform, responses) => {
          const shell = createMockShell();
          const opener = createMockOpener();

          Object.defineProperty(process, 'platform', { value: platform });

          // Executa screenshot
          const checkerScreenshot = new PermissionsChecker(createMockShell(), opener);
          const shellScreenshot = (checkerScreenshot as unknown as { shell: ReturnType<typeof createMockShell> }).shell;
          configureMocks(shellScreenshot, platform, 'screenshot', responses);
          const screenshotResult = await checkerScreenshot.checkPermissions('screenshot');
          const screenshotIds = new Set(screenshotResult.permissions.map((p) => p.id));

          // Executa video
          const checkerVideo = new PermissionsChecker(createMockShell(), opener);
          const shellVideo = (checkerVideo as unknown as { shell: ReturnType<typeof createMockShell> }).shell;
          configureMocks(shellVideo, platform, 'video', responses);
          const videoResult = await checkerVideo.checkPermissions('video');
          const videoIds = new Set(videoResult.permissions.map((p) => p.id));

          // Executa superset (sem captureType)
          const checkerAll = new PermissionsChecker(shell, opener);
          configureMocks(shell, platform, undefined, responses);
          const allResult = await checkerAll.checkPermissions();
          const allIds = new Set(allResult.permissions.map((p) => p.id));

          // Todos os IDs de screenshot devem estar no superset
          for (const id of screenshotIds) {
            expect(allIds.has(id)).toBe(true);
          }

          // Todos os IDs de video devem estar no superset
          for (const id of videoIds) {
            expect(allIds.has(id)).toBe(true);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  /**
   * Invariante: allRequiredGranted é true se e somente se nenhuma
   * permissão com level 'required' tem granted: false.
   *
   * **Validates: Requirements 2.4**
   */
  it('Invariante: allRequiredGranted é true sse nenhuma required tem granted=false', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbPlatform,
        arbCaptureType,
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        async (platform, captureType, responses) => {
          const shell = createMockShell();
          const opener = createMockOpener();
          const checker = new PermissionsChecker(shell, opener);

          Object.defineProperty(process, 'platform', { value: platform });
          configureMocks(shell, platform, captureType, responses);

          const result = await checker.checkPermissions(captureType);

          const hasRequiredNotGranted = result.permissions.some(
            (p) => p.level === 'required' && !p.granted,
          );

          // allRequiredGranted deve ser o inverso de hasRequiredNotGranted
          expect(result.allRequiredGranted).toBe(!hasRequiredNotGranted);
        },
      ),
      { numRuns: 80 },
    );
  });
});
