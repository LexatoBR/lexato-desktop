/**
 * Testes de propriedade para o TelemetryManager.
 *
 * Feature: autoupdate-diagnostics-redesign, Property 14: Payload de telemetria
 * contém campos obrigatórios e não contém PII.
 *
 * Valida que payloads gerados aleatoriamente são corretamente validados:
 * - Campos obrigatórios presentes e não vazios
 * - Ausência de campos PII (userId, email, IP, hostname, caminhos de arquivo)
 *
 * @see Requisitos 18.2, 18.5
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  validateRequiredFields,
  validateNoPII,
} from '../telemetry-manager';
import type { TelemetryEvent, TelemetryEventType } from '../telemetry-manager';

// ─── Geradores reutilizáveis ────────────────────────────────────

/** Tipos de evento válidos */
const VALID_EVENT_TYPES: TelemetryEventType[] = [
  'update_check_start',
  'update_check_success',
  'update_check_error',
  'update_download_start',
  'update_download_complete',
  'update_download_error',
  'update_apply_start',
  'update_apply_error',
  'update_version_blocked',
];

/** Plataformas válidas */
const VALID_PLATFORMS = ['win', 'mac-arm64', 'mac-x64', 'linux'];

/** Arquiteturas válidas */
const VALID_ARCHS = ['x64', 'arm64'];

/** Gerador de TelemetryEvent válido com campos obrigatórios */
const arbValidTelemetryEvent: fc.Arbitrary<TelemetryEvent> = fc.record({
  event: fc.constantFrom(...VALID_EVENT_TYPES),
  appVersion: fc.stringMatching(/^[0-9]+\.[0-9]+\.[0-9]+$/),
  platform: fc.constantFrom(...VALID_PLATFORMS),
  arch: fc.constantFrom(...VALID_ARCHS),
  osVersion: fc.string({ minLength: 1, maxLength: 30 }),
  timestamp: fc.date({ min: new Date('2020-01-01'), max: new Date('2030-12-31') }).map((d) => {
    if (isNaN(d.getTime())) return '2025-01-01T00:00:00.000Z';
    return d.toISOString();
  }),
  targetVersion: fc.option(fc.stringMatching(/^[0-9]+\.[0-9]+\.[0-9]+$/), { nil: undefined }),
  errorCode: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
  errorMessage: fc.option(fc.string({ minLength: 1, maxLength: 100 }), { nil: undefined }),
  durationMs: fc.option(fc.nat({ max: 300_000 }), { nil: undefined }),
});

/** Campos PII que nunca devem estar no payload */
const PII_FIELD_NAMES = ['userId', 'email', 'ip', 'hostname', 'filePath', 'userName', 'userEmail'];

// ─── Testes de Propriedade ──────────────────────────────────────

describe('TelemetryManager — Testes de Propriedade', () => {
  /**
   * Property 14: Payload de telemetria contém campos obrigatórios e não contém PII
   *
   * Para qualquer evento de telemetria gerado pelo TelemetryManager, o payload
   * deve conter os campos `event`, `appVersion`, `platform`, `arch`, `osVersion`
   * e `timestamp`, e não deve conter campos com userId, email, endereço IP,
   * hostname ou caminhos de arquivo do sistema.
   *
   * **Validates: Requirements 18.2, 18.5**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 14: Payload de telemetria contém campos obrigatórios e não contém PII', () => {
    fc.assert(
      fc.property(
        arbValidTelemetryEvent,
        (event: TelemetryEvent) => {
          // Campos obrigatórios devem estar presentes e não vazios
          expect(validateRequiredFields(event)).toBe(true);
          expect(event.event).toBeTruthy();
          expect(event.appVersion).toBeTruthy();
          expect(event.platform).toBeTruthy();
          expect(event.arch).toBeTruthy();
          expect(event.osVersion).toBeTruthy();
          expect(event.timestamp).toBeTruthy();

          // Payload não deve conter campos PII
          const payload = event as unknown as Record<string, unknown>;
          expect(validateNoPII(payload)).toBe(true);

          for (const piiField of PII_FIELD_NAMES) {
            expect(payload).not.toHaveProperty(piiField);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Property 14 (complemento): Payloads com PII são rejeitados por validateNoPII
   *
   * Para qualquer payload que contenha um campo PII, a validação deve retornar false.
   *
   * **Validates: Requirements 18.5**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 14 (complemento): Payloads com PII são rejeitados', () => {
    fc.assert(
      fc.property(
        arbValidTelemetryEvent,
        fc.constantFrom(...PII_FIELD_NAMES),
        fc.string({ minLength: 1, maxLength: 50 }),
        (event: TelemetryEvent, piiField: string, piiValue: string) => {
          // Injeta campo PII no payload
          const tainted = { ...event, [piiField]: piiValue } as unknown as Record<string, unknown>;

          // Validação deve rejeitar o payload
          expect(validateNoPII(tainted)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Property 14 (complemento): Payloads com campos obrigatórios vazios são rejeitados
   *
   * Para qualquer campo obrigatório definido como string vazia, a validação deve falhar.
   *
   * **Validates: Requirements 18.2**
   */
  it('Feature: autoupdate-diagnostics-redesign, Property 14 (complemento): Campos obrigatórios vazios são rejeitados', () => {
    const requiredFields: (keyof TelemetryEvent)[] = [
      'event', 'appVersion', 'platform', 'arch', 'osVersion', 'timestamp',
    ];

    fc.assert(
      fc.property(
        arbValidTelemetryEvent,
        fc.constantFrom(...requiredFields),
        (event: TelemetryEvent, fieldToEmpty: keyof TelemetryEvent) => {
          // Cria cópia com campo obrigatório vazio
          const invalid = { ...event, [fieldToEmpty]: '' };

          // Validação deve rejeitar
          expect(validateRequiredFields(invalid as TelemetryEvent)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
