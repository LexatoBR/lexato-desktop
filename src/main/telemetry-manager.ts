/**
 * TelemetryManager — Envio de telemetria fire-and-forget para o backend.
 *
 * Módulo singleton responsável por enviar eventos de telemetria do ciclo
 * de auto-update para o endpoint `POST /desktop/telemetry` do API Gateway.
 *
 * Características:
 * - Fire-and-forget: não bloqueia o fluxo principal
 * - Timeout de 5 segundos via AbortController
 * - Sem retry: falhas são logadas localmente via `createLogger`
 * - Suporte a envio anônimo (header `X-Lexato-Anonymous: true`)
 * - Suporte a envio autenticado (Bearer token)
 * - Payload nunca contém PII (dados pessoais identificáveis)
 *
 * @module telemetry-manager
 * @see Requisitos 18.1, 18.2, 18.3, 18.4, 18.5
 */

import { net } from 'electron';
import { createLogger } from './logger';

const logger = createLogger('TelemetryManager');

/**
 * Tipos de evento de telemetria do ciclo de auto-update.
 *
 * Cada tipo corresponde a uma etapa significativa do ciclo de atualização.
 */
export type TelemetryEventType =
  | 'update_check_start'
  | 'update_check_success'
  | 'update_check_error'
  | 'update_download_start'
  | 'update_download_complete'
  | 'update_download_error'
  | 'update_apply_start'
  | 'update_apply_error'
  | 'update_version_blocked';

/**
 * Payload de evento de telemetria.
 *
 * Contém apenas informações técnicas do ciclo de atualização.
 * Nunca inclui PII: sem userId, email, IP, hostname ou caminhos de arquivo.
 */
export interface TelemetryEvent {
  /** Tipo do evento (ex: 'update_check_start', 'update_download_error') */
  event: TelemetryEventType;
  /** Versão atual do app */
  appVersion: string;
  /** Versão alvo (quando aplicável) */
  targetVersion?: string;
  /** Plataforma: 'win' | 'mac-arm64' | 'mac-x64' | 'linux' */
  platform: string;
  /** Arquitetura: 'x64' | 'arm64' */
  arch: string;
  /** Versão do SO */
  osVersion: string;
  /** Código de erro (quando aplicável) */
  errorCode?: string;
  /** Mensagem resumida sem stack trace */
  errorMessage?: string;
  /** Duração da operação em ms */
  durationMs?: number;
  /** Timestamp ISO 8601 UTC */
  timestamp: string;
}

/** Campos que nunca devem estar presentes no payload (PII) */
const PII_FIELDS = ['userId', 'email', 'ip', 'hostname', 'filePath', 'userName', 'userEmail'] as const;

/**
 * Valida que o payload não contém campos PII proibidos.
 *
 * @param payload - Objeto a ser validado
 * @returns true se o payload está limpo (sem PII)
 */
export function validateNoPII(payload: Record<string, unknown>): boolean {
  for (const field of PII_FIELDS) {
    if (field in payload) {
      return false;
    }
  }
  return true;
}

/**
 * Valida que o payload contém todos os campos obrigatórios.
 *
 * @param payload - Evento de telemetria a ser validado
 * @returns true se todos os campos obrigatórios estão presentes e não vazios
 */
export function validateRequiredFields(payload: TelemetryEvent): boolean {
  const requiredFields: (keyof TelemetryEvent)[] = [
    'event', 'appVersion', 'platform', 'arch', 'osVersion', 'timestamp',
  ];

  for (const field of requiredFields) {
    const value = payload[field];
    if (value === undefined || value === null || value === '') {
      return false;
    }
  }

  return true;
}

/**
 * TelemetryManager — Singleton para envio de telemetria fire-and-forget.
 *
 * Uso:
 * ```typescript
 * const telemetry = TelemetryManager.getInstance();
 * telemetry.send(event); // anônimo
 * telemetry.send(event, token); // autenticado
 * ```
 */
export class TelemetryManager {
  /** Instância singleton */
  private static instance: TelemetryManager | null = null;

  /** URL do endpoint de telemetria */
  private readonly endpoint: string;

  /** Timeout para requisições em milissegundos */
  private readonly timeoutMs = 5000;

  /**
   * Construtor privado para padrão singleton.
   * Resolve o endpoint a partir de `LEXATO_API_URL`.
   */
  private constructor() {
    const apiBaseUrl = process.env.LEXATO_API_URL ?? 'https://your-api-gateway.example.com';
    this.endpoint = `${apiBaseUrl}/desktop/telemetry`;
  }

  /**
   * Obtém instância singleton do TelemetryManager.
   *
   * @returns Instância única do TelemetryManager
   */
  static getInstance(): TelemetryManager {
    if (!TelemetryManager.instance) {
      TelemetryManager.instance = new TelemetryManager();
    }
    return TelemetryManager.instance;
  }

  /**
   * Reseta a instância singleton (apenas para testes).
   * @internal
   */
  static resetInstance(): void {
    TelemetryManager.instance = null;
  }

  /**
   * Envia evento de telemetria de forma fire-and-forget.
   *
   * A requisição usa `net.fetch` do Electron com `AbortController` (timeout 5s).
   * Sem retry: falhas são logadas localmente sem bloquear o fluxo principal.
   *
   * Se `token` for fornecido, envia com header `Authorization: Bearer {token}`.
   * Caso contrário, envia com header `X-Lexato-Anonymous: true`.
   *
   * @param event - Evento de telemetria a ser enviado
   * @param token - Token JWT Supabase opcional para autenticação
   */
  async send(event: TelemetryEvent, token?: string): Promise<void> {
    try {
      // Valida campos obrigatórios antes de enviar
      if (!validateRequiredFields(event)) {
        logger.warn('Payload de telemetria inválido — campos obrigatórios ausentes', {
          event: event.event,
        });
        return;
      }

      // Valida ausência de PII
      if (!validateNoPII(event as unknown as Record<string, unknown>)) {
        logger.warn('Payload de telemetria contém PII — envio bloqueado', {
          event: event.event,
        });
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      } else {
        headers['X-Lexato-Anonymous'] = 'true';
      }

      await net.fetch(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(event),
        signal: controller.signal,
      });

      clearTimeout(timer);
    } catch (error) {
      // Fire-and-forget: falhas são logadas localmente sem retry
      logger.warn('Falha ao enviar telemetria', {
        event: event.event,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
