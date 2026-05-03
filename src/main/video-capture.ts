/**
 * VideoCapture — Orquestra o fluxo completo de captura de vídeo.
 *
 * Fluxo:
 * 1. Inicia gravação via MediaRecorder API (VP9/Opus) no renderer
 * 2. Chunks de 1 segundo são escritos em disco via IPC (não ficam em RAM)
 * 3. Captura HTML da página inicial, de cada navegação e da página final
 * 4. Finalização automática ao atingir 30 minutos
 * 5. Calcula SHA-256 do arquivo de vídeo completo via HashWorker
 * 6. Constrói Merkle Tree com folhas: hash vídeo, hashes HTMLs, metadados, log forense
 * 7. Monitora uso de memória e emite alerta se nível crítico
 * 8. Suporta pause/resume da gravação
 *
 * Utiliza injeção de dependências para testabilidade.
 *
 * @module video-capture
 * @see Requisitos 8.1–8.14, 22.2, 22.4
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { statfs } from 'fs/promises';
import type {
  CaptureResult,
  MerkleLeaf,
  MerkleTree,
  HtmlFileMetadata,
  IForensicLogger,
  IHashWorker,
} from '../shared/types';
import { createObservabilityLogger, type ObservabilityLogger, type SpanHandle } from './observability-logger';

/** Logger estruturado do modulo de video com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('VIDEO');

// Re-exporta interfaces compartilhadas para compatibilidade com imports existentes
export type { IForensicLogger, IHashWorker } from '../shared/types';

// ─── Constantes ─────────────────────────────────────────────────

/** Duração máxima de gravação em milissegundos (30 minutos) */
export const MAX_RECORDING_DURATION_MS = 30 * 60 * 1000;

/** Intervalo de chunks do MediaRecorder em milissegundos (1 segundo) */
export const CHUNK_INTERVAL_MS = 1_000;

/** Bitrate de vídeo padrão: 2.5 Mbps */
export const VIDEO_BITRATE = 2_500_000;

/** Resolução fallback caso não seja possível detectar a resolução nativa */
export const FALLBACK_RESOLUTION = { width: 1920, height: 1080 };

/** Intervalo de monitoramento de memória em milissegundos */
const MEMORY_CHECK_INTERVAL_MS = 10_000;

/** Limiar crítico de memória livre em bytes (200 MB) */
const CRITICAL_MEMORY_THRESHOLD = 200 * 1024 * 1024;

/** Intervalo de emissão de duração em milissegundos */
const DURATION_EMIT_INTERVAL_MS = 1_000;

/** Diretório base para capturas temporárias */
const CAPTURES_DIR = path.join(os.tmpdir(), 'lexato-captures');

/** Espaço mínimo em disco para iniciar gravação (1 GB) */
const MIN_DISK_SPACE_BYTES = 1024 * 1024 * 1024;

/** Espaço em disco para emitir alerta durante gravação (500 MB) */
const WARN_DISK_SPACE_BYTES = 500 * 1024 * 1024;

/** Intervalo de verificação de espaço em disco durante gravação (30s) */
const DISK_CHECK_INTERVAL_MS = 30_000;

/** Limiar de chunks pendentes para emitir alerta de backpressure */
export const BACKPRESSURE_WARN_THRESHOLD = 10;

/** Limiar crítico de chunks pendentes — pausa gravação automaticamente */
export const BACKPRESSURE_CRITICAL_THRESHOLD = 30;

// ─── Interfaces para injeção de dependências ────────────────────

/**
 * Interface para operações de webContents específicas de vídeo.
 * Expõe apenas os métodos necessários para captura de vídeo.
 */
export interface IVideoWebContents {
  /** Salva a página em formato MHTML */
  savePage(fullPath: string, saveType: 'MHTML'): Promise<void>;
  /** Retorna a URL atual da página */
  getURL(): string;
  /** Retorna o título atual da página */
  getTitle(): string;
  /** Captura screenshot da área visível (retorna NativeImage com toDataURL/toPNG) */
  capturePage?(): Promise<{ toPNG(): Buffer; toDataURL(): string }>;
}

/** Interface para o MerkleTreeBuilder */
export interface IMerkleTreeBuilder {
  build(leaves: MerkleLeaf[]): Promise<MerkleTree>;
}

/** Interface para o NTPClient */
export interface INTPClient {
  getAdjustedTimestamp(): string;
}

/** Interface para acesso a informações de memória do sistema */
export interface ISystemInfo {
  freemem(): number;
}

// ─── Tipos ──────────────────────────────────────────────────────

/** Estado da gravação de vídeo */
export type RecordingState = 'idle' | 'recording' | 'paused' | 'stopping' | 'stopped';

/** Metadados da sessão para inclusão na Merkle Tree */
export interface VideoSessionMetadata {
  sessionId: string;
  userId: string;
  environment: {
    os: string;
    osVersion: string;
    arch: string;
    lexatoVersion: string;
    electronVersion: string;
    chromiumVersion: string;
  };
  pisaInitHash: string;
}

/** Resultado detalhado da captura de vídeo */
export interface VideoCaptureResult extends CaptureResult {
  videoPath: string;
  videoHash: string;
  htmlFiles: HtmlFileMetadata[];
  merkleTree: MerkleTree;
  resolution: { width: number; height: number };
  fileSizeBytes: number;
  durationSeconds: number;
  videoBitrate: number;
  videoCodec: string;
  audioCodec: string;
  /** Resultado da verificação de integridade pós-escrita (ISO 27037 §7.1.3) */
  integrityVerified: boolean;
}

/** Dependências injetáveis do VideoCapture */
export interface VideoCaptureDeps {
  hashWorker: IHashWorker;
  merkleTreeBuilder: IMerkleTreeBuilder;
  forensicLogger: IForensicLogger;
  ntpClient: INTPClient;
  systemInfo?: ISystemInfo;
}

/** Callbacks para eventos emitidos durante a gravação */
export interface VideoCaptureCallbacks {
  /** Emitido a cada segundo com a duração atual */
  onDuration?: (seconds: number) => void;
  /** Emitido quando memória atinge nível crítico */
  onMemoryWarning?: () => void;
  /** Emitido quando gravação é finalizada automaticamente (30 min) */
  onAutoStop?: () => void;
  /** Emitido quando espaço em disco atinge nível de alerta (< 500 MB) */
  onDiskSpaceWarning?: (freeBytes: number) => void;
  /** Emitido quando backpressure atinge nível de alerta */
  onBackpressureWarning?: (pendingCount: number) => void;
  /** Emitido quando backpressure atinge nível crítico (gravação pausada automaticamente) */
  onBackpressureCritical?: (pendingCount: number) => void;
}

// ─── Funções auxiliares ─────────────────────────────────────────

/** Garante que o diretório de capturas temporárias existe */
function ensureCapturesDir(): void {
  if (!fs.existsSync(CAPTURES_DIR)) {
    fs.mkdirSync(CAPTURES_DIR, { recursive: true });
  }
}

/** Gera UUID v4 para identificação única da captura */
function generateCaptureId(): string {
  return crypto.randomUUID();
}

// ─── Classe principal ───────────────────────────────────────────

/**
 * Orquestra o fluxo completo de captura de vídeo no main process.
 *
 * A gravação efetiva ocorre no renderer via MediaRecorder API.
 * Esta classe gerencia: escrita de chunks em disco, captura de HTMLs,
 * temporização, monitoramento de memória e finalização com hash/Merkle.
 *
 * @see Requisitos 8.1–8.14, 22.2, 22.4
 */
export class VideoCapture {
  private state: RecordingState = 'idle';
  private captureId: string = '';
  private videoPath: string = '';
  private writeStream: fs.WriteStream | null = null;
  private startTimestamp: string = '';
  private startTime: number = 0;
  private pausedDuration: number = 0;
  private pauseStartTime: number = 0;
  private htmlFiles: HtmlFileMetadata[] = [];
  private resolution = FALLBACK_RESOLUTION;

  /** Contador de chunks gravados para log de observabilidade (Requisito 2.8) */
  private chunkCount: number = 0;
  /** Offset acumulado em bytes de todos os chunks gravados */
  private totalBytesWritten: number = 0;
  /** Span de operacao para medir duracao total da gravacao (Requisito 2.6, 2.7) */
  private recordingSpan: SpanHandle | null = null;

  /** Fila de chunks pendentes durante backpressure do WriteStream */
  private pendingChunks: Buffer[] = [];
  /** Indica se o WriteStream está em estado de backpressure */
  private backpressureActive: boolean = false;
  /** Timestamp de início do backpressure para registro forense */
  private backpressureStartTime: number = 0;

  private autoStopTimer: ReturnType<typeof setTimeout> | null = null;
  private durationTimer: ReturnType<typeof setInterval> | null = null;
  private memoryTimer: ReturnType<typeof setInterval> | null = null;
  private diskCheckTimer: ReturnType<typeof setInterval> | null = null;

  private readonly deps: VideoCaptureDeps;
  private readonly callbacks: VideoCaptureCallbacks;
  private webContents: IVideoWebContents | null = null;

  constructor(deps: VideoCaptureDeps, callbacks: VideoCaptureCallbacks = {}) {
    this.deps = deps;
    this.callbacks = callbacks;
  }

  /** Retorna o estado atual da gravação */
  getState(): RecordingState {
    return this.state;
  }

  /** Retorna a duração atual da gravação em segundos */
  getDurationSeconds(): number {
    if (this.state === 'idle' || this.startTime === 0) return 0;
    const now = Date.now();
    const elapsed = now - this.startTime - this.pausedDuration;
    if (this.state === 'paused') {
      return Math.floor((this.pauseStartTime - this.startTime - this.pausedDuration) / 1000);
    }
    return Math.floor(elapsed / 1000);
  }

  /**
   * Retorna a URL atual da página sendo capturada.
   * Quando webContents é null (modo whatsapp_desktop), retorna string vazia.
   *
   * @returns URL da página ou string vazia
   */
  getURL(): string {
    return this.webContents?.getURL() ?? '';
  }

  /**
   * Retorna o título atual da página sendo capturada.
   * Quando webContents é null (modo whatsapp_desktop), retorna string vazia.
   *
   * @returns Título da página ou string vazia
   */
  getTitle(): string {
    return this.webContents?.getTitle() ?? '';
  }

  /**
   * Inicia a gravação de vídeo.
   *
   * Cria arquivo temporário em disco, captura HTML da página inicial
   * (quando webContents disponível) e inicia timers de duração,
   * auto-stop e monitoramento de memória.
   *
   * No modo whatsapp_desktop, webContents é omitido (não há DOM para capturar).
   * Nesse caso, captureCurrentHtml() é ignorado e getURL()/getTitle() retornam
   * valores padrão. O restante do fluxo (chunks, hash, Merkle) funciona normalmente.
   *
   * @param webContents - WebContents do WebContentsView para captura de HTML (opcional — omitido no modo whatsapp_desktop)
   * @param screenResolution - Resolução real da tela do usuário
   * @see Requisito 3.5 — webContents opcional para captura de aplicativo externo
   */
  async startRecording(
    webContents?: IVideoWebContents,
    screenResolution?: { width: number; height: number },
  ): Promise<void> {
    if (this.state !== 'idle') {
      throw new Error('Gravação já em andamento');
    }

    this.webContents = webContents ?? null;
    this.captureId = generateCaptureId();
    this.htmlFiles = [];
    this.pausedDuration = 0;
    this.pauseStartTime = 0;
    this.pendingChunks = [];
    this.backpressureActive = false;
    this.backpressureStartTime = 0;
    this.chunkCount = 0;
    this.totalBytesWritten = 0;
    this.recordingSpan = null;

    // Resolução: sempre usa a resolução nativa do monitor para fins forenses.
    // Não faz upscale nem força resolução fixa — registra exatamente o que o usuário vê.
    this.resolution = screenResolution ?? FALLBACK_RESOLUTION;

    ensureCapturesDir();

    // DC-14: Verificação de espaço em disco antes de iniciar gravação
    try {
      const diskStats = await statfs(CAPTURES_DIR);
      const freeBytes = diskStats.bavail * diskStats.bsize;
      if (freeBytes < MIN_DISK_SPACE_BYTES) {
        throw new Error(
          `Espaço em disco insuficiente: ${(freeBytes / 1e9).toFixed(1)} GB livre, mínimo 1 GB necessário`
        );
      }
      this.deps.forensicLogger.logEvent('capture_event', {
        timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
        event: 'disk_space_checked',
        details: `Espaço livre: ${(freeBytes / 1e9).toFixed(2)} GB`,
      });
    } catch (err) {
      if (err instanceof Error && err.message.includes('Espaço em disco insuficiente')) {
        throw err;
      }
      // Se statfs falhar (ex: permissão), loga aviso mas não bloqueia
      logger.warn('Falha ao verificar espaço em disco:', err);
    }

    // Cria arquivo temporário para streaming de chunks
    this.videoPath = path.join(CAPTURES_DIR, `${this.captureId}.webm`);
    this.writeStream = fs.createWriteStream(this.videoPath);

    this.startTimestamp = this.deps.ntpClient.getAdjustedTimestamp();
    this.startTime = Date.now();
    this.state = 'recording';

    // Span de operacao para medir duracao total da gravacao (Requisito 2.6, 2.7)
    this.recordingSpan = logger.startOperation('videoRecording', {
      captureId: this.captureId,
    });

    // Log INFO de inicio da gravacao (Requisito 2.6)
    const currentUrl = this.getURL();
    logger.info('Gravacao de video iniciada', JSON.stringify({
      url: currentUrl,
      resolution: `${this.resolution.width}x${this.resolution.height}`,
      format: 'WebM (VP9/Opus)',
      captureId: this.captureId,
      videoBitrate: VIDEO_BITRATE,
      hasWebContents: this.webContents !== null,
    }));

    // Registra evento de início no log forense
    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.startTimestamp,
      event: 'recording_started',
      details: `Gravação iniciada: ${this.resolution.width}x${this.resolution.height}, captureId=${this.captureId}${this.webContents ? '' : ' (sem webContents — modo externo)'}`,
    });

    // Captura HTML da página inicial — apenas se webContents disponível
    // No modo whatsapp_desktop, não há DOM para capturar (Requisito 3.5)
    if (this.webContents) {
      await this.captureCurrentHtml();
    }

    // Timer de auto-stop aos 30 minutos
    this.autoStopTimer = setTimeout(() => {
      this.callbacks.onAutoStop?.();
    }, MAX_RECORDING_DURATION_MS);

    // Timer de emissão de duração a cada segundo
    this.durationTimer = setInterval(() => {
      if (this.state === 'recording') {
        this.callbacks.onDuration?.(this.getDurationSeconds());
      }
    }, DURATION_EMIT_INTERVAL_MS);

    // Timer de monitoramento de memória
    this.startMemoryMonitoring();

    // DC-14: Monitoramento periódico de espaço em disco
    this.startDiskSpaceMonitoring();
  }

  /**
   * Recebe um chunk de dados do MediaRecorder e escreve em disco.
   * Chamado via IPC a cada 1 segundo (ondataavailable).
   *
   * Implementa controle de backpressure: quando write() retorna false,
   * enfileira chunks pendentes e aguarda evento drain antes de retomar.
   *
   * @param chunk - Buffer com dados do chunk de vídeo
   */
  writeChunk(chunk: Buffer): void {
    if (this.state !== 'recording' && this.state !== 'paused') {
      return;
    }
    if (!this.writeStream || this.writeStream.destroyed) {
      return;
    }

    // Se já estamos em backpressure, enfileira sem tentar escrever
    if (this.backpressureActive) {
      this.pendingChunks.push(chunk);

      // Contabiliza chunk mesmo em backpressure (Requisito 2.8)
      this.chunkCount++;
      this.totalBytesWritten += chunk.length;
      logger.debug('Chunk de video gravado (enfileirado)', JSON.stringify({
        chunkNumber: this.chunkCount,
        sizeBytes: chunk.length,
        offsetBytes: this.totalBytesWritten,
        captureId: this.captureId,
        backpressure: true,
      }));

      // DC-17: Feedback de backpressure por níveis
      if (this.pendingChunks.length > BACKPRESSURE_CRITICAL_THRESHOLD) {
        this.callbacks.onBackpressureCritical?.(this.pendingChunks.length);
        // Pausa gravação automaticamente para evitar perda de dados
        if (this.state === 'recording') {
          this.pauseRecording();
          this.deps.forensicLogger.logEvent('capture_event', {
            timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
            event: 'backpressure_auto_pause',
            details: `Gravação pausada automaticamente: ${this.pendingChunks.length} chunks pendentes (limite: ${BACKPRESSURE_CRITICAL_THRESHOLD})`,
          });
        }
      } else if (this.pendingChunks.length > BACKPRESSURE_WARN_THRESHOLD) {
        this.callbacks.onBackpressureWarning?.(this.pendingChunks.length);
      }

      return;
    }

    // Log DEBUG para cada chunk gravado (Requisito 2.8)
    this.chunkCount++;
    this.totalBytesWritten += chunk.length;
    logger.debug('Chunk de video gravado', JSON.stringify({
      chunkNumber: this.chunkCount,
      sizeBytes: chunk.length,
      offsetBytes: this.totalBytesWritten,
      captureId: this.captureId,
    }));

    const ok = this.writeStream.write(chunk);
    if (ok === false) {
      this.backpressureActive = true;
      this.backpressureStartTime = Date.now();

      this.deps.forensicLogger.logEvent('capture_event', {
        timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
        event: 'backpressure_started',
        details: `Backpressure detectado no WriteStream: captureId=${this.captureId}, pendingChunks=0`,
      });

      this.writeStream.once('drain', () => {
        this.flushPendingChunks();
      });
    }
  }

  /**
   * Drena a fila de chunks pendentes após evento drain do WriteStream.
   * Registra duração e quantidade de chunks enfileirados no log forense.
   */
  private flushPendingChunks(): void {
    if (!this.writeStream || this.writeStream.destroyed) {
      this.pendingChunks = [];
      this.backpressureActive = false;
      return;
    }

    const queuedCount = this.pendingChunks.length;
    const backpressureDurationMs = Date.now() - this.backpressureStartTime;

    // Escreve chunks enfileirados respeitando backpressure
    while (this.pendingChunks.length > 0) {
      const pending = this.pendingChunks.shift()!;
      const ok = this.writeStream.write(pending);
      if (ok === false) {
        // Ainda em backpressure — aguarda novo drain
        this.writeStream.once('drain', () => {
          this.flushPendingChunks();
        });
        return;
      }
    }

    // Backpressure resolvido
    this.backpressureActive = false;

    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
      event: 'backpressure_resolved',
      details: `Backpressure resolvido: captureId=${this.captureId}, chunksEnfileirados=${queuedCount}, duracaoMs=${backpressureDurationMs}`,
    });
  }

  /**
   * Registra navegação para nova página durante gravação.
   * Captura HTML da nova página visitada.
   */
  async onPageNavigated(): Promise<void> {
    if (this.state !== 'recording' && this.state !== 'paused') return;
    await this.captureCurrentHtml();
  }

  /** Pausa a gravação de vídeo */
  pauseRecording(): void {
    if (this.state !== 'recording') {
      throw new Error('Gravação não está em andamento para pausar');
    }
    this.state = 'paused';
    this.pauseStartTime = Date.now();

    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
      event: 'recording_paused',
      details: `Gravação pausada: captureId=${this.captureId}`,
    });
  }

  /** Retoma a gravação de vídeo */
  resumeRecording(): void {
    if (this.state !== 'paused') {
      throw new Error('Gravação não está pausada para retomar');
    }
    this.pausedDuration += Date.now() - this.pauseStartTime;
    this.pauseStartTime = 0;
    this.state = 'recording';

    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
      event: 'recording_resumed',
      details: `Gravação retomada: captureId=${this.captureId}`,
    });
  }

  /**
   * Para a gravação e finaliza o processamento.
   *
   * 1. Captura HTML da página final (quando webContents disponível)
   * 2. Fecha o arquivo de vídeo
   * 3. Calcula SHA-256 do vídeo completo
   * 4. Constrói Merkle Tree (com additionalLeaves quando fornecidas)
   * 5. Retorna resultado completo
   *
   * @param sessionMetadata - Metadados da sessão para inclusão na Merkle Tree
   * @param additionalLeaves - Folhas extras para a Merkle Tree (opcional — usado no modo whatsapp_desktop para injetar hashes de relatórios forenses, screenshots periódicos e certificados TLS)
   * @see Requisito 7.6 — additionalLeaves para folhas extras na Merkle Tree
   */
  async stopRecording(
    sessionMetadata: VideoSessionMetadata,
    additionalLeaves?: MerkleLeaf[],
  ): Promise<VideoCaptureResult> {
    if (this.state !== 'recording' && this.state !== 'paused') {
      throw new Error('Nenhuma gravação em andamento para parar');
    }

    const stateBeforeStop = this.state;
    this.state = 'stopping';
    this.clearTimers();

    try {
    const endTimestamp = this.deps.ntpClient.getAdjustedTimestamp();
    const durationSeconds = this.getDurationSeconds();

    // Captura HTML da página final — apenas se webContents disponível
    // No modo whatsapp_desktop, não há DOM para capturar (Requisito 3.5)
    if (this.webContents) {
      await this.captureCurrentHtml();
    }

    // Fecha o write stream
    await this.closeWriteStream();

    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: endTimestamp,
      event: 'recording_stopped',
      details: `Gravação finalizada: ${durationSeconds}s, captureId=${this.captureId}`,
    });

    // Calcula SHA-256 do arquivo de vídeo completo via streaming (sem leitura em memória)
    const videoHash = await this.deps.hashWorker.hashFile(this.videoPath);

    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
      event: 'hash_calculated',
      details: `Hash do vídeo calculado: ${videoHash}`,
    });

    // Calcula hash dos metadados
    const fileSizeBytes = fs.existsSync(this.videoPath)
      ? fs.statSync(this.videoPath).size
      : 0;

    const fullMetadata = {
      ...sessionMetadata,
      captureId: this.captureId,
      url: this.getURL(),
      pageTitle: this.getTitle(),
      timestampStartUTC: this.startTimestamp,
      timestampEndUTC: endTimestamp,
      resolution: this.resolution,
      durationSeconds,
      videoBitrate: VIDEO_BITRATE,
      videoCodec: 'VP9',
      audioCodec: 'Opus',
      fileSizeBytes,
    };

    const metadataHash = await this.deps.hashWorker.hashString(
      JSON.stringify(fullMetadata),
    );

    const forensicLogHash = await this.deps.forensicLogger.getLogHash();

    // ─── Verificação de integridade pós-escrita (ISO 27037 §7.1.3) ──
    const integrityChecks = await Promise.all([
      this.verifyFileIntegrity(this.videoPath, videoHash, 'vídeo WebM'),
      ...this.htmlFiles.map((h, i) => {
        const htmlPath = path.join(CAPTURES_DIR, `${this.captureId}-page-${i}.mhtml`);
        return this.verifyFileIntegrity(htmlPath, h.sha256, `MHTML página ${i}`);
      }),
    ]);

    const integrityVerified = integrityChecks.every(Boolean);

    if (!integrityVerified) {
      logger.error('Falha na verificacao de integridade pos-escrita', JSON.stringify({
        captureId: this.captureId,
        stage: 'integrityVerification',
        recordingState: this.state,
        filesChecked: integrityChecks.length,
        recoverable: false,
      }));
    }

    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
      event: 'integrity_verified',
      details: `Verificação de integridade pós-escrita: ${integrityVerified ? 'APROVADA' : 'FALHA'} (${integrityChecks.length} arquivos verificados)`,
    });

    // Constrói Merkle Tree (inclui thumbnails das páginas capturadas e folhas adicionais)
    const leaves: MerkleLeaf[] = [
      { type: 'capture', hash: videoHash, label: `${this.captureId}.webm` },
      ...this.htmlFiles.map((h) => ({
        type: 'html' as const,
        hash: h.sha256,
        label: h.url,
      })),
      ...this.htmlFiles
        .filter((h) => h.thumbnailHash)
        .map((h) => ({
          type: 'capture' as const,
          hash: h.thumbnailHash!,
          label: `thumbnail: ${h.url}`,
        })),
      { type: 'metadata', hash: metadataHash, label: 'metadados da sessão' },
      { type: 'forensic_log', hash: forensicLogHash, label: 'log forense' },
      // Folhas adicionais injetadas pelo orquestrador (modo whatsapp_desktop):
      // relatórios forenses de rede/processo, screenshots periódicos, certificados TLS
      ...(additionalLeaves ?? []),
    ];

    const merkleTree = await this.deps.merkleTreeBuilder.build(leaves);

    this.deps.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
      event: 'merkle_generated',
      details: `Merkle Tree gerada: root=${merkleTree.root}`,
    });

    this.state = 'stopped';

    // Log INFO de conclusao da gravacao (Requisito 2.7)
    logger.info('Gravacao de video concluida', JSON.stringify({
      captureId: this.captureId,
      durationSeconds,
      fileSizeBytes,
      videoHash,
      chunks: this.chunkCount,
      resolution: `${this.resolution.width}x${this.resolution.height}`,
      integrityVerified,
    }));

    // Finaliza span de operacao com sucesso (Requisito 2.7)
    if (this.recordingSpan) {
      logger.endOperation(this.recordingSpan, 'success', {
        captureId: this.captureId,
        durationSeconds,
        fileSizeBytes,
        videoHash,
        chunks: this.chunkCount,
      });
    }

    return {
      captureId: this.captureId,
      merkleRoot: merkleTree.root,
      videoPath: this.videoPath,
      videoHash,
      htmlFiles: [...this.htmlFiles],
      merkleTree,
      resolution: this.resolution,
      fileSizeBytes,
      durationSeconds,
      videoBitrate: VIDEO_BITRATE,
      videoCodec: 'VP9',
      audioCodec: 'Opus',
      integrityVerified,
    };
    } catch (err) {
      // Log ERROR em caso de falha com etapa e estado da gravacao (Requisito 2.9)
      logger.error('Falha na gravacao de video', JSON.stringify({
        captureId: this.captureId,
        stage: 'stopRecording',
        recordingState: stateBeforeStop,
        durationSeconds: this.getDurationSeconds(),
        chunksWritten: this.chunkCount,
        totalBytesWritten: this.totalBytesWritten,
        recoverable: false,
      }));

      if (this.recordingSpan) {
        logger.endOperation(this.recordingSpan, 'failure', {
          captureId: this.captureId,
          error: err,
          recoverable: false,
        });
      }

      throw err;
    }
  }

  // ─── Métodos privados ───────────────────────────────────────

  /**
   * Verificação de integridade pós-escrita (ISO/IEC 27037 §7.1.3).
   * Re-lê o arquivo do disco via streaming e recalcula o hash SHA-256
   * via hashFile para confirmar que o conteúdo gravado corresponde ao hash original.
   */
  private async verifyFileIntegrity(
    filePath: string,
    expectedHash: string,
    label: string,
  ): Promise<boolean> {
    try {
      const reReadHash = await this.deps.hashWorker.hashFile(filePath);
      const match = reReadHash === expectedHash;
      if (!match) {
        logger.error('Falha de integridade pos-escrita', JSON.stringify({
          label,
          expectedHash,
          obtainedHash: reReadHash,
          captureId: this.captureId,
          recordingState: this.state,
          recoverable: false,
        }));
      }
      return match;
    } catch (err) {
      logger.error('Erro na verificacao de integridade', JSON.stringify({
        label,
        captureId: this.captureId,
        recordingState: this.state,
        recoverable: false,
      }));
      return false;
    }
  }

  /** Captura HTML da página atual e registra no log forense */
  private async captureCurrentHtml(): Promise<void> {
    if (!this.webContents) return;

    const url = this.webContents.getURL();
    const htmlPath = path.join(
      CAPTURES_DIR,
      `${this.captureId}-page-${this.htmlFiles.length}.mhtml`,
    );

    try {
      await this.webContents.savePage(htmlPath, 'MHTML');

      const stats = fs.statSync(htmlPath);
      const htmlBuffer = fs.readFileSync(htmlPath);
      const sha256 = await this.deps.hashWorker.hashBuffer(htmlBuffer);
      const capturedAt = this.deps.ntpClient.getAdjustedTimestamp();

      // Captura thumbnail da página visível (se disponível)
      let thumbnailPath: string | undefined;
      let thumbnailHash: string | undefined;
      if (this.webContents.capturePage) {
        try {
          const thumbFile = path.join(
            CAPTURES_DIR,
            `${this.captureId}-thumb-${this.htmlFiles.length}.png`,
          );
          const image = await this.webContents.capturePage();
          const pngBuffer = image.toPNG();
          fs.writeFileSync(thumbFile, pngBuffer);
          thumbnailPath = thumbFile;
          thumbnailHash = await this.deps.hashWorker.hashBuffer(pngBuffer);
        } catch {
          // Falha no thumbnail não interrompe o fluxo
        }
      }

      const htmlMeta: HtmlFileMetadata = {
        url,
        sha256,
        fileSizeBytes: stats.size,
        capturedAt,
        thumbnailPath,
        thumbnailHash,
      };

      this.htmlFiles.push(htmlMeta);

      this.deps.forensicLogger.logHtmlDownload({
        url,
        sha256,
        fileSize: stats.size,
      });

      this.deps.forensicLogger.logEvent('capture_event', {
        timestampUTC: capturedAt,
        event: 'html_downloaded',
        details: `HTML capturado: ${url}`,
      });
    } catch {
      // Registra falha sem interromper a gravação
      this.deps.forensicLogger.logEvent('capture_event', {
        timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
        event: 'html_downloaded',
        details: `Falha ao capturar HTML: ${url}`,
      });
    }
  }

  /** Fecha o write stream de forma segura */
  private closeWriteStream(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.writeStream || this.writeStream.destroyed) {
        resolve();
        return;
      }
      this.writeStream.end(() => resolve());
      this.writeStream.on('error', reject);
    });
  }

  /** Inicia monitoramento de memória */
  private startMemoryMonitoring(): void {
    const sysInfo = this.deps.systemInfo ?? os;
    this.memoryTimer = setInterval(() => {
      const freeMem = sysInfo.freemem();
      if (freeMem < CRITICAL_MEMORY_THRESHOLD) {
        this.callbacks.onMemoryWarning?.();
      }
    }, MEMORY_CHECK_INTERVAL_MS);
  }

  /** Inicia monitoramento periódico de espaço em disco durante gravação (DC-14) */
  private startDiskSpaceMonitoring(): void {
    this.diskCheckTimer = setInterval(async () => {
      try {
        const diskStats = await statfs(CAPTURES_DIR);
        const freeBytes = diskStats.bavail * diskStats.bsize;
        if (freeBytes < WARN_DISK_SPACE_BYTES) {
          this.callbacks.onDiskSpaceWarning?.(freeBytes);
          this.deps.forensicLogger.logEvent('capture_event', {
            timestampUTC: this.deps.ntpClient.getAdjustedTimestamp(),
            event: 'disk_space_warning',
            details: `Espaço livre crítico: ${(freeBytes / 1e6).toFixed(0)} MB`,
          });
        }
      } catch {
        // Falha na verificação não interrompe a gravação
      }
    }, DISK_CHECK_INTERVAL_MS);
  }

  /** Limpa todos os timers ativos */
  private clearTimers(): void {
    if (this.autoStopTimer) {
      clearTimeout(this.autoStopTimer);
      this.autoStopTimer = null;
    }
    if (this.durationTimer) {
      clearInterval(this.durationTimer);
      this.durationTimer = null;
    }
    if (this.memoryTimer) {
      clearInterval(this.memoryTimer);
      this.memoryTimer = null;
    }
    if (this.diskCheckTimer) {
      clearInterval(this.diskCheckTimer);
      this.diskCheckTimer = null;
    }
  }
}
