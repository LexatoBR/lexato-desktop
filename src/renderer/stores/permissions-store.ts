/**
 * PermissionsStore — Estado de permissões do SO no renderer process via Zustand.
 *
 * Comunica com o main process via IPC (window.lexatoAPI.permissions).
 * Gerencia verificação de permissões filtrada por tipo de captura,
 * abertura de configurações do SO e reset de estado.
 *
 * @see Design — Seção 7 (PermissionsStore)
 */
import { create } from 'zustand';
import type { CaptureType, PermissionId, PermissionStatus } from '../../shared/types';

// ─── Tipos ──────────────────────────────────────────────────────

/** Estado e ações do PermissionsStore */
export interface PermissionsState {
  /** Lista de permissões verificadas */
  permissions: PermissionStatus[];
  /** Indica se uma verificação está em andamento */
  isChecking: boolean;
  /** Mensagem de erro da última operação IPC */
  error: string | null;
  /** true se todas as permissões obrigatórias foram concedidas */
  allRequiredGranted: boolean;

  /**
   * Verifica permissões do SO, filtradas por tipo de captura.
   * Define `isChecking = true` durante a chamada IPC e atualiza
   * `permissions` e `allRequiredGranted` com o resultado.
   *
   * @param captureType - Tipo de captura para filtrar permissões.
   *   Se omitido, retorna TODAS as permissões da plataforma.
   */
  checkPermissions: (captureType?: CaptureType) => Promise<void>;

  /**
   * Abre configurações do SO para a permissão especificada.
   * Não altera estado local — o usuário deve clicar "Verificar Novamente" após conceder.
   *
   * @param permissionId - Identificador da permissão a configurar
   */
  openSettings: (permissionId: PermissionId) => Promise<void>;

  /**
   * Limpa estado para valores iniciais.
   * Útil ao desmontar componentes que consomem este store.
   */
  reset: () => void;
}

// ─── Estado Inicial ─────────────────────────────────────────────

const initialState = {
  permissions: [] as PermissionStatus[],
  isChecking: false,
  error: null as string | null,
  allRequiredGranted: false,
};

// ─── Store Zustand ──────────────────────────────────────────────

export const usePermissionsStore = create<PermissionsState>((set) => ({
  ...initialState,

  checkPermissions: async (captureType?: CaptureType) => {
    set({ isChecking: true, error: null });

    try {
      const result = await window.lexatoAPI.permissions.check(captureType);

      if (result.success && result.data) {
        set({
          permissions: result.data.permissions,
          allRequiredGranted: result.data.allRequiredGranted,
          isChecking: false,
        });
      } else {
        // IPC retornou success: false — armazena erro, mantém permissions anterior
        set({
          error: result.error?.message ?? 'Erro ao verificar permissões',
          isChecking: false,
        });
      }
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : 'Erro inesperado ao verificar permissões',
        isChecking: false,
      });
    }
  },

  openSettings: async (permissionId: PermissionId) => {
    try {
      await window.lexatoAPI.permissions.openSettings(permissionId);
    } catch {
      // Melhor esforço — não propaga erro ao estado
    }
  },

  reset: () => {
    set({ ...initialState });
  },
}));
