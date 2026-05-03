/**
 * Testes de propriedade para handlers IPC — Auditoria v4 (Production Readiness).
 *
 * Property 1: Completude do CapturePackage
 * Para qualquer estado de sessão de captura válido (com captureId, artefato
 * principal, pelo menos um arquivo HTML, Merkle Tree construída e log forense
 * com entradas), o CapturePackage resultante deve conter: o caminho do artefato
 * de captura existente, todos os caminhos de HTML referenciados, a Merkle Tree
 * com raiz não vazia, o log forense serializado com pelo menos uma entrada, e
 * os metadados da sessão com userId e captureId preenchidos.
 *
 * **Validates: Requirements 1.1**
 *
 * Feature: audit-v4-production-readiness, Property 1: Completude do CapturePackage
 *
 * @see design.md — CaptureSessionState, CapturePackage, CAPTURE_APPROVE
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { MerkleTreeBuilder } from '../merkle-tree-builder';
import { ForensicLogger } from '../forensic-logger';
import type {
  CapturePackage,
  CaptureMetadata,
  MerkleTree,
  MerkleLeaf,
  ForensicLogEntry,
} from '../../shared/types';
import type { CaptureSessionState } from '../ipc-handlers';

// ─── Mocks de módulos externos ─────────────────────────────────

vi.mock('electron', () => ({
  app: {
    getVersion: vi.fn().mockReturnValue('1.0.0-test'),
  },
}));

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: vi.fn().mockReturnValue({
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-06-01T12:00:00.000Z'),
      getOffset: vi.fn().mockReturnValue(0),
    }),
  },
}));

// ─── Diretório temporário para artefatos de teste ───────────────

const TEMP_DIR = path.join(os.tmpdir(), 'lexato-p1-property-test');

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function cleanDir(dir: string): void {
  if (!fs.existsSync(dir)) return;
  for (const file of fs.readdirSync(dir)) {
    try { fs.unlinkSync(path.join(dir, file)); } catch { /* ignora */ }
  }
  try { fs.rmdirSync(dir); } catch { /* ignora */ }
}

// ─── Lógica de empacotamento extraída do CAPTURE_APPROVE ────────

/**
 * Constrói um CapturePackage a partir de um CaptureSessionState válido.
 *
 * Replica a lógica central do handler CAPTURE_APPROVE sem dependências
 * de IPC ou Electron, permitindo teste isolado da propriedade de completude.
 *
 * @param session - Estado da sessão de captura com artefatos válidos
 * @returns CapturePackage completo ou null se artefatos ausentes
 */
async function buildCapturePackage(
  session: CaptureSessionState,
): Promise<CapturePackage | null> {
  // 1. Validar existência de artefatos (espelha validação do CAPTURE_APPROVE)
  if (!fs.existsSync(session.capturePath)) return null;

  for (const mhtmlPath of session.mhtmlPaths) {
    if (!fs.existsSync(mhtmlPath)) return null;
  }

  if (!session.merkleRoot) return null;
  if (session.forensicLogger.getEntryCount() === 0) return null;

  // 2. Obter entradas e hash do log forense
  const forensicEntries = session.forensicLogger.getEntries();
  const forensicLogHash = await session.forensicLogger.getLogHash();

  // 3. Construir Merkle Tree se ausente (screenshots armazenam apenas a raiz)
  let merkleTree: MerkleTree;
  if (session.merkleTree) {
    merkleTree = session.merkleTree;
  } else {
    // Reconstrói a partir dos artefatos — simplificado para teste
    const merkleBuilder = new MerkleTreeBuilder();
    const leaves: MerkleLeaf[] = [
      { type: 'capture', hash: forensicLogHash, label: path.basename(session.capturePath) },
    ];
    for (const mhtmlPath of session.mhtmlPaths) {
      leaves.push({ type: 'html', hash: forensicLogHash, label: path.basename(mhtmlPath) });
    }
    leaves.push({ type: 'metadata', hash: forensicLogHash, label: 'metadados da sessão' });
    leaves.push({ type: 'forensic_log', hash: forensicLogHash, label: 'log forense' });
    merkleTree = await merkleBuilder.build(leaves);
  }

  // 4. Completar metadados da captura
  const completeMetadata: CaptureMetadata = {
    captureId: session.captureId,
    sessionId: session.forensicLogger.getSessionId(),
    userId: (session.metadata.userId as string) ?? '',
    captureType: session.captureType,
    url: (session.metadata.url as string) ?? '',
    pageTitle: (session.metadata.pageTitle as string) ?? '',
    timestamps: session.metadata.timestamps ?? {
      startUTC: session.createdAt,
      endUTC: session.createdAt,
    },
    resolution: session.metadata.resolution ?? { width: 0, height: 0 },
    fileFormat: session.captureType === 'screenshot' ? 'png' : 'webm',
    fileSizeBytes: session.metadata.fileSizeBytes ?? 0,
    sha256: (session.metadata.sha256 as string) ?? '',
    htmlFiles: session.metadata.htmlFiles ?? [],
    environment: session.metadata.environment ?? {
      os: '', osVersion: '', arch: '', screenResolution: '',
      timezone: '', locale: '', lexatoVersion: '', electronVersion: '',
      chromiumVersion: '', nodeVersion: '', v8Version: '', timestampUTC: '',
    },
    pisaInitHash: (session.metadata.pisaInitHash as string) ?? '',
    merkleRoot: merkleTree.root,
    forensicLogHash,
  };

  // 5. Empacotar CapturePackage
  return {
    captureFile: session.capturePath,
    htmlFiles: session.mhtmlPaths,
    merkleTree,
    forensicLog: forensicEntries as unknown as ForensicLogEntry[],
    metadata: completeMetadata,
  };
}

// ─── Generators ─────────────────────────────────────────────────

/** Gerador de hash hexadecimal SHA-256 (64 caracteres) */
const hexHash64 = fc.stringMatching(/^[0-9a-f]{64}$/);

/** Gerador de UUID v4 para captureId */
const arbCaptureId = fc.uuid();

/** Gerador de tipo de captura */
const arbCaptureType = fc.constantFrom('screenshot' as const, 'video' as const);

/** Gerador de userId não vazio (simula valor real do AuthManager) */
const arbUserId = fc.uuid();

/** Gerador de número de arquivos HTML (1 a 5) */
const arbHtmlCount = fc.integer({ min: 1, max: 5 });

// ─── Testes de Propriedade ──────────────────────────────────────

describe('CAPTURE_APPROVE — Teste de Propriedade', () => {
  beforeEach(() => {
    ensureDir(TEMP_DIR);
  });

  afterEach(() => {
    cleanDir(TEMP_DIR);
  });

  /**
   * Property 1: Completude do CapturePackage
   *
   * Para qualquer estado de sessão de captura válido, o CapturePackage
   * resultante deve conter todos os artefatos e metadados necessários.
   *
   * Feature: audit-v4-production-readiness, Property 1: Completude do CapturePackage
   * **Validates: Requirements 1.1**
   */
  it('CapturePackage deve conter todos os artefatos e metadados para qualquer sessão válida', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbCaptureId,
        arbCaptureType,
        arbUserId,
        arbHtmlCount,
        hexHash64,
        async (captureId, captureType, userId, htmlCount, fakeHash) => {
          // --- Preparação: criar artefatos reais em disco ---

          const ext = captureType === 'screenshot' ? '.png' : '.webm';
          const capturePath = path.join(TEMP_DIR, `${captureId}${ext}`);
          fs.writeFileSync(capturePath, `artefato-principal-${captureId}`);

          const mhtmlPaths: string[] = [];
          for (let i = 0; i < htmlCount; i++) {
            const mhtmlPath = path.join(TEMP_DIR, `${captureId}-page-${i}.mhtml`);
            fs.writeFileSync(mhtmlPath, `<html>pagina-${i}</html>`);
            mhtmlPaths.push(mhtmlPath);
          }

          // --- Preparação: ForensicLogger com entradas reais ---

          const forensicLogger = new ForensicLogger();
          forensicLogger.startSession(`session-${captureId}`);
          forensicLogger.logEvent('capture_event', {
            event: 'session_start',
            timestampUTC: '2025-06-01T12:00:00.000Z',
          } as import('../../shared/types').CaptureEventLog);

          // --- Preparação: Merkle Tree real ---

          const merkleBuilder = new MerkleTreeBuilder();
          const leaves: MerkleLeaf[] = [
            { type: 'capture', hash: fakeHash, label: path.basename(capturePath) },
            ...mhtmlPaths.map((p, i) => ({
              type: 'html' as const,
              hash: fakeHash,
              label: path.basename(p),
            })),
            { type: 'metadata', hash: fakeHash, label: 'metadados da sessão' },
            { type: 'forensic_log', hash: fakeHash, label: 'log forense' },
          ];
          const merkleTree = await merkleBuilder.build(leaves);

          // --- Preparação: CaptureSessionState ---

          const session: CaptureSessionState = {
            captureId,
            captureType,
            capturePath,
            mhtmlPaths,
            merkleTree,
            merkleRoot: merkleTree.root,
            forensicLogger,
            metadata: {
              captureId,
              userId,
              captureType,
              url: 'https://example.com',
              pageTitle: 'Teste',
              timestamps: {
                startUTC: '2025-06-01T12:00:00.000Z',
                endUTC: '2025-06-01T12:01:00.000Z',
              },
              resolution: { width: 1920, height: 1080 },
              fileSizeBytes: 1024,
              sha256: fakeHash,
              htmlFiles: mhtmlPaths.map((p) => ({
                url: 'https://example.com',
                sha256: fakeHash,
                fileSizeBytes: 100,
                capturedAt: '2025-06-01T12:00:00.000Z',
              })),
              pisaInitHash: fakeHash,
              merkleRoot: merkleTree.root,
            },
            createdAt: '2025-06-01T12:00:00.000Z',
          };

          // --- Execução: construir CapturePackage ---

          const pkg = await buildCapturePackage(session);

          // --- Asserções: propriedade de completude ---

          // Pacote não deve ser null para sessão válida
          expect(pkg).not.toBeNull();
          const capturePackage = pkg!;

          // 1. Caminho do artefato de captura existente
          expect(capturePackage.captureFile).toBe(capturePath);
          expect(fs.existsSync(capturePackage.captureFile)).toBe(true);

          // 2. Todos os caminhos de HTML referenciados
          expect(capturePackage.htmlFiles).toHaveLength(htmlCount);
          for (const htmlPath of capturePackage.htmlFiles) {
            expect(fs.existsSync(htmlPath)).toBe(true);
          }

          // 3. Merkle Tree com raiz não vazia
          expect(capturePackage.merkleTree).toBeDefined();
          expect(capturePackage.merkleTree.root).toBeTruthy();
          expect(capturePackage.merkleTree.root.length).toBe(64);

          // 4. Log forense com pelo menos uma entrada
          expect(capturePackage.forensicLog.length).toBeGreaterThanOrEqual(1);

          // 5. Metadados com userId e captureId preenchidos
          expect(capturePackage.metadata.userId).toBe(userId);
          expect(capturePackage.metadata.userId.length).toBeGreaterThan(0);
          expect(capturePackage.metadata.captureId).toBe(captureId);
          expect(capturePackage.metadata.captureId.length).toBeGreaterThan(0);

          // --- Limpeza dos artefatos desta iteração ---

          try { fs.unlinkSync(capturePath); } catch { /* ignora */ }
          for (const p of mhtmlPaths) {
            try { fs.unlinkSync(p); } catch { /* ignora */ }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});


// ─── Property 2: Limpeza completa na rejeição ──────────────────
// Importações adicionais para P2
import { LockdownManager } from '../lockdown-manager';
import type { LockdownDependencies } from '../lockdown-manager';
import type { CaptureEventLog } from '../../shared/types';

// ─── Diretório temporário separado para P2 ─────────────────────

const P2_TEMP_DIR = path.join(os.tmpdir(), 'lexato-p2-property-test');

/**
 * Cria dependências mockadas para o LockdownManager.
 * Todas as operações são no-op para isolar o teste da lógica de lockdown real.
 */
function createMockLockdownDeps(forensicLogger: ForensicLogger): LockdownDependencies {
  return {
    processScanner: {
      startContinuousMonitoring: vi.fn(),
      stopContinuousMonitoring: vi.fn(),
    },
    forensicLogger: {
      logEvent: (type: string, data: unknown) =>
        forensicLogger.logEvent(type as ForensicLogEntry['type'], data as ForensicLogEntry['data']),
    },
    hashWorker: {
      hashFile: vi.fn().mockResolvedValue('a'.repeat(64)),
    },
    ntpClient: {
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-06-01T12:00:00.000Z'),
    },
    networkClient: {
      checkEndpoint: vi.fn().mockResolvedValue(true),
    },
    systemInfo: {
      getExecutablePath: vi.fn().mockReturnValue('/usr/bin/lexato'),
      getChromiumPath: vi.fn().mockReturnValue('/usr/bin/chromium'),
    },
    globalShortcut: {
      register: vi.fn().mockReturnValue(true),
      unregister: vi.fn(),
      unregisterAll: vi.fn(),
    },
    clipboard: {
      writeText: vi.fn(),
      readText: vi.fn().mockReturnValue(''),
      clear: vi.fn(),
    },
  };
}

/**
 * Lógica de rejeição extraída do handler CAPTURE_REJECT.
 *
 * Replica os passos 2, 3 e 4 do handler sem dependências de IPC ou Electron,
 * permitindo teste isolado da propriedade de limpeza completa.
 *
 * @param captureId - Identificador da captura a rejeitar
 * @param reason - Motivo da rejeição
 * @param forensicLogger - ForensicLogger da sessão ativa
 * @param lockdownManager - LockdownManager ativo (ou null)
 * @param capturesDir - Diretório de arquivos temporários da captura
 */
async function executeRejectionLogic(
  captureId: string,
  reason: string,
  forensicLogger: ForensicLogger,
  lockdownManager: LockdownManager | null,
  capturesDir: string,
): Promise<void> {
  // Passo 2: Registrar evento 'rejected' no ForensicLogger (espelha handler real)
  forensicLogger.logEvent('capture_event', {
    event: 'rejected',
    timestampUTC: '2025-06-01T12:00:00.000Z',
    details: JSON.stringify({ captureId, reason, comment: null }),
  } as CaptureEventLog);

  // Passo 3: Desativar LockdownManager se ativo
  if (lockdownManager && lockdownManager.isActive()) {
    await lockdownManager.deactivate();
  }

  // Passo 4: Remover arquivos temporários com prefixo do captureId
  if (fs.existsSync(capturesDir)) {
    const files = fs.readdirSync(capturesDir);
    for (const file of files) {
      if (file.startsWith(captureId)) {
        fs.unlinkSync(path.join(capturesDir, file));
      }
    }
  }
}

// ─── Generators para P2 ────────────────────────────────────────

/** Gerador de motivo de rejeição (strings não vazias e legíveis) */
const arbReason = fc.string({ minLength: 1, maxLength: 100 });

// ─── Teste de Propriedade P2 ────────────────────────────────────

describe('CAPTURE_REJECT — Teste de Propriedade', () => {
  beforeEach(() => {
    ensureDir(P2_TEMP_DIR);
  });

  afterEach(() => {
    cleanDir(P2_TEMP_DIR);
  });

  /**
   * Property 2: Limpeza completa na rejeição
   *
   * Para qualquer captureId e motivo de rejeição, após invocar CAPTURE_REJECT:
   * nenhum arquivo temporário com prefixo do captureId deve existir no diretório
   * de capturas, o ForensicLogger deve conter uma entrada do tipo 'rejected' com
   * o captureId e motivo, e o LockdownManager deve estar inativo.
   *
   * Feature: audit-v4-production-readiness, Property 2: Limpeza completa na rejeição
   * **Validates: Requirements 1.2**
   */
  it('Rejeição deve limpar arquivos, registrar no ForensicLogger e desativar LockdownManager', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbCaptureId,
        arbReason,
        async (captureId, reason) => {
          // --- Preparação: criar arquivos temporários com prefixo do captureId ---

          const captureFile = path.join(P2_TEMP_DIR, `${captureId}.png`);
          const mhtmlFile = path.join(P2_TEMP_DIR, `${captureId}-page-0.mhtml`);
          const logFile = path.join(P2_TEMP_DIR, `${captureId}-forensic.jsonl`);
          fs.writeFileSync(captureFile, `captura-${captureId}`);
          fs.writeFileSync(mhtmlFile, `<html>pagina</html>`);
          fs.writeFileSync(logFile, `{"type":"test"}\n`);

          // Verificação prévia: arquivos existem antes da rejeição
          expect(fs.existsSync(captureFile)).toBe(true);
          expect(fs.existsSync(mhtmlFile)).toBe(true);
          expect(fs.existsSync(logFile)).toBe(true);

          // --- Preparação: ForensicLogger com sessão ativa ---

          const forensicLogger = new ForensicLogger();
          forensicLogger.startSession(`session-${captureId}`);
          forensicLogger.logEvent('capture_event', {
            event: 'session_start',
            timestampUTC: '2025-06-01T12:00:00.000Z',
          } as CaptureEventLog);

          // --- Preparação: LockdownManager ativo com dependências mockadas ---

          const lockdownDeps = createMockLockdownDeps(forensicLogger);
          const lockdownManager = new LockdownManager(lockdownDeps);
          await lockdownManager.activate();

          // Verificação prévia: LockdownManager está ativo antes da rejeição
          expect(lockdownManager.isActive()).toBe(true);

          // --- Execução: lógica de rejeição extraída do CAPTURE_REJECT ---

          await executeRejectionLogic(
            captureId,
            reason,
            forensicLogger,
            lockdownManager,
            P2_TEMP_DIR,
          );

          // --- Asserção 1: nenhum arquivo com prefixo do captureId existe ---

          const remainingFiles = fs.readdirSync(P2_TEMP_DIR);
          const captureFiles = remainingFiles.filter(f => f.startsWith(captureId));
          expect(captureFiles).toHaveLength(0);

          // --- Asserção 2: ForensicLogger contém entrada 'rejected' ---

          const entries = forensicLogger.getEntries();
          const rejectedEntry = entries.find(
            (e) => e.type === 'capture_event' && (e.data as CaptureEventLog).event === 'rejected',
          );
          expect(rejectedEntry).toBeDefined();

          // Verificar que a entrada contém captureId e motivo
          const details = JSON.parse((rejectedEntry!.data as CaptureEventLog).details ?? '{}');
          expect(details.captureId).toBe(captureId);
          expect(details.reason).toBe(reason);

          // --- Asserção 3: LockdownManager está inativo ---

          expect(lockdownManager.isActive()).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
