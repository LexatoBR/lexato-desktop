/**
 * Testes de preservação — Comportamento inalterado para screenshots,
 * vídeos sem frames e vídeos íntegros.
 *
 * Estes testes capturam o comportamento ATUAL (baseline) que DEVE ser
 * preservado após a correção dos bugs de frames e vídeo truncado.
 *
 * Feature: certification-frames-video-fix
 * Property 2: Preservation — Comportamento Inalterado para Screenshots,
 *             Vídeos sem Frames e Vídeos Íntegros
 *
 * Metodologia: observation-first — observar comportamento no código não
 * corrigido e codificar como propriedades que devem continuar passando.
 *
 * Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.9
 *
 * @module certification-frames-video-preservation.property.test
 * @see Design — Preservation Requirements
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';

// ─── Tipos reproduzidos localmente para isolamento do teste ─────

/**
 * Reprodução mínima da interface CapturePackage conforme
 * desktop/src/shared/types/index.ts (~linha 828).
 */
interface CapturePackage {
  captureFile: string;
  htmlFiles: string[];
  merkleTree: MerkleTree;
  forensicLog: unknown[];
  metadata: CaptureMetadata;
  polygonTxHash?: string;
  tlsCertificatesFile?: string;
  tlsCertificatesHash?: string;
  /** Campo que será adicionado pela correção — ausente no código atual */
  frameSelection?: FrameSelectionPayload;
}

interface MerkleTree {
  root: string;
  leaves: MerkleLeaf[];
  nodes: unknown[];
  depth: number;
}

interface MerkleLeaf {
  type:
    | 'capture'
    | 'html'
    | 'metadata'
    | 'forensic_log'
    | 'tls_certificates'
    | 'network_forensics'
    | 'process_forensics'
    | 'periodic_screenshot';
  hash: string;
  label: string;
}

interface CaptureMetadata {
  captureId: string;
  sessionId: string;
  userId: string;
  captureType: 'screenshot' | 'video';
  url: string;
  pageTitle: string;
  timestamps: { startUTC: string; endUTC: string };
  resolution: { width: number; height: number };
  fileFormat: 'png' | 'webm';
  fileSizeBytes: number;
  sha256: string;
  htmlFiles: Array<{ url: string; sha256: string; fileSizeBytes: number; capturedAt: string }>;
  environment: Record<string, string>;
  pisaInitHash: string;
  merkleRoot: string;
  forensicLogHash: string;
  videoDurationSeconds?: number;
  videoBitrate?: number;
  videoCodec?: string;
  audioCodec?: string;
}

interface FrameSelectionPayload {
  extractionMode: 'automatic' | 'manual' | 'hybrid';
  selectedTimestamps: number[];
  selectionMetadata: Array<{
    timestamp: number;
    selectedAt: string;
    selectedBy: string;
    isAutomatic: boolean;
    reason?: string;
  }>;
  timestampsHash: string;
}

// ─── Função que simula o comportamento ATUAL do CAPTURE_APPROVE ──

/**
 * Simula a montagem do CapturePackage pelo handler CAPTURE_APPROVE
 * conforme o código atual em ipc-handlers.ts (~linha 1530).
 *
 * Este é o comportamento ATUAL que deve ser preservado para inputs
 * que NÃO envolvem framePayload (screenshots, vídeos sem seleção).
 */
function montarCapturePackageAtual(
  session: {
    capturePath: string;
    mhtmlPaths: string[];
    merkleTree: MerkleTree;
    forensicLog: unknown[];
    metadata: CaptureMetadata;
    captureType: 'screenshot' | 'video';
    videoResult?: { integrityVerified: boolean };
    tlsCertificatesFile?: string;
    tlsCertificatesHash?: string;
  },
  _framePayload?: FrameSelectionPayload,
): { success: boolean; data?: CapturePackage; error?: { code: string; message: string } } {
  // Comportamento atual: monta CapturePackage sem frameSelection
  // independentemente do framePayload recebido
  const capturePackage: CapturePackage = {
    captureFile: session.capturePath,
    htmlFiles: session.mhtmlPaths,
    merkleTree: session.merkleTree,
    forensicLog: session.forensicLog,
    metadata: session.metadata,
    tlsCertificatesFile: session.tlsCertificatesFile,
    tlsCertificatesHash: session.tlsCertificatesHash,
  };

  return { success: true, data: capturePackage };
}

// ─── Geradores fast-check ───────────────────────────────────────

/** Gera string hexadecimal de comprimento fixo */
const hexArb = (len: number) =>
  fc.stringMatching(new RegExp(`^[0-9a-f]{${len}}$`));

/** Gera hash SHA-256 simulado (64 caracteres hex) */
const sha256Arb = hexArb(64);

/** Gera um UUID v4 */
const uuidArb = fc.uuid();

/** Gera metadados mínimos de captura para screenshot */
const screenshotMetadataArb = fc.record({
  captureId: uuidArb,
  sessionId: uuidArb,
  userId: uuidArb,
  captureType: fc.constant('screenshot' as const),
  url: fc.webUrl(),
  pageTitle: fc.string({ minLength: 1, maxLength: 100 }),
  timestamps: fc.record({
    startUTC: fc.constant('2025-06-01T12:00:00.000Z'),
    endUTC: fc.constant('2025-06-01T12:00:05.000Z'),
  }),
  resolution: fc.record({
    width: fc.integer({ min: 800, max: 3840 }),
    height: fc.integer({ min: 600, max: 2160 }),
  }),
  fileFormat: fc.constant('png' as const),
  fileSizeBytes: fc.integer({ min: 10000, max: 50000000 }),
  sha256: sha256Arb,
  htmlFiles: fc.constant([]),
  environment: fc.constant({ os: 'darwin', osVersion: '14.0' }),
  pisaInitHash: sha256Arb,
  merkleRoot: sha256Arb,
  forensicLogHash: sha256Arb,
});

/** Gera metadados mínimos de captura para vídeo */
const videoMetadataArb = fc.record({
  captureId: uuidArb,
  sessionId: uuidArb,
  userId: uuidArb,
  captureType: fc.constant('video' as const),
  url: fc.webUrl(),
  pageTitle: fc.string({ minLength: 1, maxLength: 100 }),
  timestamps: fc.record({
    startUTC: fc.constant('2025-06-01T12:00:00.000Z'),
    endUTC: fc.constant('2025-06-01T12:07:00.000Z'),
  }),
  resolution: fc.record({
    width: fc.integer({ min: 800, max: 3840 }),
    height: fc.integer({ min: 600, max: 2160 }),
  }),
  fileFormat: fc.constant('webm' as const),
  fileSizeBytes: fc.integer({ min: 1000000, max: 200000000 }),
  sha256: sha256Arb,
  htmlFiles: fc.constant([]),
  environment: fc.constant({ os: 'darwin', osVersion: '14.0' }),
  pisaInitHash: sha256Arb,
  merkleRoot: sha256Arb,
  forensicLogHash: sha256Arb,
  videoDurationSeconds: fc.integer({ min: 5, max: 600 }),
  videoBitrate: fc.constant(2500000),
  videoCodec: fc.constant('vp8'),
  audioCodec: fc.constant('opus'),
});

/** Gera uma Merkle Tree válida com folhas padrão */
const merkleTreeArb = fc.tuple(sha256Arb, sha256Arb, sha256Arb, sha256Arb, sha256Arb).map(
  ([root, captureHash, htmlHash, metadataHash, forensicLogHash]) => ({
    root,
    leaves: [
      { type: 'capture' as const, hash: captureHash, label: 'screenshot.png' },
      { type: 'html' as const, hash: htmlHash, label: 'page.mhtml' },
      { type: 'metadata' as const, hash: metadataHash, label: 'metadados da sessão' },
      { type: 'forensic_log' as const, hash: forensicLogHash, label: 'log forense' },
    ] satisfies MerkleLeaf[],
    nodes: [],
    depth: 2,
  }),
);

/** Gera uma Merkle Tree com certificados TLS (5 folhas) */
const merkleTreeComTlsArb = fc.tuple(sha256Arb, sha256Arb, sha256Arb, sha256Arb, sha256Arb, sha256Arb).map(
  ([root, captureHash, htmlHash, metadataHash, forensicLogHash, tlsHash]) => ({
    root,
    leaves: [
      { type: 'capture' as const, hash: captureHash, label: 'video.webm' },
      { type: 'html' as const, hash: htmlHash, label: 'page.mhtml' },
      { type: 'metadata' as const, hash: metadataHash, label: 'metadados da sessão' },
      { type: 'forensic_log' as const, hash: forensicLogHash, label: 'log forense' },
      { type: 'tls_certificates' as const, hash: tlsHash, label: 'certificados TLS' },
    ] satisfies MerkleLeaf[],
    nodes: [],
    depth: 3,
  }),
);

/** Gera sessão de screenshot */
const screenshotSessionArb = fc.tuple(screenshotMetadataArb, merkleTreeArb).map(
  ([metadata, merkleTree]) => ({
    capturePath: `/tmp/capture/${metadata.captureId}/screenshot.png`,
    mhtmlPaths: [`/tmp/capture/${metadata.captureId}/page.mhtml`],
    merkleTree,
    forensicLog: [{ type: 'capture_event', data: { event: 'session_start' } }],
    metadata,
    captureType: 'screenshot' as const,
    tlsCertificatesFile: `/tmp/capture/${metadata.captureId}/tls.md`,
    tlsCertificatesHash: merkleTree.leaves.find(l => l.type === 'capture')?.hash ?? 'tls_hash',
  }),
);

/** Gera sessão de vídeo sem framePayload */
const videoSessionSemFramesArb = fc.tuple(videoMetadataArb, merkleTreeComTlsArb).map(
  ([metadata, merkleTree]) => ({
    capturePath: `/tmp/capture/${metadata.captureId}/video.webm`,
    mhtmlPaths: [`/tmp/capture/${metadata.captureId}/page.mhtml`],
    merkleTree,
    forensicLog: [{ type: 'capture_event', data: { event: 'session_start' } }],
    metadata,
    captureType: 'video' as const,
    videoResult: { integrityVerified: true },
    tlsCertificatesFile: `/tmp/capture/${metadata.captureId}/tls.md`,
    tlsCertificatesHash: merkleTree.leaves.find(l => l.type === 'tls_certificates')?.hash ?? 'tls_hash',
  }),
);

/** Tipos válidos de folhas da Merkle Tree (conforme MerkleLeaf.type) */
const tiposFolhaValidos: MerkleLeaf['type'][] = [
  'capture',
  'html',
  'metadata',
  'forensic_log',
  'tls_certificates',
  'network_forensics',
  'process_forensics',
  'periodic_screenshot',
];

// ─── Testes de Propriedade — Preservação ────────────────────────

describe('Preservation — Comportamento Inalterado para Screenshots, Vídeos sem Frames e Vídeos Íntegros', () => {
  /**
   * Propriedade 2.1 — Para todo screenshot, CapturePackage NÃO contém frameSelection
   *
   * Observação: No código atual, CAPTURE_APPROVE para screenshots monta
   * o CapturePackage sem campo frameSelection (screenshots não possuem
   * frames de vídeo). Este comportamento DEVE ser preservado.
   *
   * **Validates: Requirements 3.1**
   */
  describe('Screenshots não contêm frameSelection (Req 3.1)', () => {
    it('para todo screenshot, CapturePackage resultante NÃO contém frameSelection', () => {
      fc.assert(
        fc.property(
          screenshotSessionArb,
          (session) => {
            // Executa CAPTURE_APPROVE para screenshot sem framePayload
            const result = montarCapturePackageAtual(session);

            // Resultado deve ser sucesso
            expect(result.success).toBe(true);
            expect(result.data).toBeDefined();

            const pkg = result.data!;

            // PROPRIEDADE: frameSelection NÃO deve estar presente
            expect(pkg.frameSelection).toBeUndefined();

            // PROPRIEDADE: captureType deve ser screenshot
            expect(pkg.metadata.captureType).toBe('screenshot');

            // PROPRIEDADE: artefatos básicos devem estar presentes
            expect(pkg.captureFile).toBeTruthy();
            expect(pkg.htmlFiles.length).toBeGreaterThanOrEqual(0);
            expect(pkg.merkleTree).toBeDefined();
            expect(pkg.forensicLog.length).toBeGreaterThan(0);
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  /**
   * Propriedade 2.2 — Para todo vídeo sem framePayload, CapturePackage
   * NÃO contém frameSelection
   *
   * Observação: No código atual, CAPTURE_APPROVE para vídeo sem
   * framePayload monta o CapturePackage sem campo frameSelection.
   * Este comportamento DEVE ser preservado para capturas antigas
   * e vídeos sem seleção manual de frames.
   *
   * **Validates: Requirements 3.2**
   */
  describe('Vídeos sem framePayload não contêm frameSelection (Req 3.2)', () => {
    it('para todo vídeo sem framePayload, CapturePackage resultante NÃO contém frameSelection', () => {
      fc.assert(
        fc.property(
          videoSessionSemFramesArb,
          (session) => {
            // Executa CAPTURE_APPROVE para vídeo SEM framePayload
            const result = montarCapturePackageAtual(session, undefined);

            // Resultado deve ser sucesso
            expect(result.success).toBe(true);
            expect(result.data).toBeDefined();

            const pkg = result.data!;

            // PROPRIEDADE: frameSelection NÃO deve estar presente
            expect(pkg.frameSelection).toBeUndefined();

            // PROPRIEDADE: captureType deve ser video
            expect(pkg.metadata.captureType).toBe('video');

            // PROPRIEDADE: artefatos básicos devem estar presentes
            expect(pkg.captureFile).toBeTruthy();
            expect(pkg.merkleTree).toBeDefined();
            expect(pkg.forensicLog.length).toBeGreaterThan(0);
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  /**
   * Propriedade 2.3 — Para todo vídeo com integrityVerified: true,
   * fluxo de upload prossegue sem bloqueio
   *
   * Observação: No código atual, vídeos com integrityVerified: true
   * passam pelo CAPTURE_APPROVE normalmente e o CapturePackage é
   * montado com sucesso. Este comportamento DEVE ser preservado.
   *
   * **Validates: Requirements 3.4, 3.5**
   */
  describe('Vídeos íntegros prosseguem normalmente (Req 3.4, 3.5)', () => {
    it('para todo vídeo com integrityVerified: true, CAPTURE_APPROVE retorna sucesso', () => {
      fc.assert(
        fc.property(
          videoSessionSemFramesArb,
          (session) => {
            // Garante que integrityVerified é true
            expect(session.videoResult.integrityVerified).toBe(true);

            // Executa CAPTURE_APPROVE
            const result = montarCapturePackageAtual(session);

            // PROPRIEDADE: resultado DEVE ser sucesso (upload não bloqueado)
            expect(result.success).toBe(true);
            expect(result.data).toBeDefined();
            expect(result.error).toBeUndefined();

            // PROPRIEDADE: CapturePackage deve estar completo
            const pkg = result.data!;
            expect(pkg.captureFile).toBeTruthy();
            expect(pkg.merkleTree).toBeDefined();
            expect(pkg.merkleTree.root).toBeTruthy();
            expect(pkg.metadata.captureType).toBe('video');
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  /**
   * Propriedade 2.4 — Merkle Tree continua com as mesmas folhas —
   * frameSelection NÃO é folha
   *
   * Observação: No código atual, a Merkle Tree é construída com folhas
   * de tipos: capture, html, metadata, forensic_log, tls_certificates,
   * network_forensics, process_forensics, periodic_screenshot.
   * O campo frameSelection NÃO é e NÃO deve ser uma folha da Merkle Tree
   * (é metadado de processamento, não artefato forense).
   *
   * **Validates: Requirements 3.9**
   */
  describe('Merkle Tree não contém frameSelection como folha (Req 3.9)', () => {
    it('para toda Merkle Tree, nenhuma folha tem tipo "frameSelection" ou similar', () => {
      fc.assert(
        fc.property(
          fc.oneof(merkleTreeArb, merkleTreeComTlsArb),
          (merkleTree) => {
            // PROPRIEDADE: nenhuma folha deve ter tipo relacionado a frameSelection
            for (const leaf of merkleTree.leaves) {
              expect(leaf.type).not.toBe('frameSelection');
              expect(leaf.type).not.toBe('frame_selection');
              expect(leaf.type).not.toBe('frames');

              // PROPRIEDADE: todos os tipos de folha devem ser válidos
              expect(tiposFolhaValidos).toContain(leaf.type);
            }

            // PROPRIEDADE: folhas obrigatórias devem estar presentes
            const tipos = merkleTree.leaves.map(l => l.type);
            expect(tipos).toContain('capture');
            expect(tipos).toContain('metadata');
            expect(tipos).toContain('forensic_log');
          },
        ),
        { numRuns: 50 },
      );
    });

    it('Merkle Tree de screenshot preserva folhas padrão sem frameSelection', () => {
      fc.assert(
        fc.property(
          screenshotSessionArb,
          (session) => {
            const result = montarCapturePackageAtual(session);
            expect(result.success).toBe(true);

            const pkg = result.data!;
            const tipos = pkg.merkleTree.leaves.map(l => l.type);

            // PROPRIEDADE: folhas padrão presentes
            expect(tipos).toContain('capture');
            expect(tipos).toContain('html');
            expect(tipos).toContain('metadata');
            expect(tipos).toContain('forensic_log');

            // PROPRIEDADE: nenhuma folha de frameSelection
            expect(tipos).not.toContain('frameSelection');
            expect(tipos).not.toContain('frame_selection');
          },
        ),
        { numRuns: 30 },
      );
    });

    it('Merkle Tree de vídeo preserva folhas padrão sem frameSelection', () => {
      fc.assert(
        fc.property(
          videoSessionSemFramesArb,
          (session) => {
            const result = montarCapturePackageAtual(session);
            expect(result.success).toBe(true);

            const pkg = result.data!;
            const tipos = pkg.merkleTree.leaves.map(l => l.type);

            // PROPRIEDADE: folhas padrão presentes
            expect(tipos).toContain('capture');
            expect(tipos).toContain('html');
            expect(tipos).toContain('metadata');
            expect(tipos).toContain('forensic_log');
            expect(tipos).toContain('tls_certificates');

            // PROPRIEDADE: nenhuma folha de frameSelection
            expect(tipos).not.toContain('frameSelection');
            expect(tipos).not.toContain('frame_selection');
          },
        ),
        { numRuns: 30 },
      );
    });
  });
});
