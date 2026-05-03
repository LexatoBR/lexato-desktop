/**
 * Módulo de limpeza de cache e dados transitórios.
 *
 * Responsável por limpar completamente o cache local antes de cada nova captura,
 * garantindo que nenhum dado residual de capturas anteriores contamine a nova sessão.
 * O token de autenticação no keychain do SO NÃO é afetado pela limpeza.
 *
 * @see Requisitos 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 26.7
 */

// ─── Interfaces para injeção de dependência (testabilidade) ─────

/** Informações de um arquivo no sistema de arquivos */
export interface FileInfo {
  name: string;
  isDirectory: boolean;
  /** Timestamp de modificação em milissegundos (epoch) */
  mtimeMs: number;
}

/** Abstração de operações do sistema de arquivos */
export interface FileSystem {
  /** Lista arquivos e diretórios em um caminho */
  readdir(dirPath: string): Promise<string[]>;
  /** Obtém informações de um arquivo */
  stat(filePath: string): Promise<FileInfo>;
  /** Remove um arquivo */
  unlink(filePath: string): Promise<void>;
  /** Remove um diretório (deve estar vazio) */
  rmdir(dirPath: string): Promise<void>;
  /** Verifica se um caminho existe */
  exists(filePath: string): Promise<boolean>;
  /** Cria um diretório recursivamente */
  mkdir(dirPath: string): Promise<void>;
}

/** Abstração da sessão Electron para limpeza de cache do Chromium */
export interface ElectronSession {
  /** Limpa dados de armazenamento (cookies, localStorage, cache HTTP, etc.) */
  clearStorageData(options?: { storages?: string[] }): Promise<void>;
  /** Limpa o cache HTTP do Chromium */
  clearCache(): Promise<void>;
}

/** Resultado da operação de limpeza */
export interface CleanupResult {
  /** Se a limpeza foi concluída com sucesso */
  success: boolean;
  /** Número de arquivos removidos */
  filesRemoved: number;
  /** Número de diretórios removidos */
  dirsRemoved: number;
  /** Se o cache do Chromium foi limpo */
  chromiumCacheCleared: boolean;
  /** Erros encontrados durante a limpeza (não fatais) */
  errors: string[];
}

// ─── Implementações padrão ──────────────────────────────────────

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** Implementação padrão do FileSystem usando fs/promises do Node.js */
export class DefaultFileSystem implements FileSystem {
  async readdir(dirPath: string): Promise<string[]> {
    return fs.readdir(dirPath);
  }

  async stat(filePath: string): Promise<FileInfo> {
    const stats = await fs.stat(filePath);
    return {
      name: path.basename(filePath),
      isDirectory: stats.isDirectory(),
      mtimeMs: stats.mtimeMs,
    };
  }

  async unlink(filePath: string): Promise<void> {
    await fs.unlink(filePath);
  }

  async rmdir(dirPath: string): Promise<void> {
    await fs.rm(dirPath, { recursive: true });
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async mkdir(dirPath: string): Promise<void> {
    await fs.mkdir(dirPath, { recursive: true });
  }
}

// ─── Constantes ─────────────────────────────────────────────────

/** Tempo máximo de retenção de arquivos criptografados locais: 24 horas em ms */
const ENCRYPTED_FILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Extensão usada para arquivos locais criptografados de capturas pendentes */
const ENCRYPTED_FILE_EXTENSION = '.lexato-enc';

// ─── CacheCleaner ───────────────────────────────────────────────

/**
 * Gerencia limpeza de cache e dados transitórios do Lexato Desktop.
 *
 * Três responsabilidades principais:
 * 1. Limpar diretório temporário de capturas anteriores
 * 2. Limpar cache do Chromium embutido (cookies, storage, cache HTTP)
 * 3. Remover arquivos locais criptografados com mais de 24 horas
 *
 * O token de autenticação no keychain do SO nunca é afetado.
 */
export class CacheCleaner {
  private readonly fs: FileSystem;
  private readonly capturesTempDir: string;
  private readonly encryptedDir: string;
  private readonly getNow: () => number;

  constructor(
    capturesTempDir: string,
    encryptedDir: string,
    fileSystem?: FileSystem,
    /** Função para obter timestamp atual (injetável para testes) */
    getNow?: () => number,
  ) {
    this.capturesTempDir = capturesTempDir;
    this.encryptedDir = encryptedDir;
    this.fs = fileSystem ?? new DefaultFileSystem();
    this.getNow = getNow ?? (() => Date.now());
  }

  /**
   * Executa limpeza completa antes de uma nova captura.
   * Limpa diretório temporário e cache do Chromium.
   * Não afeta o token de autenticação no keychain.
   *
   * @param session - Sessão Electron para limpeza do cache do Chromium (opcional)
   * @returns Resultado detalhado da limpeza
   *
   * @see Requisitos 16.1, 16.2, 16.3, 16.5, 16.6, 26.7
   */
  async cleanBeforeCapture(session?: ElectronSession): Promise<CleanupResult> {
    const result: CleanupResult = {
      success: true,
      filesRemoved: 0,
      dirsRemoved: 0,
      chromiumCacheCleared: false,
      errors: [],
    };

    // 1. Limpar diretório temporário de capturas anteriores (Req 16.2, 16.4, 16.5)
    const tempResult = await this.cleanDirectory(this.capturesTempDir);
    result.filesRemoved += tempResult.filesRemoved;
    result.dirsRemoved += tempResult.dirsRemoved;
    result.errors.push(...tempResult.errors);

    // 2. Limpar cache do Chromium embutido (Req 16.3)
    if (session) {
      const chromiumOk = await this.clearChromiumCache(session);
      result.chromiumCacheCleared = chromiumOk;
      if (!chromiumOk) {
        result.errors.push('Falha ao limpar cache do Chromium');
      }
    }

    // 3. Recriar diretório temporário limpo para a nova sessão (Req 16.5)
    try {
      await this.fs.mkdir(this.capturesTempDir);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.errors.push(`Falha ao recriar diretório temporário: ${msg}`);
    }

    result.success = result.errors.length === 0;
    return result;
  }

  /**
   * Remove arquivos locais criptografados com mais de 24 horas.
   * Esses arquivos são mantidos temporariamente quando o upload falha
   * para permitir retry em background.
   *
   * @returns Resultado da limpeza de arquivos expirados
   *
   * @see Requisito 11.9 (limpeza após 24h)
   */
  async cleanExpiredEncryptedFiles(): Promise<CleanupResult> {
    const result: CleanupResult = {
      success: true,
      filesRemoved: 0,
      dirsRemoved: 0,
      chromiumCacheCleared: false,
      errors: [],
    };

    const dirExists = await this.fs.exists(this.encryptedDir);
    if (!dirExists) {
      return result;
    }

    try {
      const entries = await this.fs.readdir(this.encryptedDir);
      const now = this.getNow();

      for (const entry of entries) {
        if (!entry.endsWith(ENCRYPTED_FILE_EXTENSION)) {
          continue;
        }

        const filePath = path.join(this.encryptedDir, entry);

        try {
          const info = await this.fs.stat(filePath);
          const age = now - info.mtimeMs;

          if (age >= ENCRYPTED_FILE_MAX_AGE_MS) {
            await this.fs.unlink(filePath);
            result.filesRemoved++;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          result.errors.push(`Falha ao processar ${entry}: ${msg}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.errors.push(`Falha ao listar diretório de arquivos criptografados: ${msg}`);
    }

    result.success = result.errors.length === 0;
    return result;
  }

  /**
   * Remove recursivamente todo o conteúdo de um diretório.
   * O diretório em si é preservado (apenas seu conteúdo é removido).
   */
  private async cleanDirectory(
    dirPath: string,
  ): Promise<{ filesRemoved: number; dirsRemoved: number; errors: string[] }> {
    const stats = { filesRemoved: 0, dirsRemoved: 0, errors: [] as string[] };

    const dirExists = await this.fs.exists(dirPath);
    if (!dirExists) {
      return stats;
    }

    try {
      const entries = await this.fs.readdir(dirPath);

      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry);

        try {
          const info = await this.fs.stat(fullPath);

          if (info.isDirectory) {
            // Remover subdiretório recursivamente
            await this.fs.rmdir(fullPath);
            stats.dirsRemoved++;
          } else {
            await this.fs.unlink(fullPath);
            stats.filesRemoved++;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          stats.errors.push(`Falha ao remover ${entry}: ${msg}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      stats.errors.push(`Falha ao listar diretório ${dirPath}: ${msg}`);
    }

    return stats;
  }

  /**
   * Limpa cache do Chromium embutido: cookies, localStorage, sessionStorage,
   * cache HTTP, indexedDB, serviceWorkers, etc.
   *
   * @see Requisito 16.3
   */
  private async clearChromiumCache(session: ElectronSession): Promise<boolean> {
    try {
      // Limpar todos os dados de armazenamento do Chromium
      await session.clearStorageData({
        storages: [
          'cookies',
          'localstorage',
          'sessionstorage',
          'cachestorage',
          'indexdb',
          'serviceworkers',
          'shadercache',
        ],
      });

      // Limpar cache HTTP separadamente
      await session.clearCache();

      return true;
    } catch {
      return false;
    }
  }
}
