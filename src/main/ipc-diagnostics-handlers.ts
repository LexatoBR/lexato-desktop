/**
 * Handlers IPC para funcionalidades de diagnóstico via bridge desktop.
 *
 * Registra canais IPC que permitem ao web app (your-app-domain.example.com):
 * - Copiar texto para clipboard
 * - Obter logs recentes sanitizados
 * - Obter histórico de diagnósticos
 * - Exportar relatório como arquivo .txt
 *
 * Todos os handlers validam a origem da requisição antes de processar.
 *
 * @module ipc-diagnostics-handlers
 * @see Requisitos 12.1, 12.4, 13.3, 14.1, 14.2, 15.1, 15.2, 15.3
 */

import { clipboard, dialog, ipcMain } from 'electron';
import * as fs from 'fs';
import { IPC_DESKTOP_BRIDGE } from '../shared/ipc-channels';
import { isAllowedWebOrigin } from './main';
import { createLogger } from './logger';
import { getLogFilePath } from './logger';
import { sanitizeLogLines } from './log-sanitizer';
import { getDiagnosticsHistory } from './diagnostics-history';

const logger = createLogger('IPC-DIAGNOSTICS');

/** Limite máximo de texto para clipboard (500 KB) */
const MAX_CLIPBOARD_SIZE = 500_000;

/** Número máximo de linhas de log retornadas */
const MAX_LOG_LINES = 50;

/**
 * Registra handlers IPC para operações de diagnóstico na bridge desktop.
 *
 * Canais registrados:
 * - `desktop:copy-to-clipboard` — Copiar texto para clipboard do SO
 * - `desktop:get-recent-logs` — Obter últimas 50 linhas do main.log sanitizadas
 * - `desktop:get-diagnostics-history` — Obter histórico dos últimos 5 diagnósticos
 * - `desktop:export-report` — Exportar relatório como arquivo .txt
 */
export function registerDiagnosticsHandlers(): void {

  // ─── Copiar texto para clipboard ────────────────────────────
  ipcMain.handle(IPC_DESKTOP_BRIDGE.COPY_TO_CLIPBOARD, async (event, text: string): Promise<boolean> => {
    const senderUrl = event.senderFrame?.url ?? '';

    if (!isAllowedWebOrigin(senderUrl)) {
      logger.warn('copy-to-clipboard rejeitado — origem inválida:', senderUrl);
      return false;
    }

    if (typeof text !== 'string' || text.length > MAX_CLIPBOARD_SIZE) {
      logger.warn('copy-to-clipboard rejeitado — input inválido, tamanho:', typeof text === 'string' ? text.length : 'não-string');
      return false;
    }

    try {
      clipboard.writeText(text);
      return true;
    } catch (err) {
      logger.error('Falha ao copiar para clipboard:', err);
      return false;
    }
  });

  // ─── Obter logs recentes sanitizados ────────────────────────
  ipcMain.handle(IPC_DESKTOP_BRIDGE.GET_RECENT_LOGS, async (event): Promise<string[]> => {
    const senderUrl = event.senderFrame?.url ?? '';

    if (!isAllowedWebOrigin(senderUrl)) {
      logger.warn('get-recent-logs rejeitado — origem inválida:', senderUrl);
      return [];
    }

    try {
      const logPath = getLogFilePath();
      if (!logPath || !fs.existsSync(logPath)) {
        return [];
      }

      const content = fs.readFileSync(logPath, 'utf-8');
      const lines = content.split('\n').filter(Boolean).slice(-MAX_LOG_LINES);
      return sanitizeLogLines(lines);
    } catch (err) {
      logger.error('Falha ao ler logs recentes:', err);
      return [];
    }
  });

  // ─── Obter histórico de diagnósticos ────────────────────────
  ipcMain.handle(IPC_DESKTOP_BRIDGE.GET_DIAGNOSTICS_HISTORY, async (event): Promise<unknown[]> => {
    const senderUrl = event.senderFrame?.url ?? '';

    if (!isAllowedWebOrigin(senderUrl)) {
      logger.warn('get-diagnostics-history rejeitado — origem inválida:', senderUrl);
      return [];
    }

    try {
      return getDiagnosticsHistory();
    } catch (err) {
      logger.error('Falha ao obter histórico de diagnósticos:', err);
      return [];
    }
  });

  // ─── Exportar relatório como arquivo .txt ───────────────────
  ipcMain.handle(IPC_DESKTOP_BRIDGE.EXPORT_REPORT, async (event, content: string, filename?: string): Promise<boolean> => {
    const senderUrl = event.senderFrame?.url ?? '';

    if (!isAllowedWebOrigin(senderUrl)) {
      logger.warn('export-report rejeitado — origem inválida:', senderUrl);
      return false;
    }

    if (typeof content !== 'string' || content.length === 0) {
      logger.warn('export-report rejeitado — conteúdo inválido');
      return false;
    }

    try {
      // Gera nome padrão com timestamp se não fornecido
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const defaultFilename = filename ??
        `lexato-diagnostico-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.txt`;

      const result = await dialog.showSaveDialog({
        title: 'Exportar Relatório de Diagnóstico',
        defaultPath: defaultFilename,
        filters: [
          { name: 'Arquivo de Texto', extensions: ['txt'] },
        ],
      });

      if (result.canceled || !result.filePath) {
        return false;
      }

      fs.writeFileSync(result.filePath, content, 'utf-8');
      return true;
    } catch (err) {
      logger.error('Falha ao exportar relatório:', err);
      return false;
    }
  });

  logger.debug('Handlers IPC de diagnóstico registrados');
}
