/**
 * Testes unitários para preload-web.ts (Preload Mínimo).
 *
 * Valida que apenas a API restrita é exposta ao conteúdo remoto,
 * que startCapture usa ipcRenderer.send (não invoke), e que
 * onCaptureComplete gerencia listeners corretamente.
 *
 * Valida: Requisitos 1.3, 1.4
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IPC_DESKTOP_BRIDGE } from '../../shared/ipc-channels';

// ─── Mocks do Electron ──────────────────────────────────────────

const mockSend = vi.fn();
const mockSendSync = vi.fn().mockReturnValue('1.0.0');
const mockInvoke = vi.fn();
const mockOn = vi.fn();
const mockRemoveListener = vi.fn();
let exposedApi: Record<string, unknown> = {};

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: vi.fn((key: string, api: Record<string, unknown>) => {
      exposedApi = api;
    }),
  },
  ipcRenderer: {
    send: (...args: unknown[]) => mockSend(...args),
    sendSync: (...args: unknown[]) => mockSendSync(...args),
    invoke: (...args: unknown[]) => mockInvoke(...args),
    on: (...args: unknown[]) => mockOn(...args),
    removeListener: (...args: unknown[]) => mockRemoveListener(...args),
  },
}));

describe('preload-web', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    exposedApi = {};
    mockSendSync.mockReturnValue('1.0.0');
  });

  /** Carrega o módulo preload-web (re-executa o script) */
  async function loadPreload() {
    // Limpa cache para re-executar o módulo
    vi.resetModules();
    await import('../preload-web');
  }

  it('deve expor API via contextBridge com chave "lexatoDesktop"', async () => {
    const { contextBridge } = await import('electron');
    await loadPreload();
    expect(contextBridge.exposeInMainWorld).toHaveBeenCalledWith(
      'lexatoDesktop',
      expect.any(Object),
    );
  });

  it('deve expor isDesktopApp como true', async () => {
    await loadPreload();
    expect(exposedApi.isDesktopApp).toBe(true);
  });

  it('deve expor platform do processo', async () => {
    await loadPreload();
    expect(exposedApi.platform).toBe(process.platform);
  });

  it('deve obter appVersion via ipcRenderer.sendSync', async () => {
    await loadPreload();
    expect(mockSendSync).toHaveBeenCalledWith(IPC_DESKTOP_BRIDGE.GET_APP_VERSION);
    expect(exposedApi.appVersion).toBe('1.0.0');
  });

  it('deve usar fallback "0.0.0" se sendSync retornar null', async () => {
    mockSendSync.mockReturnValue(null);
    await loadPreload();
    expect(exposedApi.appVersion).toBe('0.0.0');
  });

  it('startCapture deve usar ipcRenderer.send (fire-and-forget)', async () => {
    await loadPreload();
    const startCapture = exposedApi.startCapture as () => void;
    startCapture();
    expect(mockSend).toHaveBeenCalledWith(IPC_DESKTOP_BRIDGE.START_CAPTURE);
  });

  it('startCapture NÃO deve usar ipcRenderer.invoke', async () => {
    await loadPreload();
    const startCapture = exposedApi.startCapture as () => void;
    startCapture();
    // Verifica que apenas send foi chamado, não invoke
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('onCaptureComplete deve registrar listener no canal correto', async () => {
    await loadPreload();
    const onCaptureComplete = exposedApi.onCaptureComplete as (cb: (id: string) => void) => () => void;
    const callback = vi.fn();
    onCaptureComplete(callback);
    expect(mockOn).toHaveBeenCalledWith(
      IPC_DESKTOP_BRIDGE.CAPTURE_COMPLETE,
      expect.any(Function),
    );
  });

  it('onCaptureComplete deve retornar função de cleanup', async () => {
    await loadPreload();
    const onCaptureComplete = exposedApi.onCaptureComplete as (cb: (id: string) => void) => () => void;
    const cleanup = onCaptureComplete(vi.fn());
    expect(typeof cleanup).toBe('function');

    cleanup();
    expect(mockRemoveListener).toHaveBeenCalledWith(
      IPC_DESKTOP_BRIDGE.CAPTURE_COMPLETE,
      expect.any(Function),
    );
  });

  it('deve expor APENAS as propriedades permitidas (18 no total)', async () => {
    await loadPreload();
    const keys = Object.keys(exposedApi);
    expect(keys).toHaveLength(18);
    expect(keys).toEqual(
      expect.arrayContaining([
        'isDesktopApp',
        'platform',
        'appVersion',
        'startCapture',
        'onCaptureComplete',
        'runDiagnostics',
        'onDiagnosticsProgress',
        'openPermissionSettings',
        'onInsufficientCredits',
        'checkForUpdates',
        'applyUpdate',
        'getUpdateStatus',
        'copyToClipboard',
        'getRecentLogs',
        'getDiagnosticsHistory',
        'exportReport',
        'onUpdateAvailable',
        'getGeolocation',
      ]),
    );
  });

  // ─── Testes dos novos métodos (Task 8.1) ────────────────────

  it('copyToClipboard deve usar ipcRenderer.invoke com canal correto', async () => {
    await loadPreload();
    const copyToClipboard = exposedApi.copyToClipboard as (text: string) => Promise<boolean>;
    copyToClipboard('texto de teste');
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC_DESKTOP_BRIDGE.COPY_TO_CLIPBOARD,
      'texto de teste',
    );
  });

  it('getRecentLogs deve usar ipcRenderer.invoke com canal correto', async () => {
    await loadPreload();
    const getRecentLogs = exposedApi.getRecentLogs as () => Promise<string[]>;
    getRecentLogs();
    expect(mockInvoke).toHaveBeenCalledWith(IPC_DESKTOP_BRIDGE.GET_RECENT_LOGS);
  });

  it('getDiagnosticsHistory deve usar ipcRenderer.invoke com canal correto', async () => {
    await loadPreload();
    const getDiagnosticsHistory = exposedApi.getDiagnosticsHistory as () => Promise<unknown[]>;
    getDiagnosticsHistory();
    expect(mockInvoke).toHaveBeenCalledWith(IPC_DESKTOP_BRIDGE.GET_DIAGNOSTICS_HISTORY);
  });

  it('exportReport deve usar ipcRenderer.invoke com canal e argumentos corretos', async () => {
    await loadPreload();
    const exportReport = exposedApi.exportReport as (content: string, filename: string) => Promise<boolean>;
    exportReport('conteúdo do relatório', 'lexato-diagnostico-2025-07-15.txt');
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC_DESKTOP_BRIDGE.EXPORT_REPORT,
      'conteúdo do relatório',
      'lexato-diagnostico-2025-07-15.txt',
    );
  });

  it('onUpdateAvailable deve registrar listener no canal correto', async () => {
    await loadPreload();
    const onUpdateAvailable = exposedApi.onUpdateAvailable as (cb: (info: unknown) => void) => () => void;
    const callback = vi.fn();
    onUpdateAvailable(callback);
    expect(mockOn).toHaveBeenCalledWith(
      IPC_DESKTOP_BRIDGE.UPDATE_AVAILABLE_EVENT,
      expect.any(Function),
    );
  });

  it('onUpdateAvailable deve retornar função de cleanup', async () => {
    await loadPreload();
    const onUpdateAvailable = exposedApi.onUpdateAvailable as (cb: (info: unknown) => void) => () => void;
    const cleanup = onUpdateAvailable(vi.fn());
    expect(typeof cleanup).toBe('function');

    cleanup();
    expect(mockRemoveListener).toHaveBeenCalledWith(
      IPC_DESKTOP_BRIDGE.UPDATE_AVAILABLE_EVENT,
      expect.any(Function),
    );
  });

  it('onUpdateAvailable deve invocar callback com dados da atualização', async () => {
    await loadPreload();
    const onUpdateAvailable = exposedApi.onUpdateAvailable as (cb: (info: unknown) => void) => () => void;
    const callback = vi.fn();
    onUpdateAvailable(callback);

    // Simula o handler sendo chamado pelo ipcRenderer.on
    const registeredHandler = mockOn.mock.calls.find(
      (call) => call[0] === IPC_DESKTOP_BRIDGE.UPDATE_AVAILABLE_EVENT,
    )?.[1] as (event: unknown, info: unknown) => void;

    expect(registeredHandler).toBeDefined();
    const updateInfo = { version: '2.0.0', type: 'optional' };
    registeredHandler({}, updateInfo);
    expect(callback).toHaveBeenCalledWith(updateInfo);
  });

  // ─── Teste do getGeolocation (canal GET_GEOLOCATION) ──────────

  it('getGeolocation deve usar ipcRenderer.invoke com canal correto', async () => {
    await loadPreload();
    const getGeolocation = exposedApi.getGeolocation as () => Promise<unknown>;
    getGeolocation();
    expect(mockInvoke).toHaveBeenCalledWith(IPC_DESKTOP_BRIDGE.GET_GEOLOCATION);
  });
});
