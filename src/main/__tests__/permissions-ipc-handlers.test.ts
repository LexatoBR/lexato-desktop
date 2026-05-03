/**
 * Testes unitários para os IPC handlers de permissões.
 *
 * Estratégia: testa a lógica dos handlers de forma isolada, simulando
 * o padrão validateSender + PermissionsChecker usado em ipc-handlers.ts.
 * Não importa registerIpcHandlers() diretamente para evitar dependências
 * pesadas do main process (Electron, VideoCapture, etc.).
 *
 * @see Requisitos 3.5, 3.6, 10.4, 10.5
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CaptureType, IpcResult, PermissionsCheckResult } from '../../shared/types';

// ─── Tipos auxiliares ───────────────────────────────────────────

interface MockEvent {
  senderFrame: { url: string };
}

// ─── Mocks ──────────────────────────────────────────────────────

const mockCheckPermissions = vi.fn<(captureType?: CaptureType) => Promise<PermissionsCheckResult>>();
const mockOpenSystemSettings = vi.fn<() => Promise<void>>();
const mockCheckOnboardingNeeded = vi.fn<() => Promise<{ needed: boolean; reason: 'first_run' | 'permissions_revoked' | null }>>();
const mockSetOnboardingCompleted = vi.fn<() => Promise<void>>();

/**
 * Replica a lógica de validateSender de ipc-handlers.ts.
 * Aceita file://, lexato-capture:// e http://localhost.
 */
function validateSender(event: MockEvent): void {
  const senderUrl = event.senderFrame?.url ?? '';
  const allowed =
    senderUrl.startsWith('file://') ||
    senderUrl.startsWith('lexato-capture://') ||
    senderUrl.startsWith('http://localhost');
  if (!allowed) {
    throw new Error(`Origem IPC não autorizada: ${senderUrl}`);
  }
}

/**
 * Replica o handler permissions:check de ipc-handlers.ts.
 * Padrão: validateSender → PermissionsChecker.checkPermissions → IpcResult
 */
async function permissionsCheckHandler(
  event: MockEvent,
  captureType?: CaptureType,
): Promise<IpcResult<PermissionsCheckResult>> {
  try {
    validateSender(event);
    const result = await mockCheckPermissions(captureType);
    return { success: true, data: result };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: { code: 'PERMISSIONS_CHECK_FAILED', message } };
  }
}

/**
 * Replica o handler permissions:check-onboarding-needed de ipc-handlers.ts.
 */
async function permissionsCheckOnboardingHandler(
  event: MockEvent,
): Promise<IpcResult<{ needed: boolean; reason: 'first_run' | 'permissions_revoked' | null }>> {
  try {
    validateSender(event);
    const result = await mockCheckOnboardingNeeded();
    return { success: true, data: result };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: { code: 'PERMISSIONS_CHECK_FAILED', message } };
  }
}

// ─── Helpers ────────────────────────────────────────────────────

function validEvent(): MockEvent {
  return { senderFrame: { url: 'file:///app/index.html' } };
}

function invalidEvent(): MockEvent {
  return { senderFrame: { url: 'https://evil.com/attack' } };
}

/** Resultado de permissões macOS completo para cenários de sucesso */
const macOSSuccessResult: PermissionsCheckResult = {
  permissions: [
    { id: 'screen_recording', label: 'Gravação de Tela', granted: true, level: 'required', platform: 'macos' },
    { id: 'accessibility', label: 'Acessibilidade', granted: true, level: 'required', platform: 'macos' },
    { id: 'notifications', label: 'Notificações', granted: true, level: 'optional', platform: 'macos' },
    { id: 'system_audio', label: 'Áudio do Sistema', granted: true, level: 'required', platform: 'macos' },
    { id: 'geolocation', label: 'Localização', granted: false, level: 'optional', platform: 'macos' },
  ],
  requiredPending: [],
  optionalPending: [
    { id: 'geolocation', label: 'Localização', granted: false, level: 'optional', platform: 'macos' },
  ],
  allRequiredGranted: true,
};

// ─── Testes ─────────────────────────────────────────────────────

describe('IPC Handler — permissions:check', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // 13.1: Handler retorna IpcResult<PermissionsCheckResult> com sucesso
  describe('13.1 — Retorno com sucesso', () => {
    it('deve retornar success: true com dados de permissões quando verificação completa sem erros', async () => {
      mockCheckPermissions.mockResolvedValueOnce(macOSSuccessResult);

      const result = await permissionsCheckHandler(validEvent());

      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.data!.permissions).toHaveLength(5);
      expect(result.data!.allRequiredGranted).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('deve propagar captureType ao PermissionsChecker', async () => {
      mockCheckPermissions.mockResolvedValueOnce(macOSSuccessResult);

      await permissionsCheckHandler(validEvent(), 'video');

      expect(mockCheckPermissions).toHaveBeenCalledWith('video');
    });

    it('deve aceitar chamada sem captureType (compatibilidade retroativa)', async () => {
      mockCheckPermissions.mockResolvedValueOnce(macOSSuccessResult);

      await permissionsCheckHandler(validEvent());

      expect(mockCheckPermissions).toHaveBeenCalledWith(undefined);
    });

    it('deve retornar allRequiredGranted: false quando há permissões obrigatórias pendentes', async () => {
      const resultWithPending: PermissionsCheckResult = {
        ...macOSSuccessResult,
        allRequiredGranted: false,
        requiredPending: [
          { id: 'screen_recording', label: 'Gravação de Tela', granted: false, level: 'required', platform: 'macos' },
        ],
      };
      mockCheckPermissions.mockResolvedValueOnce(resultWithPending);

      const result = await permissionsCheckHandler(validEvent());

      expect(result.success).toBe(true);
      expect(result.data!.allRequiredGranted).toBe(false);
      expect(result.data!.requiredPending).toHaveLength(1);
    });
  });

  // 13.2: Handler retorna erro PERMISSIONS_CHECK_FAILED em exceção
  describe('13.2 — Retorno com erro', () => {
    it('deve retornar success: false com código PERMISSIONS_CHECK_FAILED quando PermissionsChecker lança exceção', async () => {
      mockCheckPermissions.mockRejectedValueOnce(new Error('Falha ao verificar permissões'));

      const result = await permissionsCheckHandler(validEvent());

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error!.code).toBe('PERMISSIONS_CHECK_FAILED');
      expect(result.error!.message).toBe('Falha ao verificar permissões');
      expect(result.data).toBeUndefined();
    });

    it('deve retornar PERMISSIONS_CHECK_FAILED quando validateSender rejeita origem inválida', async () => {
      const result = await permissionsCheckHandler(invalidEvent());

      expect(result.success).toBe(false);
      expect(result.error!.code).toBe('PERMISSIONS_CHECK_FAILED');
      expect(result.error!.message).toContain('Origem IPC não autorizada');
      // PermissionsChecker não deve ser chamado quando origem é inválida
      expect(mockCheckPermissions).not.toHaveBeenCalled();
    });

    it('deve tratar erro não-Error (string) corretamente', async () => {
      mockCheckPermissions.mockRejectedValueOnce('erro inesperado');

      const result = await permissionsCheckHandler(validEvent());

      expect(result.success).toBe(false);
      expect(result.error!.code).toBe('PERMISSIONS_CHECK_FAILED');
      expect(result.error!.message).toBe('erro inesperado');
    });
  });
});

describe('IPC Handler — permissions:check-onboarding-needed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('deve retornar success: true com needed e reason quando verificação completa', async () => {
    mockCheckOnboardingNeeded.mockResolvedValueOnce({ needed: true, reason: 'first_run' });

    const result = await permissionsCheckOnboardingHandler(validEvent());

    expect(result.success).toBe(true);
    expect(result.data!.needed).toBe(true);
    expect(result.data!.reason).toBe('first_run');
  });

  it('deve retornar success: false com PERMISSIONS_CHECK_FAILED em exceção', async () => {
    mockCheckOnboardingNeeded.mockRejectedValueOnce(new Error('Store inacessível'));

    const result = await permissionsCheckOnboardingHandler(validEvent());

    expect(result.success).toBe(false);
    expect(result.error!.code).toBe('PERMISSIONS_CHECK_FAILED');
  });

  it('deve rejeitar origem inválida antes de verificar onboarding', async () => {
    const result = await permissionsCheckOnboardingHandler(invalidEvent());

    expect(result.success).toBe(false);
    expect(result.error!.message).toContain('Origem IPC não autorizada');
    expect(mockCheckOnboardingNeeded).not.toHaveBeenCalled();
  });
});

describe('validateSender — Validação de origem IPC', () => {
  it('deve aceitar origem file://', () => {
    expect(() => validateSender({ senderFrame: { url: 'file:///app/index.html' } })).not.toThrow();
  });

  it('deve aceitar origem lexato-capture://', () => {
    expect(() => validateSender({ senderFrame: { url: 'lexato-capture://page' } })).not.toThrow();
  });

  it('deve aceitar origem http://localhost', () => {
    expect(() => validateSender({ senderFrame: { url: 'http://localhost:3000' } })).not.toThrow();
  });

  it('deve rejeitar origem https://evil.com', () => {
    expect(() => validateSender({ senderFrame: { url: 'https://evil.com' } })).toThrow('Origem IPC não autorizada');
  });

  it('deve rejeitar origem vazia', () => {
    expect(() => validateSender({ senderFrame: { url: '' } })).toThrow('Origem IPC não autorizada');
  });
});
