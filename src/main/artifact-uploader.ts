/**
 * ArtifactUploader — Módulo dedicado ao upload de artefatos auxiliares de uma captura.
 *
 * Coordena o upload sequencial de MHTMLs, log forense e thumbnails após o upload
 * do arquivo principal, reutilizando o endpoint `upload/presign` existente com
 * chaves customizadas dentro de `evidences/{evidenceId}/`.
 *
 * Separado do UploadManager para manter responsabilidade única — o UploadManager
 * orquestra e delega, este módulo executa o upload de artefatos auxiliares.
 *
 * @module artifact-uploader
 * @see Requisitos 1.1–1.8, 2.1–2.10, 3.1–3.7, 4.1–4.8
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import type { ObservabilityLogger } from './observability-logger';
import type { IUploadForensicLogger, IUploadNTPClient } from './upload-manager';
import type {
  CapturePackage,
  NavigationEntry,
  FullpageScreenshotResult,
} from '../shared/types';

// ─── Constantes ─────────────────────────────────────────────────

/** Máximo de tentativas por artefato antes de marcar como falha */
export const MAX_PART_RETRIES = 3;

/** Base em milissegundos para backoff exponencial entre retries */
export const RETRY_BACKOFF_BASE_MS = 1_000;

// ─── Tipos internos ─────────────────────────────────────────────

/** Tipo de artefato auxiliar para logging forense */
export type ArtifactType = 'mhtml' | 'forensic_log' | 'thumbnail' | 'tls_certificates' | 'favicon';

/** Resposta do POST /upload/presign (flat — middleware wraps uma vez) */
interface PresignResponse {
  evidenceId: string;
  uploadUrl: string;
  bucket: string;
  key: string;
  expiresAt: string;
}

// ─── Funções auxiliares ─────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

/**
 * Converte hash SHA-256 de hex para base64.
 *
 * O S3 e o endpoint presign esperam o checksum em base64,
 * mas internamente armazenamos hashes em hex.
 *
 * @param hexHash - Hash SHA-256 em formato hexadecimal
 * @returns Hash SHA-256 em formato base64
 */
function hexToBase64(hexHash: string): string {
  return Buffer.from(hexHash, 'hex').toString('base64');
}

// ─── Interfaces ─────────────────────────────────────────────────

/** Resultado do upload de um artefato individual */
export interface ArtifactUploadResult {
  /** Tipo do artefato */
  type: ArtifactType;
  /** Chave S3 retornada pelo presign */
  objectKey: string;
  /** Bucket S3 retornado pelo presign (para construção de downloadUrl) */
  bucket: string;
  /** Content-Type do artefato */
  contentType: string;
  /** Tamanho em bytes */
  sizeBytes: number;
  /** SHA-256 do artefato (hex) */
  sha256: string;
  /** Se o upload foi bem-sucedido */
  success: boolean;
}

/** Artefato que falhou no upload */
export interface FailedArtifact {
  /** Tipo do artefato */
  type: ArtifactType;
  /** Chave S3 pretendida */
  intendedKey: string;
  /** Motivo da falha */
  reason: string;
  /** SHA-256 esperado */
  expectedSha256: string;
}

/** Resultado agregado do upload de todos os artefatos auxiliares */
export interface ArtifactUploadSummary {
  /** Artefatos enviados com sucesso */
  uploaded: ArtifactUploadResult[];
  /** Artefatos que falharam */
  failed: FailedArtifact[];
  /** Log forense serializado (fallback se upload falhou) */
  forensicLogInline?: string;
  /** Relatório TLS Markdown (fallback se upload falhou) */
  tlsCertificatesInline?: string;
  /** Total de bytes enviados (artefatos auxiliares) */
  totalBytesUploaded: number;
}

/** Callback de progresso para artefatos auxiliares */
export type ArtifactProgressCallback = (
  completed: number,
  total: number,
  bytesUploaded: number,
) => void;

/**
 * Configuração do ArtifactUploader.
 *
 * Recebe dependências injetáveis para manter testabilidade e
 * consistência com o padrão do UploadManager.
 */
export interface ArtifactUploaderConfig {
  /** URL base da API do Backend Lexato */
  apiBaseUrl: string;
  /** Token JWT inicial para autenticação */
  authToken: string;
  /** Função para re-obter token JWT (refresh em caso de expiração) */
  getAuthToken: () => Promise<string>;
  /** Timeout para requisições HTTP em milissegundos */
  timeout: number;
  /** Logger forense para cadeia de custódia */
  forensicLogger: IUploadForensicLogger;
  /** Cliente NTP para timestamps ajustados */
  ntpClient: IUploadNTPClient;
  /** Logger de observabilidade com spans e métricas */
  observabilityLogger: ObservabilityLogger;
  /** Callback de progresso por artefato */
  onProgress: ArtifactProgressCallback;
}

// ─── Implementação ──────────────────────────────────────────────

/**
 * Gerenciador de upload de artefatos auxiliares de uma captura.
 *
 * Coordena o envio sequencial de MHTMLs, log forense e thumbnails
 * via `upload/presign` + PUT ao S3, com retry, verificação SHA-256
 * e registro forense de cada operação.
 *
 * @see Requisitos 2.1–2.10, 3.1–3.7, 4.1–4.8, 7.1–7.6, 8.1–8.5
 */
export class ArtifactUploader {
  private readonly config: ArtifactUploaderConfig;
  private readonly evidenceId: string;
  private readonly logger: ObservabilityLogger;
  /** Tipo de captura — definido via setCaptureType() antes do upload */
  private captureType: 'screenshot' | 'video' = 'screenshot';

  /**
   * Cria instância do ArtifactUploader.
   *
   * @param config - Configuração com dependências injetáveis
   * @param evidenceId - Identificador da evidência (igual ao captureId)
   */
  constructor(config: ArtifactUploaderConfig, evidenceId: string) {
    this.config = config;
    this.evidenceId = evidenceId;
    this.logger = config.observabilityLogger;
  }

  /**
   * Define o tipo de captura para logging forense.
   *
   * @param type - Tipo de captura ('screenshot' ou 'video')
   */
  setCaptureType(type: 'screenshot' | 'video'): void {
    this.captureType = type;
  }

  /**
   * Solicita presigned URL ao backend e faz upload do artefato ao S3.
   *
   * Inclui retry com backoff exponencial (1s, 2s, 4s), verificação SHA-256 via
   * header `x-amz-checksum-sha256` e registro forense de cada etapa.
   *
   * O token JWT é re-obtido via `getAuthToken()` antes de cada tentativa de presign,
   * garantindo que tokens expirados sejam refreshed automaticamente (Property 17).
   *
   * @param evidenceId - Identificador da evidência (igual ao captureId)
   * @param buffer - Conteúdo do artefato em Buffer
   * @param contentType - MIME type do artefato (ex: 'text/html', 'application/json', 'image/png')
   * @param key - Chave S3 relativa (ex: 'html/0-example.com.mhtml')
   * @param checksumSha256 - SHA-256 do conteúdo em formato hexadecimal
   * @param artifactType - Tipo do artefato para logging forense
   * @returns Resultado do upload do artefato
   * @see Requisitos 2.1–2.6, 7.3, 7.6, 8.1–8.3, 8.5, 11.1–11.3
   */
  private async presignAndUpload(
    evidenceId: string,
    buffer: Buffer,
    contentType: string,
    key: string,
    checksumSha256: string,
    artifactType: ArtifactType,
  ): Promise<ArtifactUploadResult> {
    const checksumBase64 = hexToBase64(checksumSha256);
    const captureType = this.getCaptureType();

    // Registra artifact_upload_started no ForensicLogger (Req 8.1)
    this.config.forensicLogger.logEvent('artifact_upload_started', {
      timestampUTC: this.config.ntpClient.getAdjustedTimestamp(),
      captureId: evidenceId,
      captureType,
      artifactType,
      artifactKey: key,
      sha256: checksumSha256,
      fileSizeBytes: buffer.length,
    });

    const span = this.logger.startOperation('presignAndUpload', {
      captureId: evidenceId,
      module: 'ARTIFACT_UPLOAD',
    });

    for (let attempt = 1; attempt <= MAX_PART_RETRIES; attempt++) {
      try {
        // Re-obtém token JWT antes de cada tentativa (Property 17)
        const token = await this.config.getAuthToken();

        // POST /upload/presign com Authorization Bearer (Sub-task 2.1.1)
        const presignUrl = `${this.config.apiBaseUrl.replace(/\/+$/, '')}/v1/upload/presign`;
        const presignResponse = await fetchWithTimeout(
          presignUrl,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({
              evidenceId,
              contentType,
              contentLength: buffer.length,
              storageType: 'standard', // Sub-task 2.1.4
              checksumSha256: checksumBase64,
              key,
            }),
          },
          this.config.timeout,
        );

        if (!presignResponse.ok) {
          this.logger.warn(`Falha no presign de artefato (tentativa ${attempt}/${MAX_PART_RETRIES})`, JSON.stringify({
            evidenceId,
            artifactType,
            key,
            statusHttp: presignResponse.status,
            attempt,
          }));

          if (attempt < MAX_PART_RETRIES) {
            await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
            continue;
          }

          // Esgotou tentativas — registra artifact_upload_failed (Req 8.3)
          this.config.forensicLogger.logEvent('artifact_upload_failed', {
            timestampUTC: this.config.ntpClient.getAdjustedTimestamp(),
            captureId: evidenceId,
            captureType,
            artifactType,
            sha256: checksumSha256,
            errorCode: `PRESIGN_HTTP_${presignResponse.status}`,
            attemptCount: attempt,
          });

          this.logger.endOperation(span, 'failure', {
            evidenceId,
            artifactType,
            stage: 'presign',
            statusHttp: presignResponse.status,
          });

          throw new Error(`Falha no presign após ${MAX_PART_RETRIES} tentativas: HTTP ${presignResponse.status}`);
        }

        // Trata resposta como flat: responseBody.data (Sub-task 2.1.3)
        const responseBody = (await presignResponse.json()) as {
          success: boolean;
          data: PresignResponse;
        };
        const presignData = responseBody.data;

        // PUT ao S3 com x-amz-checksum-sha256 em base64 (Sub-task 2.1.2)
        const putResponse = await fetchWithTimeout(
          presignData.uploadUrl,
          {
            method: 'PUT',
            headers: {
              'Content-Type': contentType,
              'x-amz-checksum-sha256': checksumBase64,
            },
            body: buffer,
          },
          this.config.timeout,
        );

        if (!putResponse.ok) {
          this.logger.warn(`Falha no PUT ao S3 (tentativa ${attempt}/${MAX_PART_RETRIES})`, JSON.stringify({
            evidenceId,
            artifactType,
            key,
            statusHttp: putResponse.status,
            attempt,
          }));

          if (attempt < MAX_PART_RETRIES) {
            await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
            continue;
          }

          // Esgotou tentativas — registra artifact_upload_failed (Req 8.3)
          this.config.forensicLogger.logEvent('artifact_upload_failed', {
            timestampUTC: this.config.ntpClient.getAdjustedTimestamp(),
            captureId: evidenceId,
            captureType,
            artifactType,
            sha256: checksumSha256,
            errorCode: `S3_PUT_HTTP_${putResponse.status}`,
            attemptCount: attempt,
          });

          this.logger.endOperation(span, 'failure', {
            evidenceId,
            artifactType,
            stage: 'put',
            statusHttp: putResponse.status,
          });

          throw new Error(`Falha no PUT ao S3 após ${MAX_PART_RETRIES} tentativas: HTTP ${putResponse.status}`);
        }

        // Sucesso — registra artifact_upload_completed (Req 8.2)
        this.config.forensicLogger.logEvent('artifact_upload_completed', {
          timestampUTC: this.config.ntpClient.getAdjustedTimestamp(),
          captureId: evidenceId,
          captureType,
          artifactType,
          objectKey: presignData.key,
          sha256: checksumSha256,
        });

        this.logger.endOperation(span, 'success', {
          evidenceId,
          artifactType,
          objectKey: presignData.key,
          bucket: presignData.bucket,
          sizeBytes: buffer.length,
        });

        return {
          type: artifactType,
          objectKey: presignData.key,
          bucket: presignData.bucket,
          contentType,
          sizeBytes: buffer.length,
          sha256: checksumSha256,
          success: true,
        };
      } catch (err) {
        // Se já é o último attempt e o erro foi lançado acima, re-throw
        if (attempt >= MAX_PART_RETRIES) {
          // Garante que o evento de falha foi registrado
          const errorMsg = err instanceof Error ? err.message : String(err);

          // Só registra se não foi registrado acima (erros de rede/timeout)
          if (!errorMsg.includes('Falha no presign após') && !errorMsg.includes('Falha no PUT ao S3 após')) {
            this.config.forensicLogger.logEvent('artifact_upload_failed', {
              timestampUTC: this.config.ntpClient.getAdjustedTimestamp(),
              captureId: evidenceId,
              captureType,
              artifactType,
              sha256: checksumSha256,
              errorCode: 'NETWORK_ERROR',
              attemptCount: attempt,
            });

            this.logger.endOperation(span, 'failure', {
              evidenceId,
              artifactType,
              stage: 'network',
              error: errorMsg,
            });
          }

          throw err;
        }

        this.logger.warn(`Erro no upload de artefato (tentativa ${attempt}/${MAX_PART_RETRIES})`, JSON.stringify({
          evidenceId,
          artifactType,
          key,
          attempt,
          error: err instanceof Error ? err.message : String(err),
        }));

        await sleep(RETRY_BACKOFF_BASE_MS * Math.pow(2, attempt - 1));
      }
    }

    // Fallback — não deveria chegar aqui, mas garante tipo de retorno
    throw new Error(`Falha no upload de artefato ${artifactType} após ${MAX_PART_RETRIES} tentativas`);
  }

  /**
   * Retorna o tipo de captura configurado para logging forense.
   *
   * @returns Tipo de captura ('screenshot' ou 'video')
   */
  private getCaptureType(): 'screenshot' | 'video' {
    return this.captureType;
  }

  /**
   * Envia todos os arquivos MHTML do CapturePackage.
   *
   * Itera sobre `htmlFiles[]`, lê cada arquivo, verifica SHA-256 contra
   * `metadata.htmlFiles[].sha256`, e envia via `presignAndUpload` com
   * chave no formato `html/{index}-{hostname}.mhtml`.
   *
   * @param capturePackage - Pacote completo da captura
   * @returns Array de resultados de upload (um por MHTML)
   * @see Requisitos 2.1–2.10, Propriedades 5, 6, 7
   */
  async uploadMhtmlFiles(
    capturePackage: CapturePackage,
  ): Promise<ArtifactUploadResult[]> {
    // Sub-task 2.2.3: Se htmlFiles[] é vazio, retornar array vazio sem erro
    if (!capturePackage.htmlFiles || capturePackage.htmlFiles.length === 0) {
      return [];
    }

    const span = this.logger.startOperation('uploadMhtmlFiles', {
      captureId: this.evidenceId,
      module: 'ARTIFACT_UPLOAD',
      totalFiles: capturePackage.htmlFiles.length,
    });

    const results: ArtifactUploadResult[] = [];

    for (let index = 0; index < capturePackage.htmlFiles.length; index++) {
      const filePath = capturePackage.htmlFiles[index];
      const metadataEntry = capturePackage.metadata.htmlFiles?.[index];

      // Defesa: se não há metadados correspondentes, pula o arquivo
      if (!metadataEntry) {
        this.logger.warn(`Metadados não encontrados para htmlFiles[${index}], pulando arquivo`, JSON.stringify({
          captureId: this.evidenceId,
          index,
          filePath,
        }));
        continue;
      }

      try {
        // Lê o arquivo MHTML do disco
        const buffer = await fs.promises.readFile(filePath);

        // Calcula SHA-256 do conteúdo lido
        const actualSha256 = crypto.createHash('sha256').update(buffer).digest('hex');

        // Sub-task 2.2.2: Verifica integridade SHA-256 contra metadados
        if (actualSha256 !== metadataEntry.sha256) {
          // SHA-256 diverge — registra upload_integrity_violation e pula o arquivo
          this.config.forensicLogger.logEvent('upload_integrity_violation', {
            timestampUTC: this.config.ntpClient.getAdjustedTimestamp(),
            captureId: this.evidenceId,
            artifactType: 'mhtml',
            artifactKey: `html/${index}-${this.extractHostname(metadataEntry.url)}.mhtml`,
            expectedSha256: metadataEntry.sha256,
            actualSha256,
          });

          this.logger.warn(`SHA-256 diverge para MHTML[${index}], pulando upload`, JSON.stringify({
            captureId: this.evidenceId,
            index,
            expected: metadataEntry.sha256,
            actual: actualSha256,
          }));

          continue;
        }

        // Sub-task 2.2.1: Extrai hostname da URL correspondente
        const hostname = this.extractHostname(metadataEntry.url);
        const key = `html/${index}-${hostname}.mhtml`;

        // Envia via presignAndUpload com verificação SHA-256
        const result = await this.presignAndUpload(
          this.evidenceId,
          buffer,
          'text/html',
          key,
          actualSha256,
          'mhtml',
        );

        results.push(result);
      } catch (err) {
        // Resiliência: se presignAndUpload lança, registra erro e continua
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Falha no upload de MHTML[${index}], continuando com próximo arquivo`, JSON.stringify({
          captureId: this.evidenceId,
          index,
          filePath,
          error: errorMsg,
        }));
      }
    }

    this.logger.endOperation(span, 'success', {
      captureId: this.evidenceId,
      totalFiles: capturePackage.htmlFiles.length,
      uploadedFiles: results.length,
    });

    return results;
  }

  /**
   * Extrai hostname de uma URL de forma segura.
   *
   * Usa `new URL(url).hostname` para parsing. Se a URL for inválida,
   * retorna 'unknown' como fallback defensivo.
   *
   * @param url - URL completa (ex: 'https://example.com/page')
   * @returns Hostname extraído (ex: 'example.com') ou 'unknown'
   */
  private extractHostname(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      this.logger.warn(`URL inválida para extração de hostname: ${url}`);
      return 'unknown';
    }
  }

  /**
   * Serializa e envia o log forense como arquivo JSON.
   *
   * Serializa `forensicLog[]` com `JSON.stringify(log, null, 2)`, calcula
   * SHA-256, e envia via `presignAndUpload` com chave `forensic-log.json`.
   * Se o upload falha, retorna o JSON como `forensicLogInline` (fallback).
   *
   * @param capturePackage - Pacote completo da captura
   * @returns Resultado do upload e, opcionalmente, log inline como fallback
   * @see Requisitos 3.1–3.7, 7.2, Propriedades 8, 13
   */
  async uploadForensicLog(
    capturePackage: CapturePackage,
  ): Promise<{ result: ArtifactUploadResult | null; forensicLogInline?: string }> {
    const span = this.logger.startOperation('uploadForensicLog', {
      captureId: this.evidenceId,
      module: 'ARTIFACT_UPLOAD',
    });

    // Passo 1: Serializa forensicLog com indentação de 2 espaços (Req 3.1)
    const serializedJson = JSON.stringify(capturePackage.forensicLog, null, 2);

    // Passo 2: Converte para Buffer
    const buffer = Buffer.from(serializedJson, 'utf-8');

    // Passo 3: Calcula SHA-256 do JSON serializado
    const sha256hex = crypto.createHash('sha256').update(buffer).digest('hex');

    // Passo 4 (Sub-task 2.3.1): Verifica SHA-256 contra metadata.forensicLogHash
    // Se diverge, log warning mas prossegue — o log pode ter entradas adicionais de upload
    if (sha256hex !== capturePackage.metadata.forensicLogHash) {
      this.logger.warn('SHA-256 do log forense diverge do metadata.forensicLogHash (entradas adicionais de upload podem ter sido adicionadas)', JSON.stringify({
        captureId: this.evidenceId,
        expected: capturePackage.metadata.forensicLogHash,
        actual: sha256hex,
      }));
    }

    // Passo 5: Envia via presignAndUpload com key 'forensic-log.json' (Req 3.4)
    try {
      const result = await this.presignAndUpload(
        this.evidenceId,
        buffer,
        'application/json',
        'forensic-log.json',
        sha256hex,
        'forensic_log',
      );

      // Passo 6: Upload bem-sucedido — retorna resultado sem inline
      this.logger.endOperation(span, 'success', {
        captureId: this.evidenceId,
        objectKey: result.objectKey,
        sizeBytes: buffer.length,
      });

      return { result, forensicLogInline: undefined };
    } catch (err) {
      // Passo 7 (Sub-task 2.3.2): Upload falhou após todas as tentativas
      // Retorna JSON serializado como forensicLogInline (fallback crítico — Req 7.2, Propriedade 13)
      const errorMsg = err instanceof Error ? err.message : String(err);

      this.logger.warn('Upload do log forense falhou — usando fallback inline', JSON.stringify({
        captureId: this.evidenceId,
        error: errorMsg,
        serializedSize: buffer.length,
      }));

      this.logger.endOperation(span, 'failure', {
        captureId: this.evidenceId,
        error: errorMsg,
        fallback: 'forensicLogInline',
      });

      return { result: null, forensicLogInline: serializedJson };
    }
  }

  /**
   * Envia thumbnails de páginas navegadas (capturas de vídeo).
   *
   * Itera sobre `NavigationEntry[]`, decodifica `thumbnail` de base64
   * para Buffer, calcula SHA-256, e envia via `presignAndUpload` com
   * chave no formato `thumbnails/{index}.png`.
   *
   * Entradas sem campo `thumbnail` preenchido são silenciosamente puladas (Sub-task 2.4.1).
   * Se o upload de um thumbnail individual falha, o erro é registrado e o método
   * continua com os demais thumbnails (Sub-task 2.4.2) — thumbnails são não-críticos.
   *
   * @param navigationHistory - Histórico de navegação com thumbnails base64
   * @returns Array de resultados de upload bem-sucedidos (um por thumbnail enviado)
   * @see Requisitos 4.1–4.4, 4.6, 4.7, Propriedade 9
   */
  async uploadThumbnails(
    navigationHistory: NavigationEntry[],
  ): Promise<ArtifactUploadResult[]> {
    // Se navigationHistory é vazio, retorna array vazio sem erro (Req 4.6)
    if (!navigationHistory || navigationHistory.length === 0) {
      return [];
    }

    const span = this.logger.startOperation('uploadThumbnails', {
      captureId: this.evidenceId,
      module: 'ARTIFACT_UPLOAD',
      totalEntries: navigationHistory.length,
    });

    const results: ArtifactUploadResult[] = [];

    for (const entry of navigationHistory) {
      // Sub-task 2.4.1: Pular entradas sem campo thumbnail preenchido
      if (!entry.thumbnail) {
        continue;
      }

      try {
        // Remove prefixo data URI se presente (ex: 'data:image/png;base64,')
        const base64Data = entry.thumbnail.includes(',')
          ? entry.thumbnail.split(',')[1]
          : entry.thumbnail;

        // Decodifica base64 para Buffer (Req 4.1)
        const buffer = Buffer.from(base64Data, 'base64');

        // Calcula SHA-256 do buffer decodificado (Req 4.2)
        const sha256hex = crypto.createHash('sha256').update(buffer).digest('hex');

        // Usa entry.index para a chave S3 (Req 4.3)
        const key = `thumbnails/${entry.index}.png`;

        // Envia via presignAndUpload com contentType image/png
        const result = await this.presignAndUpload(
          this.evidenceId,
          buffer,
          'image/png',
          key,
          sha256hex,
          'thumbnail',
        );

        results.push(result);
      } catch (err) {
        // Sub-task 2.4.2: Se upload de thumbnail individual falha, registrar erro e continuar
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Falha no upload de thumbnail[${entry.index}], continuando com os demais`, JSON.stringify({
          captureId: this.evidenceId,
          entryIndex: entry.index,
          url: entry.url,
          error: errorMsg,
        }));
      }
    }

    this.logger.endOperation(span, 'success', {
      captureId: this.evidenceId,
      totalEntries: navigationHistory.length,
      uploadedThumbnails: results.length,
    });

    return results;
  }

  /**
   * Envia thumbnail do viewport visível (capturas de screenshot).
   *
   * Lê o arquivo PNG de `fullpageResult.thumbnailPath`, calcula SHA-256
   * (verificando contra `fullpageResult.thumbnailHash`), e envia via
   * `presignAndUpload` com chave `thumbnails/viewport.png`.
   *
   * @param fullpageResult - Resultado da captura fullpage com caminho do thumbnail
   * @returns Resultado do upload ou null se fullpageResult indisponível
   * @see Requisitos 4.5, 4.8, Propriedade 9
   */
  async uploadScreenshotThumbnail(
    fullpageResult: FullpageScreenshotResult | undefined,
  ): Promise<ArtifactUploadResult | null> {
    // Sub-task 2.6.1: Se fullpageResult é undefined (sessão não encontrada), pular upload
    if (!fullpageResult) {
      this.logger.warn('fullpageResult indisponível — pulando upload de thumbnail de screenshot', JSON.stringify({
        captureId: this.evidenceId,
        reason: 'session_not_found',
      }));
      return null;
    }

    const span = this.logger.startOperation('uploadScreenshotThumbnail', {
      captureId: this.evidenceId,
      module: 'ARTIFACT_UPLOAD',
    });

    // Sub-task 2.6.2: Verifica se o arquivo PNG existe em disco
    if (!fs.existsSync(fullpageResult.thumbnailPath)) {
      this.logger.warn('Arquivo PNG do thumbnail não encontrado em disco', JSON.stringify({
        captureId: this.evidenceId,
        thumbnailPath: fullpageResult.thumbnailPath,
      }));

      this.logger.endOperation(span, 'failure', {
        captureId: this.evidenceId,
        reason: 'file_not_found',
        thumbnailPath: fullpageResult.thumbnailPath,
      });

      return null;
    }

    try {
      // Lê o arquivo PNG do disco
      const buffer = await fs.promises.readFile(fullpageResult.thumbnailPath);

      // Calcula SHA-256 do conteúdo lido
      const sha256hex = crypto.createHash('sha256').update(buffer).digest('hex');

      // Verifica SHA-256 contra fullpageResult.thumbnailHash — warning se diverge, mas prossegue
      if (sha256hex !== fullpageResult.thumbnailHash) {
        this.logger.warn('SHA-256 do thumbnail de screenshot diverge do fullpageResult.thumbnailHash', JSON.stringify({
          captureId: this.evidenceId,
          expected: fullpageResult.thumbnailHash,
          actual: sha256hex,
        }));
      }

      // Envia via presignAndUpload com key 'thumbnails/viewport.png' (Req 4.5)
      const result = await this.presignAndUpload(
        this.evidenceId,
        buffer,
        'image/png',
        'thumbnails/viewport.png',
        sha256hex,
        'thumbnail',
      );

      this.logger.endOperation(span, 'success', {
        captureId: this.evidenceId,
        objectKey: result.objectKey,
        sizeBytes: buffer.length,
      });

      return result;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.logger.warn('Falha no upload de thumbnail de screenshot', JSON.stringify({
        captureId: this.evidenceId,
        thumbnailPath: fullpageResult.thumbnailPath,
        error: errorMsg,
      }));

      this.logger.endOperation(span, 'failure', {
        captureId: this.evidenceId,
        error: errorMsg,
      });

      return null;
    }
  }

  /**
   * Lê e envia o relatório de certificados TLS como arquivo Markdown.
   *
   * Lê `capturePackage.tlsCertificatesFile` do disco, calcula SHA-256,
   * e envia via `presignAndUpload` com chave `tls-certificates.md`.
   * Se o upload falha, retorna o conteúdo Markdown como fallback inline.
   *
   * @param capturePackage - Pacote completo da captura
   * @returns Resultado do upload e, opcionalmente, conteúdo inline como fallback
   * @see Requisitos 5.1, 5.2, 5.3, 5.4
   */
  async uploadTlsCertificates(
    capturePackage: CapturePackage,
  ): Promise<{ result: ArtifactUploadResult | null; tlsCertificatesInline?: string }> {
    // Se não há relatório TLS, retorna sem ação
    if (!capturePackage.tlsCertificatesFile) {
      return { result: null };
    }

    const span = this.logger.startOperation('uploadTlsCertificates', {
      captureId: this.evidenceId,
      module: 'ARTIFACT_UPLOAD',
    });

    // Verifica se o arquivo existe em disco
    if (!fs.existsSync(capturePackage.tlsCertificatesFile)) {
      this.logger.warn('Arquivo tls-certificates.md não encontrado em disco', JSON.stringify({
        captureId: this.evidenceId,
        filePath: capturePackage.tlsCertificatesFile,
      }));

      this.logger.endOperation(span, 'failure', {
        captureId: this.evidenceId,
        reason: 'file_not_found',
        filePath: capturePackage.tlsCertificatesFile,
      });

      return { result: null };
    }

    // Lê o arquivo Markdown do disco
    const buffer = await fs.promises.readFile(capturePackage.tlsCertificatesFile);

    // Calcula SHA-256 do conteúdo lido
    const sha256hex = crypto.createHash('sha256').update(buffer).digest('hex');

    // Verifica SHA-256 contra capturePackage.tlsCertificatesHash — warning se diverge
    if (capturePackage.tlsCertificatesHash && sha256hex !== capturePackage.tlsCertificatesHash) {
      this.logger.warn('SHA-256 do relatório TLS diverge do capturePackage.tlsCertificatesHash', JSON.stringify({
        captureId: this.evidenceId,
        expected: capturePackage.tlsCertificatesHash,
        actual: sha256hex,
      }));
    }

    try {
      const result = await this.presignAndUpload(
        this.evidenceId,
        buffer,
        'text/markdown',
        'tls-certificates.md',
        sha256hex,
        'tls_certificates',
      );

      this.logger.endOperation(span, 'success', {
        captureId: this.evidenceId,
        objectKey: result.objectKey,
        sizeBytes: buffer.length,
      });

      return { result, tlsCertificatesInline: undefined };
    } catch (err) {
      // Upload falhou — retorna conteúdo Markdown como fallback inline
      const errorMsg = err instanceof Error ? err.message : String(err);

      this.logger.warn('Upload do relatório TLS falhou — usando fallback inline', JSON.stringify({
        captureId: this.evidenceId,
        error: errorMsg,
        serializedSize: buffer.length,
      }));

      this.logger.endOperation(span, 'failure', {
        captureId: this.evidenceId,
        error: errorMsg,
        fallback: 'tlsCertificatesInline',
      });

      return { result: null, tlsCertificatesInline: buffer.toString('utf-8') };
    }
  }

  /**
   * Faz upload do favicon da página capturada para o S3.
   *
   * Lê o arquivo favicon do disco (PNG ou ICO), calcula SHA-256 e envia
   * via `presignAndUpload` com chave `favicon.png` ou `favicon.ico`.
   * Se o favicon não existir (site sem favicon), retorna null silenciosamente.
   *
   * O evento `favicon_downloaded` com hash SHA-256 já é registrado pelo
   * `screenshot-capture.ts` no forensic-log.json durante a captura.
   *
   * @param fullpageResult - Resultado da captura fullpage contendo faviconPath e faviconHash
   * @returns Resultado do upload ou null se favicon indisponível
   * @see Requisitos 8.1, 8.5, 8.6
   */
  async uploadFavicon(
    fullpageResult: FullpageScreenshotResult | undefined,
  ): Promise<ArtifactUploadResult | null> {
    // Se fullpageResult é undefined ou não há favicon, pular silenciosamente
    if (!fullpageResult?.faviconPath || !fullpageResult?.faviconHash) {
      this.logger.debug('Favicon indisponível — pulando upload', JSON.stringify({
        captureId: this.evidenceId,
        hasFaviconPath: !!fullpageResult?.faviconPath,
        hasFaviconHash: !!fullpageResult?.faviconHash,
      }));
      return null;
    }

    const span = this.logger.startOperation('uploadFavicon', {
      captureId: this.evidenceId,
      module: 'ARTIFACT_UPLOAD',
    });

    // Verifica se o arquivo existe em disco
    if (!fs.existsSync(fullpageResult.faviconPath)) {
      this.logger.warn('Arquivo favicon não encontrado em disco', JSON.stringify({
        captureId: this.evidenceId,
        faviconPath: fullpageResult.faviconPath,
      }));

      this.logger.endOperation(span, 'failure', {
        captureId: this.evidenceId,
        reason: 'file_not_found',
        faviconPath: fullpageResult.faviconPath,
      });

      return null;
    }

    try {
      // Lê o arquivo favicon do disco
      const buffer = await fs.promises.readFile(fullpageResult.faviconPath);

      // Calcula SHA-256 do conteúdo lido
      const sha256hex = crypto.createHash('sha256').update(buffer).digest('hex');

      // Verifica SHA-256 contra fullpageResult.faviconHash — warning se diverge, mas prossegue
      if (sha256hex !== fullpageResult.faviconHash) {
        this.logger.warn('SHA-256 do favicon diverge do fullpageResult.faviconHash', JSON.stringify({
          captureId: this.evidenceId,
          expected: fullpageResult.faviconHash,
          actual: sha256hex,
        }));
      }

      // Determina extensão e content-type a partir do caminho do arquivo
      const ext = path.extname(fullpageResult.faviconPath).toLowerCase();
      const isPng = ext === '.png';
      const contentType = isPng ? 'image/png' : 'image/x-icon';
      const key = isPng ? 'favicon.png' : 'favicon.ico';

      // Envia via presignAndUpload com chave 'favicon.png' ou 'favicon.ico'
      const result = await this.presignAndUpload(
        this.evidenceId,
        buffer,
        contentType,
        key,
        sha256hex,
        'favicon',
      );

      this.logger.endOperation(span, 'success', {
        captureId: this.evidenceId,
        objectKey: result.objectKey,
        sizeBytes: buffer.length,
        faviconType: isPng ? 'png' : 'ico',
      });

      return result;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.logger.warn('Falha no upload de favicon (não-crítico)', JSON.stringify({
        captureId: this.evidenceId,
        faviconPath: fullpageResult.faviconPath,
        error: errorMsg,
      }));

      this.logger.endOperation(span, 'failure', {
        captureId: this.evidenceId,
        error: errorMsg,
      });

      return null;
    }
  }

  /**
   * Orquestra o upload de todos os artefatos auxiliares de uma captura.
   *
   * Executa em sequência: MHTMLs, log forense, thumbnails (vídeo) ou
   * thumbnail do viewport (screenshot), emitindo progresso via callback
   * e retornando sumário agregado com artefatos enviados e falhos.
   *
   * @param capturePackage - Pacote completo da captura
   * @param navigationHistory - Histórico de navegação (apenas vídeo)
   * @param fullpageResult - Resultado fullpage (apenas screenshot)
   * @returns Sumário agregado do upload de artefatos auxiliares
   * @see Requisitos 1.1, 1.2, 6.1–6.6, 7.1–7.5, Propriedades 1, 11, 12
   */
  async uploadArtifacts(
    capturePackage: CapturePackage,
    navigationHistory?: NavigationEntry[],
    fullpageResult?: FullpageScreenshotResult,
  ): Promise<ArtifactUploadSummary> {
    const span = this.logger.startOperation('uploadArtifacts', {
      captureId: this.evidenceId,
      module: 'ARTIFACT_UPLOAD',
      captureType: capturePackage.metadata.captureType,
    });

    // Define o tipo de captura para logging forense
    this.setCaptureType(capturePackage.metadata.captureType as 'screenshot' | 'video');

    const uploaded: ArtifactUploadResult[] = [];
    const failed: FailedArtifact[] = [];
    let forensicLogInline: string | undefined;
    let tlsCertificatesInline: string | undefined;
    let totalBytesUploaded = 0;
    let completedOps = 0;

    // Calcula total de operações para progresso
    const mhtmlCount = capturePackage.htmlFiles?.length ?? 0;
    const forensicLogCount = 1; // sempre 1 log forense
    const tlsCertificatesCount = capturePackage.tlsCertificatesFile ? 1 : 0;
    let thumbnailCount = 0;
    if (capturePackage.metadata.captureType === 'video' && navigationHistory) {
      thumbnailCount = navigationHistory.filter((e) => !!e.thumbnail).length;
    } else if (capturePackage.metadata.captureType === 'screenshot' && fullpageResult) {
      thumbnailCount = 1;
    }
    const totalOps = mhtmlCount + forensicLogCount + tlsCertificatesCount + thumbnailCount;

    // ── Passo 1: Upload de MHTMLs ──────────────────────────────
    const mhtmlResults = await this.uploadMhtmlFiles(capturePackage);
    for (const result of mhtmlResults) {
      uploaded.push(result);
      totalBytesUploaded += result.sizeBytes;
    }

    // Registra MHTMLs que falharam (diferença entre esperado e enviado)
    const mhtmlExpected = capturePackage.metadata.htmlFiles ?? [];
    if (mhtmlResults.length < mhtmlExpected.length) {
      for (let i = 0; i < mhtmlExpected.length; i++) {
        const meta = mhtmlExpected[i];
        const hostname = this.extractHostname(meta.url);
        const key = `html/${i}-${hostname}.mhtml`;
        const wasUploaded = mhtmlResults.some((r) => r.objectKey.endsWith(key) || r.objectKey.includes(`html/${i}-`));
        if (!wasUploaded) {
          failed.push({
            type: 'mhtml',
            intendedKey: key,
            reason: 'upload_failed_or_integrity_violation',
            expectedSha256: meta.sha256,
          });
        }
      }
    }

    completedOps += mhtmlCount;
    this.config.onProgress(completedOps, totalOps, totalBytesUploaded);

    // ── Passo 2: Upload do log forense ─────────────────────────
    const forensicResult = await this.uploadForensicLog(capturePackage);
    if (forensicResult.result) {
      uploaded.push(forensicResult.result);
      totalBytesUploaded += forensicResult.result.sizeBytes;
    }
    if (forensicResult.forensicLogInline) {
      forensicLogInline = forensicResult.forensicLogInline;
      failed.push({
        type: 'forensic_log',
        intendedKey: 'forensic-log.json',
        reason: 'upload_failed_fallback_inline',
        expectedSha256: capturePackage.metadata.forensicLogHash,
      });
    }

    completedOps += forensicLogCount;
    this.config.onProgress(completedOps, totalOps, totalBytesUploaded);

    // ── Passo 2.5: Upload do relatório TLS ─────────────────────
    if (capturePackage.tlsCertificatesFile) {
      const tlsResult = await this.uploadTlsCertificates(capturePackage);
      if (tlsResult.result) {
        uploaded.push(tlsResult.result);
        totalBytesUploaded += tlsResult.result.sizeBytes;
      }
      if (tlsResult.tlsCertificatesInline) {
        tlsCertificatesInline = tlsResult.tlsCertificatesInline;
        failed.push({
          type: 'tls_certificates',
          intendedKey: 'tls-certificates.md',
          reason: 'upload_failed_fallback_inline',
          expectedSha256: capturePackage.tlsCertificatesHash ?? 'unknown',
        });
      }

      completedOps += tlsCertificatesCount;
      this.config.onProgress(completedOps, totalOps, totalBytesUploaded);
    }

    // ── Passo 3: Upload de thumbnails ──────────────────────────
    if (capturePackage.metadata.captureType === 'video' && navigationHistory) {
      // Vídeo: thumbnails base64 do navigationHistory
      const thumbResults = await this.uploadThumbnails(navigationHistory);
      for (const result of thumbResults) {
        uploaded.push(result);
        totalBytesUploaded += result.sizeBytes;
      }

      // Registra thumbnails que falharam
      const expectedThumbs = navigationHistory.filter((e) => !!e.thumbnail);
      if (thumbResults.length < expectedThumbs.length) {
        for (const entry of expectedThumbs) {
          const key = `thumbnails/${entry.index}.png`;
          const wasUploaded = thumbResults.some((r) => r.objectKey.endsWith(key) || r.objectKey.includes(`thumbnails/${entry.index}.`));
          if (!wasUploaded) {
            failed.push({
              type: 'thumbnail',
              intendedKey: key,
              reason: 'upload_failed',
              expectedSha256: 'unknown',
            });
          }
        }
      }
    } else if (capturePackage.metadata.captureType === 'screenshot') {
      // Screenshot: thumbnail PNG de disco via fullpageResult
      const thumbResult = await this.uploadScreenshotThumbnail(fullpageResult);
      if (thumbResult) {
        uploaded.push(thumbResult);
        totalBytesUploaded += thumbResult.sizeBytes;
      } else if (!fullpageResult) {
        // Sub-task 2.6.1: sessão não encontrada — registra em failedArtifacts
        failed.push({
          type: 'thumbnail',
          intendedKey: 'thumbnails/viewport.png',
          reason: 'session_not_found',
          expectedSha256: 'unknown',
        });
      } else {
        // Sub-task 2.6.2: arquivo não encontrado ou upload falhou
        failed.push({
          type: 'thumbnail',
          intendedKey: 'thumbnails/viewport.png',
          reason: fs.existsSync(fullpageResult.thumbnailPath) ? 'upload_failed' : 'file_not_found',
          expectedSha256: fullpageResult.thumbnailHash,
        });
      }
    }

    completedOps += thumbnailCount;
    this.config.onProgress(completedOps, totalOps, totalBytesUploaded);

    // ── Passo 3.5: Upload do favicon (Req 8.1, 8.5, 8.6) ─────
    // O favicon é capturado pelo screenshot-capture.ts e disponibilizado
    // no fullpageResult. O evento favicon_downloaded com hash SHA-256
    // já é registrado no forensic-log.json pelo screenshot-capture.ts.
    if (capturePackage.metadata.captureType === 'screenshot' && fullpageResult?.faviconPath) {
      const faviconResult = await this.uploadFavicon(fullpageResult);
      if (faviconResult) {
        uploaded.push(faviconResult);
        totalBytesUploaded += faviconResult.sizeBytes;
      }
      // Falha no upload de favicon não é crítica — omite silenciosamente
    }

    // ── Passo 4: Verifica falha total de MHTMLs (Req 7.5) ─────
    if (mhtmlCount > 0 && mhtmlResults.length === 0) {
      this.config.forensicLogger.logEvent('upload_partial_failure', {
        timestampUTC: this.config.ntpClient.getAdjustedTimestamp(),
        captureId: this.evidenceId,
        failedArtifactCount: mhtmlCount,
        failedArtifactTypes: ['mhtml'],
        reason: 'all_mhtml_uploads_failed',
      });
    }

    this.logger.endOperation(span, 'success', {
      captureId: this.evidenceId,
      uploadedCount: uploaded.length,
      failedCount: failed.length,
      totalBytesUploaded,
    });

    return {
      uploaded,
      failed,
      forensicLogInline,
      tlsCertificatesInline,
      totalBytesUploaded,
    };
  }
}
