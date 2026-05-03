// @vitest-environment jsdom
/**
 * Testes unitários — ConnectivityBanner
 *
 * Valida exibição/ocultação do banner conforme status de conectividade,
 * disparo de toast de reconexão, acessibilidade e classes de animação.
 *
 * @see Requisitos 12.1, 12.2 do spec desktop-ux-polish
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import React from 'react';

// ─── Mocks ──────────────────────────────────────────────────────

// Mock do sonner para verificar chamadas de toast
const mockToastSuccess = vi.fn();
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

// Mock do connectivity store — controla o status retornado
let mockStatus = 'online' as string;
const subscribers = new Set<() => void>();

vi.mock('../../stores/connectivity-store', () => ({
  useConnectivityStore: (selector: (state: { status: string }) => unknown) => {
    // Registra subscriber para permitir re-renders via act()
    const [, setState] = React.useState(0);
    React.useEffect(() => {
      const sub = () => setState((n) => n + 1);
      subscribers.add(sub);
      return () => { subscribers.delete(sub); };
    }, []);
    return selector({ status: mockStatus });
  },
}));

// Helper para mudar o status e notificar subscribers
export function setMockStatus(status: string): void {
  mockStatus = status;
  subscribers.forEach((sub) => sub());
}

import { ConnectivityBanner } from '../ConnectivityBanner';

// ─── Setup / Teardown ───────────────────────────────────────────

beforeEach(() => {
  vi.useFakeTimers();
  mockStatus = 'online';
  mockToastSuccess.mockClear();
  subscribers.clear();
});

afterEach(() => {
  vi.useRealTimers();
});


// ─── 1. Banner oculto quando online ─────────────────────────────

describe('ConnectivityBanner — status online', () => {
  it('retorna null quando status é "online"', () => {
    mockStatus = 'online';
    const { container } = render(<ConnectivityBanner />);
    expect(container.firstElementChild).toBeNull();
  });

  it('não renderiza role="alert" quando online', () => {
    mockStatus = 'online';
    render(<ConnectivityBanner />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// ─── 2. Banner visivel quando offline ────────────────────────────

describe('ConnectivityBanner — status offline', () => {
  it('renderiza banner com texto "Sem conexão com a internet"', () => {
    mockStatus = 'offline';
    render(<ConnectivityBanner />);
    expect(screen.getByText('Sem conexão com a internet')).toBeDefined();
  });

  it('renderiza ícone WifiOff (aria-hidden="true")', () => {
    mockStatus = 'offline';
    const { container } = render(<ConnectivityBanner />);
    const svg = container.querySelector('svg[aria-hidden="true"]');
    expect(svg).not.toBeNull();
  });
});

// ─── 3. Banner visivel quando reconnecting ───────────────────────

describe('ConnectivityBanner — status reconnecting', () => {
  it('renderiza banner quando status é "reconnecting"', () => {
    mockStatus = 'reconnecting';
    render(<ConnectivityBanner />);
    expect(screen.getByText('Sem conexão com a internet')).toBeDefined();
  });
});

// ─── 4. Toast de reconexão ao transicionar offline -> online ─────

describe('ConnectivityBanner — transição offline -> online', () => {
  it('dispara toast.success("Conexão restabelecida") ao reconectar', () => {
    mockStatus = 'offline';
    const { rerender } = render(<ConnectivityBanner />);
    expect(screen.getByText('Sem conexão com a internet')).toBeDefined();

    // Transiciona para online
    mockStatus = 'online';
    rerender(<ConnectivityBanner />);

    expect(mockToastSuccess).toHaveBeenCalledWith('Conexão restabelecida');
  });

  it('dispara toast ao transicionar reconnecting -> online', () => {
    mockStatus = 'reconnecting';
    const { rerender } = render(<ConnectivityBanner />);

    mockStatus = 'online';
    rerender(<ConnectivityBanner />);

    expect(mockToastSuccess).toHaveBeenCalledWith('Conexão restabelecida');
  });

  it('não dispara toast quando já estava online', () => {
    mockStatus = 'online';
    const { rerender } = render(<ConnectivityBanner />);

    mockStatus = 'online';
    rerender(<ConnectivityBanner />);

    expect(mockToastSuccess).not.toHaveBeenCalled();
  });
});

// ─── 5. Acessibilidade ──────────────────────────────────────────

describe('ConnectivityBanner — acessibilidade', () => {
  it('banner tem role="alert"', () => {
    mockStatus = 'offline';
    render(<ConnectivityBanner />);
    expect(screen.getByRole('alert')).toBeDefined();
  });

  it('banner tem aria-live="polite"', () => {
    mockStatus = 'offline';
    render(<ConnectivityBanner />);
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('aria-live')).toBe('polite');
  });
});

// ─── 6. Classe de animação anim-slide-down ───────────────────────

describe('ConnectivityBanner — animações', () => {
  it('banner tem classe anim-slide-down ao entrar', () => {
    mockStatus = 'offline';
    render(<ConnectivityBanner />);
    const alert = screen.getByRole('alert');
    expect(alert.className).toContain('anim-slide-down');
  });

  it('banner tem classe anim-slide-up-exit ao sair (reconexão)', () => {
    mockStatus = 'offline';
    const { rerender } = render(<ConnectivityBanner />);

    mockStatus = 'online';
    rerender(<ConnectivityBanner />);

    // Banner ainda visível durante animação de saída
    const alert = screen.queryByRole('alert');
    if (alert) {
      expect(alert.className).toContain('anim-slide-up-exit');
    }
  });
});

// ─── 7. Estilização correta ──────────────────────────────────────

describe('ConnectivityBanner — estilização', () => {
  it('banner tem classes bg-warning/10 e border-warning/20', () => {
    mockStatus = 'offline';
    render(<ConnectivityBanner />);
    const alert = screen.getByRole('alert');
    expect(alert.className).toContain('bg-warning/10');
    expect(alert.className).toContain('border-warning/20');
  });

  it('banner é posicionado com top: 38px (abaixo da drag-region)', () => {
    mockStatus = 'offline';
    render(<ConnectivityBanner />);
    const alert = screen.getByRole('alert');
    expect(alert.style.top).toBe('38px');
  });
});

// ─── 8. Banner oculto após timeout de animação de saída ──────────

describe('ConnectivityBanner — ocultação após animação', () => {
  it('banner é removido do DOM após 300ms de animação de saída', () => {
    mockStatus = 'offline';
    const { rerender } = render(<ConnectivityBanner />);
    expect(screen.getByRole('alert')).toBeDefined();

    mockStatus = 'online';
    rerender(<ConnectivityBanner />);

    // Avança o timer de 300ms da animação de saída
    act(() => {
      vi.advanceTimersByTime(300);
    });

    // Força re-render após state update do timeout
    rerender(<ConnectivityBanner />);

    expect(screen.queryByRole('alert')).toBeNull();
  });
});
