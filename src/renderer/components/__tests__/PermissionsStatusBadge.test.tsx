// @vitest-environment jsdom
/**
 * Testes unitários — PermissionsStatusBadge
 *
 * Valida renderização condicional do badge:
 * - Todas concedidas: badge verde discreto
 * - Pendências: alerta inline vermelho
 * - Carregando: indicador de loading
 *
 * @see Refatoração UX — Permissões na pré-captura
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PermissionsStatusBadge from '../../components/PermissionsStatusBadge';
import { usePermissionsStore } from '../../stores/permissions-store';
import type { PermissionStatus } from '../../../shared/types';

// ─── Fixtures ───────────────────────────────────────────────────

const allGranted: PermissionStatus[] = [
  { id: 'screen_recording', label: 'Gravação de Tela', granted: true, level: 'required', platform: 'macos' },
  { id: 'accessibility', label: 'Acessibilidade', granted: true, level: 'required', platform: 'macos' },
  { id: 'notifications', label: 'Notificações', granted: true, level: 'optional', platform: 'macos' },
];

const withPending: PermissionStatus[] = [
  { id: 'screen_recording', label: 'Gravação de Tela', granted: true, level: 'required', platform: 'macos' },
  { id: 'accessibility', label: 'Acessibilidade', granted: false, level: 'required', platform: 'macos' },
  { id: 'notifications', label: 'Notificações', granted: false, level: 'optional', platform: 'macos' },
];

// ─── Setup ──────────────────────────────────────────────────────

function setStore(partial: {
  permissions?: PermissionStatus[];
  isChecking?: boolean;
  allRequiredGranted?: boolean;
}): void {
  usePermissionsStore.setState({
    permissions: partial.permissions ?? [],
    isChecking: partial.isChecking ?? false,
    error: null,
    allRequiredGranted: partial.allRequiredGranted ?? false,
    checkPermissions: vi.fn().mockResolvedValue(undefined),
    openSettings: vi.fn().mockResolvedValue(undefined),
    reset: vi.fn(),
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('PermissionsStatusBadge', () => {
  const mockOnOpenSheet = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    setStore({});
  });

  it('exibe indicador de loading quando isChecking e sem permissões', () => {
    setStore({ isChecking: true, permissions: [] });

    render(<PermissionsStatusBadge onOpenSheet={mockOnOpenSheet} />);

    expect(screen.getByText(/Verificando permissões/i)).toBeDefined();
  });

  it('exibe badge verde quando todas as permissões obrigatórias estão concedidas', () => {
    setStore({ permissions: allGranted, allRequiredGranted: true });

    render(<PermissionsStatusBadge onOpenSheet={mockOnOpenSheet} />);

    expect(screen.getByText(/Permissões do sistema verificadas/i)).toBeDefined();
  });

  it('exibe alerta vermelho quando há permissões obrigatórias pendentes', () => {
    setStore({ permissions: withPending, allRequiredGranted: false });

    render(<PermissionsStatusBadge onOpenSheet={mockOnOpenSheet} />);

    expect(screen.getByText(/1 permissão obrigatória pendente/i)).toBeDefined();
    expect(screen.getByText(/Resolva antes de iniciar a captura/i)).toBeDefined();
  });

  it('chama onOpenSheet ao clicar no badge verde', async () => {
    const user = userEvent.setup();
    setStore({ permissions: allGranted, allRequiredGranted: true });

    render(<PermissionsStatusBadge onOpenSheet={mockOnOpenSheet} />);

    const btn = screen.getByRole('button');
    await user.click(btn);

    expect(mockOnOpenSheet).toHaveBeenCalledTimes(1);
  });

  it('chama onOpenSheet ao clicar no alerta vermelho', async () => {
    const user = userEvent.setup();
    setStore({ permissions: withPending, allRequiredGranted: false });

    render(<PermissionsStatusBadge onOpenSheet={mockOnOpenSheet} />);

    const btn = screen.getByRole('button');
    await user.click(btn);

    expect(mockOnOpenSheet).toHaveBeenCalledTimes(1);
  });

  it('exibe contagem correta de permissões pendentes no plural', () => {
    const twoPending: PermissionStatus[] = [
      { id: 'screen_recording', label: 'Gravação de Tela', granted: false, level: 'required', platform: 'macos' },
      { id: 'accessibility', label: 'Acessibilidade', granted: false, level: 'required', platform: 'macos' },
    ];
    setStore({ permissions: twoPending, allRequiredGranted: false });

    render(<PermissionsStatusBadge onOpenSheet={mockOnOpenSheet} />);

    expect(screen.getByText(/2 permissões obrigatórias pendentes/i)).toBeDefined();
  });
});
