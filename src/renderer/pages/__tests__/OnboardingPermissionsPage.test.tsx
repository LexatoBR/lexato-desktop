// @vitest-environment jsdom
/**
 * Testes unitários — OnboardingPermissionsPage
 *
 * Valida fluxos "Concluir Setup" e "Pular por Agora" com dialog de aviso.
 *
 * @see Tarefa 14.4
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// ─── Mocks de módulos ───────────────────────────────────────────

// Mock do PermissionsChecklist para isolar o teste da página
vi.mock('../../components/PermissionsChecklist', () => ({
  default: () => <div data-testid="permissions-checklist">PermissionsChecklist Mock</div>,
}));

// Mock do SVG do logo
vi.mock('../../assets/lexato-logo.svg', () => ({
  default: 'lexato-logo-mock.svg',
}));

import OnboardingPermissionsPage from '../../pages/OnboardingPermissionsPage';
import { useNavigationStore } from '../../stores/navigation-store';
import { useOnboardingStore } from '../../stores/onboarding-store';
import { usePermissionsStore } from '../../stores/permissions-store';

// ─── Helpers ────────────────────────────────────────────────────

const mockCompleteOnboarding = vi.fn();
const mockNavigate = vi.fn();

function setupStores(opts: { allRequiredGranted: boolean }): void {
  usePermissionsStore.setState({
    allRequiredGranted: opts.allRequiredGranted,
    permissions: [],
    isChecking: false,
    error: null,
  });

  useOnboardingStore.setState({
    completeOnboarding: mockCompleteOnboarding,
    isOnboardingNeeded: true,
    onboardingReason: 'first_run',
    isLoading: false,
    error: null,
  });

  useNavigationStore.setState({
    navigate: mockNavigate,
    currentRoute: 'onboarding',
  });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('OnboardingPermissionsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCompleteOnboarding.mockResolvedValue(undefined);
  });

  it('desabilita "Concluir Setup" quando allRequiredGranted é false', () => {
    setupStores({ allRequiredGranted: false });

    render(<OnboardingPermissionsPage />);

    const btn = screen.getByRole('button', { name: /Concluir configuração de permissões/i });
    expect(btn.hasAttribute('disabled')).toBe(true);
  });

  it('habilita "Concluir Setup" quando allRequiredGranted é true', () => {
    setupStores({ allRequiredGranted: true });

    render(<OnboardingPermissionsPage />);

    const btn = screen.getByRole('button', { name: /Concluir configuração de permissões/i });
    expect(btn.hasAttribute('disabled')).toBe(false);
  });

  it('"Concluir Setup" chama completeOnboarding e navega para pre-capture', async () => {
    const user = userEvent.setup();
    setupStores({ allRequiredGranted: true });

    render(<OnboardingPermissionsPage />);

    const btn = screen.getByRole('button', { name: /Concluir configuração de permissões/i });
    await user.click(btn);

    await waitFor(() => {
      expect(mockCompleteOnboarding).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith('pre-capture');
    });
  });

  it('"Pular por Agora" exibe dialog de aviso', async () => {
    const user = userEvent.setup();
    setupStores({ allRequiredGranted: false });

    render(<OnboardingPermissionsPage />);

    const skipBtn = screen.getByRole('button', { name: /Pular configuração de permissões/i });
    await user.click(skipBtn);

    // Dialog de aviso deve aparecer
    expect(screen.getByText(/Pular configuração\?/i)).toBeDefined();
    expect(screen.getByText(/permissões pendentes serão necessárias/i)).toBeDefined();
  });

  it('confirmar no dialog de aviso chama completeOnboarding e navega', async () => {
    const user = userEvent.setup();
    setupStores({ allRequiredGranted: false });

    render(<OnboardingPermissionsPage />);

    // Abre dialog
    await user.click(screen.getByRole('button', { name: /Pular configuração de permissões/i }));

    // Confirma no dialog
    const confirmBtn = screen.getByRole('button', { name: /Pular por Agora/i });
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(mockCompleteOnboarding).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith('pre-capture');
    });
  });

  it('cancelar no dialog de aviso fecha o dialog sem navegar', async () => {
    const user = userEvent.setup();
    setupStores({ allRequiredGranted: false });

    render(<OnboardingPermissionsPage />);

    // Abre dialog
    await user.click(screen.getByRole('button', { name: /Pular configuração de permissões/i }));
    expect(screen.getByText(/Pular configuração\?/i)).toBeDefined();

    // Cancela
    const cancelBtn = screen.getByRole('button', { name: /Voltar/i });
    await user.click(cancelBtn);

    // Dialog deve fechar
    expect(screen.queryByText(/Pular configuração\?/i)).toBeNull();
    expect(mockCompleteOnboarding).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
