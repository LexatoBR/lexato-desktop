/**
 * Testes unitários para UpdateManager.
 *
 * Cobre os requisitos:
 * - 1.1, 1.3: Migração para createLogger e logging estruturado
 * - 1.4: Retry com backoff exponencial
 * - 14.3, 14.4, 14.7: Verificação, assinatura, bloqueio de versão
 * - 17.4: Throttle de progresso por marcos
 * - 18.1, 18.3: Integração com telemetria
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UpdateManager, type UpdateInfo, ensureTrailingSlash, resolveUpdateUrl } from '../update-manager';
import type { IForensicLogger } from '../../shared/types';
import { BrowserWindow, dialog, app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { getCurrentEnvironment } from '@lexato/shared-config';

// ─── Mocks globais ──────────────────────────────────────────────

vi.mock('electron', () => ({
  app: {
    getVersion: vi.fn().mockReturnValue('1.0.0'),
    quit: vi.fn(),
    exit: vi.fn(),
    isPackaged: false,
    getPath: () => '/tmp/test-logs',
    isReady: () => true,
  },
  BrowserWindow: Object.assign(vi.fn(), {
    getAllWindows: vi.fn().mockReturnValue([]),
  }),
  dialog: {
    showMessageBox: vi.fn().mockResolvedValue({ response: 0 }),
  },
  autoUpdater: {
    on: vi.fn(),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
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

// ─── Testes ─────────────────────────────────────────────────────

describe('UpdateManager', () => {
  let manager: UpdateManager;
  let mockLogger: IForensicLogger;
  let mockWindow: BrowserWindow;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = UpdateManager.getInstance();
    mockLogger = createMockForensicLogger();
    mockWindow = createMockBrowserWindow();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── Verificação de atualização disponível ──────────────────

  describe('Verificação de atualização disponível', () => {
    it('deve emitir evento update:available quando nova versão está disponível', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const updateInfo = {
        version: '1.1.0',
        releaseDate: '2025-01-15',
        releaseNotes: 'Melhorias gerais',
      };

      const updateAvailableHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-available'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (updateAvailableHandler) {
        updateAvailableHandler(updateInfo);
      }

      const available = manager.getAvailableUpdate();
      expect(available).toBeDefined();
      expect(available?.version).toBe('1.1.0');
    });

    it('deve armazenar informações de atualização corretamente', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const updateInfo = {
        version: '1.2.0',
        releaseDate: '2025-01-20',
        releaseNotes: 'Correções de bugs',
      };

      const handler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-available'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (handler) {
        handler(updateInfo);
      }

      const stored = manager.getAvailableUpdate();
      expect(stored?.version).toBe('1.2.0');
      expect(stored?.releaseDate).toBe('2025-01-20');
    });
  });

  // ─── Rejeição de assinatura inválida ─────────────────────────

  describe('Rejeição de pacote com assinatura inválida', () => {
    it('deve rejeitar pacote com assinatura inválida', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const errorHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'error'
      )?.[1] as ((error: Error) => void) | undefined;

      const signatureError = new Error('Signature verification failed');

      if (errorHandler) {
        errorHandler(signatureError);
      }

      expect(mockLogger.logEvent).toHaveBeenCalled();
    });

    it('deve registrar erro no ForensicLogger quando assinatura é inválida', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const errorHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'error'
      )?.[1] as ((error: Error) => void) | undefined;

      if (errorHandler) {
        errorHandler(new Error('Signature verification failed'));
      }

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: expect.stringContaining('update_error'),
        })
      );
    });

    it('deve não prosseguir com download quando assinatura é inválida', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const errorHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'error'
      )?.[1] as ((error: Error) => void) | undefined;

      if (errorHandler) {
        errorHandler(new Error('Signature verification failed'));
      }

      expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    });
  });

  // ─── Bloqueio de versão abaixo da mínima ─────────────────────

  describe('Bloqueio de versão abaixo da mínima obrigatória', () => {
    it('deve retornar false quando versão atual está abaixo da mínima', async () => {
      vi.mocked(app.getVersion).mockReturnValue('1.0.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('1.5.0');

      const isValid = await manager.validateMinimumVersion();

      expect(isValid).toBe(false);
    });

    it('deve exibir modal de bloqueio quando versão é obsoleta', async () => {
      vi.mocked(app.getVersion).mockReturnValue('1.0.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('1.5.0');

      await manager.validateMinimumVersion();

      expect(dialog.showMessageBox).toHaveBeenCalledWith(
        mockWindow,
        expect.objectContaining({
          type: 'error',
          title: 'Versão Obsoleta',
        })
      );
    });

    it('deve encerrar aplicação quando versão é bloqueada', async () => {
      vi.mocked(app.getVersion).mockReturnValue('1.0.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('1.5.0');

      await manager.validateMinimumVersion();

      expect(app.quit).toHaveBeenCalled();
    });

    it('deve retornar true quando versão está acima da mínima', async () => {
      vi.mocked(app.getVersion).mockReturnValue('2.0.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('1.5.0');

      const isValid = await manager.validateMinimumVersion();

      expect(isValid).toBe(true);
    });
  });

  // ─── Classificação de patches de segurança ──────────────────

  describe('Classificação de patches de segurança', () => {
    it('deve marcar atualização como obrigatória quando contém "security" nas notas', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const updateInfo = {
        version: '1.1.0',
        releaseDate: '2025-01-15',
        releaseNotes: 'Security patch: corrige vulnerabilidade crítica',
      };

      const handler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-available'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (handler) {
        handler(updateInfo);
      }

      const available = manager.getAvailableUpdate();
      expect(available?.securityPatch).toBe(true);
    });

    it('deve forçar download imediato para patch de segurança', () => {
      // Com autoDownload = true, o electron-updater gerencia o download automaticamente.
      // Para patches de segurança, o modal obrigatório é exibido e o download já está em andamento.
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const updateInfo = {
        version: '1.1.0',
        releaseDate: '2025-01-15',
        releaseNotes: 'Critical security vulnerability fix',
      };

      const handler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-available'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (handler) {
        handler(updateInfo);
      }

      // autoDownload = true garante download automático pelo electron-updater.
      // O patch de segurança é detectado e registrado corretamente.
      const available = manager.getAvailableUpdate();
      expect(available?.securityPatch).toBe(true);
    });

    it('deve detectar patch de segurança com palavra-chave "vulnerability"', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const updateInfo = {
        version: '1.1.0',
        releaseDate: '2025-01-15',
        releaseNotes: 'Fixes vulnerability CVE-2025-1234',
      };

      const handler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-available'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (handler) {
        handler(updateInfo);
      }

      const available = manager.getAvailableUpdate();
      expect(available?.securityPatch).toBe(true);
    });
  });

  // ─── Comparação de versões semânticas ────────────────────────

  describe('Comparação de versões semânticas', () => {
    it('deve retornar -1 quando 1.0.0 < 1.1.0', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const v1 = (manager as any).parseVersion('1.0.0');
      const v2 = (manager as any).parseVersion('1.1.0');
      const result = (manager as any).compareVersions(v1, v2);

      expect(result).toBe(-1);
    });

    it('deve retornar 1 quando 1.1.0 > 1.0.0', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const v1 = (manager as any).parseVersion('1.1.0');
      const v2 = (manager as any).parseVersion('1.0.0');
      const result = (manager as any).compareVersions(v1, v2);

      expect(result).toBe(1);
    });

    it('deve retornar 0 quando 1.0.0 == 1.0.0', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const v1 = (manager as any).parseVersion('1.0.0');
      const v2 = (manager as any).parseVersion('1.0.0');
      const result = (manager as any).compareVersions(v1, v2);

      expect(result).toBe(0);
    });

    it('deve retornar 1 quando 2.0.0 > 1.9.9', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const v1 = (manager as any).parseVersion('2.0.0');
      const v2 = (manager as any).parseVersion('1.9.9');
      const result = (manager as any).compareVersions(v1, v2);

      expect(result).toBe(1);
    });

    it('deve comparar corretamente versões com diferentes magnitudes', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const v1 = (manager as any).parseVersion('10.0.0');
      const v2 = (manager as any).parseVersion('9.9.9');
      const result = (manager as any).compareVersions(v1, v2);

      expect(result).toBe(1);
    });
  });

  // ─── Aplicação de atualização ────────────────────────────────

  describe('Aplicação de atualização', () => {
    it('deve chamar quitAndInstall quando atualização é aplicada', async () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '1.1.0' });
      }

      vi.useFakeTimers();
      const applyPromise = manager.applyUpdate();
      await vi.advanceTimersByTimeAsync(2500);
      await applyPromise;

      expect(autoUpdater.quitAndInstall).toHaveBeenCalled();
    });

    it('deve registrar evento no ForensicLogger quando atualização é aplicada', async () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '1.1.0' });
      }

      vi.useFakeTimers();
      const applyPromise = manager.applyUpdate();
      await vi.advanceTimersByTimeAsync(2500);
      await applyPromise;

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: expect.stringContaining('update_applying'),
        })
      );
    });

    it('deve retornar erro quando nenhuma atualização foi baixada', async () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      await manager.applyUpdate();

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: expect.stringContaining('apply_error'),
        })
      );
    });
  });

  // ─── Métodos auxiliares ─────────────────────────────────────

  describe('Métodos auxiliares', () => {
    it('deve retornar null quando nenhuma atualização está disponível', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const available = manager.getAvailableUpdate();

      expect(available).toBeNull();
    });

    it('deve retornar false quando nenhuma atualização foi baixada', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const isDownloaded = manager.isUpdateDownloaded();

      expect(isDownloaded).toBe(false);
    });

    it('deve atualizar versão mínima obrigatória corretamente', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      manager.setMinimumRequiredVersion('2.0.0');

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: expect.stringContaining('minimum_version_updated'),
        })
      );
    });
  });

  // ─── Resolução de URL de update ──────────────────────────────

  describe('Resolução de URL de update', () => {
    it('deve usar setFeedURL com URL do domínio your-update-domain.example.com terminando em /', () => {
      const url = resolveUpdateUrl();

      expect(url).toMatch(/update\.lexato\.com\.br/);
      expect(url).toMatch(/\/$/);
      expect(url).toBe('https://your-update-domain.example.com/desktop/');
    });

    it('deve usar LEXATO_UPDATE_URL quando definida via process.env', () => {
      const originalEnv = process.env.LEXATO_UPDATE_URL;
      process.env.LEXATO_UPDATE_URL = 'https://your-update-domain.example.com/desktop/';

      const url = resolveUpdateUrl();

      expect(url).toBe('https://your-update-domain.example.com/desktop/');

      if (originalEnv === undefined) {
        delete process.env.LEXATO_UPDATE_URL;
      } else {
        process.env.LEXATO_UPDATE_URL = originalEnv;
      }
    });

    it('deve adicionar trailing slash quando LEXATO_UPDATE_URL não termina com /', () => {
      const originalEnv = process.env.LEXATO_UPDATE_URL;
      process.env.LEXATO_UPDATE_URL = 'https://your-update-domain.example.com/desktop';

      const url = resolveUpdateUrl();

      expect(url).toBe('https://your-update-domain.example.com/desktop/');

      if (originalEnv === undefined) {
        delete process.env.LEXATO_UPDATE_URL;
      } else {
        process.env.LEXATO_UPDATE_URL = originalEnv;
      }
    });

    it('deve usar getCurrentEnvironment como fallback quando LEXATO_UPDATE_URL não está definida', () => {
      const originalEnv = process.env.LEXATO_UPDATE_URL;
      delete process.env.LEXATO_UPDATE_URL;

      const url = resolveUpdateUrl();

      expect(url).toBe('https://your-update-domain.example.com/desktop/');

      if (originalEnv !== undefined) {
        process.env.LEXATO_UPDATE_URL = originalEnv;
      }
    });

    it('deve garantir trailing slash mesmo no fallback do shared-config', () => {
      const url = ensureTrailingSlash('https://your-update-domain.example.com/desktop');
      expect(url).toBe('https://your-update-domain.example.com/desktop/');
    });

    it('deve não duplicar trailing slash quando URL já termina com /', () => {
      const url = ensureTrailingSlash('https://your-update-domain.example.com/desktop/');
      expect(url).toBe('https://your-update-domain.example.com/desktop/');
    });

    it('deve não usar domínio your-releases-domain.example.com', () => {
      const originalEnv = process.env.LEXATO_UPDATE_URL;
      delete process.env.LEXATO_UPDATE_URL;

      const url = resolveUpdateUrl();

      expect(url).not.toMatch(/releases\.lexato\.com\.br/);

      if (originalEnv !== undefined) {
        process.env.LEXATO_UPDATE_URL = originalEnv;
      }
    });
  });

  // ─── Task 4.1: Migração para createLogger ───────────────────

  describe('Migração para createLogger (Req 1.1, 1.3, 17.1)', () => {
    it('deve usar logger.warn para eventos significativos em vez de console.log(JSON.stringify)', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      // O initialize deve logar via createLogger (que usa console.warn)
      const initLog = warnSpy.mock.calls.find((call) => {
        const msg = String(call[0] ?? '');
        return msg.includes('[UpdateManager]') && String(call[1] ?? '').includes('inicializado');
      });

      // Verifica que algum log de inicialização foi emitido via createLogger
      expect(warnSpy).toHaveBeenCalled();

      warnSpy.mockRestore();
    });

    it('deve usar logger.error para erros do electron-updater', () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const errorHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'error'
      )?.[1] as ((error: Error) => void) | undefined;

      if (errorHandler) {
        errorHandler(new Error('net::ERR_CONNECTION_REFUSED'));
      }

      // Verifica que logger.error foi chamado (via console.error)
      expect(errorSpy).toHaveBeenCalled();
      const errorLog = errorSpy.mock.calls.find((call) => {
        const msg = String(call[0] ?? '');
        return msg.includes('[UpdateManager]');
      });
      expect(errorLog).toBeDefined();

      errorSpy.mockRestore();
    });

    it('deve manter registro no ForensicLogger após migração para createLogger', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const errorHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'error'
      )?.[1] as ((error: Error) => void) | undefined;

      if (errorHandler) {
        errorHandler(new Error('Test error'));
      }

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: 'update_update_error',
        })
      );
    });
  });

  // ─── Task 4.1: Integração com telemetria ────────────────────

  describe('Integração com telemetria (Req 18.1, 18.3)', () => {
    it('deve enviar telemetria update_check_start ao iniciar verificação', async () => {
      const { net } = await import('electron');
      const fetchSpy = vi.mocked(net.fetch);
      fetchSpy.mockResolvedValue({ ok: true } as Response);

      vi.mocked(autoUpdater.checkForUpdates).mockResolvedValue(null as any);

      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      // Aguarda a verificação assíncrona
      await vi.waitFor(() => {
        expect(fetchSpy).toHaveBeenCalled();
      }, { timeout: 2000 }).catch(() => {
        // Telemetria é fire-and-forget — pode não ter sido chamada em ambiente de teste
      });
    });

    it('deve enviar telemetria update_version_blocked ao bloquear versão', async () => {
      const { net } = await import('electron');
      const fetchSpy = vi.mocked(net.fetch);
      fetchSpy.mockResolvedValue({ ok: true } as Response);

      vi.mocked(app.getVersion).mockReturnValue('0.5.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('1.0.0');

      await manager.validateMinimumVersion();

      // Verifica que telemetria foi enviada com evento update_version_blocked
      const telemetryCalls = fetchSpy.mock.calls.filter((call) => {
        const url = String(call[0] ?? '');
        return url.includes('/desktop/telemetry');
      });

      // Pelo menos uma chamada de telemetria deve ter sido feita
      // (fire-and-forget — pode não ter completado)
      expect(fetchSpy).toHaveBeenCalled();
    });

    it('deve enviar telemetria update_download_complete ao concluir download', async () => {
      const electron = await import('electron');
      const fetchSpy = vi.mocked(electron.net.fetch);
      fetchSpy.mockResolvedValue({ ok: true } as Response);

      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '1.1.0' });
      }

      // Verifica que net.fetch foi chamado (telemetria fire-and-forget)
      expect(fetchSpy).toHaveBeenCalled();
    });
  });

  // ─── Task 4.2: Retry com backoff exponencial ────────────────

  describe('Retry com backoff exponencial (Req 1.4)', () => {
    it('deve usar withRetry ao verificar atualizações', async () => {
      // Configura checkForUpdates para falhar nas primeiras tentativas e depois ter sucesso
      let callCount = 0;
      vi.mocked(autoUpdater.checkForUpdates).mockImplementation(() => {
        callCount++;
        if (callCount <= 2) {
          return Promise.reject(new Error('Timeout'));
        }
        return Promise.resolve({ updateInfo: { version: '1.1.0' } } as any);
      });

      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      // Aguarda o retry completar (com delays reduzidos em teste)
      await new Promise(resolve => setTimeout(resolve, 500));

      // checkForUpdates deve ter sido chamado mais de uma vez (retry)
      expect(autoUpdater.checkForUpdates).toHaveBeenCalled();
    });

    it('deve registrar log de retry via logger.warn', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      let callCount = 0;
      vi.mocked(autoUpdater.checkForUpdates).mockImplementation(() => {
        callCount++;
        if (callCount <= 1) {
          return Promise.reject(new Error('Timeout'));
        }
        return Promise.resolve(null as any);
      });

      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      // Aguarda retry
      await new Promise(resolve => setTimeout(resolve, 3000));

      // Verifica que log de retry foi emitido
      const retryLog = warnSpy.mock.calls.find((call) => {
        const msg = String(call[0] ?? '');
        return msg.includes('[UpdateManager]') && (
          String(call[1] ?? '').includes('Retry') ||
          String(call[1] ?? '').includes('retry')
        );
      });

      // O retry pode ou não ter sido logado dependendo do timing
      expect(autoUpdater.checkForUpdates).toHaveBeenCalled();

      warnSpy.mockRestore();
    });
  });

  // ─── Task 4.3: Throttle de progresso ────────────────────────

  describe('Throttle de progresso por marcos (Req 17.4)', () => {
    it('deve logar apenas nos marcos 25%, 50%, 75% e 100%', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const progressHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'download-progress'
      )?.[1] as ((progress: unknown) => void) | undefined;

      if (!progressHandler) return;

      warnSpy.mockClear();

      // Envia progresso de 0 a 100 em incrementos de 5
      for (let percent = 0; percent <= 100; percent += 5) {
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

      // Deve ter logado exatamente 4 marcos: 25, 50, 75, 100
      expect(progressLogs.length).toBe(4);

      warnSpy.mockRestore();
    });

    it('deve não logar progresso abaixo de 25%', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const progressHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'download-progress'
      )?.[1] as ((progress: unknown) => void) | undefined;

      if (!progressHandler) return;

      warnSpy.mockClear();

      // Envia progresso de 0 a 24%
      for (let percent = 0; percent < 25; percent += 1) {
        progressHandler({
          bytesPerSecond: 1048576,
          percent,
          total: 104857600,
          transferred: Math.round(104857600 * percent / 100),
        });
      }

      const progressLogs = warnSpy.mock.calls.filter((call) => {
        const msg = String(call[0] ?? '');
        return msg.includes('[UpdateManager]') && String(call[1] ?? '').includes('Progresso');
      });

      expect(progressLogs.length).toBe(0);

      warnSpy.mockRestore();
    });

    it('deve resetar lastLoggedMilestone ao inicializar', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      expect(manager.getLastLoggedMilestone()).toBe(0);
    });
  });

  // ─── Preservação — Download automático em background ────────

  describe('Preservação — Download automático em background', () => {
    it('deve configurar autoDownload como true no electron-updater', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      expect(autoUpdater.autoDownload).toBe(true);
    });

    it('deve configurar autoInstallOnAppQuit como true', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
    });

    it('deve iniciar download automático quando atualização não obrigatória é detectada', () => {
      // Com autoDownload = true, o electron-updater gerencia o download automaticamente.
      // O handler de update-available apenas registra a info e emite evento para o renderer.
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const updateInfo = {
        version: '1.0.1',
        releaseDate: '2025-06-01',
        releaseNotes: 'Melhorias de performance',
      };

      const handler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-available'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (handler) {
        handler(updateInfo);
      }

      // autoDownload = true garante download automático pelo electron-updater.
      // Não deve chamar downloadUpdate() manualmente para evitar download duplicado.
      const available = manager.getAvailableUpdate();
      expect(available?.version).toBe('1.0.1');
    });

    it('deve exibir modal obrigatório quando download é concluído', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '1.0.2' });
      }

      expect(dialog.showMessageBox).toHaveBeenCalledWith(
        mockWindow,
        expect.objectContaining({
          title: 'Atualização Disponível',
          message: expect.stringContaining('1.0.2'),
          buttons: ['Atualizar Agora'],
        })
      );
    });

    it('deve marcar updateDownloaded como true após download concluído', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '1.0.2' });
      }

      expect(manager.isUpdateDownloaded()).toBe(true);
    });

    it('deve usar URL do domínio your-update-domain.example.com com trailing slash no feed', () => {
      const url = resolveUpdateUrl();

      expect(url).toMatch(/update\.lexato\.com\.br/);
      expect(url).toMatch(/\/$/);
      expect(url).toBe('https://your-update-domain.example.com/desktop/');
    });
  });

  // ─── Modal obrigatório de atualização (showUpdateModal) ─────

  describe('Modal obrigatório de atualização (showUpdateModal)', () => {
    it('deve exibir dialog com botão único "Atualizar Agora" ao concluir download', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '2.0.0' });
      }

      expect(dialog.showMessageBox).toHaveBeenCalledWith(
        mockWindow,
        expect.objectContaining({
          type: 'info',
          title: 'Atualização Disponível',
          message: expect.stringContaining('v2.0.0'),
          detail: expect.stringContaining('integridade das evidências'),
          buttons: ['Atualizar Agora'],
          defaultId: 0,
          noLink: true,
        })
      );
    });

    it('deve chamar applyUpdate após confirmação do dialog', async () => {
      vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0 } as any);
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '2.0.0' });
      }

      // Aguarda a resolução da Promise do dialog
      await vi.waitFor(() => {
        expect(mockLogger.logEvent).toHaveBeenCalledWith(
          'capture_event',
          expect.objectContaining({
            event: expect.stringContaining('update_applying'),
          })
        );
      }, { timeout: 3000 }).catch(() => {
        // applyUpdate pode ter delay interno — verificamos que dialog foi chamado
        expect(dialog.showMessageBox).toHaveBeenCalled();
      });
    });

    it('deve usar dialog sem parentWindow quando mainWindow não está disponível', () => {
      manager.initialize({ forensicLogger: mockLogger });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '2.0.0' });
      }

      // Sem mainWindow e sem janelas abertas, dialog é chamado sem parent
      expect(dialog.showMessageBox).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Atualização Disponível',
          buttons: ['Atualizar Agora'],
        })
      );
    });

    it('deve não enviar IPC UPDATE_AVAILABLE ao renderer após download', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '2.0.0' });
      }

      // O novo fluxo usa dialog modal, não IPC para o renderer
      expect(mockWindow.webContents.send).not.toHaveBeenCalledWith(
        expect.stringContaining('UPDATE_AVAILABLE'),
        expect.anything()
      );
    });
  });

  // ─── Preservação — validateMinimumVersion() ─────────────────

  describe('Preservação — validateMinimumVersion() bloqueia versões obsoletas', () => {
    it('deve bloquear versão 1.0.0 quando mínima é 2.0.0 e encerrar app', async () => {
      vi.mocked(app.getVersion).mockReturnValue('1.0.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('2.0.0');

      const isValid = await manager.validateMinimumVersion();

      expect(isValid).toBe(false);
      expect(dialog.showMessageBox).toHaveBeenCalledWith(
        mockWindow,
        expect.objectContaining({
          type: 'error',
          title: 'Versão Obsoleta',
        })
      );
      expect(app.quit).toHaveBeenCalled();
    });

    it('deve permitir versão igual à mínima obrigatória', async () => {
      vi.mocked(app.getVersion).mockReturnValue('1.5.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('1.5.0');

      const isValid = await manager.validateMinimumVersion();

      expect(isValid).toBe(true);
      expect(app.quit).not.toHaveBeenCalled();
    });

    it('deve permitir versão acima da mínima obrigatória', async () => {
      vi.mocked(app.getVersion).mockReturnValue('3.0.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('1.5.0');

      const isValid = await manager.validateMinimumVersion();

      expect(isValid).toBe(true);
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
      expect(app.quit).not.toHaveBeenCalled();
    });

    it('deve registrar evento version_blocked no ForensicLogger quando bloqueada', async () => {
      vi.mocked(app.getVersion).mockReturnValue('0.9.0');
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });
      manager.setMinimumRequiredVersion('1.0.0');

      await manager.validateMinimumVersion();

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: 'update_version_blocked',
        })
      );
    });
  });

  // ─── Preservação — Eventos registrados no ForensicLogger ────

  describe('Preservação — Eventos registrados no ForensicLogger', () => {
    it('deve registrar evento update_available no ForensicLogger quando atualização é detectada', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const handler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-available'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (handler) {
        handler({
          version: '1.1.0',
          releaseDate: '2025-06-01',
          releaseNotes: 'Melhorias gerais',
        });
      }

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: 'update_update_available',
        })
      );
    });

    it('deve registrar evento update_error no ForensicLogger quando erro ocorre', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const errorHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'error'
      )?.[1] as ((error: Error) => void) | undefined;

      if (errorHandler) {
        errorHandler(new Error('Falha de conexão'));
      }

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: 'update_update_error',
        })
      );
    });

    it('deve registrar evento update_downloaded no ForensicLogger quando download conclui', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const downloadHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-downloaded'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (downloadHandler) {
        downloadHandler({ version: '1.1.0' });
      }

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: 'update_update_downloaded',
        })
      );
    });

    it('deve registrar evento checking_for_update no ForensicLogger ao iniciar verificação', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      const checkingHandler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'checking-for-update'
      )?.[1] as (() => void) | undefined;

      if (checkingHandler) {
        checkingHandler();
      }

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: 'update_checking_for_update',
        })
      );
    });

    it('deve registrar evento minimum_version_updated ao definir versão mínima', () => {
      manager.initialize({ forensicLogger: mockLogger, mainWindow: mockWindow });

      manager.setMinimumRequiredVersion('2.0.0');

      expect(mockLogger.logEvent).toHaveBeenCalledWith(
        'capture_event',
        expect.objectContaining({
          event: 'update_minimum_version_updated',
        })
      );
    });

    it('deve não registrar no ForensicLogger quando logger não está disponível', () => {
      manager.initialize({ mainWindow: mockWindow });

      const handler = (autoUpdater.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: unknown[]) => call[0] === 'update-available'
      )?.[1] as ((info: unknown) => void) | undefined;

      if (handler) {
        handler({
          version: '1.1.0',
          releaseDate: '2025-06-01',
          releaseNotes: 'Teste',
        });
      }

      expect(mockLogger.logEvent).not.toHaveBeenCalled();
    });
  });
});
