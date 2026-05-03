/**
 * Testes unitários para o CacheCleaner.
 *
 * Testa limpeza de diretório temporário, cache do Chromium,
 * remoção de arquivos criptografados expirados e proteção do keychain.
 *
 * @see Requisitos 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 26.7
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  CacheCleaner,
  type FileSystem,
  type ElectronSession,
  type FileInfo,
} from '../cache-cleaner';

// ─── Helpers ────────────────────────────────────────────────────

const TEMP_DIR = '/tmp/lexato-captures';
const ENCRYPTED_DIR = '/tmp/lexato-encrypted';
const ONE_HOUR_MS = 60 * 60 * 1000;
const TWENTY_FIVE_HOURS_MS = 25 * ONE_HOUR_MS;

/** Cria um FileSystem mock com comportamento configurável */
function createMockFs(): FileSystem & {
  [K in keyof FileSystem]: ReturnType<typeof vi.fn>;
} {
  return {
    readdir: vi.fn().mockResolvedValue([]),
    stat: vi.fn(),
    unlink: vi.fn().mockResolvedValue(undefined),
    rmdir: vi.fn().mockResolvedValue(undefined),
    exists: vi.fn().mockResolvedValue(true),
    mkdir: vi.fn().mockResolvedValue(undefined),
  } as any;
}

/** Cria uma sessão Electron mock */
function createMockSession(): ElectronSession & {
  [K in keyof ElectronSession]: ReturnType<typeof vi.fn>;
} {
  return {
    clearStorageData: vi.fn().mockResolvedValue(undefined),
    clearCache: vi.fn().mockResolvedValue(undefined),
  } as any;
}

/** Cria FileInfo para um arquivo com idade específica */
function fileInfo(name: string, ageMs: number, now: number, isDir = false): FileInfo {
  return {
    name,
    isDirectory: isDir,
    mtimeMs: now - ageMs,
  };
}

describe('CacheCleaner', () => {
  let mockFs: ReturnType<typeof createMockFs>;
  let mockSession: ReturnType<typeof createMockSession>;
  let cleaner: CacheCleaner;
  const NOW = Date.now();

  beforeEach(() => {
    mockFs = createMockFs();
    mockSession = createMockSession();
    cleaner = new CacheCleaner(TEMP_DIR, ENCRYPTED_DIR, mockFs, () => NOW);
  });

  // ─── cleanBeforeCapture() ─────────────────────────────────────

  describe('cleanBeforeCapture()', () => {
    it('deve limpar diretório temporário de capturas anteriores (Requisito 16.2)', async () => {
      mockFs.readdir.mockResolvedValueOnce(['screenshot.png', 'page.mhtml', 'log.json']);
      mockFs.stat
        .mockResolvedValueOnce(fileInfo('screenshot.png', ONE_HOUR_MS, NOW))
        .mockResolvedValueOnce(fileInfo('page.mhtml', ONE_HOUR_MS, NOW))
        .mockResolvedValueOnce(fileInfo('log.json', ONE_HOUR_MS, NOW));

      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(mockFs.unlink).toHaveBeenCalledTimes(3);
      expect(result.filesRemoved).toBe(3);
      expect(result.success).toBe(true);
    });

    it('deve remover subdiretórios recursivamente do diretório temporário', async () => {
      mockFs.readdir.mockResolvedValueOnce(['session-abc', 'capture.png']);
      mockFs.stat
        .mockResolvedValueOnce(fileInfo('session-abc', ONE_HOUR_MS, NOW, true))
        .mockResolvedValueOnce(fileInfo('capture.png', ONE_HOUR_MS, NOW));

      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(mockFs.rmdir).toHaveBeenCalledWith(`${TEMP_DIR}/session-abc`);
      expect(mockFs.unlink).toHaveBeenCalledWith(`${TEMP_DIR}/capture.png`);
      expect(result.dirsRemoved).toBe(1);
      expect(result.filesRemoved).toBe(1);
    });

    it('deve limpar cache do Chromium embutido via session (Requisito 16.3)', async () => {
      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(mockSession.clearStorageData).toHaveBeenCalledWith({
        storages: expect.arrayContaining([
          'cookies',
          'localstorage',
          'sessionstorage',
          'cachestorage',
          'indexdb',
          'serviceworkers',
        ]),
      });
      expect(mockSession.clearCache).toHaveBeenCalled();
      expect(result.chromiumCacheCleared).toBe(true);
    });

    it('deve recriar diretório temporário limpo após limpeza (Requisito 16.5)', async () => {
      await cleaner.cleanBeforeCapture(mockSession);

      expect(mockFs.mkdir).toHaveBeenCalledWith(TEMP_DIR);
    });

    it('deve funcionar sem sessão Electron (limpeza apenas do sistema de arquivos)', async () => {
      const result = await cleaner.cleanBeforeCapture();

      expect(result.chromiumCacheCleared).toBe(false);
      expect(result.success).toBe(true);
      expect(mockFs.mkdir).toHaveBeenCalledWith(TEMP_DIR);
    });

    it('deve continuar limpeza mesmo quando um arquivo falha ao ser removido', async () => {
      mockFs.readdir.mockResolvedValueOnce(['locked.png', 'ok.png']);
      mockFs.stat
        .mockResolvedValueOnce(fileInfo('locked.png', ONE_HOUR_MS, NOW))
        .mockResolvedValueOnce(fileInfo('ok.png', ONE_HOUR_MS, NOW));
      mockFs.unlink
        .mockRejectedValueOnce(new Error('EACCES: permissão negada'))
        .mockResolvedValueOnce(undefined);

      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(result.filesRemoved).toBe(1);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain('locked.png');
      expect(result.success).toBe(false);
    });

    it('deve tratar diretório temporário inexistente sem erro', async () => {
      mockFs.exists.mockResolvedValueOnce(false);

      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(mockFs.readdir).not.toHaveBeenCalled();
      expect(result.filesRemoved).toBe(0);
    });

    it('deve registrar erro quando clearStorageData falha (Requisito 16.3)', async () => {
      mockSession.clearStorageData.mockRejectedValueOnce(new Error('Sessão inválida'));

      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(result.chromiumCacheCleared).toBe(false);
      expect(result.errors).toContain('Falha ao limpar cache do Chromium');
    });

    it('deve registrar erro quando clearCache falha', async () => {
      mockSession.clearCache.mockRejectedValueOnce(new Error('Cache inacessível'));

      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(result.chromiumCacheCleared).toBe(false);
    });
  });

  // ─── cleanExpiredEncryptedFiles() ─────────────────────────────

  describe('cleanExpiredEncryptedFiles()', () => {
    it('deve remover arquivos criptografados com mais de 24 horas', async () => {
      mockFs.readdir.mockResolvedValueOnce([
        'capture-old.lexato-enc',
        'capture-recent.lexato-enc',
      ]);
      mockFs.stat
        .mockResolvedValueOnce(fileInfo('capture-old.lexato-enc', TWENTY_FIVE_HOURS_MS, NOW))
        .mockResolvedValueOnce(fileInfo('capture-recent.lexato-enc', ONE_HOUR_MS, NOW));

      const result = await cleaner.cleanExpiredEncryptedFiles();

      expect(mockFs.unlink).toHaveBeenCalledTimes(1);
      expect(mockFs.unlink).toHaveBeenCalledWith(`${ENCRYPTED_DIR}/capture-old.lexato-enc`);
      expect(result.filesRemoved).toBe(1);
      expect(result.success).toBe(true);
    });

    it('deve ignorar arquivos sem extensão .lexato-enc', async () => {
      mockFs.readdir.mockResolvedValueOnce([
        'capture.lexato-enc',
        'notes.txt',
        'config.json',
      ]);
      mockFs.stat.mockResolvedValueOnce(
        fileInfo('capture.lexato-enc', TWENTY_FIVE_HOURS_MS, NOW),
      );

      const result = await cleaner.cleanExpiredEncryptedFiles();

      expect(mockFs.stat).toHaveBeenCalledTimes(1);
      expect(mockFs.unlink).toHaveBeenCalledTimes(1);
    });

    it('deve preservar arquivos criptografados com menos de 24 horas', async () => {
      mockFs.readdir.mockResolvedValueOnce(['recent.lexato-enc']);
      mockFs.stat.mockResolvedValueOnce(fileInfo('recent.lexato-enc', ONE_HOUR_MS, NOW));

      const result = await cleaner.cleanExpiredEncryptedFiles();

      expect(mockFs.unlink).not.toHaveBeenCalled();
      expect(result.filesRemoved).toBe(0);
    });

    it('deve retornar sucesso quando diretório de criptografados não existe', async () => {
      mockFs.exists.mockResolvedValueOnce(false);

      const result = await cleaner.cleanExpiredEncryptedFiles();

      expect(result.success).toBe(true);
      expect(result.filesRemoved).toBe(0);
      expect(mockFs.readdir).not.toHaveBeenCalled();
    });

    it('deve continuar processando quando um arquivo falha', async () => {
      mockFs.readdir.mockResolvedValueOnce([
        'fail.lexato-enc',
        'ok.lexato-enc',
      ]);
      mockFs.stat
        .mockRejectedValueOnce(new Error('ENOENT'))
        .mockResolvedValueOnce(fileInfo('ok.lexato-enc', TWENTY_FIVE_HOURS_MS, NOW));

      const result = await cleaner.cleanExpiredEncryptedFiles();

      expect(mockFs.unlink).toHaveBeenCalledTimes(1);
      expect(result.filesRemoved).toBe(1);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain('fail.lexato-enc');
    });

    it('deve remover arquivo exatamente no limite de 24 horas', async () => {
      const exactlyTwentyFourHours = 24 * 60 * 60 * 1000;
      mockFs.readdir.mockResolvedValueOnce(['boundary.lexato-enc']);
      mockFs.stat.mockResolvedValueOnce(
        fileInfo('boundary.lexato-enc', exactlyTwentyFourHours, NOW),
      );

      const result = await cleaner.cleanExpiredEncryptedFiles();

      expect(mockFs.unlink).toHaveBeenCalledTimes(1);
      expect(result.filesRemoved).toBe(1);
    });
  });

  // ─── Proteção do keychain (Requisito 16.6) ───────────────────

  describe('Proteção do token de autenticação (Requisito 16.6)', () => {
    it('não deve interagir com keychain durante limpeza de cache', async () => {
      mockFs.readdir.mockResolvedValueOnce(['data.tmp']);
      mockFs.stat.mockResolvedValueOnce(fileInfo('data.tmp', ONE_HOUR_MS, NOW));

      await cleaner.cleanBeforeCapture(mockSession);

      // Verifica que apenas operações de arquivo e sessão foram chamadas
      // Nenhuma operação de keychain (keytar) é invocada pelo CacheCleaner
      expect(mockFs.unlink).toHaveBeenCalledWith(`${TEMP_DIR}/data.tmp`);
      expect(mockSession.clearStorageData).toHaveBeenCalled();
      expect(mockSession.clearCache).toHaveBeenCalled();
      // O CacheCleaner não tem acesso ao keychain — por design
    });
  });

  // ─── Tratamento de erros ──────────────────────────────────────

  describe('Tratamento de erros', () => {
    it('deve registrar erro quando readdir falha no diretório temporário', async () => {
      mockFs.exists.mockResolvedValueOnce(true);
      mockFs.readdir.mockRejectedValueOnce(new Error('EACCES'));

      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toContain('Falha ao listar diretório');
    });

    it('deve registrar erro quando mkdir falha ao recriar diretório temporário', async () => {
      mockFs.mkdir.mockRejectedValueOnce(new Error('ENOSPC: sem espaço'));

      const result = await cleaner.cleanBeforeCapture(mockSession);

      expect(result.errors.some((e) => e.includes('recriar diretório temporário'))).toBe(true);
    });

    it('deve registrar erro quando readdir falha no diretório de criptografados', async () => {
      mockFs.exists.mockResolvedValueOnce(true);
      mockFs.readdir.mockRejectedValueOnce(new Error('EACCES'));

      const result = await cleaner.cleanExpiredEncryptedFiles();

      expect(result.success).toBe(false);
      expect(result.errors[0]).toContain('Falha ao listar diretório de arquivos criptografados');
    });
  });
});
