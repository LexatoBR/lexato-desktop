/**
 * UploadManager — Gerencia upload de evidências para S3 via presigned URLs.
 *
 * Fluxos suportados:
 * - Screenshot (single-file): POST /v1/upload/presign → PUT único → POST /v1/upload/complete
 * - Vídeo (multipart): POST /v1/video/start → N × (POST /v1/video/chunk + PUT) → POST /v1/video/complete
 *
 * Cada requisição HTTP ao backend inclui `Authorization: Bearer <token>` (JWT Supabase).
 * PUTs ao S3 usam `x-amz-checksum-sha256` (SHA-256 em base64) em vez de Content-MD5.
 *
 * Suporta pause/resume e persistência de estado para retomada.
 * Emite progresso em tempo real via IPC para o renderer.
 *
 * @module upload-manager
 * @see Requisitos 2.1–2.11, 3.1–3.10
 */

import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { safeStorage } from 'electron';
import { createObservabilityLogger, type ObservabilityLogger, type SpanHandle } from './observability-logger';
import type { UploadProgress, UploadResult } from '@lexato/types';
import type {
  UploadState,
  CompletedPart,
  CapturePackage,
  NavigationEntry,
  FullpageScreenshotResult,
} from '../shared/types';
import { ArtifactUploader, type ArtifactUploadResult, type ArtifactUploadSummary } from './artifact-uploader';
import { AuthManager } from './auth-manager';

/**
 * Verifica se safeStorage do Electron está disponível e funcional.
 * Retorna false quando executado fora do Electron (ex: testes unitários)
 * ou quando o SO não suporta criptografia via keychain.
 */
function isSafeStorageAvailable(): boolean {
  try {
    return safeStorage?.isEncryptionAvailable?.() ?? false;
  } catch {
    return false;
  }
}

/** Logger estruturado do módulo de upload com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('UPLOAD');

// ─── Constantes ─────────────────────────────────────────────────

/** Tamanho de cada parte do upload multipart (8 MB) */
export const PART_SIZE = 8 * 1024 * 1024;

/** Máximo de conexões simultâneas para upload de partes */
export const MAX_CONCURRENT = 4;

/** Máximo de tentativas por parte antes de marcar como falha */
export const MAX_PART_RETRIES = 3;

/** Base em milissegundos para backoff exponencial entre retries */
export const RETRY_BACKOFF_BASE_MS = 1_000;

/** Tempo de expiração de arquivos locais criptografados (24 horas) */
const LOCAL_FILE_EXPIRY_MS = 24 * 60 * 60 * 1_000;

/** Diretório para persistência de estado de uploads */
const UPLOAD_STATE_DIR = path.join(os.tmpdir(), 'lexato-uploads');

// ─── Interfaces para injeção de dependências ────────────────────

/** Interface do ForensicLogger utilizada pelo UploadManager */
export interface IUploadForensicLogger {
  logEvent(type: string, data: Record<string, unknown>): void;
}

/** Interface do NTPClient utilizada pelo UploadManager */
export interface IUploadNTPClient {
  getAdjustedTimestamp(): string;
}

/** Interface para emissão de progresso via IPC para o renderer */
export interface IUploadProgressEmitter {
  emitProgress(progress: UploadProgress): void;
}

/** Configuração do UploadManager */
export interface UploadManagerConfig {
  /** URL base da API do Backend Lexato */
  apiBaseUrl: string;
  /** Token JWT Supabase para autenticação */
  authToken: string;
  /** Timeout para requisições HTTP em milissegundos (padrão: 60000) */
  timeout?: number;
}

/** Dependências injetáveis do UploadManager */
export interface UploadManagerDeps {
  forensicLogger: IUploadForensicLogger;
  ntpClient: IUploadNTPClient;
  progressEmitter: IUploadProgressEmitter;
  config: UploadManagerConfig;
}

// ─── Tipos internos ─────────────────────────────────────────────

/** Tipo de captura detectado para seleção de fluxo */
type CaptureType = 'screenshot' | 'video';

/** Resposta do POST /v1/upload/presign (screenshot) */
interface ScreenshotPresignResponse {
  evidenceId: string;
  uploadUrl: string;
  bucket: string;
  key: string;
  expiresAt: string;
}

/** Resposta do POST /v1/video/start */
interface VideoStartResponse {
  uploadId: string;
  captureId: string;
  s3Key: string;
}

/** Resposta do POST /v1/video/chunk */
interface VideoChunkResponse {
  presignedUrl: string;
  checksumSha256: string;
}

/** Resposta do POST /v1/video/complete */
interface VideoCompleteResponse {
  success: boolean;
  data: {
    url: string;
    key: string;
    evidenceId: string;
    status: string;
    confirmationDeadline: string;
  };
}

/** Resultado do upload do arquivo principal (sem chamada ao complete) */
interface MainFileUploadResult {
  success: boolean;
  error?: string;
  /** Dados do presign (screenshot) */
  presignResponse?: ScreenshotPresignResponse;
  /** Chave S3 do arquivo principal */
  objectKey?: string;
  /** Bucket S3 do arquivo principal */
  bucket?: string;
  /** Upload ID do multipart (vídeo) */
  uploadId?: string;
  /** Chave S3 do vídeo */
  s3Key?: string;
  /** Partes completadas do multipart (vídeo) */
  completedParts?: CompletedPart[];
}

/** Metadados extraídos de CaptureMetadata para o complete */
interface UploadCompleteMetadata {
  originalUrl?: string;
  pageTitle?: string;
  contentHash?: string;
  dimensions?: { width: number; height: number };
  fileSize?: number;
  durationMs?: number;
}

// ─── Funções auxiliares ─────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

// ─── Implementação ──────────────────────────────────────────────

/**
 * Gerenciador de upload com suporte a dois fluxos (screenshot single-file
 * e vídeo multipart), autenticação JWT, SHA-256 e pause/resume.
 *
 * @see Requisitos 2.1–2.11, 3.1–3.10
 */
export class UploadManager {
  private readonly forensicLogger: IUploadForensicLogger;
  private readonly ntpClient: IUploadNTPClient;
  private readonly progressEmitter: IUploadProgressEmitter;
  private readonly apiBaseUrl: string;
  private readonly authToken: string;
  private readonly timeout: number;

  /** Flag de pausa — interrompe envio de novas partes */
  private paused = false;

  /**
   * Resolver da Promise de pausa. Quando não-nulo, indica que existe
   * uma Promise pendente aguardando resume(). Chamá-lo desbloqueia
   * waitForResume() sem polling.
   */
  private resumeResolver: (() => void) | null = null;

  /** Estado atual do upload em andamento */
  private currentState: UploadState | null = null;

  constructor(deps: UploadManagerDeps) {
    this.forensicLogger = deps.forensicLogger;
    this.ntpClient = deps.ntpClient;
    this.progressEmitter = deps.progressEmitter;
    this.apiBaseUrl = deps.config.apiBaseUrl.replace(/\/+$/, '');
    this.authToken = deps.config.authToken;
    this.timeout = deps.config.timeout ?? 60_000;
    // Referência para suprimir noUnusedLocals em método reservado para uso futuro
    void this._uploadParts;
  }

  // ─── Subtask 3.1: buildAuthHeaders() ─────────────────────────

  /**
   * Constrói headers de autenticação para requisições ao backend.
   * NÃO deve ser usado em PUTs ao S3 (presigned URL já contém auth).
   *
   * @returns Headers com Content-Type e Authorization Bearer
   */
  private buildAuthHeaders(): Record<string, string> {
    logger.debug('Construindo headers de autenticação', JSON.stringify({
      hasToken: !!this.authToken,
      tokenLength: this.authToken?.length ?? 0,
    }));
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.authToken}`,
    };
  }

  // ─── Subtask 3.2: detectCaptureType() ────────────────────────

  /**
   * Detecta o tipo de captura a partir dos metadados e extensão do arquivo.
   * Prioridade: metadata.captureType > extensão do arquivo > fallback screenshot.
   *
   * @param filePath - Caminho do arquivo local
   * @param metadata - Metadados da captura
   * @returns Tipo de captura detectado
   */
  private detectCaptureType(
    filePath: string,
    metadata: Record<string, unknown>,
  ): CaptureType {
    // 1. Campo explícito nos metadados (CaptureMetadata.captureType)
    if (metadata.captureType === 'video') {
      logger.debug('Tipo de captura detectado via metadata.captureType', JSON.stringify({
        captureType: 'video',
        method: 'metadata',
      }));
      return 'video';
    }
    if (metadata.captureType === 'screenshot') {
      logger.debug('Tipo de captura detectado via metadata.captureType', JSON.stringify({
        captureType: 'screenshot',
        method: 'metadata',
      }));
      return 'screenshot';
    }

    // 2. Extensão do arquivo
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.webm' || ext === '.mp4') {
      logger.debug('Tipo de captura detectado via extensão do arquivo', JSON.stringify({
        captureType: 'video',
        method: 'extension',
        extension: ext,
      }));
      return 'video';
    }
    if (ext === '.png' || ext === '.webp') {
      logger.debug('Tipo de captura detectado via extensão do arquivo', JSON.stringify({
        captureType: 'screenshot',
        method: 'extension',
        extension: ext,
      }));
      return 'screenshot';
    }

    // 3. Fallback conservador
    logger.debug('Tipo de captura: fallback para screenshot', JSON.stringify({
      captureType: 'screenshot',
      method: 'fallback',
    }));
    return 'screenshot';
  }

  // ─── Subtask 3.6: extractCompleteMetadata() ──────────────────

  /**
   * Extrai metadados de CaptureMetadata para o body do complete.
   * Campos ausentes retornam undefined (não null).
   *
   * @param metadata - Metadados brutos da captura
   * @returns Metadados mapeados para o formato do complete
   */
  private extractCompleteMetadata(metadata: Record<string, unknown>): UploadCompleteMetadata {
    const result: UploadCompleteMetadata = {};

    if (typeof metadata.url === 'string' && metadata.url.length > 0) {
      result.originalUrl = metadata.url;
    }
    if (typeof metadata.pageTitle === 'string' && metadata.pageTitle.length > 0) {
      result.pageTitle = metadata.pageTitle;
    }
    if (typeof metadata.sha256 === 'string') {
      result.contentHash = metadata.sha256;
    }
    if (
      metadata.resolution &&
      typeof metadata.resolution === 'object' &&
      'width' in (metadata.resolution as object) &&
      'height' in (metadata.resolution as object)
    ) {
      const res = metadata.resolution as { width: unknown; height: unknown };
      if (typeof res.width === 'number' && typeof res.height === 'number') {
        result.dimensions = { width: res.width, height: res.height };
      }
    }
    if (typeof metadata.fileSizeBytes === 'number') {
      result.fileSize = metadata.fileSizeBytes;
    }
    if (typeof metadata.videoDurationSeconds === 'number') {
      result.durationMs = metadata.videoDurationSeconds * 1000;
    }

    return result;
  }

  // ─── sanitizeEnrichedContext() ────────────────────────────────

  /**
   * Sanitiza o EnrichedSessionContext removendo dados sensíveis antes do envio ao backend.
   * Remove: network.networkInterfaces (IPs locais), author (redundante com JWT), capture (redundante com captureId).
   * Mantém: network (sem interfaces), geoLocation, device, locale, ntp, integrity, userAgent.
   *
   * @param context - Contexto forense enriquecido original
   * @returns Contexto sanitizado seguro para transmissão
   */
  private sanitizeEnrichedContext(context: Record<string, unknown>): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {};

    // Rede: inclui apenas campos não-sensíveis (sem networkInterfaces)
    if (context.network && typeof context.network === 'object') {
      const network = context.network as Record<string, unknown>;
      sanitized.network = {
        publicIp: network.publicIp,
        localIp: network.localIp,
        isp: network.isp,
        connectionType: network.connectionType,
      };
    }

    // Geolocalização: inclui integralmente (dados públicos via IP)
    if (context.geoLocation !== undefined) {
      sanitized.geoLocation = context.geoLocation;
    }

    // Dispositivo: inclui integralmente (não contém dados sensíveis)
    if (context.device !== undefined) {
      sanitized.device = context.device;
    }

    // Locale: inclui integralmente
    if (context.locale !== undefined) {
      sanitized.locale = context.locale;
    }

    // NTP: inclui integralmente (contexto de sincronização temporal)
    if (context.ntp !== undefined) {
      sanitized.ntp = context.ntp;
    }

    // Integridade: inclui integralmente (PISA e hash do binário)
    if (context.integrity !== undefined) {
      sanitized.integrity = context.integrity;
    }

    // User-Agent: inclui ambos (transparência forense ISO 27037)
    if (context.userAgent !== undefined) {
      sanitized.userAgent = context.userAgent;
    }
    if (context.userAgentOriginal !== undefined) {
      sanitized.userAgentOriginal = context.userAgentOriginal;
    }

    return sanitized;
  }

  // ─── Método principal: upload() ──────────────────────────────

  /**
   * Executa upload completo de um arquivo, detectando automaticamente
   * o tipo de captura e despachando para o fluxo correto.
   *
   * @param filePath - Caminho do arquivo local a ser enviado
   * @param captureId - Identificador único da captura
   * @param metadata - Metadados adicionais para o backend
   * @returns Resultado do upload (sucesso ou erro)
   */
  async upload(
    filePath: string,
    captureId: string,
    metadata: Record<string, unknown>,
  ): Promise<UploadResult> {
    const uploadSpan = logger.startOperation('uploadMultipart', { captureId });

    try {
      this.paused = false;
      this.resumeResolver = null;

      // Tenta retomar upload anterior persistido
      const existingState = this.loadState(captureId);
      if (existingState && existingState.pendingParts.length > 0) {
        logger.info('Retomando upload persistido', JSON.stringify({
          captureId,
          pendingParts: existingState.pendingParts.length,
          completedParts: existingState.completedParts.length,
        }));
        this.logEvent('Retomando upload persistido', captureId);
        return this.resumeFromState(existingState, metadata, uploadSpan);
      }

      // Detecta tipo de captura e despacha para fluxo correto
      const captureType = this.detectCaptureType(filePath, metadata);
      logger.info('Upload iniciado', JSON.stringify({
        captureId,
        captureType,
        filePath: path.basename(filePath),
      }));

      if (captureType === 'screenshot') {
        return await this.uploadScreenshot(filePath, captureId, metadata, uploadSpan);
      } else {
        return await this.uploadVideo(filePath, captureId, metadata, uploadSpan);
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logEvent(`Erro no upload: ${error}`, captureId);
      this.persistState();
      logger.endOperation(uploadSpan, 'failure', {
        captureId,
        stage: 'upload',
        error: err,
        recoverable: false,
      });
      return { success: false, error };
    }
  }

  // ─── uploadComplete() — orquestração completa de todos os artefatos ────

  /**
   * Executa upload completo de todos os artefatos de uma captura:
   * arquivo principal + MHTMLs + log forense + thumbnails + chamada ao complete.
   *
   * Fluxo:
   * 1. Upload do arquivo principal (screenshot via presign+PUT, vídeo via multipart)
   * 2. Upload de artefatos auxiliares via ArtifactUploader
   * 3. Chamada ao endpoint de complete com body estendido
   *
   * @param capturePackage - Pacote completo da captura com todos os artefatos
   * @param navigationHistory - Histórico de navegação (apenas vídeo)
   * @param fullpageResult - Resultado fullpage com thumbnail (apenas screenshot)
   * @returns Resultado do upload (sucesso ou erro)
   * @see Requisitos 1.1–1.8, 5.1–5.6, 6.1–6.6, 9.1–9.5
   */
  async uploadComplete(
    capturePackage: CapturePackage,
    navigationHistory?: NavigationEntry[],
    fullpageResult?: FullpageScreenshotResult,
  ): Promise<UploadResult> {
    const captureId = capturePackage.metadata.captureId;
    const metadata = capturePackage.metadata;
    const uploadSpan = logger.startOperation('uploadComplete', { captureId });

    try {
      this.paused = false;
      this.resumeResolver = null;

      const captureType = this.detectCaptureType(
        capturePackage.captureFile,
        metadata as unknown as Record<string, unknown>,
      );
      const filePath = capturePackage.captureFile;
      // PERF-07: Usa stat assíncrono para não bloquear o main process
      const fileStat = await fsPromises.stat(filePath);
      const fileSize = fileStat.size;

      logger.info('Upload completo iniciado', JSON.stringify({
        captureId,
        captureType,
        filePath: path.basename(filePath),
        htmlFiles: capturePackage.htmlFiles?.length ?? 0,
        hasNavigationHistory: !!navigationHistory,
        hasFullpageResult: !!fullpageResult,
      }));

      // ── Verifica retomada de estado persistido (Task 3.5) ──────
      const existingState = this.loadState(captureId);
      if (existingState?.mainFileUploaded === true) {
        logger.info('Retomando upload completo — arquivo principal já enviado, pulando para fase 2', JSON.stringify({
          captureId,
          completedArtifacts: existingState.completedArtifacts?.length ?? 0,
          pendingArtifactTypes: existingState.pendingArtifactTypes,
        }));
        this.currentState = existingState;

        // Pula para fase 2 (artefatos auxiliares) e fase 3 (complete)
        return this.uploadCompletePhase2And3(
          capturePackage, captureType, navigationHistory, fullpageResult,
          fileSize, uploadSpan, existingState,
        );
      }

      // ── Fase 1: Upload do arquivo principal (Task 3.1.1) ───────
      let mainFileResult: MainFileUploadResult;

      if (captureType === 'screenshot') {
        mainFileResult = await this.uploadScreenshotMainFile(filePath, captureId, fileSize, uploadSpan);
      } else {
        mainFileResult = await this.uploadVideoMainFile(filePath, captureId, fileSize, metadata as unknown as Record<string, unknown>, uploadSpan);
      }

      // Task 3.1.2: Se upload do arquivo principal falha, interromper fluxo
      if (!mainFileResult.success) {
        logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'main_file' });
        return { success: false, error: mainFileResult.error };
      }

      // Marca mainFileUploaded no estado persistido (Task 3.4)
      if (this.currentState) {
        this.currentState.mainFileUploaded = true;
        this.persistState();
      }

      // ── Fase 2 e 3: Artefatos auxiliares + Complete ────────────
      return this.uploadCompletePhase2And3(
        capturePackage, captureType, navigationHistory, fullpageResult,
        fileSize, uploadSpan, undefined, mainFileResult,
      );
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logEvent(`Erro no upload completo: ${error}`, captureId);
      this.persistState();
      logger.endOperation(uploadSpan, 'failure', { captureId, error: err, recoverable: false });
      return { success: false, error };
    }
  }

  /**
   * Executa fases 2 (artefatos auxiliares) e 3 (complete) do upload completo.
   * Separado para permitir retomada a partir da fase 2 quando mainFileUploaded === true.
   */
  private async uploadCompletePhase2And3(
    capturePackage: CapturePackage,
    captureType: CaptureType,
    navigationHistory: NavigationEntry[] | undefined,
    fullpageResult: FullpageScreenshotResult | undefined,
    mainFileSize: number,
    uploadSpan: SpanHandle,
    _resumedState?: UploadState,
    mainFileResult?: MainFileUploadResult,
  ): Promise<UploadResult> {
    const captureId = capturePackage.metadata.captureId;
    const metadata = capturePackage.metadata;

    // ── Fase 2: Upload de artefatos auxiliares (Task 3.1.3, 3.1.4) ──

    // Task 3.1.3: Instanciar ArtifactUploader com dependências
    const artifactUploader = new ArtifactUploader({
      apiBaseUrl: this.apiBaseUrl,
      authToken: this.authToken,
      getAuthToken: async () => {
        const token = await AuthManager.getInstance().getToken();
        return token?.accessToken ?? this.authToken;
      },
      timeout: this.timeout,
      forensicLogger: this.forensicLogger,
      ntpClient: this.ntpClient,
      observabilityLogger: createObservabilityLogger('ARTIFACT_UPLOAD'),
      onProgress: (completed, total, bytes) => {
        // Task 3.1.5/3.1.6: Progresso agregado — arquivo principal + artefatos auxiliares
        const mainFileParts = captureType === 'video'
          ? (this.currentState?.totalParts ?? 1)
          : 1;
        const totalParts = mainFileParts + total;
        const completedParts = mainFileParts + completed;
        const bytesUploaded = mainFileSize + bytes;

        this.progressEmitter.emitProgress({
          totalParts,
          completedParts,
          failedParts: this.currentState?.failedParts.length ?? 0,
          bytesUploaded,
          totalBytes: bytesUploaded,
          percentage: totalParts > 0 ? Math.min(Math.round((completedParts / totalParts) * 100), 100) : 0,
        });
      },
    }, captureId);

    // Task 3.1.4: Chamar uploadArtifacts após sucesso do arquivo principal
    const artifactSummary = await artifactUploader.uploadArtifacts(
      capturePackage,
      navigationHistory,
      fullpageResult,
    );

    // Persiste artefatos completados no estado (Task 3.4)
    if (this.currentState) {
      this.currentState.completedArtifacts = artifactSummary.uploaded.map((a) => ({
        type: a.type,
        objectKey: a.objectKey,
        contentType: a.contentType,
        sizeBytes: a.sizeBytes,
        sha256: a.sha256,
        success: a.success,
      }));
      this.currentState.pendingArtifactTypes = [];
      this.persistState();
    }

    // ── Fase 3: Chamada ao endpoint de complete (Task 3.1.7) ────

    // Task 3.1.8: Construir downloadUrl para cada artefato
    // Filtra thumbnail do files[] (não é artefato forense, apenas preview)
    const artifactFiles = artifactSummary.uploaded
      .filter((a) => a.type !== 'thumbnail')
      .map((a) => ({
        type: this.mapArtifactTypeToFileType(a.type),
        objectKey: a.objectKey,
        downloadUrl: `https://${a.bucket}.s3.amazonaws.com/${a.objectKey}`,
        contentType: a.contentType,
        sizeBytes: a.sizeBytes,
      }));

    // Monta htmlFiles com objectKey atualizado
    const htmlFilesWithObjectKey = (metadata.htmlFiles ?? []).map((hf, index) => {
      const uploaded = artifactSummary.uploaded.find(
        (a) => a.type === 'mhtml' && a.objectKey.includes(`html/${index}-`),
      );
      return {
        url: hf.url,
        sha256: hf.sha256,
        objectKey: uploaded?.objectKey ?? '',
      };
    }).filter((hf) => hf.objectKey !== '');

    // Campos comuns do body do complete
    const completeMetadata = this.extractCompleteMetadata(metadata as unknown as Record<string, unknown>);
    const forensicExtras = {
      merkleTree: capturePackage.merkleTree,
      forensicLogHash: metadata.forensicLogHash,
      htmlFiles: htmlFilesWithObjectKey,
      pisaInitHash: metadata.pisaInitHash,
      ...(capturePackage.polygonTxHash ? { polygonTxHash: capturePackage.polygonTxHash } : {}),
      files: artifactFiles,
      ...(artifactSummary.failed.length > 0 ? { failedArtifacts: artifactSummary.failed } : {}),
      ...(artifactSummary.forensicLogInline ? { forensicLogInline: artifactSummary.forensicLogInline } : {}),
      ...(artifactSummary.tlsCertificatesInline ? { tlsCertificatesInline: artifactSummary.tlsCertificatesInline } : {}),
      // Propaga frameSelection do CapturePackage quando presente (apenas vídeo com seleção de frames)
      ...(capturePackage.frameSelection ? { frameSelection: capturePackage.frameSelection } : {}),
    };

    let completeResult: UploadResult;

    if (captureType === 'screenshot') {
      // Task 3.2: POST /upload/complete com body estendido
      completeResult = await this.callScreenshotComplete(
        captureId, mainFileResult, completeMetadata, forensicExtras, uploadSpan,
      );
    } else {
      // Task 3.3: POST /video/complete com body estendido
      completeResult = await this.callVideoComplete(
        captureId, mainFileResult, completeMetadata, forensicExtras,
        navigationHistory, artifactSummary, metadata as unknown as Record<string, unknown>,
        uploadSpan,
      );
    }

    if (!completeResult.success) {
      this.persistState();
      return completeResult;
    }

    // Limpa estado e finaliza
    this.removeState(captureId);
    this.logEvent('Upload completo concluído com sucesso', captureId);

    // Task 3.1.5 / 3.1.6: Log de progresso final
    const totalBytes = mainFileSize + artifactSummary.totalBytesUploaded;
    logger.endOperation(uploadSpan, 'success', {
      captureId,
      captureType,
      totalBytes,
      uploadedArtifacts: artifactSummary.uploaded.length,
      failedArtifacts: artifactSummary.failed.length,
    });

    return { success: true };
  }

  /**
   * Upload do arquivo principal de screenshot (presign + PUT) sem chamar complete.
   * Retorna dados necessários para a chamada ao complete estendido.
   */
  private async uploadScreenshotMainFile(
    filePath: string,
    captureId: string,
    fileSize: number,
    _uploadSpan: SpanHandle,
  ): Promise<MainFileUploadResult> {
    logger.info('Upload screenshot (arquivo principal) iniciado', JSON.stringify({
      captureId, fileSizeBytes: fileSize,
    }));
    this.logEvent('Iniciando upload screenshot (arquivo principal)', captureId);

    // Inicializa estado
    this.currentState = {
      captureId,
      uploadId: '',
      totalParts: 1,
      partSize: fileSize,
      completedParts: [],
      pendingParts: [1],
      failedParts: [],
      filePath,
      createdAt: this.ntpClient.getAdjustedTimestamp(),
      expiresAt: new Date(Date.now() + LOCAL_FILE_EXPIRY_MS).toISOString(),
    };
    this.emitProgress(fileSize);

    // PERF-07: Lê arquivo de forma assíncrona e calcula SHA-256
    const fileBuffer = await fsPromises.readFile(filePath);
    const checksumSha256 = crypto.createHash('sha256').update(fileBuffer).digest('base64');

    // POST /upload/presign
    const presignSpan = logger.startOperation('screenshotPresignMainFile', { captureId });
    let presignResponse: ScreenshotPresignResponse;
    try {
      const response = await fetchWithTimeout(
        `${this.apiBaseUrl}/v1/upload/presign`,
        {
          method: 'POST',
          headers: this.buildAuthHeaders(),
          body: JSON.stringify({
            contentType: 'image/png',
            contentLength: fileSize,
            storageType: 'standard',
            evidenceId: captureId,
            checksumSha256,
          }),
        },
        this.timeout,
      );

      if (!response.ok) {
        logger.endOperation(presignSpan, 'failure', { captureId, statusHttp: response.status });
        return { success: false, error: `Falha no presign: HTTP ${response.status}` };
      }

      const presignBody = (await response.json()) as { success: boolean; data: ScreenshotPresignResponse };
      presignResponse = presignBody.data;
      logger.endOperation(presignSpan, 'success', { captureId, evidenceId: presignResponse.evidenceId });
    } catch (err) {
      logger.endOperation(presignSpan, 'failure', { captureId, error: err });
      return { success: false, error: `Falha no presign: ${err instanceof Error ? err.message : String(err)}` };
    }

    // PUT ao S3
    const putSpan = logger.startOperation('screenshotPutMainFile', { captureId });
    try {
      const putResponse = await fetchWithTimeout(
        presignResponse.uploadUrl,
        {
          method: 'PUT',
          headers: { 'x-amz-checksum-sha256': checksumSha256 },
          body: fileBuffer,
        },
        this.timeout,
      );

      if (!putResponse.ok) {
        logger.endOperation(putSpan, 'failure', { captureId, statusHttp: putResponse.status });
        return { success: false, error: `Falha no PUT ao S3: HTTP ${putResponse.status}` };
      }

      logger.endOperation(putSpan, 'success', { captureId });
    } catch (err) {
      logger.endOperation(putSpan, 'failure', { captureId, error: err });
      return { success: false, error: `Falha no PUT ao S3: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Atualiza progresso
    this.currentState.completedParts = [{ partNumber: 1, etag: '' }];
    this.currentState.pendingParts = [];
    this.emitProgress(fileSize);

    return {
      success: true,
      presignResponse,
      objectKey: presignResponse.key,
      bucket: presignResponse.bucket,
    };
  }

  /**
   * Upload do arquivo principal de vídeo (video/start + chunks) sem chamar complete.
   * Retorna dados necessários para a chamada ao complete estendido.
   */
  private async uploadVideoMainFile(
    filePath: string,
    captureId: string,
    fileSize: number,
    _metadata: Record<string, unknown>,
    _uploadSpan: SpanHandle,
  ): Promise<MainFileUploadResult> {
    const totalParts = Math.ceil(fileSize / PART_SIZE);

    logger.info('Upload vídeo (arquivo principal) iniciado', JSON.stringify({
      captureId, fileSizeBytes: fileSize, totalParts,
    }));
    this.logEvent(`Iniciando upload vídeo (arquivo principal): ${totalParts} partes`, captureId);

    // POST /video/start
    const startSpan = logger.startOperation('videoStartMainFile', { captureId });
    let videoStart: VideoStartResponse;
    try {
      const response = await fetchWithTimeout(
        `${this.apiBaseUrl}/v1/video/start`,
        {
          method: 'POST',
          headers: this.buildAuthHeaders(),
          body: JSON.stringify({ captureId, storageType: 'standard' }),
        },
        this.timeout,
      );

      if (!response.ok) {
        logger.endOperation(startSpan, 'failure', { captureId, statusHttp: response.status });
        return { success: false, error: `Falha no video/start: HTTP ${response.status}` };
      }

      const responseBody = (await response.json()) as { success: boolean; data: { success: boolean; data: VideoStartResponse } };
      videoStart = responseBody.data.data;
      logger.endOperation(startSpan, 'success', { captureId, uploadId: videoStart.uploadId });
    } catch (err) {
      logger.endOperation(startSpan, 'failure', { captureId, error: err });
      return { success: false, error: `Falha no video/start: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Inicializa estado
    const pendingParts = Array.from({ length: totalParts }, (_, i) => i + 1);
    this.currentState = {
      captureId,
      uploadId: videoStart.uploadId,
      totalParts,
      partSize: PART_SIZE,
      completedParts: [],
      pendingParts,
      failedParts: [],
      filePath,
      createdAt: this.ntpClient.getAdjustedTimestamp(),
      expiresAt: new Date(Date.now() + LOCAL_FILE_EXPIRY_MS).toISOString(),
    };
    this.persistState();
    this.emitProgress(fileSize);

    // Envia partes
    await this.uploadVideoParts(captureId, videoStart.uploadId, filePath, fileSize);

    // Verifica se todas as partes foram completadas
    if (this.currentState.completedParts.length < totalParts) {
      this.persistState();
      const failedCount = this.currentState.failedParts.length;
      return { success: false, error: `${failedCount} parte(s) falharam após todas as tentativas` };
    }

    return {
      success: true,
      uploadId: videoStart.uploadId,
      s3Key: videoStart.s3Key,
      completedParts: [...this.currentState.completedParts],
    };
  }

  /**
   * Chama POST /upload/complete com body estendido para screenshot.
   * Inclui merkleTree, forensicLogHash, htmlFiles, files[], failedArtifacts[], forensicLogInline.
   *
   * @see Task 3.2
   */
  private async callScreenshotComplete(
    captureId: string,
    mainFileResult: MainFileUploadResult | undefined,
    completeMetadata: UploadCompleteMetadata,
    forensicExtras: Record<string, unknown>,
    _uploadSpan: SpanHandle,
  ): Promise<UploadResult> {
    const completeSpan = logger.startOperation('screenshotCompleteExtended', { captureId });

    // Adiciona o arquivo principal ao array files[]
    const mainFileEntry = mainFileResult?.objectKey ? {
      type: 'screenshot' as const,
      objectKey: mainFileResult.objectKey,
      downloadUrl: `https://${mainFileResult.bucket}.s3.amazonaws.com/${mainFileResult.objectKey}`,
      contentType: 'image/png',
      sizeBytes: this.currentState?.partSize ?? 0,
    } : undefined;

    const existingFiles = (forensicExtras.files as Array<Record<string, unknown>>) ?? [];
    const allFiles = mainFileEntry ? [mainFileEntry, ...existingFiles] : existingFiles;

    try {
      const response = await fetchWithTimeout(
        `${this.apiBaseUrl}/v1/upload/complete`,
        {
          method: 'POST',
          headers: this.buildAuthHeaders(),
          body: JSON.stringify({
            captureId,
            storageType: 'standard',
            files: allFiles,
            completedAt: this.ntpClient.getAdjustedTimestamp(),
            captureType: 'SCREENSHOT',
            ...completeMetadata,
            // Campos estendidos (Task 3.2)
            merkleTree: forensicExtras.merkleTree,
            forensicLogHash: forensicExtras.forensicLogHash,
            htmlFiles: forensicExtras.htmlFiles,
            pisaInitHash: forensicExtras.pisaInitHash,
            ...(forensicExtras.polygonTxHash ? { polygonTxHash: forensicExtras.polygonTxHash } : {}),
            ...(forensicExtras.failedArtifacts ? { failedArtifacts: forensicExtras.failedArtifacts } : {}),
            ...(forensicExtras.forensicLogInline ? { forensicLogInline: forensicExtras.forensicLogInline } : {}),
            // Metadados forenses de ambiente (EnvironmentMetadata + EnrichedSessionContext sanitizado)
            ...(forensicExtras.environment ? { environment: forensicExtras.environment } : {}),
            ...(forensicExtras.enrichedContext ? { enrichedContext: forensicExtras.enrichedContext } : {}),
          }),
        },
        this.timeout,
      );

      if (!response.ok) {
        // Loga o body da resposta para diagnóstico do erro de validação
        let responseBody = '';
        try { responseBody = await response.text(); } catch { /* ignorar */ }
        logger.error('upload/complete falhou', JSON.stringify({
          captureId,
          statusHttp: response.status,
          responseBody: responseBody.slice(0, 2000),
        }));
        logger.endOperation(completeSpan, 'failure', { captureId, statusHttp: response.status });
        return { success: false, error: `Falha no upload/complete: HTTP ${response.status}` };
      }

      logger.endOperation(completeSpan, 'success', { captureId });
      return { success: true };
    } catch (err) {
      logger.endOperation(completeSpan, 'failure', { captureId, error: err });
      return { success: false, error: `Falha no upload/complete: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * Chama POST /video/complete com body estendido para vídeo.
   * Inclui merkleTree, forensicLogHash, htmlFiles, navigationHistory (transformado),
   * files[], failedArtifacts[], forensicLogInline.
   *
   * @see Task 3.3, 3.3.1
   */
  private async callVideoComplete(
    captureId: string,
    mainFileResult: MainFileUploadResult | undefined,
    completeMetadata: UploadCompleteMetadata,
    forensicExtras: Record<string, unknown>,
    navigationHistory: NavigationEntry[] | undefined,
    artifactSummary: ArtifactUploadSummary,
    metadata: Record<string, unknown>,
    _uploadSpan: SpanHandle,
  ): Promise<UploadResult> {
    const completeSpan = logger.startOperation('videoCompleteExtended', { captureId });

    // Task 3.3.1: Transformar NavigationEntry[] — remover thumbnail base64, adicionar thumbnailObjectKey
    const transformedNavHistory = this.transformNavigationHistory(
      navigationHistory, artifactSummary.uploaded,
    );

    try {
      const requestBody = {
            captureId,
            uploadId: mainFileResult?.uploadId ?? this.currentState?.uploadId,
            parts: mainFileResult?.completedParts ?? this.currentState?.completedParts,
            ...completeMetadata,
            metadata,
            // Campos estendidos (Task 3.3)
            merkleTree: forensicExtras.merkleTree,
            forensicLogHash: forensicExtras.forensicLogHash,
            htmlFiles: forensicExtras.htmlFiles,
            navigationHistory: transformedNavHistory,
            files: forensicExtras.files,
            pisaInitHash: forensicExtras.pisaInitHash,
            ...(forensicExtras.polygonTxHash ? { polygonTxHash: forensicExtras.polygonTxHash } : {}),
            ...(forensicExtras.failedArtifacts ? { failedArtifacts: forensicExtras.failedArtifacts } : {}),
            ...(forensicExtras.forensicLogInline ? { forensicLogInline: forensicExtras.forensicLogInline } : {}),
            // Propaga frameSelection para o backend quando presente (seleção de frames do usuário)
            ...(forensicExtras.frameSelection ? { frameSelection: forensicExtras.frameSelection } : {}),
            // Metadados forenses de ambiente (EnvironmentMetadata + EnrichedSessionContext sanitizado)
            ...(forensicExtras.environment ? { environment: forensicExtras.environment } : {}),
            ...(forensicExtras.enrichedContext ? { enrichedContext: forensicExtras.enrichedContext } : {}),
      };

      // Debug: log dos campos do body para diagnóstico de 422
      logger.debug('video/complete request body (resumo)', JSON.stringify({
        captureId,
        uploadId: requestBody.uploadId,
        partsCount: requestBody.parts?.length,
        partsPreview: requestBody.parts?.map((p: { partNumber: number; etag: string }) => ({ pn: p.partNumber, etag: p.etag?.substring(0, 20) })),
        hasOriginalUrl: !!requestBody.originalUrl,
        hasPageTitle: !!requestBody.pageTitle,
        hasContentHash: !!requestBody.contentHash,
        hasDimensions: !!requestBody.dimensions,
        hasFileSize: !!requestBody.fileSize,
        hasDurationMs: !!requestBody.durationMs,
        filesCount: (requestBody.files as unknown[])?.length,
        filesTypes: (requestBody.files as Array<{ type: string }>)?.map((f) => f.type),
        htmlFilesCount: (requestBody.htmlFiles as unknown[])?.length,
        hasMetadata: !!requestBody.metadata,
        metadataKeys: requestBody.metadata ? Object.keys(requestBody.metadata) : [],
      }));

      const response = await fetchWithTimeout(
        `${this.apiBaseUrl}/v1/video/complete`,
        {
          method: 'POST',
          headers: this.buildAuthHeaders(),
          body: JSON.stringify(requestBody),
        },
        this.timeout,
      );

      if (!response.ok) {
        let errorBody = '';
        try { errorBody = await response.text(); } catch { /* ignora */ }
        logger.error('video/complete retornou erro', JSON.stringify({
          captureId,
          statusHttp: response.status,
          responseBody: errorBody.substring(0, 2000),
        }));
        logger.endOperation(completeSpan, 'failure', { captureId, statusHttp: response.status });
        return { success: false, error: `Falha no video/complete: HTTP ${response.status}` };
      }

      // Resposta double-wrapped: responseBody.data.data
      await response.json();
      logger.endOperation(completeSpan, 'success', { captureId });
      return { success: true };
    } catch (err) {
      logger.endOperation(completeSpan, 'failure', { captureId, error: err });
      return { success: false, error: `Falha no video/complete: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * Transforma NavigationEntry[]: remove campo `thumbnail` base64,
   * adiciona `thumbnailObjectKey` com a chave S3 do thumbnail correspondente.
   *
   * @param navigationHistory - Histórico de navegação original com thumbnails base64
   * @param uploadedArtifacts - Artefatos enviados com sucesso (para mapear objectKeys)
   * @returns Histórico transformado sem base64, com thumbnailObjectKey
   * @see Task 3.3.1
   */
  private transformNavigationHistory(
    navigationHistory: NavigationEntry[] | undefined,
    uploadedArtifacts: ArtifactUploadResult[],
  ): Array<{ url: string; pageTitle?: string; capturedAt: string; index: number; thumbnailObjectKey?: string }> | undefined {
    if (!navigationHistory) return undefined;

    return navigationHistory.map((entry) => {
      // Busca o thumbnail correspondente nos artefatos enviados
      const thumbnailArtifact = uploadedArtifacts.find(
        (a) => a.type === 'thumbnail' && a.objectKey.includes(`thumbnails/${entry.index}.`),
      );

      return {
        url: entry.url,
        ...(entry.pageTitle ? { pageTitle: entry.pageTitle } : {}),
        capturedAt: entry.capturedAt,
        index: entry.index,
        ...(thumbnailArtifact ? { thumbnailObjectKey: thumbnailArtifact.objectKey } : {}),
      };
    });
  }

  /**
   * Mapeia tipo de artefato do ArtifactUploader para o tipo do schema files[].
   *
   * @param artifactType - Tipo do artefato ('mhtml', 'forensic_log', 'thumbnail')
   * @returns Tipo compatível com UploadedFileSchema
   */
  private mapArtifactTypeToFileType(artifactType: string): string {
    switch (artifactType) {
      case 'mhtml': return 'html';
      case 'forensic_log': return 'metadata';
      case 'thumbnail': return 'thumbnail';
      case 'tls_certificates': return 'tls_certificates';
      case 'favicon': return 'favicon';
      default: return artifactType;
    }
  }

  // ─── Subtask 3.3: uploadScreenshot() — fluxo single-file ────

  /**
   * Fluxo de upload para screenshots (arquivo único).
   * POST /v1/upload/presign → PUT único → POST /v1/upload/complete
   *
   * @param filePath - Caminho do arquivo PNG/WebP
   * @param captureId - Identificador da captura
   * @param metadata - Metadados da captura
   * @param uploadSpan - Span de observabilidade do upload
   * @returns Resultado do upload
   */
  private async uploadScreenshot(
    filePath: string,
    captureId: string,
    metadata: Record<string, unknown>,
    uploadSpan: SpanHandle,
  ): Promise<UploadResult> {
    // PERF-07: Usa stat assíncrono para não bloquear o main process
    const fileStat = await fsPromises.stat(filePath);
    const fileSize = fileStat.size;

    logger.info('Upload screenshot iniciado', JSON.stringify({
      captureId,
      fileSizeBytes: fileSize,
      captureType: 'screenshot',
    }));
    this.logEvent('Iniciando upload screenshot', captureId);

    // Emite progresso inicial (0%)
    this.currentState = {
      captureId,
      uploadId: '',
      totalParts: 1,
      partSize: fileSize,
      completedParts: [],
      pendingParts: [1],
      failedParts: [],
      filePath,
      createdAt: this.ntpClient.getAdjustedTimestamp(),
      expiresAt: new Date(Date.now() + LOCAL_FILE_EXPIRY_MS).toISOString(),
    };
    this.emitProgress(fileSize);

    // PERF-07: Lê arquivo de forma assíncrona e calcula SHA-256
    const fileBuffer = await fsPromises.readFile(filePath);
    const checksumSha256 = crypto.createHash('sha256').update(fileBuffer).digest('base64');

    // 2. POST /v1/upload/presign
    const presignSpan = logger.startOperation('screenshotPresign', { captureId });
    let presignResponse: ScreenshotPresignResponse;
    try {
      const presignUrl = `${this.apiBaseUrl}/v1/upload/presign`;
      logger.debug('Requisição ao backend com autenticação', JSON.stringify({
        endpoint: '/v1/upload/presign',
        hasAuth: true,
      }));
      const response = await fetchWithTimeout(
        presignUrl,
        {
          method: 'POST',
          headers: this.buildAuthHeaders(),
          body: JSON.stringify({
            contentType: 'image/png',
            contentLength: fileSize,
            storageType: 'standard',
            evidenceId: captureId,
            checksumSha256,
          }),
        },
        this.timeout,
      );

      if (!response.ok) {
        logger.error('Falha no presign de screenshot', JSON.stringify({
          captureId,
          statusHttp: response.status,
          endpoint: '/v1/upload/presign',
          recoverable: true,
        }));
        logger.endOperation(presignSpan, 'failure', { captureId, statusHttp: response.status });
        logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'presign' });
        return { success: false, error: `Falha no presign: HTTP ${response.status}` };
      }

      const presignBody = (await response.json()) as { success: boolean; data: ScreenshotPresignResponse };
      presignResponse = presignBody.data;
      logger.endOperation(presignSpan, 'success', {
        captureId,
        statusHttp: response.status,
        evidenceId: presignResponse.evidenceId,
      });
    } catch (err) {
      logger.endOperation(presignSpan, 'failure', { captureId, error: err });
      logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'presign', error: err });
      return { success: false, error: `Falha no presign: ${err instanceof Error ? err.message : String(err)}` };
    }

    // 3. PUT único para uploadUrl com SHA-256
    const putSpan = logger.startOperation('screenshotPut', { captureId });
    try {
      const putResponse = await fetchWithTimeout(
        presignResponse.uploadUrl,
        {
          method: 'PUT',
          headers: { 'x-amz-checksum-sha256': checksumSha256 },
          body: fileBuffer,
        },
        this.timeout,
      );

      if (!putResponse.ok) {
        logger.error('Falha no PUT ao S3 (screenshot)', JSON.stringify({
          captureId,
          statusHttp: putResponse.status,
          recoverable: true,
        }));
        logger.endOperation(putSpan, 'failure', { captureId, statusHttp: putResponse.status });
        logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'put' });
        return { success: false, error: `Falha no PUT ao S3: HTTP ${putResponse.status}` };
      }

      logger.endOperation(putSpan, 'success', { captureId });
    } catch (err) {
      logger.endOperation(putSpan, 'failure', { captureId, error: err });
      logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'put', error: err });
      return { success: false, error: `Falha no PUT ao S3: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Atualiza progresso (upload do arquivo concluído)
    this.currentState.completedParts = [{ partNumber: 1, etag: '' }];
    this.currentState.pendingParts = [];
    this.emitProgress(fileSize);

    // 4. POST /v1/upload/complete
    const completeSpan = logger.startOperation('screenshotComplete', { captureId });
    const completeMetadata = this.extractCompleteMetadata(metadata);
    try {
      const completeUrl = `${this.apiBaseUrl}/v1/upload/complete`;
      logger.debug('Requisição ao backend com autenticação', JSON.stringify({
        endpoint: '/v1/upload/complete',
        hasAuth: true,
      }));
      const completeResponse = await fetchWithTimeout(
        completeUrl,
        {
          method: 'POST',
          headers: this.buildAuthHeaders(),
          body: JSON.stringify({
            captureId,
            storageType: 'standard',
            files: [{
              type: 'screenshot',
              objectKey: presignResponse.key,
              downloadUrl: presignResponse.uploadUrl.split('?')[0],
              contentType: 'image/png',
              sizeBytes: fileSize,
            }],
            completedAt: this.ntpClient.getAdjustedTimestamp(),
            captureType: 'SCREENSHOT',
            ...completeMetadata,
          }),
        },
        this.timeout,
      );

      if (!completeResponse.ok) {
        logger.error('Falha no complete de screenshot', JSON.stringify({
          captureId,
          statusHttp: completeResponse.status,
          endpoint: '/v1/upload/complete',
          recoverable: true,
        }));
        logger.endOperation(completeSpan, 'failure', { captureId, statusHttp: completeResponse.status });
        logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'complete' });
        return { success: false, error: `Falha no complete: HTTP ${completeResponse.status}` };
      }

      logger.endOperation(completeSpan, 'success', { captureId });
    } catch (err) {
      logger.endOperation(completeSpan, 'failure', { captureId, error: err });
      logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'complete', error: err });
      return { success: false, error: `Falha no complete: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Limpa estado e finaliza
    this.removeState(captureId);
    this.logEvent('Upload screenshot concluído com sucesso', captureId);
    logger.endOperation(uploadSpan, 'success', {
      captureId,
      captureType: 'screenshot',
      fileSizeBytes: fileSize,
    });

    return { success: true };
  }

  // ─── Subtask 3.4: uploadVideo() — fluxo multipart ───────────

  /**
   * Fluxo de upload para vídeos (multipart).
   * POST /v1/video/start → N × (POST /v1/video/chunk + PUT) → POST /v1/video/complete
   *
   * @param filePath - Caminho do arquivo WebM/MP4
   * @param captureId - Identificador da captura
   * @param metadata - Metadados da captura
   * @param uploadSpan - Span de observabilidade do upload
   * @returns Resultado do upload
   */
  private async uploadVideo(
    filePath: string,
    captureId: string,
    metadata: Record<string, unknown>,
    uploadSpan: SpanHandle,
  ): Promise<UploadResult> {
    // PERF-07: Usa stat assíncrono para não bloquear o main process
    const fileStat = await fsPromises.stat(filePath);
    const fileSize = fileStat.size;
    const totalParts = Math.ceil(fileSize / PART_SIZE);

    logger.info('Upload vídeo multipart iniciado', JSON.stringify({
      captureId,
      fileSizeBytes: fileSize,
      totalParts,
      partSizeBytes: PART_SIZE,
      captureType: 'video',
    }));
    this.logEvent(`Iniciando upload vídeo: ${totalParts} partes de ${PART_SIZE} bytes`, captureId);

    // 1. POST /v1/video/start
    const startSpan = logger.startOperation('videoStart', { captureId });
    let videoStart: VideoStartResponse;
    try {
      const startUrl = `${this.apiBaseUrl}/v1/video/start`;
      logger.debug('Requisição ao backend com autenticação', JSON.stringify({
        endpoint: '/v1/video/start',
        hasAuth: true,
      }));
      const response = await fetchWithTimeout(
        startUrl,
        {
          method: 'POST',
          headers: this.buildAuthHeaders(),
          body: JSON.stringify({
            captureId,
            storageType: 'standard',
          }),
        },
        this.timeout,
      );

      if (!response.ok) {
        logger.error('Falha no video/start', JSON.stringify({
          captureId,
          statusHttp: response.status,
          endpoint: '/v1/video/start',
          recoverable: true,
        }));
        logger.endOperation(startSpan, 'failure', { captureId, statusHttp: response.status });
        logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'video/start' });
        return { success: false, error: `Falha no video/start: HTTP ${response.status}` };
      }

      const responseBody = (await response.json()) as { success: boolean; data: { success: boolean; data: VideoStartResponse } };
      videoStart = responseBody.data.data;
      logger.endOperation(startSpan, 'success', {
        captureId,
        uploadId: videoStart.uploadId,
        s3Key: videoStart.s3Key,
      });
    } catch (err) {
      logger.endOperation(startSpan, 'failure', { captureId, error: err });
      logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'video/start', error: err });
      return { success: false, error: `Falha no video/start: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Inicializa estado
    const pendingParts = Array.from({ length: totalParts }, (_, i) => i + 1);
    this.currentState = {
      captureId,
      uploadId: videoStart.uploadId,
      totalParts,
      partSize: PART_SIZE,
      completedParts: [],
      pendingParts,
      failedParts: [],
      filePath,
      createdAt: this.ntpClient.getAdjustedTimestamp(),
      expiresAt: new Date(Date.now() + LOCAL_FILE_EXPIRY_MS).toISOString(),
    };

    this.persistState();
    this.emitProgress(fileSize);

    // 2. Envia partes em lotes com concorrência MAX_CONCURRENT
    await this.uploadVideoParts(captureId, videoStart.uploadId, filePath, fileSize);

    // 3. Verifica se todas as partes foram completadas
    if (this.currentState.completedParts.length < totalParts) {
      this.persistState();
      const failedCount = this.currentState.failedParts.length;
      logger.error('Upload vídeo falhou - partes esgotaram tentativas', JSON.stringify({
        captureId,
        stage: 'upload',
        failedParts: failedCount,
        totalParts,
        completedParts: this.currentState.completedParts.length,
        recoverable: true,
      }));
      logger.endOperation(uploadSpan, 'failure', {
        captureId,
        stage: 'upload',
        failedParts: failedCount,
        recoverable: true,
      });
      return { success: false, error: `${failedCount} parte(s) falharam após todas as tentativas` };
    }

    // 4. POST /v1/video/complete
    const completeSpan = logger.startOperation('videoComplete', { captureId });
    const completeMetadata = this.extractCompleteMetadata(metadata);
    try {
      const completeUrl = `${this.apiBaseUrl}/v1/video/complete`;
      logger.debug('Requisição ao backend com autenticação', JSON.stringify({
        endpoint: '/video/complete',
        hasAuth: true,
      }));
      const completeResponse = await fetchWithTimeout(
        completeUrl,
        {
          method: 'POST',
          headers: this.buildAuthHeaders(),
          body: JSON.stringify({
            captureId,
            uploadId: videoStart.uploadId,
            parts: this.currentState.completedParts,
            ...completeMetadata,
            metadata,
          }),
        },
        this.timeout,
      );

      if (!completeResponse.ok) {
        this.persistState();
        logger.error('Falha no video/complete', JSON.stringify({
          captureId,
          statusHttp: completeResponse.status,
          endpoint: '/v1/video/complete',
          recoverable: true,
        }));
        logger.endOperation(completeSpan, 'failure', { captureId, statusHttp: completeResponse.status });
        logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'video/complete' });
        return { success: false, error: `Falha no video/complete: HTTP ${completeResponse.status}` };
      }

      const completeBody = (await completeResponse.json()) as { success: boolean; data: { success: boolean; data: VideoCompleteResponse } };
      void completeBody.data.data;
      logger.endOperation(completeSpan, 'success', {
        captureId,
        partsCompleted: this.currentState.completedParts.length,
      });
    } catch (err) {
      this.persistState();
      logger.endOperation(completeSpan, 'failure', { captureId, error: err });
      logger.endOperation(uploadSpan, 'failure', { captureId, stage: 'video/complete', error: err });
      return { success: false, error: `Falha no video/complete: ${err instanceof Error ? err.message : String(err)}` };
    }

    // Limpa estado e finaliza
    this.removeState(captureId);
    this.logEvent('Upload vídeo concluído com sucesso', captureId);
    logger.endOperation(uploadSpan, 'success', {
      captureId,
      captureType: 'video',
      totalParts,
      fileSizeBytes: fileSize,
    });

    return { success: true };
  }

  /**
   * Envia partes de vídeo em lotes com concorrência MAX_CONCURRENT.
   * Para cada parte: POST /v1/video/chunk → PUT presignedUrl.
   */
  private async uploadVideoParts(
    captureId: string,
    uploadId: string,
    filePath: string,
    fileSize: number,
  ): Promise<void> {
    const state = this.currentState!;
    const pending = [...state.pendingParts];

    while (pending.length > 0) {
      if (this.paused) {
        this.persistState();
        await this.waitForResume();
      }

      const batch = pending.splice(0, MAX_CONCURRENT);
      const results = await Promise.allSettled(
        batch.map((partNumber) =>
          this.uploadVideoSinglePart(captureId, uploadId, partNumber, filePath, fileSize),
        ),
      );

      // Processa resultados do lote
      for (let i = 0; i < results.length; i++) {
        const partNumber = batch[i];
        const result = results[i];

        if (result.status === 'fulfilled' && result.value) {
          state.completedParts.push(result.value);
          state.pendingParts = state.pendingParts.filter((p) => p !== partNumber);
        } else {
          state.pendingParts = state.pendingParts.filter((p) => p !== partNumber);
        }
      }

      this.emitProgress(fileSize);
      this.persistState();
    }
  }

  /**
   * Envia uma única parte de vídeo: solicita presigned URL via /v1/video/chunk,
   * depois faz PUT ao S3 com SHA-256. Retry com backoff exponencial.
   */
  private async uploadVideoSinglePart(
    captureId: string,
    uploadId: string,
    partNumber: number,
    filePath: string,
    fileSize: number,
  ): Promise<CompletedPart | null> {
    const start = (partNumber - 1) * PART_SIZE;
    const end = Math.min(start + PART_SIZE, fileSize);

    for (let attempt = 1; attempt <= MAX_PART_RETRIES; attempt++) {
      if (this.paused) await this.waitForResume();

      const partStart = Date.now();
      try {
        // PERF-07: Lê chunk do arquivo de forma assíncrona para não bloquear o main process
        const fileHandle = await fsPromises.open(filePath, 'r');
        const chunkSize = end - start;
        const buffer = Buffer.alloc(chunkSize);
        await fileHandle.read(buffer, 0, chunkSize, start);
        await fileHandle.close();

        // Calcula SHA-256 (Subtask 3.5)
        const checksumSha256 = crypto.createHash('sha256').update(buffer).digest('base64');

        logger.debug('Chunk SHA-256 calculado', JSON.stringify({
          partNumber,
          checksumSha256Truncated: checksumSha256.substring(0, 12) + '...',
          chunkSize,
        }));

        // POST /v1/video/chunk para obter presigned URL
        logger.debug('Requisição ao backend com autenticação', JSON.stringify({
          endpoint: '/v1/video/chunk',
          hasAuth: true,
          partNumber,
        }));
        const chunkResponse = await fetchWithTimeout(
          `${this.apiBaseUrl}/v1/video/chunk`,
          {
            method: 'POST',
            headers: this.buildAuthHeaders(),
            body: JSON.stringify({
              captureId,
              uploadId,
              partNumber,
              checksumSha256,
              sizeBytes: chunkSize,
            }),
          },
          this.timeout,
        );

        if (!chunkResponse.ok) {
          const partDurationMs = Date.now() - partStart;
          if (attempt < MAX_PART_RETRIES) {
            logger.warn('Falha no video/chunk - tentando novamente', JSON.stringify({
              partNumber,
              attempt,
              maxAttempts: MAX_PART_RETRIES,
              statusHttp: chunkResponse.status,
              durationMs: partDurationMs,
              recoverable: true,
            }));
            await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
            continue;
          }
          logger.error('Parte esgotou todas as tentativas (video/chunk)', JSON.stringify({
            partNumber,
            totalAttempts: MAX_PART_RETRIES,
            statusHttp: chunkResponse.status,
            recoverable: false,
          }));
          this.registerFailedPart(partNumber, attempt, `video/chunk HTTP ${chunkResponse.status}`);
          return null;
        }

        const chunkBody = (await chunkResponse.json()) as { success: boolean; data: { success: boolean; data: VideoChunkResponse } };
        const chunkResult = chunkBody.data.data;

        // PUT para presigned URL com SHA-256 (mesmo checksum enviado ao backend)
        const putResponse = await fetchWithTimeout(
          chunkResult.presignedUrl,
          {
            method: 'PUT',
            headers: { 'x-amz-checksum-sha256': checksumSha256 },
            body: buffer,
          },
          this.timeout,
        );

        if (putResponse.ok) {
          const etag = putResponse.headers.get('ETag') ?? '';
          const partDurationMs = Date.now() - partStart;

          logger.debug('Parte de vídeo enviada com sucesso', JSON.stringify({
            partNumber,
            partSizeBytes: chunkSize,
            durationMs: partDurationMs,
            etag,
            checksumSha256Truncated: checksumSha256.substring(0, 12) + '...',
          }));

          return { partNumber, etag };
        }

        // PUT falhou — retry
        const partDurationMs = Date.now() - partStart;
        if (attempt < MAX_PART_RETRIES) {
          logger.warn('Falha no PUT ao S3 - tentando novamente', JSON.stringify({
            partNumber,
            attempt,
            maxAttempts: MAX_PART_RETRIES,
            statusHttp: putResponse.status,
            durationMs: partDurationMs,
            recoverable: true,
          }));
          await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
        }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        const partDurationMs = Date.now() - partStart;

        if (attempt === MAX_PART_RETRIES) {
          logger.error('Parte esgotou todas as tentativas', JSON.stringify({
            partNumber,
            totalAttempts: MAX_PART_RETRIES,
            lastError: error,
            durationMs: partDurationMs,
            recoverable: false,
          }));
          this.registerFailedPart(partNumber, attempt, error);
          return null;
        }

        logger.warn('Falha no envio de parte - tentando novamente', JSON.stringify({
          partNumber,
          attempt,
          maxAttempts: MAX_PART_RETRIES,
          error,
          durationMs: partDurationMs,
          recoverable: true,
        }));

        await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
      }
    }

    logger.error('Parte esgotou todas as tentativas', JSON.stringify({
      partNumber,
      totalAttempts: MAX_PART_RETRIES,
      lastError: 'Falha após todas as tentativas',
      recoverable: false,
    }));
    this.registerFailedPart(partNumber, MAX_PART_RETRIES, 'Falha após todas as tentativas');
    return null;
  }

  // ─── Subtask 3.5: uploadSinglePart() com SHA-256 ─────────────

  /**
   * Envia uma única parte com retry e backoff exponencial.
   * Usa SHA-256 (não MD5) no header x-amz-checksum-sha256.
   * Mantido para compatibilidade com uploadParts() usado em resumeFromState().
   *
   * @returns CompletedPart em caso de sucesso, null em caso de falha
   */
  private async uploadSinglePart(
    partNumber: number,
    presignedUrl: string,
    filePath: string,
    fileSize: number,
  ): Promise<CompletedPart | null> {
    const start = (partNumber - 1) * PART_SIZE;
    const end = Math.min(start + PART_SIZE, fileSize);

    for (let attempt = 1; attempt <= MAX_PART_RETRIES; attempt++) {
      if (this.paused) await this.waitForResume();

      const partStart = Date.now();
      try {
        // PERF-07: Lê chunk do arquivo de forma assíncrona para não bloquear o main process
        const fileHandle = await fsPromises.open(filePath, 'r');
        const chunkSize = end - start;
        const buffer = Buffer.alloc(chunkSize);
        await fileHandle.read(buffer, 0, chunkSize, start);
        await fileHandle.close();

        // Calcula SHA-256 para header x-amz-checksum-sha256 (base64)
        const sha256Hash = crypto.createHash('sha256').update(buffer).digest('base64');

        logger.debug('Parte SHA-256 calculado', JSON.stringify({
          partNumber,
          checksumSha256Truncated: sha256Hash.substring(0, 12) + '...',
        }));

        // PUT para presigned URL com SHA-256
        const response = await fetchWithTimeout(
          presignedUrl,
          {
            method: 'PUT',
            headers: { 'x-amz-checksum-sha256': sha256Hash },
            body: buffer,
          },
          this.timeout,
        );

        if (response.ok) {
          const etag = response.headers.get('ETag') ?? '';
          const partDurationMs = Date.now() - partStart;

          logger.debug('Parte enviada com sucesso', JSON.stringify({
            partNumber,
            partSizeBytes: chunkSize,
            durationMs: partDurationMs,
            etag,
          }));

          return { partNumber, etag };
        }

        // Resposta não-ok — registra e tenta novamente
        const partDurationMs = Date.now() - partStart;
        if (attempt < MAX_PART_RETRIES) {
          logger.warn('Falha no envio de parte - tentando novamente', JSON.stringify({
            partNumber,
            attempt,
            maxAttempts: MAX_PART_RETRIES,
            statusHttp: response.status,
            durationMs: partDurationMs,
            recoverable: true,
          }));
          await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
        }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        const partDurationMs = Date.now() - partStart;

        if (attempt === MAX_PART_RETRIES) {
          logger.error('Parte esgotou todas as tentativas', JSON.stringify({
            partNumber,
            totalAttempts: MAX_PART_RETRIES,
            lastError: error,
            durationMs: partDurationMs,
            recoverable: false,
          }));
          this.registerFailedPart(partNumber, attempt, error);
          return null;
        }

        logger.warn('Falha no envio de parte - tentando novamente', JSON.stringify({
          partNumber,
          attempt,
          maxAttempts: MAX_PART_RETRIES,
          error,
          durationMs: partDurationMs,
          recoverable: true,
        }));

        await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
      }
    }

    logger.error('Parte esgotou todas as tentativas', JSON.stringify({
      partNumber,
      totalAttempts: MAX_PART_RETRIES,
      lastError: 'Falha após todas as tentativas',
      recoverable: false,
    }));
    this.registerFailedPart(partNumber, MAX_PART_RETRIES, 'Falha após todas as tentativas');
    return null;
  }

  // ─── Pause/Resume (preservados) ─────────────────────────────

  /**
   * Pausa o upload em andamento.
   * Define flag de pausa e cria uma Promise pendente que será resolvida
   * quando resume() for chamado. Isso elimina polling com setTimeout.
   */
  pause(): void {
    if (this.paused) return;
    this.paused = true;

    const state = this.currentState;
    logger.info('Upload pausado', JSON.stringify({
      captureId: state?.captureId ?? '',
      completedParts: state?.completedParts.length ?? 0,
      pendingParts: state?.pendingParts.length ?? 0,
      totalParts: state?.totalParts ?? 0,
    }));
    this.logEvent('Upload pausado', state?.captureId ?? '');
  }

  /**
   * Retoma o upload pausado.
   * Resolve a Promise pendente criada por waitForResume(), desbloqueando
   * imediatamente o fluxo de upload sem depender de polling.
   */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;

    // Resolve a Promise pendente, desbloqueando waitForResume()
    if (this.resumeResolver) {
      const resolver = this.resumeResolver;
      this.resumeResolver = null;
      resolver();
    }

    const state = this.currentState;
    logger.info('Upload retomado', JSON.stringify({
      captureId: state?.captureId ?? '',
      completedParts: state?.completedParts.length ?? 0,
      pendingParts: state?.pendingParts.length ?? 0,
      totalParts: state?.totalParts ?? 0,
    }));
    this.logEvent('Upload retomado', state?.captureId ?? '');
  }

  /** Retorna o estado atual do upload */
  getState(): UploadState | null {
    return this.currentState;
  }

  /**
   * Limpa arquivos locais criptografados expirados (> 24 horas).
   * Deve ser chamado periodicamente em background.
   *
   * @see Requisito 18.9
   */
  cleanExpiredFiles(): void {
    ensureDir(UPLOAD_STATE_DIR);

    const files = fs.readdirSync(UPLOAD_STATE_DIR).filter((f) => f.endsWith('.json'));
    const now = Date.now();

    for (const file of files) {
      try {
        const fullPath = path.join(UPLOAD_STATE_DIR, file);
        const rawBuffer = fs.readFileSync(fullPath);

        // Tenta descriptografar via safeStorage primeiro
        let content: string;
        if (isSafeStorageAvailable()) {
          try {
            content = safeStorage.decryptString(rawBuffer);
          } catch {
            // Formato legado — lê como UTF-8
            content = rawBuffer.toString('utf-8');
          }
        } else {
          content = rawBuffer.toString('utf-8');
        }

        const state = JSON.parse(content) as UploadState;

        if (new Date(state.expiresAt).getTime() <= now) {
          fs.unlinkSync(fullPath);
          // Remove arquivo local criptografado associado, se existir
          if (fs.existsSync(state.filePath)) {
            fs.unlinkSync(state.filePath);
          }
          this.logEvent('Arquivo expirado removido', state.captureId);
        }
      } catch {
        // Ignora arquivos corrompidos
      }
    }
  }

  // ─── Métodos privados (preservados) ─────────────────────────

  /** Retoma upload a partir de estado persistido */
  private async resumeFromState(
    state: UploadState,
    metadata: Record<string, unknown>,
    uploadSpan: SpanHandle,
  ): Promise<UploadResult> {
    this.currentState = state;
    // PERF-07: Usa stat assíncrono para não bloquear o main process
    const fileStat = await fsPromises.stat(state.filePath);
    const fileSize = fileStat.size;
    const captureType = this.detectCaptureType(state.filePath, metadata);

    if (captureType === 'video') {
      // Retoma upload de vídeo — re-envia partes pendentes via video/chunk
      this.emitProgress(fileSize);
      await this.uploadVideoParts(state.captureId, state.uploadId, state.filePath, fileSize);

      if (this.currentState.completedParts.length < state.totalParts) {
        this.persistState();
        logger.error('Upload vídeo falhou após retomada - partes pendentes', JSON.stringify({
          captureId: state.captureId,
          stage: 'upload',
          failedParts: this.currentState.failedParts.length,
          recoverable: true,
        }));
        logger.endOperation(uploadSpan, 'failure', {
          captureId: state.captureId,
          stage: 'upload',
          recoverable: true,
        });
        return { success: false, error: 'Partes pendentes após retomada' };
      }

      // POST /v1/video/complete
      const completeMetadata = this.extractCompleteMetadata(metadata);
      try {
        const completeUrl = `${this.apiBaseUrl}/v1/video/complete`;
        const completeResponse = await fetchWithTimeout(
          completeUrl,
          {
            method: 'POST',
            headers: this.buildAuthHeaders(),
            body: JSON.stringify({
              captureId: state.captureId,
              uploadId: state.uploadId,
              parts: this.currentState.completedParts,
              ...completeMetadata,
              metadata,
            }),
          },
          this.timeout,
        );

        if (!completeResponse.ok) {
          this.persistState();
          logger.endOperation(uploadSpan, 'failure', {
            captureId: state.captureId,
            stage: 'video/complete',
            recoverable: true,
          });
          return { success: false, error: 'Falha ao completar upload de vídeo após retomada' };
        }
      } catch (err) {
        this.persistState();
        logger.endOperation(uploadSpan, 'failure', {
          captureId: state.captureId,
          stage: 'video/complete',
          error: err,
          recoverable: true,
        });
        return { success: false, error: 'Falha ao completar upload de vídeo após retomada' };
      }
    } else {
      // Screenshot com estado persistido — cenário raro, re-executa fluxo completo
      return this.uploadScreenshot(state.filePath, state.captureId, metadata, uploadSpan);
    }

    this.removeState(state.captureId);
    this.logEvent('Upload retomado concluído com sucesso', state.captureId);
    logger.endOperation(uploadSpan, 'success', {
      captureId: state.captureId,
      totalParts: state.totalParts,
      fileSizeBytes: fileSize,
    });
    return { success: true };
  }

  /** Envia partes em paralelo com limite de concorrência (usado por uploadSinglePart) */
  // TODO(upload): Integrar uploadParts no fluxo de upload multipart
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  private async _uploadParts(
    presignedUrls: string[],
    filePath: string,
    fileSize: number,
  ): Promise<void> {
    const state = this.currentState!;
    const pending = [...state.pendingParts];

    // Processa partes em lotes de MAX_CONCURRENT
    while (pending.length > 0) {
      if (this.paused) {
        this.persistState();
        await this.waitForResume();
      }

      const batch = pending.splice(0, MAX_CONCURRENT);
      const results = await Promise.allSettled(
        batch.map((partNumber) =>
          this.uploadSinglePart(partNumber, presignedUrls[partNumber - 1], filePath, fileSize),
        ),
      );

      // Processa resultados do lote
      for (let i = 0; i < results.length; i++) {
        const partNumber = batch[i];
        const result = results[i];

        if (result.status === 'fulfilled' && result.value) {
          state.completedParts.push(result.value);
          state.pendingParts = state.pendingParts.filter((p) => p !== partNumber);
        } else {
          state.pendingParts = state.pendingParts.filter((p) => p !== partNumber);
        }
      }

      this.emitProgress(fileSize);
      this.persistState();
    }
  }

  /** Registra parte como falha no estado atual */
  private registerFailedPart(partNumber: number, attempts: number, lastError: string): void {
    if (!this.currentState) return;

    const existing = this.currentState.failedParts.find((f) => f.partNumber === partNumber);
    if (existing) {
      existing.attempts = attempts;
      existing.lastError = lastError;
    } else {
      this.currentState.failedParts.push({ partNumber, attempts, lastError });
    }
  }

  /**
   * Aguarda até que o upload seja retomado via resume().
   * Usa Promise com resolve manual em vez de polling com setTimeout,
   * eliminando race conditions em pause/resume rápido.
   *
   * @returns Promise que resolve imediatamente se não pausado,
   *          ou quando resume() for chamado.
   */
  private waitForResume(): Promise<void> {
    if (!this.paused) return Promise.resolve();

    return new Promise<void>((resolve) => {
      this.resumeResolver = resolve;
    });
  }

  /** Emite progresso atual para o renderer via IPC */
  private emitProgress(totalBytes: number): void {
    if (!this.currentState) return;

    const completedParts = this.currentState.completedParts.length;
    const bytesUploaded = Math.min(completedParts * PART_SIZE, totalBytes);
    const percentage = totalBytes > 0 ? Math.round((bytesUploaded / totalBytes) * 100) : 0;

    this.progressEmitter.emitProgress({
      totalParts: this.currentState.totalParts,
      completedParts,
      failedParts: this.currentState.failedParts.length,
      bytesUploaded,
      totalBytes,
      percentage: Math.min(percentage, 100),
    });
  }

  // ─── Persistência de estado ─────────────────────────────────

  /**
   * Persiste estado do upload em arquivo para retomada.
   * Usa safeStorage.encryptString() para criptografar o JSON antes de persistir.
   * Se safeStorage não estiver disponível, persiste com permissões restritivas (0o600).
   *
   * @see Requisito 2.8 — Estado de upload criptografado
   */
  persistState(): void {
    if (!this.currentState) return;

    ensureDir(UPLOAD_STATE_DIR);
    const filePath = path.join(UPLOAD_STATE_DIR, `${this.currentState.captureId}.json`);
    const json = JSON.stringify(this.currentState, null, 2);

    if (isSafeStorageAvailable()) {
      // Criptografa via keychain do SO antes de persistir
      const encrypted = safeStorage.encryptString(json);
      fs.writeFileSync(filePath, encrypted);
    } else {
      // Fallback: persiste JSON com permissões restritivas
      logger.warn('safeStorage indisponível — persistindo estado com permissões restritivas (0o600)');
      fs.writeFileSync(filePath, json, { encoding: 'utf-8', mode: 0o600 });
    }
  }

  /**
   * Carrega estado persistido de um upload anterior.
   * Tenta descriptografar via safeStorage.decryptString() primeiro.
   * Se falhar (formato legado ou safeStorage indisponível), tenta JSON.parse direto.
   * Migra estado legado para formato criptografado quando safeStorage disponível.
   *
   * @param captureId - Identificador da captura
   * @returns Estado restaurado ou null se não existir
   * @see Requisito 2.8 — Estado de upload criptografado
   */
  loadState(captureId: string): UploadState | null {
    const filePath = path.join(UPLOAD_STATE_DIR, `${captureId}.json`);

    if (!fs.existsSync(filePath)) return null;

    try {
      const rawBuffer = fs.readFileSync(filePath);

      // Tenta descriptografar via safeStorage primeiro
      if (isSafeStorageAvailable()) {
        try {
          const decrypted = safeStorage.decryptString(rawBuffer);
          return JSON.parse(decrypted) as UploadState;
        } catch {
          // Falha na descriptografia — pode ser formato legado (JSON puro)
        }
      }

      // Fallback: tenta ler como JSON puro (formato legado)
      const content = rawBuffer.toString('utf-8');
      const state = JSON.parse(content) as UploadState;

      // Migra estado legado para formato criptografado se possível
      if (isSafeStorageAvailable()) {
        try {
          const encrypted = safeStorage.encryptString(content);
          fs.writeFileSync(filePath, encrypted);
          logger.info('Estado legado migrado para formato criptografado');
        } catch {
          // Falha na migração não é crítica — estado já foi carregado
        }
      }

      return state;
    } catch {
      return null;
    }
  }

  /** Remove estado persistido após upload concluído */
  private removeState(captureId: string): void {
    const filePath = path.join(UPLOAD_STATE_DIR, `${captureId}.json`);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }

    this.currentState = null;
  }

  /** Registra evento no ForensicLogger */
  private logEvent(details: string, captureId: string): void {
    this.forensicLogger.logEvent('capture_event', {
      timestampUTC: this.ntpClient.getAdjustedTimestamp(),
      event: 'upload_started',
      details: captureId ? `[${captureId}] ${details}` : details,
    });
  }
}
