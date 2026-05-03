// @vitest-environment jsdom
/**
 * Testes unitários — PreCapturePage (foco em permissões)
 *
 * Valida que "Iniciar Captura" é desabilitado quando allRequiredGranted === false.
 * Componentes filhos são mockados para isolar o teste.
 *
 * O CaptureModeCards é mockado para chamar onSelect('web') automaticamente,
 * garantindo que captureMode !== null e o botão "Iniciar Captura" seja renderizado.
 *
 * @see Tarefa 14.5
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React, { useEffect } from 'react';

// ─── Mocks de módulos filhos ────────────────────────────────────

vi.mock('../../components/PermissionsChecklist', () => ({
  default: () => <div data-testid="permissions-checklist" />,
}));
vi.mock('../../components/GuidelinesModal', () => ({
  default: () => null,
}));
vi.mock('../../components/UrlInput', () => ({
  default: () => <div data-testid="url-input" />,
}));
vi.mock('../../components/CaptureTypeCards', () => ({
  default: () => <div data-testid="capture-type-cards" />,
}));
vi.mock('../../components/UrlPreviewCard', () => ({
  default: () => <div data-testid="url-preview-card" />,
}));
vi.mock('../../components/Tooltip', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../assets/lexato-logo.svg', () => ({
  default: 'lexato-logo-mock.svg',
}));

// CaptureModeCards: chama onSelect('web') automaticamente para
// garantir que captureMode !== null e o botão seja renderizado
vi.mock('../../components/CaptureModeCards', () => ({
  default: function MockCaptureModeCards({ onSelect }: { onSelect: (mode: string) => void }) {
    useEffect(() => { onSelect('web'); }, [onSelect]);
    return <div data-testid="capture-mode-cards" />;
  },
}));

vi.mock('../../components/WhatsAppSetupPanel', () => ({
  default: () => <div data-testid="whatsapp-setup-panel" />,
}));
vi.mock('../../components/WhatsAppDetectionModal', () => ({
  default: () => null,
}));
vi.mock('../../utils/navigation-required-domains', () => ({
  isNavigationRequiredDomain: () => false,
}));
vi.mock('../../utils/pisa-error-feedback', () => ({
  getPisaErrorFeedback: () => ({ title: '', description: '' }),
}));
vi.mock('../../stores/auth-store', () => ({
  useAuthStore: { getState: () => ({ restoreSession: vi.fn().mockResolvedValue(undefined) }) },
}));
vi.mock('../../components/ui/Button', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { children: React.ReactNode }) => (
    <button {...props}>{children}</button>
  ),
}));
vi.mock('../../components/ui/Skeleton', () => ({
  Skeleton: () => <div data-testid="skeleton" />,
}));

// Mock do @lexato/schemas
vi.mock('@lexato/schemas', () => ({
  isValidUrl: () => false,
  normalizeUrl: (u: string) => u,
}));

import PreCapturePage from '../../pages/PreCapturePage';
import { usePermissionsStore } from '../../stores/permissions-store';
import { useNavigationStore } from '../../stores/navigation-store';
import { useCreditsStore } from '../../stores/credits-store';
import { useCaptureStore } from '../../stores/capture-store';

// ─── Mock do window.lexatoAPI ───────────────────────────────────

const mockLexatoAPI = {
  window: {
    maximize: vi.fn(),
    lockResize: vi.fn(),
    unlockResize: vi.fn(),
    unmaximize: vi.fn(),
    switchToWeb: vi.fn(),
  },
  urlPreview: {
    generate: vi.fn().mockResolvedValue(null),
  },
  permissions: {
    check: vi.fn().mockResolvedValue({ success: true, data: { permissions: [], allRequiredGranted: false, requiredPending: [], optionalPending: [] } }),
    openSettings: vi.fn().mockResolvedValue({ success: true }),
    checkOnboardingNeeded: vi.fn().mockResolvedValue({ success: true, data: { needed: false, reason: null } }),
    setOnboardingCompleted: vi.fn().mockResolvedValue({ success: true }),
  },
  credits: {
    check: vi.fn().mockResolvedValue({ balance: 10, expiringCredits: 0, expiringAt: null }),
  },
};

// ─── Setup ──────────────────────────────────────────────────────

function setupStores(opts: { allRequiredGranted: boolean }): void {
  usePermissionsStore.setState({
    allRequiredGranted: opts.allRequiredGranted,
    permissions: [],
    isChecking: false,
    error: null,
    checkPermissions: vi.fn().mockResolvedValue(undefined),
    openSettings: vi.fn().mockResolvedValue(undefined),
    reset: vi.fn(),
  });

  useNavigationStore.setState({
    navigate: vi.fn(),
    currentRoute: 'pre-capture',
  });

  useCreditsStore.setState({
    balance: 10,
    expiringCredits: 0,
    expiringAt: null,
    isLoading: false,
    error: null,
    fetchBalance: vi.fn().mockResolvedValue(undefined),
    consumeCredit: vi.fn().mockResolvedValue(true),
  });

  useCaptureStore.setState({
    configure: vi.fn(),
    status: 'idle',
    error: null,
    pisaResult: null,
  } as never);
}

describe('PreCapturePage — permissões', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, 'window', {
      value: { ...globalThis.window, lexatoAPI: mockLexatoAPI },
      writable: true,
    });
    (globalThis as Record<string, unknown>).navigator = {
      clipboard: { readText: vi.fn().mockResolvedValue('') },
    };
  });

  it('desabilita "Iniciar Captura" quando allRequiredGranted é false', () => {
    setupStores({ allRequiredGranted: false });

    render(<PreCapturePage />);

    const btn = screen.getByRole('button', { name: /Iniciar Captura/i });
    expect(btn.hasAttribute('disabled')).toBe(true);
  });

  it('botão "Iniciar Captura" reflete disabled quando permissões não concedidas', () => {
    setupStores({ allRequiredGranted: false });

    render(<PreCapturePage />);

    const btn = screen.getByRole('button', { name: /Iniciar Captura/i });
    // O botão deve estar desabilitado (allRequiredGranted=false + guidelines não confirmadas)
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });
});
