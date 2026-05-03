/**
 * Testes unitários para ScreenshotCapture.
 *
 * Testa o fluxo completo de captura de screenshot: captura PNG,
 * salvamento MHTML, cálculo de hashes, construção da Merkle Tree
 * e registro no ForensicLogger.
 *
 * Valida: Requisitos 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 17.3
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  captureFullpageScreenshot as captureScreenshot,
  type IScreenshotWebContents,
  type IHashWorker,
  type IMerkleTreeBuilder,
  type IForensicLogger,
  type INTPClient,
  type ScreenshotCaptureDeps,
} from '../screenshot-capture';
import type { MerkleTree } from '../../shared/types';

// ─── Diretório de capturas temporárias ──────────────────────────

const CAPTURES_DIR = path.join(os.tmpdir(), 'lexato-captures');

// ─── Mocks ──────────────────────────────────────────────────────

function createMockWebContents(): IScreenshotWebContents {
  const pngBuffer = Buffer.from('fake-png-data-para-teste');
  return {
    capturePage: vi.fn().mockResolvedValue({
      toPNG: () => pngBuffer,
      getSize: () => ({ width: 1920, height: 1080 }),
    }),
    savePage: vi.fn().mockImplementation(async (fullPath: string, _saveType: string) => {
      // Simula criação do arquivo MHTML
      fs.writeFileSync(fullPath, 'fake-mhtml-content-para-teste');
    }),
    getURL: vi.fn().mockReturnValue('https://exemplo.com.br/pagina'),
    getTitle: vi.fn().mockReturnValue('Página de Exemplo'),
    executeJavaScript: vi.fn().mockImplementation(async (script: string) => {
      // DOM_SERIALIZE_SCRIPT — retorna HTML serializado
      if (script.includes('document.documentElement.outerHTML')) {
        return '<html><body>fake-dom-content</body></html>';
      }
      // PRELOAD_LAZY_CONTENT_SCRIPT — retorna altura da página
      if (script.includes('scrollStep') && script.includes('maxPasses')) {
        return 1080;
      }
      // DOM_CLEANUP_SCRIPT — retorna resultado da análise do DOM
      if (script.includes('getUniqueSelector') && script.includes('categorize')) {
        return {
          modifications: [],
          pageHeight: 1080,
          pageWidth: 1920,
          viewportHeight: 1080,
          viewportWidth: 1920,
          devicePixelRatio: 1,
        };
      }
      // LAZY_LOAD_DETECT_SCRIPT — retorna número de novos elementos
      if (script.includes('waitForVisibleImages') && script.includes('waitForDOMSettle')) {
        return 0;
      }
      // FAVICON_EXTRACT_SCRIPT — retorna null (sem favicon)
      if (script.includes('shortcut icon') && script.includes('favicon.ico')) {
        return null;
      }
      // CAPTURE_FLASH_SCRIPT — efeito visual, sem retorno relevante
      if (script.includes('__lexato_capture_flash__')) {
        return undefined;
      }
      // DOM_RESTORE_SCRIPT — restauração, sem retorno relevante
      if (script.includes('lexatoOriginalPosition')) {
        return undefined;
      }
      // Script de espera pré-captura (duplo rAF + settle)
      if (script.includes('requestAnimationFrame') && script.includes('PRE_CAPTURE_SETTLE_MS') === false) {
        return undefined;
      }
      // scrollTo e outros scripts simples
      return null;
    }),
  };
}

function createMockHashWorker(): IHashWorker {
  let bufferCallCount = 0;
  return {
    hashFile: vi.fn().mockResolvedValue('f'.repeat(64)),
    hashString: vi.fn().mockResolvedValue('c'.repeat(64)),
    hashBuffer: vi.fn().mockImplementation(async () => {
      bufferCallCount++;
      // Retorna hashes distintos para cada artefato (fullpage, mhtml, thumbnail, segmentos)
      const hexChar = bufferCallCount.toString(16).padStart(1, '0');
      return hexChar.repeat(64);
    }),
    terminate: vi.fn().mockResolvedValue(undefined),
  };
}

function createMockMerkleTreeBuilder(): IMerkleTreeBuilder {
  const mockTree: MerkleTree = {
    root: 'e'.repeat(64),
    leaves: [],
    nodes: [],
    depth: 2,
  };
  return {
    build: vi.fn().mockResolvedValue(mockTree),
  };
}

function createMockForensicLogger(): IForensicLogger {
  return {
    logHtmlDownload: vi.fn(),
    logEvent: vi.fn(),
    getLogHash: vi.fn().mockResolvedValue('d'.repeat(64)),
    startSession: vi.fn(),
    finalize: vi.fn().mockReturnValue([]),
    getEntries: vi.fn().mockReturnValue([]),
  };
}

function createMockNTPClient(): INTPClient {
  return {
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:30:00.000Z'),
  };
}

function createDeps(overrides?: Partial<ScreenshotCaptureDeps>): ScreenshotCaptureDeps {
  return {
    hashWorker: createMockHashWorker(),
    merkleTreeBuilder: createMockMerkleTreeBuilder(),
    forensicLogger: createMockForensicLogger(),
    ntpClient: createMockNTPClient(),
    ...overrides,
  };
}

const baseSessionMetadata = {
  sessionId: 'session-123',
  userId: 'user-456',
  environment: {
    os: 'darwin',
    osVersion: '14.0',
    arch: 'arm64',
    lexatoVersion: '1.0.0',
    electronVersion: '40.0.0',
    chromiumVersion: '144.0.0',
  },
  pisaInitHash: 'f'.repeat(64),
};

// ─── Testes ─────────────────────────────────────────────────────

describe('captureScreenshot', () => {
  beforeEach(() => {
    // Garante diretório limpo — try/catch para evitar ENOENT em race conditions
    // quando outros testes paralelos deletam arquivos do mesmo diretório
    if (fs.existsSync(CAPTURES_DIR)) {
      const entries = fs.readdirSync(CAPTURES_DIR);
      for (const entry of entries) {
        try {
          const fullPath = path.join(CAPTURES_DIR, entry);
          const stat = fs.lstatSync(fullPath);
          if (stat.isDirectory()) {
            fs.rmSync(fullPath, { recursive: true, force: true });
          } else {
            fs.unlinkSync(fullPath);
          }
        } catch {
          // Arquivo pode ter sido removido por outro teste entre readdir e lstat
        }
      }
    }
  });

  afterEach(() => {
    // Limpa arquivos criados durante os testes
    if (fs.existsSync(CAPTURES_DIR)) {
      const entries = fs.readdirSync(CAPTURES_DIR);
      for (const entry of entries) {
        try {
          const fullPath = path.join(CAPTURES_DIR, entry);
          const stat = fs.lstatSync(fullPath);
          if (stat.isDirectory()) {
            fs.rmSync(fullPath, { recursive: true, force: true });
          } else {
            fs.unlinkSync(fullPath);
          }
        } catch {
          // Ignora erros de limpeza
        }
      }
    }
  });

  describe('captura de viewport PNG', () => {
    it('deve capturar viewport via webContents.capturePage()', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      // capturePage é chamado para thumbnail + segmentos da captura fullpage
      expect(webContents.capturePage).toHaveBeenCalled();
      expect(webContents.capturePage.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('deve salvar PNG no diretório temporário', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(result.fullpagePath).toContain(CAPTURES_DIR);
      expect(result.fullpagePath).toMatch(/\.png$/);
      expect(fs.existsSync(result.fullpagePath)).toBe(true);
    });

    it('deve retornar resolução nativa da captura', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(result.resolution).toEqual({ width: 1920, height: 1080 });
    });

    it('deve retornar tamanho do arquivo PNG em bytes', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(result.fileSizeBytes).toBeGreaterThan(0);
    });
  });

  describe('download MHTML', () => {
    it('deve salvar página como MHTML via webContents.savePage()', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(webContents.savePage).toHaveBeenCalledWith(
        expect.stringContaining('.mhtml'),
        'MHTML',
      );
      expect(fs.existsSync(result.mhtmlPath)).toBe(true);
    });

    it('deve salvar MHTML no mesmo diretório do PNG', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(path.dirname(result.fullpagePath)).toBe(path.dirname(result.mhtmlPath));
    });
  });

  describe('cálculo de hashes SHA-256', () => {
    it('deve calcular hash do PNG e MHTML via HashWorker', async () => {
      const webContents = createMockWebContents();
      const hashWorker = createMockHashWorker();
      const deps = createDeps({ hashWorker });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      // hashBuffer é chamado para verificação de integridade pós-escrita (fullpage, mhtml, thumbnail, segmentos)
      expect(hashWorker.hashBuffer).toHaveBeenCalled();
      expect(hashWorker.hashBuffer.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('deve retornar hashes distintos para PNG e MHTML', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(result.fullpageHash).toHaveLength(64);
      expect(result.mhtmlHash).toHaveLength(64);
      expect(result.fullpageHash).not.toBe(result.mhtmlHash);
    });

    it('deve calcular hash dos metadados via HashWorker.hashString()', async () => {
      const webContents = createMockWebContents();
      const hashWorker = createMockHashWorker();
      const deps = createDeps({ hashWorker });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      // hashString é chamado para DOM original + metadados da sessão
      expect(hashWorker.hashString).toHaveBeenCalled();
      expect(hashWorker.hashString.mock.calls.length).toBeGreaterThanOrEqual(2);
      // Verifica que um dos argumentos é um JSON válido com os metadados
      const calls = (hashWorker.hashString as ReturnType<typeof vi.fn>).mock.calls;
      const metadataCall = calls.find((c: string[]) => {
        try {
          const parsed = JSON.parse(c[0]);
          return parsed.sessionId === 'session-123';
        } catch { return false; }
      });
      expect(metadataCall).toBeDefined();
      const parsed = JSON.parse(metadataCall[0]);
      expect(parsed.userId).toBe('user-456');
      expect(parsed.url).toBe('https://exemplo.com.br/pagina');
    });
  });

  describe('Merkle Tree (Nível 1 PCC)', () => {
    it('deve construir Merkle Tree com folhas dos artefatos forenses', async () => {
      const webContents = createMockWebContents();
      const merkleTreeBuilder = createMockMerkleTreeBuilder();
      const deps = createDeps({ merkleTreeBuilder });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(merkleTreeBuilder.build).toHaveBeenCalledOnce();
      const leaves = (merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0];
      // Folhas: fullpage, mhtml, dom_original, metadata, forensic_log, thumbnail (mínimo 6)
      expect(leaves.length).toBeGreaterThanOrEqual(6);
    });

    it('deve incluir folha do tipo capture (PNG)', async () => {
      const webContents = createMockWebContents();
      const merkleTreeBuilder = createMockMerkleTreeBuilder();
      const deps = createDeps({ merkleTreeBuilder });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      const leaves = (merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const captureLeaf = leaves.find((l: { type: string }) => l.type === 'capture');
      expect(captureLeaf).toBeDefined();
      expect(captureLeaf.hash).toHaveLength(64);
      expect(captureLeaf.label).toMatch(/\.png$/);
    });

    it('deve incluir folha do tipo html (MHTML)', async () => {
      const webContents = createMockWebContents();
      const merkleTreeBuilder = createMockMerkleTreeBuilder();
      const deps = createDeps({ merkleTreeBuilder });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      const leaves = (merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const htmlLeaf = leaves.find((l: { type: string }) => l.type === 'html');
      expect(htmlLeaf).toBeDefined();
      expect(htmlLeaf.hash).toHaveLength(64);
      expect(htmlLeaf.label).toMatch(/\.mhtml$/);
    });

    it('deve incluir folha do tipo metadata', async () => {
      const webContents = createMockWebContents();
      const merkleTreeBuilder = createMockMerkleTreeBuilder();
      const deps = createDeps({ merkleTreeBuilder });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      const leaves = (merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const metadataLeaf = leaves.find((l: { type: string }) => l.type === 'metadata');
      expect(metadataLeaf).toBeDefined();
      expect(metadataLeaf.label).toBe('metadados da sessão');
    });

    it('deve incluir folha do tipo forensic_log', async () => {
      const webContents = createMockWebContents();
      const merkleTreeBuilder = createMockMerkleTreeBuilder();
      const deps = createDeps({ merkleTreeBuilder });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      const leaves = (merkleTreeBuilder.build as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const logLeaf = leaves.find((l: { type: string }) => l.type === 'forensic_log');
      expect(logLeaf).toBeDefined();
      expect(logLeaf.label).toBe('log forense');
    });

    it('deve retornar merkleRoot no resultado', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(result.merkleRoot).toBe('e'.repeat(64));
    });
  });

  describe('registro no ForensicLogger', () => {
    it('deve registrar download do HTML com URL, hash e tamanho', async () => {
      const webContents = createMockWebContents();
      const forensicLogger = createMockForensicLogger();
      const deps = createDeps({ forensicLogger });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(forensicLogger.logHtmlDownload).toHaveBeenCalledWith({
        url: 'https://exemplo.com.br/pagina',
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        fileSize: expect.any(Number),
      });
    });

    it('deve registrar evento de captura fullpage concluída', async () => {
      const webContents = createMockWebContents();
      const forensicLogger = createMockForensicLogger();
      const deps = createDeps({ forensicLogger });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        timestampUTC: '2025-01-15T10:30:00.000Z',
        event: 'fullpage_screenshot_complete',
      }));
    });

    it('deve registrar evento de hash calculado', async () => {
      const webContents = createMockWebContents();
      const forensicLogger = createMockForensicLogger();
      const deps = createDeps({ forensicLogger });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(forensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        timestampUTC: '2025-01-15T10:30:00.000Z',
        event: 'hash_calculated',
      }));
    });

    it('deve obter hash do log forense para inclusão na Merkle Tree', async () => {
      const webContents = createMockWebContents();
      const forensicLogger = createMockForensicLogger();
      const deps = createDeps({ forensicLogger });

      await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(forensicLogger.getLogHash).toHaveBeenCalledOnce();
    });
  });

  describe('resultado da captura', () => {
    it('deve retornar captureId no formato UUID', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      // UUID v4: 8-4-4-4-12 caracteres hexadecimais
      expect(result.captureId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });

    it('deve retornar merkleTree completa no resultado', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(result.merkleRoot).toBeDefined();
      expect(result.merkleRoot).toBe('e'.repeat(64));
    });

    it('deve retornar caminhos dos arquivos PNG e MHTML', async () => {
      const webContents = createMockWebContents();
      const deps = createDeps();

      const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

      expect(result.fullpagePath).toMatch(/\.png$/);
      expect(result.mhtmlPath).toMatch(/\.mhtml$/);
    });

    it('deve gerar captureId único a cada chamada', async () => {
      const webContents = createMockWebContents();

      const result1 = await captureScreenshot(webContents, createDeps(), baseSessionMetadata);
      const result2 = await captureScreenshot(webContents, createDeps(), baseSessionMetadata);

      expect(result1.captureId).not.toBe(result2.captureId);
    });
  });
});
