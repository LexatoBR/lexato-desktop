// @vitest-environment jsdom
/**
 * Testes unitários — PermissionsChecklist
 *
 * Valida renderização de ícones por estado, skeleton durante isChecking,
 * e interação com botões "Abrir Configurações" e "Verificar Novamente".
 *
 * @see Tarefa 14.1, 14.2, 14.3
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PermissionsChecklist from '../../components/PermissionsChecklist';
import { usePermissionsStore } from '../../stores/permissions-store';
import type { PermissionStatus } from '../../../shared/types';

// ─── Mock do store ──────────────────────────────────────────────

const mockCheckPermissions = vi.fn();
const mockOpenSettings = vi.fn();

/**
 * Helper para configurar o estado do PermissionsStore antes de cada teste.
 * Usa setState do Zustand para injetar estado diretamente.
 */
function setPermissionsState(partial: {
  permissions?: PermissionStatus[];
  isChecking?: boolean;
  error?: string | null;
  allRequiredGranted?: boolean;
}): void {
  usePermissionsStore.setState({
    permissions: partial.permissions ?? [],
    isChecking: partial.isChecking ?? false,
    error: partial.error ?? null,
    allRequiredGranted: partial.allRequiredGranted ?? false,
    checkPermissions: mockCheckPermissions,
    openSettings: mockOpenSettings,
  });
}

// ─── Fixtures ───────────────────────────────────────────────────

const grantedPermission: PermissionStatus = {
  id: 'screen_recording',
  label: 'Gravação de Tela',
  granted: true,
  level: 'required',
  platform: 'macos',
};

const requiredPending: PermissionStatus = {
  id: 'accessibility',
  label: 'Acessibilidade',
  granted: false,
  level: 'required',
  platform: 'macos',
};

const optionalPending: PermissionStatus = {
  id: 'geolocation',
  label: 'Geolocalização',
  granted: false,
  level: 'optional',
  platform: 'macos',
};

// ─── Testes ─────────────────────────────────────────────────────

describe('PermissionsChecklist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckPermissions.mockResolvedValue(undefined);
    mockOpenSettings.mockResolvedValue(undefined);
    // Reset para estado limpo
    setPermissionsState({});
  });

  // ─── 14.1: Ícones corretos por estado ───────────────────────

  describe('renderiza ícones corretos por estado', () => {
    it('exibe CheckCircle2 para permissão concedida', () => {
      setPermissionsState({
        permissions: [grantedPermission],
      });

      render(<PermissionsChecklist />);

      const item = screen.getByLabelText(/Gravação de Tela: Concedida/i);
      expect(item).toBeDefined();
      // Não deve ter botão "Abrir Configurações" para permissão concedida
      expect(item.querySelector('button')).toBeNull();
    });

    it('exibe XCircle para permissão obrigatória pendente', () => {
      setPermissionsState({
        permissions: [requiredPending],
      });

      render(<PermissionsChecklist />);

      const item = screen.getByLabelText(/Acessibilidade: Obrigatória/i);
      expect(item).toBeDefined();
      // Deve ter botão "Abrir Configurações"
      expect(screen.getByLabelText(/Abrir configurações para Acessibilidade/i)).toBeDefined();
    });

    it('exibe AlertCircle para permissão opcional pendente', () => {
      setPermissionsState({
        permissions: [optionalPending],
      });

      render(<PermissionsChecklist />);

      const item = screen.getByLabelText(/Geolocalização: Opcional/i);
      expect(item).toBeDefined();
      expect(screen.getByLabelText(/Abrir configurações para Geolocalização/i)).toBeDefined();
    });

    it('renderiza múltiplas permissões com estados mistos', () => {
      setPermissionsState({
        permissions: [grantedPermission, requiredPending, optionalPending],
      });

      render(<PermissionsChecklist />);

      expect(screen.getByLabelText(/Gravação de Tela: Concedida/i)).toBeDefined();
      expect(screen.getByLabelText(/Acessibilidade: Obrigatória/i)).toBeDefined();
      expect(screen.getByLabelText(/Geolocalização: Opcional/i)).toBeDefined();
    });
  });

  // ─── 14.2: Skeleton durante isChecking ────────────────────────

  describe('exibe skeleton durante isChecking', () => {
    it('mostra skeleton quando isChecking=true e permissions vazio', () => {
      setPermissionsState({
        isChecking: true,
        permissions: [],
      });

      render(<PermissionsChecklist />);

      expect(screen.getByLabelText(/Verificando permissões/i)).toBeDefined();
      expect(screen.getByText(/Verificando permissões/i)).toBeDefined();
    });

    it('não mostra skeleton quando isChecking=true mas já tem permissões', () => {
      setPermissionsState({
        isChecking: true,
        permissions: [grantedPermission],
      });

      render(<PermissionsChecklist />);

      // Deve mostrar a lista, não o skeleton
      expect(screen.getByLabelText(/Gravação de Tela: Concedida/i)).toBeDefined();
      expect(screen.queryByText(/Verificando permissões/i)).toBeNull();
    });
  });

  // ─── 14.3: Botão "Abrir Configurações" invoca openSettings ───

  describe('botão "Abrir Configurações" invoca openSettings', () => {
    it('chama openSettings com o permissionId correto ao clicar', async () => {
      const user = userEvent.setup();

      setPermissionsState({
        permissions: [requiredPending],
      });

      render(<PermissionsChecklist />);

      const btn = screen.getByLabelText(/Abrir configurações para Acessibilidade/i);
      await user.click(btn);

      expect(mockOpenSettings).toHaveBeenCalledWith('accessibility');
      expect(mockOpenSettings).toHaveBeenCalledTimes(1);
    });

    it('botão "Verificar Novamente" invoca checkPermissions', async () => {
      const user = userEvent.setup();

      setPermissionsState({
        permissions: [requiredPending],
      });

      render(<PermissionsChecklist captureType="video" />);

      const btn = screen.getByLabelText(/Verificar permissões novamente/i);
      await user.click(btn);

      // checkPermissions é chamado no mount + no clique
      expect(mockCheckPermissions).toHaveBeenCalledWith('video');
    });
  });
});
