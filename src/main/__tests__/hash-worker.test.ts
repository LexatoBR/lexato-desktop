/**
 * Testes unitários para HashWorker.
 *
 * Testa a API principal (hashFile, hashBuffer, hashString) verificando
 * que o worker thread é criado, mensagens são enviadas/recebidas
 * corretamente, e erros são propagados.
 *
 * @see Requisitos 7.4, 8.12, 22.5, 28.3
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';

// ─── Mock do Worker Thread ──────────────────────────────────────

interface MockWorkerInstance extends EventEmitter {
  terminated: boolean;
  scriptPath: string;
  postMessage: (msg: { id: string; operation: string; [key: string]: unknown }) => void;
  terminate: () => Promise<void>;
}

/**
 * Referência global ao último worker mock criado.
 * Acessível dentro e fora do vi.mock factory.
 */
const workerInstances: MockWorkerInstance[] = [];

vi.mock('worker_threads', () => {
  const { EventEmitter } = require('events');

  class MockWorker extends EventEmitter {
    public terminated = false;
    public scriptPath: string;

    constructor(scriptPath: string) {
      super();
      this.scriptPath = scriptPath;
      workerInstances.push(this as unknown as MockWorkerInstance);
    }

    postMessage(msg: { id: string; operation: string; [key: string]: unknown }): void {
      setImmediate(() => {
        const fakeHash = 'a'.repeat(64);
        this.emit('message', { id: msg.id, hash: fakeHash });
      });
    }

    async terminate(): Promise<void> {
      this.terminated = true;
    }
  }

  return { Worker: MockWorker };
});

import { HashWorker } from '../hash-worker';

// ─── Helpers ────────────────────────────────────────────────────

function getLastWorker(): MockWorkerInstance | null {
  return workerInstances[workerInstances.length - 1] ?? null;
}

// ─── Testes ─────────────────────────────────────────────────────

describe('HashWorker', () => {
  let hashWorker: HashWorker;

  beforeEach(() => {
    workerInstances.length = 0;
    hashWorker = new HashWorker();
  });

  afterEach(async () => {
    await hashWorker.terminate();
  });

  // ─── Inicialização lazy do worker ───────────────────────────

  describe('inicialização', () => {
    it('deve criar worker thread sob demanda na primeira operação', async () => {
      expect(workerInstances).toHaveLength(0);

      await hashWorker.hashString('teste');

      expect(workerInstances).toHaveLength(1);
    });

    it('deve reutilizar o mesmo worker para múltiplas operações', async () => {
      await hashWorker.hashString('a');
      await hashWorker.hashString('b');

      expect(workerInstances).toHaveLength(1);
    });
  });

  // ─── hashFile ───────────────────────────────────────────────

  describe('hashFile', () => {
    it('deve retornar hash SHA-256 hexadecimal (64 caracteres)', async () => {
      const hash = await hashWorker.hashFile('/caminho/para/video.webm');
      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  // ─── hashBuffer ─────────────────────────────────────────────

  describe('hashBuffer', () => {
    it('deve retornar hash SHA-256 hexadecimal para um Buffer', async () => {
      const buffer = Buffer.from('dados de teste');
      const hash = await hashWorker.hashBuffer(buffer);

      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it('deve aceitar Buffer vazio', async () => {
      const hash = await hashWorker.hashBuffer(Buffer.alloc(0));
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  // ─── hashString ─────────────────────────────────────────────

  describe('hashString', () => {
    it('deve retornar hash SHA-256 hexadecimal para uma string', async () => {
      const hash = await hashWorker.hashString('evidência digital');
      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it('deve aceitar string vazia', async () => {
      const hash = await hashWorker.hashString('');
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  // ─── Tratamento de erros ────────────────────────────────────

  describe('tratamento de erros', () => {
    it('deve lançar erro ao usar HashWorker após terminate()', async () => {
      await hashWorker.terminate();

      await expect(hashWorker.hashString('teste')).rejects.toThrow(
        'HashWorker já foi terminado'
      );
    });

    it('deve rejeitar pendentes quando worker emite evento error', async () => {
      const freshWorker = new HashWorker();

      // Força criação do worker com uma operação que resolve normalmente
      await freshWorker.hashString('init');
      const worker = getLastWorker()!;

      // Sobrescreve postMessage para emitir erro em vez de resposta
      worker.postMessage = function (this: typeof worker, _msg: unknown) {
        setImmediate(() => {
          this.emit('error', new Error('Falha no worker'));
        });
      }.bind(worker);

      // Nova operação deve ser rejeitada pelo erro
      // Nota: após 'error', o HashWorker limpa this.worker = null,
      // então precisamos de um novo worker para a próxima chamada
      await expect(freshWorker.hashString('teste')).rejects.toThrow('Falha no worker');
      await freshWorker.terminate();
    });

    it('deve rejeitar pendentes quando worker retorna mensagem com erro', async () => {
      const freshWorker = new HashWorker();

      // Força criação do worker
      await freshWorker.hashString('init');
      const worker = getLastWorker()!;

      // Sobrescreve postMessage para retornar erro na resposta
      worker.postMessage = function (this: typeof worker, msg: { id: string }) {
        setImmediate(() => {
          this.emit('message', { id: msg.id, error: 'Arquivo não encontrado' });
        });
      }.bind(worker);

      await expect(freshWorker.hashFile('/inexistente')).rejects.toThrow(
        'Arquivo não encontrado'
      );
      await freshWorker.terminate();
    });
  });

  // ─── terminate() ────────────────────────────────────────────

  describe('terminate', () => {
    it('deve encerrar o worker thread', async () => {
      await hashWorker.hashString('init');
      const worker = getLastWorker()!;

      expect(worker.terminated).toBe(false);

      await hashWorker.terminate();

      expect(worker.terminated).toBe(true);
    });

    it('deve ser seguro chamar terminate() múltiplas vezes', async () => {
      await hashWorker.terminate();
      await hashWorker.terminate();
      // Não deve lançar erro
    });
  });
});
