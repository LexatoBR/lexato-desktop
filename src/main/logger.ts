/**
 * Logger estruturado com níveis para o Lexato Desktop.
 *
 * Controla emissão de logs por nível (debug, info, warn, error)
 * via variável de ambiente LEXATO_LOG_LEVEL. Em produção (app.isPackaged),
 * o nível padrão é 'warn', suprimindo debug/info. Em desenvolvimento,
 * o padrão é 'debug' (todos os níveis visíveis).
 *
 * Em produção, logs de nível warn e error são gravados em arquivo
 * para diagnóstico de problemas em campo:
 * - Windows: %APPDATA%\Lexato Desktop\logs\main.log
 * - macOS: ~/Library/Logs/Lexato Desktop/main.log
 * - Linux: ~/.config/Lexato Desktop/logs/main.log
 *
 * Rotação automática: arquivo limitado a 5 MB, com 1 backup (.old).
 *
 * @module logger
 * @see Requisitos 2.6, 3.19, 3.20
 */

import * as fs from 'fs';
import * as path from 'path';

/** Níveis de log ordenados por severidade */
const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 } as const;
type LogLevel = keyof typeof LOG_LEVELS;

/** Tamanho máximo do arquivo de log antes da rotação (5 MB) */
const MAX_LOG_SIZE = 5 * 1024 * 1024;

/**
 * Determina se o app está em modo produção.
 * Usa app.isPackaged do Electron quando disponível.
 */
function isProduction(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron');
    return app?.isPackaged ?? false;
  } catch {
    return false;
  }
}

/**
 * Resolve o nível mínimo de log ativo.
 * Prioridade: LEXATO_LOG_LEVEL > default por ambiente.
 */
function resolveLogLevel(): LogLevel {
  const envLevel = process.env.LEXATO_LOG_LEVEL?.toLowerCase();
  if (envLevel && envLevel in LOG_LEVELS) return envLevel as LogLevel;
  return isProduction() ? 'warn' : 'debug';
}

/** Nível mínimo ativo — calculado uma vez no carregamento do módulo */
const activeLevel = resolveLogLevel();

/**
 * Resolve o caminho do diretório de logs.
 *
 * Usa `app.getPath('userData') + '/logs'` para garantir consistência
 * entre escrita e leitura. `app.getPath('logs')` retorna um caminho
 * diferente no macOS (~/Library/Logs/) que não corresponde ao diretório
 * onde os logs são efetivamente gravados durante o startup.
 *
 * Caminhos resultantes:
 * - Windows: %APPDATA%\lexato-desktop\logs
 * - macOS: ~/Library/Application Support/lexato-desktop/logs
 * - Linux: ~/.config/lexato-desktop/logs
 */
function resolveLogDir(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron');
    // Sempre usa userData como base para consistência entre startup e runtime.
    // app.getPath('logs') no macOS aponta para ~/Library/Logs/ que é diferente
    // do diretório userData, causando divergência entre escrita e leitura.
    const userData = app?.getPath?.('userData');
    if (userData) return path.join(userData, 'logs');
  } catch { /* Electron indisponível (testes, etc.) */ }
  return null;
}

/** Caminho do arquivo de log (null se gravação em arquivo desabilitada) */
let logFilePath: string | null = null;

/** Flag para evitar tentativas repetidas após falha de I/O */
let fileWriteFailed = false;

/**
 * Inicializa o arquivo de log em disco.
 * Chamado de forma lazy na primeira escrita.
 */
function ensureLogFile(): string | null {
  if (logFilePath) return logFilePath;
  if (fileWriteFailed) return null;

  const logDir = resolveLogDir();
  if (!logDir) return null;

  try {
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    logFilePath = path.join(logDir, 'main.log');
    return logFilePath;
  } catch {
    fileWriteFailed = true;
    return null;
  }
}

/**
 * Rotaciona o arquivo de log se exceder o tamanho máximo.
 * Mantém apenas 1 backup (.old) para limitar uso de disco.
 */
function rotateIfNeeded(filePath: string): void {
  try {
    const stats = fs.statSync(filePath);
    if (stats.size >= MAX_LOG_SIZE) {
      const backupPath = filePath.replace(/\.log$/, '.old.log');
      // Remove backup anterior se existir
      if (fs.existsSync(backupPath)) {
        fs.unlinkSync(backupPath);
      }
      fs.renameSync(filePath, backupPath);
    }
  } catch { /* Arquivo pode não existir ainda — ignora */ }
}

/**
 * Grava uma entrada de log em arquivo de forma síncrona.
 * Apenas warn e error são gravados em arquivo (independente do nível ativo).
 *
 * @param level - Nível do log
 * @param prefix - Prefixo do módulo
 * @param args - Argumentos do log
 */
function writeToFile(level: 'WARN' | 'ERROR', prefix: string, args: unknown[]): void {
  if (!isProduction()) return; // Apenas em produção

  const filePath = ensureLogFile();
  if (!filePath) return;

  try {
    rotateIfNeeded(filePath);

    const timestamp = new Date().toISOString();
    const message = args.map((a) => {
      if (a instanceof Error) return `${a.message}\n${a.stack ?? ''}`;
      if (typeof a === 'object') {
        try { return JSON.stringify(a); } catch { return String(a); }
      }
      return String(a);
    }).join(' ');

    const line = `${timestamp} [${level}] ${prefix} ${message}\n`;
    fs.appendFileSync(filePath, line, 'utf-8');
  } catch {
    // Falha silenciosa — não queremos que o logger cause erros
    fileWriteFailed = true;
  }
}

/** Interface do logger retornado por createLogger */
export interface Logger {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

/**
 * Cria logger estruturado com prefixo de módulo.
 *
 * Cada método emite log apenas se o nível estiver habilitado.
 * Em produção, debug e info são suprimidos por padrão.
 * warn e error são sempre visíveis em todos os ambientes e gravados em arquivo.
 *
 * @param moduleName - Nome do módulo para prefixo (ex: 'IPC', 'PRELOAD')
 * @returns Logger com métodos debug, info, warn, error
 */
export function createLogger(moduleName: string): Logger {
  const prefix = `[${moduleName}]`;

  return {
    debug: (...args: unknown[]) => {
      if (LOG_LEVELS.debug >= LOG_LEVELS[activeLevel]) {
        console.log(prefix, ...args);
      }
    },
    info: (...args: unknown[]) => {
      if (LOG_LEVELS.info >= LOG_LEVELS[activeLevel]) {
        console.log(prefix, ...args);
      }
    },
    warn: (...args: unknown[]) => {
      console.warn(prefix, ...args);
      writeToFile('WARN', prefix, args);
    },
    error: (...args: unknown[]) => {
      console.error(prefix, ...args);
      writeToFile('ERROR', prefix, args);
    },
  };
}

/**
 * Retorna o caminho do arquivo de log atual.
 * Útil para exibir ao usuário ou enviar em relatórios de diagnóstico.
 *
 * @returns Caminho do arquivo de log ou null se indisponível
 */
export function getLogFilePath(): string | null {
  return ensureLogFile();
}
