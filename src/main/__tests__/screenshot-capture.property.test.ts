/**
 * Teste de propriedade para o fluxo de captura de screenshot.
 *
 * Propriedade 4: Integridade da captura de screenshot
 * Para qualquer screenshot capturado, o hash SHA-256 calculado localmente
 * deve ser idêntico ao hash recalculado do mesmo arquivo.
 *
 * **Valida: Requisitos 7.4, 28.3**
 *
 * @see design.md — ScreenshotCapture / HashWorker interfaces
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash } from 'crypto';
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

/**
 * Usa um diretório único por processo para evitar interferência
 * entre forks paralelos do vitest que compartilham o mesmo tmpdir.
 */
const { UNIQUE_TMPDIR } = vi.hoisted(() => {
  const osMod = require('os');
  const pathMod = require('path');
  return {
    UNIQUE_TMPDIR: pathMod.join(osMod.tmpdir(), `lexato-prop-${process.pid}`),
  };
});

// Mocka os.tmpdir() para que o módulo screenshot-capture use o diretório isolado
vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return {
    ...actual,
    tmpdir: () => UNIQUE_TMPDIR,
  };
});

// ─── Diretório de capturas temporárias ──────────────────────────

const CAPTURES_DIR = path.join(UNIQUE_TMPDIR, 'lexato-captures');

// ─── Helpers ────────────────────────────────────────────────────

/** Calcula SHA-256 de um arquivo de forma independente (sem usar o HashWorker) */
function sha256File(filePath: string): string {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Arquivo não encontrado para verificação de hash: ${filePath}`);
  }
  const content = fs.readFileSync(filePath);
  return createHash('sha256').update(content).digest('hex');
}

/** Cria mock do webContents com buffer PNG arbitrário */
function createMockWebContents(pngBuffer: Buffer): IScreenshotWebContents {
  return {
    capturePage: vi.fn().mockResolvedValue({
      toPNG: () => pngBuffer,
      getSize: () => ({ width: 1920, height: 1080 }),
    }),
    savePage: vi.fn().mockImplementation(async (fullPath: string) => {
      fs.writeFileSync(fullPath, 'conteúdo-mhtml-simulado');
    }),
    getURL: vi.fn().mockReturnValue('https://exemplo.com.br/pagina'),
    getTitle: vi.fn().mockReturnValue('Página de Teste'),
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
      if (script.includes('requestAnimationFrame')) {
        return undefined;
      }
      // scrollTo e outros scripts simples
      return null;
    }),
  };
}

/**
 * Cria HashWorker que calcula SHA-256 real via crypto.
 * Isso garante que o hash retornado é determinístico e verificável.
 */
function createRealHashWorker(): IHashWorker {
  return {
    hashFile: vi.fn().mockImplementation(async (filePath: string) => {
      return sha256File(filePath);
    }),
    hashString: vi.fn().mockImplementation(async (data: string) => {
      return createHash('sha256').update(data, 'utf-8').digest('hex');
    }),
    hashBuffer: vi.fn().mockImplementation(async (buffer: Buffer) => {
      return createHash('sha256').update(buffer).digest('hex');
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
  return { build: vi.fn().mockResolvedValue(mockTree) };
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

const baseSessionMetadata = {
  sessionId: 'session-prop-test',
  userId: 'user-prop-test',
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

// ─── Testes de Propriedade ──────────────────────────────────────

describe('ScreenshotCapture — Teste de Propriedade', () => {
  beforeEach(() => {
    // Garante que o diretório de capturas existe antes de cada teste
    if (!fs.existsSync(CAPTURES_DIR)) {
      fs.mkdirSync(CAPTURES_DIR, { recursive: true });
    }
    for (const file of fs.readdirSync(CAPTURES_DIR)) {
      try { fs.unlinkSync(path.join(CAPTURES_DIR, file)); } catch { /* ignora */ }
    }
  });

  afterEach(() => {
    if (fs.existsSync(CAPTURES_DIR)) {
      for (const file of fs.readdirSync(CAPTURES_DIR)) {
        try { fs.unlinkSync(path.join(CAPTURES_DIR, file)); } catch { /* ignora */ }
      }
      // Não remove o diretório CAPTURES_DIR pois é compartilhado entre testes paralelos
    }
    if (fs.existsSync(UNIQUE_TMPDIR)) {
      try { fs.rmdirSync(UNIQUE_TMPDIR, { recursive: true } as fs.RmDirOptions); } catch { /* ignora */ }
    }
  });

  /**
   * Propriedade 4: Integridade da captura de screenshot
   *
   * Para qualquer conteúdo PNG gerado aleatoriamente, quando
   * `captureScreenshot()` salva o arquivo e calcula o hash via HashWorker,
   * recalcular o SHA-256 do arquivo salvo em disco deve produzir
   * exatamente o mesmo hash retornado no resultado.
   *
   * Isso garante que nenhuma corrupção ocorre entre a captura,
   * o salvamento em disco e o cálculo do hash.
   *
   * **Valida: Requisitos 7.4, 28.3**
   */
  it('hash SHA-256 do PNG deve ser idêntico ao recalculado do arquivo salvo', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ minLength: 1, maxLength: 1024 }),
        async (bytes: Uint8Array) => {
          const pngBuffer = Buffer.from(bytes);
          const webContents = createMockWebContents(pngBuffer);

          const deps: ScreenshotCaptureDeps = {
            hashWorker: createRealHashWorker(),
            merkleTreeBuilder: createMockMerkleTreeBuilder(),
            forensicLogger: createMockForensicLogger(),
            ntpClient: createMockNTPClient(),
          };

          const result = await captureScreenshot(webContents, deps, baseSessionMetadata);

          // Recalcula o hash do arquivo PNG salvo em disco de forma independente
          const recalculatedHash = sha256File(result.fullpagePath);

          // O hash retornado pela captura deve ser idêntico ao recalculado
          expect(result.fullpageHash).toBe(recalculatedHash);

          // O hash deve ser um SHA-256 válido (64 caracteres hexadecimais)
          expect(result.fullpageHash).toMatch(/^[a-f0-9]{64}$/);
        },
      ),
      { numRuns: 20 },
    );
  }, 60_000);
});
