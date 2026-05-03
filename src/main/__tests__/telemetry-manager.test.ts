/**
 * Testes unitários para o TelemetryManager.
 *
 * Valida o comportamento do módulo de telemetria fire-and-forget:
 * - Envio com net.fetch e timeout de 5s via AbortController
 * - Fire-and-forget: falhas não propagam exceções
 * - Envio anônimo (header X-Lexato-Anonymous: true)
 * - Envio autenticado (header Authorization: Bearer {token})
 * - Validação de campos obrigatórios
 * - Rejeição de payloads com PII
 *
 * @see Requisitos 18.1, 18.2, 18.3, 18.4, 18.5
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { TelemetryEvent } from '../telemetry-manager';

// ─── Mocks ──────────────────────────────────────────────────────

const mockFetch = vi.fn();

vi.mock('electron', () => ({
  net: {
    fetch: (...args: unknown[]) => mockFetch(...args),
  },
  app: {
    isPackaged: false,
    getPath: () => '/tmp/test-logs',
    isReady: () => true,
  },
}));

// ─── Helpers ────────────────────────────────────────────────────

/**
 * Cria evento de telemetria válido para testes.
 */
function createValidEvent(overrides?: Partial<TelemetryEvent>): TelemetryEvent {
  return {
    event: 'update_check_start',
    appVersion: '1.0.26',
    platform: 'win',
    arch: 'x64',
    osVersion: '10.0.19045',
    timestamp: '2025-07-15T10:00:00.000Z',
    ...overrides,
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('TelemetryManager', () => {
  let TelemetryManager: typeof import('../telemetry-manager').TelemetryManager;
  let validateRequiredFields: typeof import('../telemetry-manager').validateRequiredFields;
  let validateNoPII: typeof import('../telemetry-manager').validateNoPII;

  beforeEach(async () => {
    vi.useFakeTimers();
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ ok: true, status: 200 });

    // Re-importa para resetar singleton
    const mod = await import('../telemetry-manager');
    TelemetryManager = mod.TelemetryManager;
    validateRequiredFields = mod.validateRequiredFields;
    validateNoPII = mod.validateNoPII;
    TelemetryManager.resetInstance();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ─── Singleton ────────────────────────────────────────────

  describe('singleton', () => {
    it('deve retornar a mesma instância em chamadas consecutivas', () => {
      const instance1 = TelemetryManager.getInstance();
      const instance2 = TelemetryManager.getInstance();

      expect(instance1).toBe(instance2);
    });

    it('deve criar nova instância após resetInstance', () => {
      const instance1 = TelemetryManager.getInstance();
      TelemetryManager.resetInstance();
      const instance2 = TelemetryManager.getInstance();

      expect(instance1).not.toBe(instance2);
    });
  });

  // ─── Envio fire-and-forget ────────────────────────────────

  describe('send', () => {
    it('deve enviar evento via net.fetch com método POST', async () => {
      const manager = TelemetryManager.getInstance();
      const event = createValidEvent();

      await manager.send(event);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/desktop/telemetry'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify(event),
        }),
      );
    });

    it('deve enviar com header X-Lexato-Anonymous quando sem token', async () => {
      const manager = TelemetryManager.getInstance();
      const event = createValidEvent();

      await manager.send(event);

      const callArgs = mockFetch.mock.calls[0][1];
      expect(callArgs.headers).toEqual(
        expect.objectContaining({
          'Content-Type': 'application/json',
          'X-Lexato-Anonymous': 'true',
        }),
      );
      expect(callArgs.headers).not.toHaveProperty('Authorization');
    });

    it('deve enviar com header Authorization Bearer quando token fornecido', async () => {
      const manager = TelemetryManager.getInstance();
      const event = createValidEvent();
      const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test';

      await manager.send(event, token);

      const callArgs = mockFetch.mock.calls[0][1];
      expect(callArgs.headers).toEqual(
        expect.objectContaining({
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        }),
      );
      expect(callArgs.headers).not.toHaveProperty('X-Lexato-Anonymous');
    });

    it('deve usar AbortController com signal na requisição', async () => {
      const manager = TelemetryManager.getInstance();
      const event = createValidEvent();

      await manager.send(event);

      const callArgs = mockFetch.mock.calls[0][1];
      expect(callArgs.signal).toBeDefined();
      expect(callArgs.signal).toBeInstanceOf(AbortSignal);
    });

    it('deve ser fire-and-forget: não propagar exceções quando fetch falha', async () => {
      mockFetch.mockRejectedValue(new Error('Network error'));

      const manager = TelemetryManager.getInstance();
      const event = createValidEvent();

      // Não deve lançar exceção
      await expect(manager.send(event)).resolves.toBeUndefined();
    });

    it('deve ser fire-and-forget: não propagar exceções quando fetch aborta por timeout', async () => {
      mockFetch.mockRejectedValue(new DOMException('Aborted', 'AbortError'));

      const manager = TelemetryManager.getInstance();
      const event = createValidEvent();

      await expect(manager.send(event)).resolves.toBeUndefined();
    });

    it('não deve enviar quando campos obrigatórios estão ausentes', async () => {
      const manager = TelemetryManager.getInstance();
      const invalidEvent = { ...createValidEvent(), appVersion: '' };

      await manager.send(invalidEvent);

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('não deve enviar quando payload contém PII', async () => {
      const manager = TelemetryManager.getInstance();
      const event = createValidEvent();
      const taintedEvent = { ...event, userId: 'user-123' } as unknown as TelemetryEvent;

      await manager.send(taintedEvent);

      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  // ─── Validação de campos obrigatórios ─────────────────────

  describe('validateRequiredFields', () => {
    it('deve retornar true para evento com todos os campos obrigatórios', () => {
      const event = createValidEvent();
      expect(validateRequiredFields(event)).toBe(true);
    });

    it('deve retornar false quando event está vazio', () => {
      const event = createValidEvent({ event: '' as TelemetryEvent['event'] });
      expect(validateRequiredFields(event)).toBe(false);
    });

    it('deve retornar false quando appVersion está vazio', () => {
      const event = createValidEvent({ appVersion: '' });
      expect(validateRequiredFields(event)).toBe(false);
    });

    it('deve retornar false quando platform está vazio', () => {
      const event = createValidEvent({ platform: '' });
      expect(validateRequiredFields(event)).toBe(false);
    });

    it('deve retornar false quando timestamp está vazio', () => {
      const event = createValidEvent({ timestamp: '' });
      expect(validateRequiredFields(event)).toBe(false);
    });

    it('deve aceitar campos opcionais ausentes', () => {
      const event: TelemetryEvent = {
        event: 'update_check_start',
        appVersion: '1.0.0',
        platform: 'win',
        arch: 'x64',
        osVersion: '10.0',
        timestamp: '2025-01-01T00:00:00.000Z',
      };
      expect(validateRequiredFields(event)).toBe(true);
    });
  });

  // ─── Validação de PII ─────────────────────────────────────

  describe('validateNoPII', () => {
    it('deve retornar true para payload sem PII', () => {
      const payload = createValidEvent() as unknown as Record<string, unknown>;
      expect(validateNoPII(payload)).toBe(true);
    });

    it('deve retornar false quando payload contém userId', () => {
      expect(validateNoPII({ userId: 'abc' })).toBe(false);
    });

    it('deve retornar false quando payload contém email', () => {
      expect(validateNoPII({ email: 'user@example.com' })).toBe(false);
    });

    it('deve retornar false quando payload contém ip', () => {
      expect(validateNoPII({ ip: '192.168.1.1' })).toBe(false);
    });

    it('deve retornar false quando payload contém hostname', () => {
      expect(validateNoPII({ hostname: 'my-pc' })).toBe(false);
    });

    it('deve retornar false quando payload contém filePath', () => {
      expect(validateNoPII({ filePath: '/home/user/file.txt' })).toBe(false);
    });
  });
});
