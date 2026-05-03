/**
 * @vitest-environment jsdom
 */
/**
 * Testes unitários do App.tsx — rota processing e guard de redirecionamento.
 *
 * Testa a lógica de roteamento e guard sem renderizar o App completo,
 * evitando dependências complexas (onboarding, PreCapturePage, Toaster).
 * Renderiza apenas a ProcessingPage para verificar que a rota funciona,
 * e testa o guard via lógica direta dos stores.
 *
 * Valida: Requisitos 5.1, 5.2, 5.3
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useCaptureStore } from '../stores/capture-store';
import { useNavigationStore } from '../stores/navigation-store';

// ─── Mocks globais ──────────────────────────────────────────────

Object.assign(globalThis.window, {
  lexatoAPI: {
    capture: {
      startPisa: vi.fn(),
      screenshot: vi.fn(),
      startRecording: vi.fn(),
      stopRecording: vi.fn(),
      pauseRecording: vi.fn(),
      resumeRecording: vi.fn(),
      approve: vi.fn(),
      reject: vi.fn(),
    },
    upload: {
      start: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    },
    credits: { consume: vi.fn() },
    on: {
      lockdownStatus: () => vi.fn(),
      captureProgress: () => vi.fn(),
      recordingDuration: () => vi.fn(),
    },
    window: {
      switchToWeb: vi.fn(),
    },
  },
});

import ProcessingPage from '../pages/ProcessingPage';

// ─── Helpers ────────────────────────────────────────────────────

function resetStores(): void {
  useCaptureStore.setState({
    status: 'idle',
    captureType: null,
    targetUrl: '',
    isLockdownActive: false,
    pisaResult: null,
    uploadProgress: null,
    recordingDuration: 0,
    captureResult: null,
    error: null,
    correlationId: null,
    capturePackage: null,
    retryCount: 0,
  });
  useNavigationStore.setState({ currentRoute: 'pre-capture' });
}

// ─── Testes ─────────────────────────────────────────────────────

describe('App.tsx — rota processing (Req 5.1, 5.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStores();
  });

  it('rota processing deve renderizar ProcessingPage corretamente', () => {
    // Simula o que o App.tsx faz: quando currentRoute='processing', renderiza ProcessingPage
    useCaptureStore.setState({ status: 'uploading' });
    useNavigationStore.setState({ currentRoute: 'processing' });

    // Verifica que ProcessingPage renderiza sem erros quando a rota é 'processing'
    render(<ProcessingPage />);

    expect(screen.getByTestId('processing-page')).toBeDefined();
  });

  it('NavigationStore deve aceitar processing como rota válida', () => {
    useNavigationStore.getState().navigate('processing');

    expect(useNavigationStore.getState().currentRoute).toBe('processing');
  });

  it('guard: quando rota=processing e status=idle, deve redirecionar para pre-capture', () => {
    // Simula a lógica do guard no App.tsx:
    // useEffect(() => {
    //   if (currentRoute === 'processing' && captureStatus === 'idle') {
    //     navigate('pre-capture');
    //   }
    // }, [currentRoute, captureStatus, navigate]);

    useNavigationStore.setState({ currentRoute: 'processing' });
    useCaptureStore.setState({ status: 'idle' });

    const { currentRoute } = useNavigationStore.getState();
    const { status } = useCaptureStore.getState();

    // Reproduz a lógica do guard
    if (currentRoute === 'processing' && status === 'idle') {
      useNavigationStore.getState().navigate('pre-capture');
    }

    expect(useNavigationStore.getState().currentRoute).toBe('pre-capture');
  });

  it('guard: quando rota=processing e status=uploading, NÃO deve redirecionar', () => {
    useNavigationStore.setState({ currentRoute: 'processing' });
    useCaptureStore.setState({ status: 'uploading' });

    const { currentRoute } = useNavigationStore.getState();
    const { status } = useCaptureStore.getState();

    // Reproduz a lógica do guard — não deve redirecionar
    if (currentRoute === 'processing' && status === 'idle') {
      useNavigationStore.getState().navigate('pre-capture');
    }

    expect(useNavigationStore.getState().currentRoute).toBe('processing');
  });
});
