// @vitest-environment jsdom
/**
 * Testes unitários — PermissionsSheet
 *
 * Valida renderização do sheet lateral de permissões:
 * - Não renderiza quando open=false
 * - Renderiza lista de permissões quando open=true
 * - Exibe resumo correto (todas concedidas vs pendências)
 * - Botão "Verificar Novamente" invoca checkPermissions
 * - Botão fechar invoca onClose
 *
 * @see Refatoração UX — Permissões na pré-captura
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PermissionsSheet from '../../components/PermissionsSheet';
import { usePermissionsStore } from '../../stores/permissions-store';
import type { PermissionStatus } from '../../../shared/types';

// ─── Fixtures ───────────────────────────────────────────────────

const allGranted: PermissionStatus[] = [
  { id: 'screen_recording', label: 'Gravação de Tela', granted: true, level: 'required', platform: 'macos' },
  { id: 'accessibility', label: 'Acessibilidade', granted: true, level: 'required', platform: 'macos' },
];

const withPending: PermissionStatus[] = [
  { id: 'screen_recording', label: 'Gravação de Tela', granted: true, level: 'required', platform: 'macos' },
  { id: 'accessibility', label: 'Acessibilidade', granted: false, level: 'required', platform: 'macos' },
];

// ─── Setup ──────────────────────────────────────────────────────

const mockCheckPermissions = vi.fn().mockResolvedValue(undefined);
const mockOpenSettings = vi.fn().mockResolvedValue(undefined);

function setStore(partial: {
  permissions?: PermissionStatus[];
  isChecking?: boolean;
  allRequiredGranted?: boolean;
  error?: string | null;
}): void {
  usePermissionsStore.setState({
    permissions: partial.permissions ?? [],
    isChecking: partial.isChecking ?? false,
    error: partial.error ?? null,
    allRequiredGranted: partial.allRequiredGranted ?? false,
    checkPermissions: mockCheckPermissions,
    openSettings: mockOpenSettings,
    reset: vi.fn(),
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('PermissionsSheet', () => {
  const mockOnClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    setStore({});
  });

  it('não renderiza nada quando open=false', () => {
    setStore({ permissions: allGranted, allRequiredGranted: true });

    const { container } = render(
      <PermissionsSheet open={false} onClose={mockOnClose} />,
    );

    expect(container.innerHTML).toBe('');
  });

  it('renderiza o sheet quando open=true', () => {
    setStore({ permissions: allGranted, allRequiredGranted: true });

    render(<PermissionsSheet open={true} onClose={mockOnClose} />);

    expect(screen.getByRole('dialog')).toBeDefined();
    expect(screen.getByText(/Permissões do sistema/i)).toBeDefined();
  });

  it('exibe resumo positivo quando todas concedidas', () => {
    setStore({ permissions: allGranted, allRequiredGranted: true });

    render(<PermissionsSheet open={true} onClose={mockOnClose} />);

    expect(screen.getByText(/tudo certo/i)).toBeDefined();
  });

  it('exibe resumo de pendências quando há permissões faltando', () => {
    setStore({ permissions: withPending, allRequiredGranted: false });

    render(<PermissionsSheet open={true} onClose={mockOnClose} />);

    expect(screen.getByText(/pendência/i)).toBeDefined();
  });

  it('lista todas as permissões com labels corretos', () => {
    setStore({ permissions: withPending, allRequiredGranted: false });

    render(<PermissionsSheet open={true} onClose={mockOnClose} />);

    expect(screen.getByText('Gravação de Tela')).toBeDefined();
    expect(screen.getByText('Acessibilidade')).toBeDefined();
  });

  it('exibe botão "Configurar" apenas para permissões pendentes', () => {
    setStore({ permissions: withPending, allRequiredGranted: false });

    render(<PermissionsSheet open={true} onClose={mockOnClose} />);

    // Apenas 1 botão "Configurar" (para accessibility que está pendente)
    const configButtons = screen.getAllByText('Configurar');
    expect(configButtons).toHaveLength(1);
  });

  it('botão "Verificar Novamente" invoca checkPermissions', async () => {
    const user = userEvent.setup();
    setStore({ permissions: withPending, allRequiredGranted: false });

    render(<PermissionsSheet open={true} onClose={mockOnClose} captureType="video" />);

    const btn = screen.getByLabelText(/Verificar permissões novamente/i);
    await user.click(btn);

    expect(mockCheckPermissions).toHaveBeenCalledWith('video');
  });

  it('botão fechar invoca onClose após animação', async () => {
    const user = userEvent.setup();
    setStore({ permissions: allGranted, allRequiredGranted: true });

    render(<PermissionsSheet open={true} onClose={mockOnClose} />);

    const closeBtn = screen.getByLabelText('Fechar');
    await user.click(closeBtn);

    // Aguarda animação de fechamento (200ms) com waitFor
    await vi.waitFor(() => {
      expect(mockOnClose).toHaveBeenCalledTimes(1);
    }, { timeout: 500 });
  });

  it('exibe mensagem de erro quando há erro no store', () => {
    setStore({
      permissions: allGranted,
      allRequiredGranted: true,
      error: 'Falha ao verificar permissões',
    });

    render(<PermissionsSheet open={true} onClose={mockOnClose} />);

    expect(screen.getByRole('alert')).toBeDefined();
    expect(screen.getByText(/Falha ao verificar permissões/i)).toBeDefined();
  });
});
