/**
 * Tipos compartilhados para o módulo de Diagnóstico do Sistema.
 *
 * Define as interfaces e tipos utilizados pelo DiagnosticsRunner (main process),
 * bridge IPC (preload-web) e página de diagnóstico (web app).
 *
 * @see Requisitos 11.1, 11.2, 11.3, 11.4, 13.4
 */

/** Status de uma verificação individual de subsistema */
export type CheckStatus = 'ok' | 'aviso' | 'erro';

/**
 * Resultado de uma verificação individual de subsistema.
 *
 * Cada verificação do DiagnosticsRunner produz um CheckResult
 * com status, mensagem descritiva e tempo de execução.
 *
 * @see Requisito 11.2
 */
export interface CheckResult {
  /** Identificador do subsistema verificado (ex: 'ntp', 'hash-worker') */
  subsystem: string;
  /** Nome legível do subsistema (ex: 'Sincronização NTP') */
  label: string;
  /** Status da verificação */
  status: CheckStatus;
  /** Mensagem descritiva do resultado */
  message: string;
  /** Tempo de execução da verificação em milissegundos */
  durationMs: number;
  /** Detalhes adicionais (ex: offset NTP, espaço livre, processos detectados) */
  details?: Record<string, unknown>;
  /** Sugestão de ação corretiva (para status 'aviso' ou 'erro') */
  suggestion?: string;
}

/** Status geral de saúde do sistema */
export type SystemHealthStatus = 'saudavel' | 'atencao' | 'problema';

/**
 * Relatório consolidado de diagnóstico do sistema.
 *
 * Contém o resultado de todas as verificações, metadados do ambiente
 * e hash de integridade para detecção de adulteração.
 *
 * @see Requisitos 11.1, 11.3, 11.4, 11.5
 */
export interface DiagnosticsReport {
  /** Status geral do sistema calculado a partir dos checks individuais */
  overallStatus: SystemHealthStatus;
  /** Lista de resultados individuais (um por subsistema) */
  checks: CheckResult[];
  /** Metadados do ambiente de execução */
  environment: {
    appVersion: string;
    electronVersion: string;
    chromiumVersion: string;
    os: string;
    osVersion: string;
    arch: string;
    nodeVersion: string;
  };
  /** Timestamp UTC da execução (ISO 8601) */
  timestamp: string;
  /** Tempo total de execução do diagnóstico em milissegundos */
  totalDurationMs: number;
  /** Hash SHA-256 do relatório serializado (excluindo este campo) */
  reportHash: string;
}

/**
 * Progresso de uma verificação individual durante a execução do diagnóstico.
 *
 * Enviado via IPC para atualização em tempo real na UI.
 *
 * @see Requisito 13.4
 */
export interface DiagnosticsProgress {
  /** Identificador do subsistema sendo verificado */
  subsystem: string;
  /** Nome legível do subsistema */
  label: string;
  /** Status: 'running' enquanto executa, depois o resultado final */
  status: 'running' | CheckStatus;
  /** Índice da verificação atual (0-based) */
  currentIndex: number;
  /** Total de verificações a serem executadas */
  totalChecks: number;
}
