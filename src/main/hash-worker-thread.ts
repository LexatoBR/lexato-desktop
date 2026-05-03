/**
 * Worker Thread para cálculo de hash SHA-256 via hash-wasm.
 *
 * Executa em thread separada do Node.js para não bloquear o main process
 * nem a UI do Electron. Recebe mensagens com dados para hash e retorna
 * o resultado via parentPort.
 *
 * Suporta três operações:
 * - hashFile: streaming de arquivo grande (vídeo até 30 min / ~562 MB)
 * - hashBuffer: hash de Buffer (dados pequenos em memória)
 * - hashString: hash de string UTF-8
 *
 * @module hash-worker-thread
 * @see Requisitos 7.4, 8.12, 22.5, 28.3
 */

import { parentPort } from 'worker_threads';
import { createReadStream } from 'fs';
import { createSHA256, sha256 } from 'hash-wasm';

/** Tamanho do chunk para leitura de arquivos grandes (64 KB) */
const STREAM_CHUNK_SIZE = 64 * 1024;

/** Tipos de operação suportados pelo worker */
interface HashFileMessage {
  id: string;
  operation: 'hashFile';
  filePath: string;
}

interface HashBufferMessage {
  id: string;
  operation: 'hashBuffer';
  data: Uint8Array;
}

interface HashStringMessage {
  id: string;
  operation: 'hashString';
  data: string;
}

type WorkerMessage = HashFileMessage | HashBufferMessage | HashStringMessage;

interface WorkerResponse {
  id: string;
  hash?: string;
  error?: string;
}

/**
 * Calcula SHA-256 de um arquivo usando streaming.
 * Lê o arquivo em chunks para não carregar tudo na memória,
 * essencial para vídeos grandes (até ~562 MB).
 */
async function hashFile(filePath: string): Promise<string> {
  const hasher = await createSHA256();
  hasher.init();

  return new Promise<string>((resolve, reject) => {
    const stream = createReadStream(filePath, {
      highWaterMark: STREAM_CHUNK_SIZE,
    });

    stream.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      hasher.update(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength));
    });

    stream.on('end', () => {
      resolve(hasher.digest('hex'));
    });

    stream.on('error', (err) => {
      reject(err);
    });
  });
}

/**
 * Calcula SHA-256 de um Buffer (Uint8Array).
 */
async function hashBuffer(data: Uint8Array): Promise<string> {
  return sha256(data);
}

/**
 * Calcula SHA-256 de uma string UTF-8.
 */
async function hashString(data: string): Promise<string> {
  return sha256(data);
}

/**
 * Handler de mensagens recebidas do thread principal.
 */
if (parentPort) {
  parentPort.on('message', async (msg: WorkerMessage) => {
    const response: WorkerResponse = { id: msg.id };

    try {
      switch (msg.operation) {
        case 'hashFile':
          response.hash = await hashFile(msg.filePath);
          break;
        case 'hashBuffer':
          response.hash = await hashBuffer(msg.data);
          break;
        case 'hashString':
          response.hash = await hashString(msg.data);
          break;
        default:
          response.error = `Operação desconhecida: ${(msg as WorkerMessage).operation}`;
      }
    } catch (err) {
      response.error = err instanceof Error ? err.message : String(err);
    }

    parentPort!.postMessage(response);
  });
}
