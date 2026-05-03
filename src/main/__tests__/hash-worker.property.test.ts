/**
 * Teste de propriedade para o HashWorker.
 *
 * Propriedade 3: Consistência de hash SHA-256
 * Para qualquer buffer, `hashBuffer(buf)` chamado duas vezes deve retornar
 * o mesmo resultado. O mesmo vale para `hashString(str)`.
 *
 * **Valida: Requisitos 7.4, 28.3**
 *
 * @see design.md — HashWorker interface
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { createHash } from 'crypto';
import { EventEmitter } from 'events';

// ─── Mock do Worker Thread (mesmo padrão do hash-worker.test.ts) ────

vi.mock('worker_threads', () => {
  const { EventEmitter } = require('events');
  const { createHash } = require('crypto');

  class MockWorker extends EventEmitter {
    public terminated = false;

    constructor(_scriptPath: string) {
      super();
    }

    postMessage(msg: { id: string; operation: string; data?: unknown }): void {
      setImmediate(() => {
        // Calcula hash SHA-256 determinístico baseado no input real
        const hash = createHash('sha256');

        if (msg.operation === 'hashBuffer' && msg.data) {
          hash.update(Buffer.from(msg.data as ArrayBuffer));
        } else if (msg.operation === 'hashString' && typeof msg.data === 'string') {
          hash.update(msg.data, 'utf-8');
        } else {
          hash.update('default');
        }

        this.emit('message', { id: msg.id, hash: hash.digest('hex') });
      });
    }

    async terminate(): Promise<void> {
      this.terminated = true;
    }
  }

  return { Worker: MockWorker };
});

import { HashWorker } from '../hash-worker';

// ─── Testes de Propriedade ──────────────────────────────────────

describe('HashWorker — Teste de Propriedade', () => {
  let hashWorker: HashWorker;

  beforeEach(() => {
    hashWorker = new HashWorker();
  });

  afterEach(async () => {
    await hashWorker.terminate();
  });

  /**
   * Propriedade 3: Consistência de hash SHA-256 (hashBuffer)
   *
   * Para qualquer buffer gerado aleatoriamente,
   * chamar `hashBuffer()` duas vezes com o mesmo buffer deve
   * retornar exatamente o mesmo hash.
   *
   * **Valida: Requisitos 7.4, 28.3**
   */
  it('hashBuffer() deve retornar o mesmo hash para o mesmo buffer (consistência)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ minLength: 0, maxLength: 512 }),
        async (bytes: Uint8Array) => {
          const buffer = Buffer.from(bytes);

          const hash1 = await hashWorker.hashBuffer(buffer);
          const hash2 = await hashWorker.hashBuffer(buffer);

          expect(hash1).toBe(hash2);
          expect(hash1).toMatch(/^[a-f0-9]{64}$/);
        },
      ),
      { numRuns: 200 },
    );
  });

  /**
   * Propriedade 3: Consistência de hash SHA-256 (hashString)
   *
   * Para qualquer string gerada aleatoriamente,
   * chamar `hashString()` duas vezes com a mesma string deve
   * retornar exatamente o mesmo hash.
   *
   * **Valida: Requisitos 7.4, 28.3**
   */
  it('hashString() deve retornar o mesmo hash para a mesma string (consistência)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 0, maxLength: 256 }),
        async (str: string) => {
          const hash1 = await hashWorker.hashString(str);
          const hash2 = await hashWorker.hashString(str);

          expect(hash1).toBe(hash2);
          expect(hash1).toMatch(/^[a-f0-9]{64}$/);
        },
      ),
      { numRuns: 200 },
    );
  });
});
