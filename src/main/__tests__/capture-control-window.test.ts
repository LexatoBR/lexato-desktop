/**
 * Testes unitários para CaptureControlWindowManager.
 *
 * Testa criação do BrowserWindow com propriedades corretas,
 * setContentProtection, updateState via IPC, destroy com cleanup
 * de listeners e tratamento do evento close.
 *
 * @see Requisitos 3A.1–3A.12
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos ───────────────────────────────────────────

// Usa vi.hoisted para garantir que os mocks estão disponíveis antes do hoisting
const {
  mockWebContentsSend,
  mockLoadFile,
  mockShow,
  mockDestroy,
  mockIsDestroyed,
  mockSetContentProtection,
  mockSetAlwaysOnTop,
  mockSetPosition,
  mockRemoveAllListeners,
  mockIpcMainOn,
  mockIpcMainRemoveListener,
  mockShowMessageBoxSync,
  closeHandlerRef,
} = vi.hoisted(() => {
  const _mockWebContentsSend = vi.fn();
  const _mockLoadFile = vi.fn().mockResolvedValue(undefined);
  const _mockShow = vi.fn();
  const _mockDestroy = vi.fn();
  const _mockIsDestroyed = vi.fn().mockReturnValue(false);
  const _mockSetContentProtection = vi.fn();
  const _mockSetAlwaysOnTop = vi.fn();
  const _mockSetPosition = vi.fn();
  const _mockRemoveAllListeners = vi.fn();
  const _mockIpcMainOn = vi.fn();
  const _mockIpcMainRemoveListener = vi.fn();
  const _mockShowMessageBoxSync = vi.fn().mockReturnValue(0);
  const _closeHandlerRef = { current: null as ((event: { preventDefault: () => void }) => void) | null };

  return {
    mockWebContentsSend: _mockWebContentsSend,
    mockLoadFile: _mockLoadFile,
    mockShow: _mockShow,
    mockDestroy: _mockDestroy,
    mockIsDestroyed: _mockIsDestroyed,
    mockSetContentProtection: _mockSetContentProtection,
    mockSetAlwaysOnTop: _mockSetAlwaysOnTop,
    mockSetPosition: _mockSetPosition,
    mockRemoveAllListeners: _mockRemoveAllListeners,
    mockIpcMainOn: _mockIpcMainOn,
    mockIpcMainRemoveListener: _mockIpcMainRemoveListener,
    mockShowMessageBoxSync: _mockShowMessageBoxSync,
    closeHandlerRef: _closeHandlerRef,
  };
});

vi.mock('electron', () => {
  // Cria uma classe mock que funciona com `new`
  const BrowserWindowMock = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.webContents = { send: mockWebContentsSend };
    this.loadFile = mockLoadFile;
    this.show = mockShow;
    this.destroy = mockDestroy;
    this.isDestroyed = mockIsDestroyed;
    this.setContentProtection = mockSetContentProtection;
    this.setAlwaysOnTop = mockSetAlwaysOnTop;
    this.setPosition = mockSetPosition;
    this.removeAllListeners = mockRemoveAllListeners;
    this.on = vi.fn().mockImplementation((event: string, handler: (...args: unknown[]) => void) => {
      if (event === 'close') {
        closeHandlerRef.current = handler as (event: { preventDefault: () => void }) => void;
      }
      return this;
    });
    return this;
  });

  return {
    BrowserWindow: BrowserWindowMock,
    screen: {
      getPrimaryDisplay: () => ({
        workAreaSize: { width: 1920, height: 1080 },
      }),
    },
    ipcMain: {
      on: (...args: unknown[]) => mockIpcMainOn(...args),
      removeListener: (...args: unknown[]) => mockIpcMainRemoveListener(...args),
    },
    dialog: {
      showMessageBoxSync: (...args: unknown[]) => mockShowMessageBoxSync(...args),
    },
  };
});

// Mock do observability-logger
vi.mock('../observability-logger', () => ({
  createObservabilityLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue({ operationName: 'test', startTime: Date.now(), context: {} }),
    endOperation: vi.fn(),
    withContext: vi.fn(),
  }),
}));

import { BrowserWindow } from 'electron';
import {
  CaptureControlWindowManager,
  type CaptureControlState,
  type ControlWindowAction,
} from '../capture-control-window';
import { IPC_CONTROL_WINDOW } from '../../shared/ipc-channels';

// ─── Testes ─────────────────────────────────────────────────────

describe('CaptureControlWindowManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closeHandlerRef.current = null;
    mockIsDestroyed.mockReturnValue(false);
  });

  // ─── create() ─────────────────────────────────────────────────

  describe('create()', () => {
    it('deve criar BrowserWindow com propriedades corretas', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      expect(BrowserWindow).toHaveBeenCalledWith(
        expect.objectContaining({
          width: 420,
          height: 140,
          alwaysOnTop: true,
          frame: false,
          resizable: false,
          skipTaskbar: true,
          hasShadow: true,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          show: false,
          backgroundColor: '#0D0F11',
          webPreferences: expect.objectContaining({
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
          }),
        }),
      );
    });

    it('deve chamar setContentProtection(true) após criação', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      expect(mockSetContentProtection).toHaveBeenCalledWith(true);
    });

    it('deve configurar nível floating via setAlwaysOnTop', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      expect(mockSetAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
    });

    it('deve posicionar no canto inferior direito da tela', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      // Tela 1920x1080, janela 420x140, margem 20
      expect(mockSetPosition).toHaveBeenCalledWith(
        1920 - 420 - 20,
        1080 - 140 - 20,
      );
    });

    it('deve carregar arquivo HTML e exibir janela', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      expect(mockLoadFile).toHaveBeenCalled();
      expect(mockShow).toHaveBeenCalled();
    });

    it('deve retornar isAlive() true após criação', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      expect(manager.isAlive()).toBe(true);
    });
  });

  // ─── setContentProtection ─────────────────────────────────────

  describe('setContentProtection', () => {
    it('deve ser chamado com true imediatamente após criação', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      // Verifica que setContentProtection foi chamado antes de loadFile
      const setContentProtectionOrder = mockSetContentProtection.mock.invocationCallOrder[0];
      const loadFileOrder = mockLoadFile.mock.invocationCallOrder[0];

      expect(setContentProtectionOrder).toBeLessThan(loadFileOrder);
    });
  });

  // ─── updateState() ────────────────────────────────────────────

  describe('updateState()', () => {
    it('deve enviar estado via IPC para a janela de controle', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      const state: CaptureControlState = {
        duration: 120,
        windowStatus: 'visible',
        networkConnections: 5,
        isRecording: true,
        isPaused: false,
      };

      manager.updateState(state);

      expect(mockWebContentsSend).toHaveBeenCalledWith(
        IPC_CONTROL_WINDOW.CONTROL_WINDOW_UPDATE_STATE,
        state,
      );
    });

    it('não deve enviar estado quando janela não existe', () => {
      const manager = new CaptureControlWindowManager();

      const state: CaptureControlState = {
        duration: 0,
        windowStatus: 'visible',
        networkConnections: 0,
        isRecording: false,
        isPaused: false,
      };

      // Não deve lançar erro
      manager.updateState(state);
      expect(mockWebContentsSend).not.toHaveBeenCalled();
    });

    it('não deve enviar estado quando janela foi destruída', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      mockIsDestroyed.mockReturnValue(true);

      const state: CaptureControlState = {
        duration: 60,
        windowStatus: 'minimized',
        networkConnections: 3,
        isRecording: true,
        isPaused: false,
      };

      manager.updateState(state);
      expect(mockWebContentsSend).not.toHaveBeenCalled();
    });
  });

  // ─── destroy() ────────────────────────────────────────────────

  describe('destroy()', () => {
    it('deve destruir janela e limpar listeners IPC', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      // Registra callback de ação para criar listener IPC
      manager.onAction(vi.fn());

      manager.destroy();

      expect(mockRemoveAllListeners).toHaveBeenCalledWith('close');
      expect(mockDestroy).toHaveBeenCalled();
      expect(mockIpcMainRemoveListener).toHaveBeenCalledWith(
        IPC_CONTROL_WINDOW.CONTROL_WINDOW_ACTION,
        expect.any(Function),
      );
    });

    it('deve retornar isAlive() false após destroy', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      // Simula que destroy() seta window = null
      manager.destroy();

      expect(manager.isAlive()).toBe(false);
    });

    it('deve ser seguro chamar destroy sem janela criada', () => {
      const manager = new CaptureControlWindowManager();

      // Não deve lançar erro
      manager.destroy();
      expect(manager.isAlive()).toBe(false);
    });

    it('deve ser seguro chamar destroy múltiplas vezes', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      manager.destroy();

      // Segunda chamada com janela já destruída
      mockIsDestroyed.mockReturnValue(true);
      manager.destroy();

      // Não deve lançar erro
      expect(manager.isAlive()).toBe(false);
    });
  });

  // ─── onAction() ───────────────────────────────────────────────

  describe('onAction()', () => {
    it('deve registrar listener IPC para ações da janela de controle', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      const callback = vi.fn();
      manager.onAction(callback);

      expect(mockIpcMainOn).toHaveBeenCalledWith(
        IPC_CONTROL_WINDOW.CONTROL_WINDOW_ACTION,
        expect.any(Function),
      );
    });

    it('deve invocar callback quando ação é recebida via IPC', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      const callback = vi.fn();
      manager.onAction(callback);

      // Simula recebimento de ação via IPC
      const ipcHandler = mockIpcMainOn.mock.calls.find(
        (call: unknown[]) => call[0] === IPC_CONTROL_WINDOW.CONTROL_WINDOW_ACTION,
      )?.[1] as (event: unknown, action: ControlWindowAction) => void;

      expect(ipcHandler).toBeDefined();
      ipcHandler({}, 'finish');

      expect(callback).toHaveBeenCalledWith('finish');
    });
  });

  // ─── Tratamento de evento close ───────────────────────────────

  describe('tratamento de evento close', () => {
    it('deve prevenir fechamento padrão e exibir confirmação', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      const callback = vi.fn();
      manager.onAction(callback);

      // Simula evento close
      const preventDefault = vi.fn();
      mockShowMessageBoxSync.mockReturnValue(0); // "Continuar gravando"

      if (closeHandlerRef.current) {
        closeHandlerRef.current({ preventDefault });
      }

      expect(preventDefault).toHaveBeenCalled();
      expect(mockShowMessageBoxSync).toHaveBeenCalled();
    });

    it('deve invocar callback cancel quando usuário confirma cancelamento', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      const callback = vi.fn();
      manager.onAction(callback);

      // Simula evento close com confirmação de cancelamento
      const preventDefault = vi.fn();
      mockShowMessageBoxSync.mockReturnValue(1); // "Cancelar captura"

      if (closeHandlerRef.current) {
        closeHandlerRef.current({ preventDefault });
      }

      expect(callback).toHaveBeenCalledWith('cancel');
    });

    it('não deve invocar callback quando usuário escolhe continuar', async () => {
      const manager = new CaptureControlWindowManager();
      await manager.create();

      const callback = vi.fn();
      manager.onAction(callback);

      // Simula evento close com escolha de continuar
      const preventDefault = vi.fn();
      mockShowMessageBoxSync.mockReturnValue(0); // "Continuar gravando"

      if (closeHandlerRef.current) {
        closeHandlerRef.current({ preventDefault });
      }

      expect(callback).not.toHaveBeenCalled();
    });
  });
});
