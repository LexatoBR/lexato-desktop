/**
 * Testes unitários para o PermissionsStore (Zustand).
 *
 * Testa ciclo de verificação de permissões, tratamento de erros IPC,
 * chamada a openSettings e reset de estado.
 *
 * @see Requisitos 5.1-5.6, 10.7
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { usePermissionsStore } from '../permissions-store';
import type { IpcResult, PermissionsCheckResult } from '../../../shared/types';

// ─── Mock do window.lexatoAPI.permissions ────────────────────────

const mockCheck = vi.fn<() => Promise<IpcResult<PermissionsCheckResult>>>();
const mockOpenSettings = vi.fn<() => Promise<IpcResult<void>>>();

// Configura window.lexatoAPI antes dos testes
beforeEach(() => {
  (globalThis as Record<string, unknown>).window = {
    lexatoAPI: {
      permissions: {
        check: mockCheck,
        openSettings: mockOpenSettings,
        checkOnboardingNeeded: vi.fn(),
        setOnboardingCompleted: vi.fn(),
      },
    },
  };
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

// ─── Dados de teste ─────────────────────────────────────────────

const successResult: IpcResult<PermissionsCheckResult> = {
  success: true,
  data: {
    permissions: [
      { id: 'screen_recording', label: 'Gravação de Tela', granted: true, level: 'required', platform: 'macos' },
      { id: 'accessibility', label: 'Acessibilidade', granted: true, level: 'required', platform: 'macos' },
      { id: 'notifications', label: 'Notificações', granted: true, level: 'optional', platform: 'macos' },
    ],
    requiredPending: [],
    optionalPending: [],
    allRequiredGranted: true,
  },
};

const failureResult: IpcResult<PermissionsCheckResult> = {
  success: false,
  error: { code: 'PERMISSIONS_CHECK_FAILED', message: 'Falha ao verificar permissões' },
};

// ─── Testes ─────────────────────────────────────────────────────

describe('PermissionsStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset do store para estado inicial entre testes
    usePermissionsStore.setState({
      permissions: [],
      isChecking: false,
      error: null,
      allRequiredGranted: false,
    });
  });

  describe('checkPermissions', () => {
    it('deve atualizar permissions e allRequiredGranted com sucesso', async () => {
      mockCheck.mockResolvedValueOnce(successResult);

      await usePermissionsStore.getState().checkPermissions();

      const state = usePermissionsStore.getState();
      expect(state.permissions).toHaveLength(3);
      expect(state.allRequiredGranted).toBe(true);
      expect(state.isChecking).toBe(false);
      expect(state.error).toBeNull();
    });

    it('deve definir isChecking como true durante a chamada IPC', async () => {
      // Cria uma promise que podemos controlar para verificar estado intermediário
      let resolveCheck!: (value: IpcResult<PermissionsCheckResult>) => void;
      const pendingPromise = new Promise<IpcResult<PermissionsCheckResult>>((resolve) => {
        resolveCheck = resolve;
      });
      mockCheck.mockReturnValueOnce(pendingPromise);

      const checkPromise = usePermissionsStore.getState().checkPermissions();

      // Estado intermediário: isChecking deve ser true
      expect(usePermissionsStore.getState().isChecking).toBe(true);

      // Resolve a promise
      resolveCheck(successResult);
      await checkPromise;

      // Estado final: isChecking deve ser false
      expect(usePermissionsStore.getState().isChecking).toBe(false);
    });

    it('deve propagar captureType ao IPC', async () => {
      mockCheck.mockResolvedValueOnce(successResult);

      await usePermissionsStore.getState().checkPermissions('video');

      expect(mockCheck).toHaveBeenCalledWith('video');
    });

    it('deve armazenar erro quando IPC retorna success: false', async () => {
      mockCheck.mockResolvedValueOnce(failureResult);

      await usePermissionsStore.getState().checkPermissions();

      const state = usePermissionsStore.getState();
      expect(state.error).toBe('Falha ao verificar permissões');
      expect(state.isChecking).toBe(false);
      // Permissões anteriores devem ser mantidas (não sobrescritas)
      expect(state.permissions).toHaveLength(0);
    });

    it('deve tratar exceção inesperada do IPC', async () => {
      mockCheck.mockRejectedValueOnce(new Error('Conexão IPC perdida'));

      await usePermissionsStore.getState().checkPermissions();

      const state = usePermissionsStore.getState();
      expect(state.error).toBe('Conexão IPC perdida');
      expect(state.isChecking).toBe(false);
    });

    it('deve limpar erro anterior ao iniciar nova verificação', async () => {
      // Primeiro: erro
      mockCheck.mockResolvedValueOnce(failureResult);
      await usePermissionsStore.getState().checkPermissions();
      expect(usePermissionsStore.getState().error).not.toBeNull();

      // Segundo: sucesso — erro deve ser limpo
      mockCheck.mockResolvedValueOnce(successResult);
      await usePermissionsStore.getState().checkPermissions();
      expect(usePermissionsStore.getState().error).toBeNull();
    });
  });

  describe('openSettings', () => {
    it('deve invocar IPC com permissionId correto', async () => {
      mockOpenSettings.mockResolvedValueOnce({ success: true });

      await usePermissionsStore.getState().openSettings('screen_recording');

      expect(mockOpenSettings).toHaveBeenCalledWith('screen_recording');
    });

    it('não deve propagar erro ao estado (melhor esforço)', async () => {
      mockOpenSettings.mockRejectedValueOnce(new Error('Falha ao abrir configurações'));

      // Não deve lançar exceção
      await usePermissionsStore.getState().openSettings('screen_recording');

      expect(usePermissionsStore.getState().error).toBeNull();
    });
  });

  describe('reset', () => {
    it('deve limpar estado para valores iniciais', async () => {
      // Popula o store com dados
      mockCheck.mockResolvedValueOnce(successResult);
      await usePermissionsStore.getState().checkPermissions();
      expect(usePermissionsStore.getState().permissions).toHaveLength(3);

      // Reset
      usePermissionsStore.getState().reset();

      const state = usePermissionsStore.getState();
      expect(state.permissions).toHaveLength(0);
      expect(state.isChecking).toBe(false);
      expect(state.error).toBeNull();
      expect(state.allRequiredGranted).toBe(false);
    });
  });
});
