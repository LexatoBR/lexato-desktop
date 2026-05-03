/**
 * HashWorker — API principal para cálculo de hash SHA-256 em Worker Thread.
 *
 * Encapsula a comunicação com o worker thread que executa hash-wasm,
 * garantindo que o cálculo de hash não bloqueia o main process nem a UI.
 *
 * Uso:
 * ```typescript
 * const worker = new HashWorker();
 * const hash = await worker.hashFile('/caminho/para/video.webm');
 * const bufHash = await worker.hashBuffer(buffer);
 * const strHash = await worker.hashString('dados');
 * worker.terminate();
 * ```
 *
 * @module hash-worker
 * @see Requisitos 7.4, 8.12, 22.5, 28.3
 */

import { Worker } from 'worker_threads';
import * as path from 'path';
import * as fs from 'fs';
import { createObservabilityLogger, type ObservabilityLogger } from './observability-logger';

/** Contador global para IDs únicos de mensagens */
let messageIdCounter = 0;

/** Logger estruturado do módulo de hash com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('HASH');

/** Callback pendente aguardando resposta do worker */
interface PendingRequest {
  resolve: (hash: string) => void;
  reject: (error: Error) => void;
}

/** Resposta recebida do worker thread */
interface WorkerResponse {
  id: string;
  hash?: string;
  error?: string;
}

/**
 * Classe que gerencia um Worker Thread para cálculo de SHA-256.
 *
 * Cada instância cria um worker thread dedicado. O worker é reutilizado
 * para múltiplas operações de hash, evitando o custo de criar threads
 * repetidamente.
 *
 * Para arquivos grandes (vídeo até 30 min / ~562 MB), o worker usa
 * streaming via fs.createReadStream para não carregar o arquivo inteiro
 * na memória.
 */
export class HashWorker {
  /** Worker thread dedicado ao cálculo de hash */
  private worker: Worker | null = null;

  /** Mapa de requisições pendentes aguardando resposta */
  private pending: Map<string, PendingRequest> = new Map();

  /** Indica se o worker foi terminado */
  private terminated: boolean = false;

  /**
   * Retorna o caminho do script do worker thread.
   * Método separado para facilitar mock em testes.
   */
  protected getWorkerPath(): string {
    return path.join(__dirname, 'hash-worker-thread.js');
  }

  /**
   * Inicializa o worker thread sob demanda (lazy initialization).
   * Reutiliza o worker existente se já estiver ativo.
   */
  private ensureWorker(): Worker {
    if (this.terminated) {
      throw new Error('HashWorker já foi terminado');
    }

    if (!this.worker) {
      this.worker = new Worker(this.getWorkerPath());

      this.worker.on('message', (response: WorkerResponse) => {
        const pending = this.pending.get(response.id);
        if (!pending) return;

        this.pending.delete(response.id);

        if (response.error) {
          pending.reject(new Error(response.error));
        } else {
          pending.resolve(response.hash!);
        }
      });

      this.worker.on('error', (err) => {
        // Rejeita todas as requisições pendentes em caso de erro fatal
        for (const [id, pending] of this.pending) {
          pending.reject(err instanceof Error ? err : new Error(String(err)));
          this.pending.delete(id);
        }
        this.worker = null;
      });

      this.worker.on('exit', (code) => {
        if (code !== 0) {
          const err = new Error(`Worker thread encerrou com código ${code}`);
          for (const [id, pending] of this.pending) {
            pending.reject(err);
            this.pending.delete(id);
          }
        }
        this.worker = null;
      });
    }

    return this.worker;
  }

  /**
   * Gera um ID único para cada mensagem enviada ao worker.
   */
  private nextId(): string {
    return `msg-${++messageIdCounter}`;
  }

  /**
   * Calcula o hash SHA-256 de um arquivo usando streaming.
   *
   * Ideal para arquivos grandes (vídeo até 30 min / ~562 MB).
   * O arquivo é lido em chunks de 64 KB no worker thread,
   * sem carregar na memória do main process.
   *
   * @param filePath - Caminho absoluto do arquivo
   * @returns Hash SHA-256 em formato hexadecimal (64 caracteres)
   */
  async hashFile(filePath: string): Promise<string> {
    const span = logger.startOperation('hashFile', { filePath });
    let fileSize = 0;
    try {
      // Obtém tamanho do arquivo para log (de forma segura)
      try {
        const stat = fs.statSync(filePath);
        fileSize = stat.size;
      } catch {
        // Se não conseguir obter o tamanho, continua sem ele
      }

      const id = this.nextId();
      const worker = this.ensureWorker();

      const hash = await new Promise<string>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        worker.postMessage({ id, operation: 'hashFile', filePath });
      });

      logger.endOperation(span, 'success', {
        fileType: path.extname(filePath).replace('.', '') || 'unknown',
        fileSizeBytes: fileSize,
        hash,
      });

      return hash;
    } catch (err) {
      logger.endOperation(span, 'failure', {
        fileType: path.extname(filePath).replace('.', '') || 'unknown',
        fileSizeBytes: fileSize,
        error: err,
        recoverable: false,
      });
      throw err;
    }
  }

  /**
   * Calcula o hash SHA-256 de um Buffer.
   *
   * O buffer é transferido ao worker thread para processamento.
   *
   * @param data - Buffer com os dados
   * @returns Hash SHA-256 em formato hexadecimal (64 caracteres)
   */
  async hashBuffer(data: Buffer): Promise<string> {
    const bufferSize = data.byteLength;
    const span = logger.startOperation('hashBuffer', { bufferSizeBytes: bufferSize });
    try {
      const id = this.nextId();
      const worker = this.ensureWorker();

      // Copia o buffer para um ArrayBuffer novo e independente.
      // Isso evita DataCloneError quando o buffer original vem de APIs nativas
      // (ex: NativeImage.toPNG(), Sharp) que podem retornar buffers com
      // ArrayBuffer compartilhado ou de tipo especial (Electron internals).
      const copy = new Uint8Array(data.length);
      copy.set(data);

      const hash = await new Promise<string>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        // Transferência zero-copy da cópia independente
        worker.postMessage({ id, operation: 'hashBuffer', data: copy }, [copy.buffer as ArrayBuffer]);
      });

      logger.endOperation(span, 'success', {
        fileType: 'buffer',
        fileSizeBytes: bufferSize,
        hash,
      });

      return hash;
    } catch (err) {
      logger.endOperation(span, 'failure', {
        fileType: 'buffer',
        fileSizeBytes: bufferSize,
        error: err,
        recoverable: false,
      });
      throw err;
    }
  }

  /**
   * Calcula o hash SHA-256 de uma string UTF-8.
   *
   * @param data - String para calcular o hash
   * @returns Hash SHA-256 em formato hexadecimal (64 caracteres)
   */
  async hashString(data: string): Promise<string> {
    const dataSize = Buffer.byteLength(data, 'utf-8');
    const span = logger.startOperation('hashString', { dataSizeBytes: dataSize });
    try {
      const id = this.nextId();
      const worker = this.ensureWorker();

      const hash = await new Promise<string>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        worker.postMessage({ id, operation: 'hashString', data });
      });

      logger.endOperation(span, 'success', {
        fileType: 'string',
        fileSizeBytes: dataSize,
        hash,
      });

      return hash;
    } catch (err) {
      logger.endOperation(span, 'failure', {
        fileType: 'string',
        fileSizeBytes: dataSize,
        error: err,
        recoverable: false,
      });
      throw err;
    }
  }

  /**
   * Verifica a integridade de um arquivo comparando seu hash SHA-256
   * com um hash esperado.
   *
   * @param filePath - Caminho absoluto do arquivo a verificar
   * @param expectedHash - Hash SHA-256 esperado (hexadecimal, 64 caracteres)
   * @returns `true` se os hashes coincidem, `false` caso contrário
   */
  async verifyIntegrity(filePath: string, expectedHash: string): Promise<boolean> {
    const span = logger.startOperation('verifyIntegrity', { filePath, expectedHash });
    try {
      const calculatedHash = await this.hashFile(filePath);
      const match = calculatedHash === expectedHash;

      logger.info(
        `Verificação de integridade: ${match ? 'match' : 'mismatch'}`,
      );
      logger.endOperation(span, match ? 'success' : 'failure', {
        expectedHash,
        calculatedHash,
        result: match ? 'match' : 'mismatch',
      });

      return match;
    } catch (err) {
      logger.endOperation(span, 'failure', {
        expectedHash,
        error: err,
        recoverable: false,
      });
      throw err;
    }
  }

  /**
   * Encerra o worker thread e libera recursos.
   *
   * Após chamar terminate(), nenhuma operação pode ser executada.
   * Requisições pendentes serão rejeitadas.
   */
  async terminate(): Promise<void> {
    this.terminated = true;

    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
    }

    // Rejeita requisições pendentes
    for (const [id, pending] of this.pending) {
      pending.reject(new Error('HashWorker terminado'));
      this.pending.delete(id);
    }
  }
}
