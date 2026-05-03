/**
 * Persistência do histórico de diagnósticos.
 *
 * Armazena os últimos 5 relatórios de diagnóstico em arquivo JSON
 * no diretório userData do Electron. Relatórios mais antigos são
 * removidos automaticamente ao exceder o limite.
 *
 * @module diagnostics-history
 * @see Requisitos 13.1, 13.2, 13.3
 */

import * as fs from 'fs';
import * as path from 'path';
import { createLogger } from './logger';

const logger = createLogger('DiagnosticsHistory');

/** Nome do arquivo de persistência */
const HISTORY_FILE = 'diagnostics-history.json';

/** Número máximo de relatórios mantidos no histórico */
export const MAX_HISTORY = 5;

/**
 * Interface de um relatório de diagnóstico persistido.
 * Compatível com o DiagnosticsReport existente.
 */
export interface PersistedDiagnosticsReport {
  /** Timestamp ISO 8601 de quando o diagnóstico foi executado */
  timestamp: string;
  /** Dados do relatório (formato livre para compatibilidade) */
  [key: string]: unknown;
}

/**
 * Resolve o caminho do arquivo de histórico.
 * Usa app.getPath('userData') do Electron quando disponível.
 *
 * @param userDataPath - Caminho opcional para o diretório userData (para testes)
 * @returns Caminho completo do arquivo de histórico
 */
export function resolveHistoryPath(userDataPath?: string): string {
  if (userDataPath) {
    return path.join(userDataPath, HISTORY_FILE);
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron');
    return path.join(app.getPath('userData'), HISTORY_FILE);
  } catch {
    // Fallback para testes sem Electron
    return path.join(process.cwd(), HISTORY_FILE);
  }
}

/**
 * Salva um relatório de diagnóstico no histórico.
 * Mantém no máximo MAX_HISTORY relatórios, removendo os mais antigos.
 *
 * @param report - Relatório a persistir
 * @param userDataPath - Caminho opcional para o diretório userData (para testes)
 */
export function saveDiagnosticsReport(
  report: PersistedDiagnosticsReport,
  userDataPath?: string,
): void {
  const historyPath = resolveHistoryPath(userDataPath);

  let history: PersistedDiagnosticsReport[] = [];

  try {
    if (fs.existsSync(historyPath)) {
      const raw = fs.readFileSync(historyPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        history = parsed;
      }
    }
  } catch (err) {
    logger.warn('Histórico de diagnósticos corrompido, recriando:', err);
    history = [];
  }

  // Insere o novo relatório no início (mais recente primeiro)
  history.unshift(report);

  // Mantém apenas os MAX_HISTORY mais recentes
  if (history.length > MAX_HISTORY) {
    history = history.slice(0, MAX_HISTORY);
  }

  try {
    fs.writeFileSync(historyPath, JSON.stringify(history, null, 2), 'utf-8');
  } catch (err) {
    logger.error('Falha ao salvar histórico de diagnósticos:', err);
  }
}

/**
 * Retorna o histórico de diagnósticos persistido.
 *
 * @param userDataPath - Caminho opcional para o diretório userData (para testes)
 * @returns Array de relatórios (mais recente primeiro), vazio se inexistente
 */
export function getDiagnosticsHistory(
  userDataPath?: string,
): PersistedDiagnosticsReport[] {
  const historyPath = resolveHistoryPath(userDataPath);

  try {
    if (!fs.existsSync(historyPath)) {
      return [];
    }

    const raw = fs.readFileSync(historyPath, 'utf-8');
    const parsed = JSON.parse(raw);

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed;
  } catch (err) {
    logger.warn('Falha ao ler histórico de diagnósticos:', err);
    return [];
  }
}
