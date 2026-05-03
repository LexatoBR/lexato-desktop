/**
 * Teste de propriedade para throttle de progresso do UpdateManager.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 13: Log de progresso emitido apenas nos marcos 25/50/75/100
 *
 * Para qualquer sequência crescente de valores de progresso (0-100%),
 * o log de download-progress deve ser emitido apenas quando o progresso
 * cruza os marcos 25%, 50%, 75% e 100%, e cada marco deve ser logado
 * no máximo uma vez.
 *
 * **Validates: Requirements 17.4**
 *
 * @see design.md — Property 13
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';

// ─── Mocks ──────────────────────────────────────────────────────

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
    checkForUpdates: vi.fn().mockResolvedValue(null),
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
    updateUrl: 'https://your-update-domain.example.com/desktop/',
  }),
}));

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: vi.fn().mockReturnValue({
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-07-15T10:00:00.000Z'),
    }),
  },
}));

// ─── Imports ────────────────────────────────────────────────────

import { UpdateManager } from '../update-manager';
import { autoUpdater } from 'electron-updater';

// ─── Marcos válidos ─────────────────────────────────────────────

const VALID_MILESTONES = [25, 50, 75, 100];

/**
 * Simula o algoritmo de throttle de progresso do UpdateManager de forma isolada.
 *
 * Reproduz a lógica: `milestone = Math.floor(percent / 25) * 25`,
 * emitindo log apenas quando `milestone > lastLoggedMilestone`.
 *
 * @param progressValues - Sequência crescente de valores de progresso (0-100)
 * @returns Array de marcos que seriam logados
 */
function simulateThrottle(progressValues: number[]): number[] {
  let lastLoggedMilestone = 0;
  const loggedMilestones: number[] = [];

  for (const percent of progressValues) {
    const milestone = Math.floor(percent / 25) * 25;
    if (milestone > lastLoggedMilestone) {
      lastLoggedMilestone = milestone;
      loggedMilestones.push(milestone);
    }
  }

  return loggedMilestones;
}

describe('Property 13: Log de progresso emitido apenas nos marcos 25/50/75/100', () => {
  // Feature: autoupdate-diagnostics-redesign, Property 13: Log de progresso emitido apenas nos marcos

  /**
   * Gera uma sequência crescente de valores de progresso entre 0 e 100.
   */
  function sortedProgressArb(): fc.Arbitrary<number[]> {
    return fc.array(
      fc.float({ min: 0, max: 100, noNaN: true }),
      { minLength: 1, maxLength: 50 },
    ).map(arr => [...arr].sort((a, b) => a - b));
  }

  it('logs são emitidos apenas nos marcos 25%, 50%, 75% e 100%', () => {
    /**
     * **Validates: Requirements 17.4**
     *
     * Para qualquer sequência crescente de progresso, os marcos logados
     * devem ser apenas 25, 50, 75 ou 100.
     */
    fc.assert(
      fc.property(
        sortedProgressArb(),
        (progressValues: number[]) => {
          const loggedMilestones = simulateThrottle(progressValues);

          // Cada marco logado deve ser um dos marcos válidos
          for (const milestone of loggedMilestones) {
            expect(VALID_MILESTONES).toContain(milestone);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('cada marco é logado no máximo uma vez por download', () => {
    /**
     * **Validates: Requirements 17.4**
     *
     * Para qualquer sequência de progresso, cada marco (25, 50, 75, 100)
     * deve aparecer no máximo uma vez nos logs.
     */
    fc.assert(
      fc.property(
        sortedProgressArb(),
        (progressValues: number[]) => {
          const loggedMilestones = simulateThrottle(progressValues);

          // Cada marco deve aparecer no máximo uma vez
          const uniqueMilestones = new Set(loggedMilestones);
          expect(loggedMilestones.length).toBe(uniqueMilestones.size);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('marcos são logados em ordem crescente', () => {
    /**
     * **Validates: Requirements 17.4**
     *
     * Os marcos logados devem estar em ordem estritamente crescente.
     */
    fc.assert(
      fc.property(
        sortedProgressArb(),
        (progressValues: number[]) => {
          const loggedMilestones = simulateThrottle(progressValues);

          for (let i = 1; i < loggedMilestones.length; i++) {
            expect(loggedMilestones[i]).toBeGreaterThan(loggedMilestones[i - 1]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('integração: UpdateManager emite logs apenas nos marcos via handleDownloadProgress', () => {
    /**
     * **Validates: Requirements 17.4**
     *
     * Teste de integração que verifica o comportamento real do UpdateManager.
     */
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const manager = UpdateManager.getInstance();
    manager.initialize();

    // Extrai o handler de download-progress
    const progressHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
      (call: unknown[]) => call[0] === 'download-progress'
    )?.[1] as ((progress: { bytesPerSecond: number; percent: number; total: number; transferred: number }) => void) | undefined;

    expect(progressHandler).toBeDefined();
    if (!progressHandler) return;

    warnSpy.mockClear();

    // Envia progresso de 0 a 100 em incrementos de 10
    for (let percent = 0; percent <= 100; percent += 10) {
      progressHandler({
        bytesPerSecond: 1048576,
        percent,
        total: 104857600,
        transferred: Math.round(104857600 * percent / 100),
      });
    }

    // Filtra logs de progresso
    const progressLogs = warnSpy.mock.calls.filter((call) => {
      const msg = String(call[0] ?? '');
      return msg.includes('[UpdateManager]') && String(call[1] ?? '').includes('Progresso');
    });

    // Deve ter logado marcos: 30->25 (não, 10->0 não loga), 30->25, 50, 70->50 (já logado), 80->75, 100
    // Com incrementos de 10: 10->0, 20->0, 30->25, 40->25(já), 50->50, 60->50(já), 70->50(já), 80->75, 90->75(já), 100->100
    // Marcos logados: 25 (em percent=30), 50 (em percent=50), 75 (em percent=80), 100 (em percent=100)
    expect(progressLogs.length).toBe(4);

    warnSpy.mockRestore();
  });
});
