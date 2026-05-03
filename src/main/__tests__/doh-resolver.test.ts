/**
 * Testes unitários para o DoHResolver.
 *
 * Valida cenários específicos com valores concretos:
 * - Cloudflare como provedor primário (Req 1.3)
 * - Fallback para Google quando Cloudflare falha (Req 1.4)
 * - Retorno null quando ambos falham (Req 1.5)
 * - Uso exclusivo do módulo `https` nativo (Req 1.6)
 *
 * @see design.md — DoH Resolver interface
 * @see requirements.md — Requisitos 1.3, 1.4, 1.5, 1.6
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

// Mock do módulo `https` nativo — deve ser declarado antes do import
vi.mock('https', () => ({
  get: vi.fn(),
}));

import * as https from 'https';
import { DoHResolver } from '../doh-resolver';

/**
 * Cria um mock de IncomingMessage que emite dados JSON e finaliza.
 *
 * @param jsonBody - Objeto a ser serializado como corpo da resposta
 * @param statusCode - Código HTTP da resposta (padrão: 200)
 * @returns Objeto simulando IncomingMessage com eventos 'data' e 'end'
 */
function createMockResponse(
  jsonBody: unknown,
  statusCode = 200,
): EventEmitter & { statusCode: number; resume: () => void } {
  const res = new EventEmitter() as EventEmitter & { statusCode: number; resume: () => void };
  res.statusCode = statusCode;
  res.resume = vi.fn();

  process.nextTick(() => {
    res.emit('data', Buffer.from(JSON.stringify(jsonBody)));
    res.emit('end');
  });

  return res;
}

/**
 * Cria um mock de IncomingMessage que emite erro no stream.
 *
 * @param statusCode - Código HTTP da resposta (padrão: 200)
 * @returns Objeto simulando IncomingMessage que emite 'error'
 */
function createErrorResponse(
  statusCode = 200,
): EventEmitter & { statusCode: number; resume: () => void } {
  const res = new EventEmitter() as EventEmitter & { statusCode: number; resume: () => void };
  res.statusCode = statusCode;
  res.resume = vi.fn();

  process.nextTick(() => {
    res.emit('error', new Error('stream error'));
  });

  return res;
}

/**
 * Cria um mock de ClientRequest retornado por `https.get()`.
 */
function createMockRequest(): EventEmitter & { destroy: () => void } {
  const req = new EventEmitter() as EventEmitter & { destroy: () => void };
  req.destroy = vi.fn();
  return req;
}

/** Resposta DoH válida para time.google.com */
const VALID_DOH_RESPONSE = {
  Answer: [
    { type: 1, data: '216.239.35.8', TTL: 300 },
  ],
};

/** Resposta DoH válida do Google para time.google.com */
const VALID_GOOGLE_RESPONSE = {
  Answer: [
    { type: 1, data: '216.239.35.12', TTL: 600 },
  ],
};

describe('DoHResolver — Testes Unitários', () => {
  let resolver: DoHResolver;

  beforeEach(() => {
    vi.mocked(https.get).mockReset();
    resolver = new DoHResolver();
    resolver.clearCache();
  });

  // ---------------------------------------------------------------
  // Req 1.3 — Cloudflare como provedor primário
  // ---------------------------------------------------------------
  describe('Cloudflare como provedor primário (Req 1.3)', () => {
    it('deve usar Cloudflare primeiro e retornar provider="cloudflare"', async () => {
      const mockReq = createMockRequest();

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        const cb = callback as (res: unknown) => void;
        cb(createMockResponse(VALID_DOH_RESPONSE));
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).not.toBeNull();
      expect(result!.ip).toBe('216.239.35.8');
      expect(result!.ttl).toBe(300);
      expect(result!.provider).toBe('cloudflare');

      // Deve ter chamado https.get apenas uma vez (Cloudflare)
      expect(https.get).toHaveBeenCalledTimes(1);

      // A URL deve conter o endpoint do Cloudflare
      const callUrl = vi.mocked(https.get).mock.calls[0][0] as string;
      expect(callUrl).toContain('cloudflare-dns.com');
    });

    it('deve enviar header Accept: application/dns-json na requisição', async () => {
      const mockReq = createMockRequest();

      vi.mocked(https.get).mockImplementation((_url, opts, callback) => {
        const cb = callback as (res: unknown) => void;
        cb(createMockResponse(VALID_DOH_RESPONSE));
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      await resolver.resolve('time.google.com');

      // Verifica que o segundo argumento (options) contém o header correto
      const callOpts = vi.mocked(https.get).mock.calls[0][1] as Record<string, unknown>;
      expect(callOpts).toHaveProperty('headers');
      expect((callOpts.headers as Record<string, string>).Accept).toBe('application/dns-json');
    });
  });

  // ---------------------------------------------------------------
  // Req 1.4 — Fallback para Google quando Cloudflare falha
  // ---------------------------------------------------------------
  describe('Fallback para Google quando Cloudflare falha (Req 1.4)', () => {
    it('deve tentar Google quando Cloudflare retorna HTTP 500', async () => {
      const mockReq = createMockRequest();
      let callCount = 0;

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        callCount++;
        const cb = callback as (res: unknown) => void;

        if (callCount === 1) {
          // Cloudflare falha com HTTP 500
          const failRes = createMockResponse({}, 500);
          cb(failRes);
        } else {
          // Google responde com sucesso
          cb(createMockResponse(VALID_GOOGLE_RESPONSE));
        }

        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).not.toBeNull();
      expect(result!.ip).toBe('216.239.35.12');
      expect(result!.ttl).toBe(600);
      expect(result!.provider).toBe('google');

      // Deve ter chamado https.get duas vezes (Cloudflare + Google)
      expect(https.get).toHaveBeenCalledTimes(2);

      // Segunda chamada deve conter endpoint do Google
      const secondCallUrl = vi.mocked(https.get).mock.calls[1][0] as string;
      expect(secondCallUrl).toContain('dns.google');
    });

    it('deve tentar Google quando Cloudflare emite erro de rede', async () => {
      let callCount = 0;

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        callCount++;
        const mockReq = createMockRequest();

        if (callCount === 1) {
          // Cloudflare: erro de rede no request
          process.nextTick(() => {
            mockReq.emit('error', new Error('ECONNREFUSED'));
          });
        } else {
          // Google responde com sucesso
          const cb = callback as (res: unknown) => void;
          cb(createMockResponse(VALID_GOOGLE_RESPONSE));
        }

        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).not.toBeNull();
      expect(result!.provider).toBe('google');
      expect(result!.ip).toBe('216.239.35.12');
    });

    it('deve tentar Google quando Cloudflare sofre timeout', async () => {
      let callCount = 0;

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        callCount++;
        const mockReq = createMockRequest();

        if (callCount === 1) {
          // Cloudflare: timeout
          process.nextTick(() => {
            mockReq.emit('timeout');
          });
        } else {
          // Google responde com sucesso
          const cb = callback as (res: unknown) => void;
          cb(createMockResponse(VALID_GOOGLE_RESPONSE));
        }

        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).not.toBeNull();
      expect(result!.provider).toBe('google');
    });

    it('deve tentar Google quando Cloudflare retorna JSON inválido', async () => {
      const mockReq = createMockRequest();
      let callCount = 0;

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        callCount++;
        const cb = callback as (res: unknown) => void;

        if (callCount === 1) {
          // Cloudflare: resposta com JSON inválido (sem campo Answer)
          cb(createMockResponse({ Status: 0 }));
        } else {
          cb(createMockResponse(VALID_GOOGLE_RESPONSE));
        }

        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).not.toBeNull();
      expect(result!.provider).toBe('google');
    });

    it('deve tentar Google quando Cloudflare retorna Answer vazio', async () => {
      const mockReq = createMockRequest();
      let callCount = 0;

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        callCount++;
        const cb = callback as (res: unknown) => void;

        if (callCount === 1) {
          // Cloudflare: Answer vazio
          cb(createMockResponse({ Answer: [] }));
        } else {
          cb(createMockResponse(VALID_GOOGLE_RESPONSE));
        }

        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).not.toBeNull();
      expect(result!.provider).toBe('google');
    });

    it('deve tentar Google quando Cloudflare retorna erro no stream', async () => {
      const mockReq = createMockRequest();
      let callCount = 0;

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        callCount++;
        const cb = callback as (res: unknown) => void;

        if (callCount === 1) {
          // Cloudflare: erro no stream da resposta
          cb(createErrorResponse());
        } else {
          cb(createMockResponse(VALID_GOOGLE_RESPONSE));
        }

        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).not.toBeNull();
      expect(result!.provider).toBe('google');
    });
  });

  // ---------------------------------------------------------------
  // Req 1.5 — Retorno null quando ambos falham
  // ---------------------------------------------------------------
  describe('Retorno null quando ambos falham (Req 1.5)', () => {
    it('deve retornar null quando Cloudflare e Google retornam HTTP 500', async () => {
      const mockReq = createMockRequest();

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        const cb = callback as (res: unknown) => void;
        cb(createMockResponse({}, 500));
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).toBeNull();
      expect(https.get).toHaveBeenCalledTimes(2);
    });

    it('deve retornar null quando ambos emitem erro de rede', async () => {
      vi.mocked(https.get).mockImplementation(() => {
        const mockReq = createMockRequest();
        process.nextTick(() => {
          mockReq.emit('error', new Error('ECONNREFUSED'));
        });
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).toBeNull();
    });

    it('deve retornar null quando ambos sofrem timeout', async () => {
      vi.mocked(https.get).mockImplementation(() => {
        const mockReq = createMockRequest();
        process.nextTick(() => {
          mockReq.emit('timeout');
        });
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).toBeNull();
    });

    it('deve retornar null quando ambos retornam Answer sem registros tipo A', async () => {
      const mockReq = createMockRequest();
      const noARecordResponse = {
        Answer: [{ type: 28, data: '::1', TTL: 300 }], // tipo AAAA, não tipo A
      };

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        const cb = callback as (res: unknown) => void;
        cb(createMockResponse(noARecordResponse));
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      expect(result).toBeNull();
    });
  });

  // ---------------------------------------------------------------
  // Req 1.6 — Uso exclusivo do módulo https nativo
  // ---------------------------------------------------------------
  describe('Uso exclusivo do módulo https nativo (Req 1.6)', () => {
    it('deve usar https.get para fazer requisições DoH', async () => {
      const mockReq = createMockRequest();

      vi.mocked(https.get).mockImplementation((_url, _opts, callback) => {
        const cb = callback as (res: unknown) => void;
        cb(createMockResponse(VALID_DOH_RESPONSE));
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      await resolver.resolve('time.google.com');

      // Confirma que https.get foi chamado (não fetch, axios, etc.)
      expect(https.get).toHaveBeenCalled();
    });

    it('o módulo doh-resolver deve importar apenas https como dependência de rede', async () => {
      // Verifica que o módulo DoHResolver não importa fetch, axios, got, node-fetch, etc.
      // Isso é validado indiretamente: se o mock de https.get não for chamado,
      // o resolver não consegue fazer requisições — provando que depende exclusivamente de https.

      // Sem mock configurado, https.get não faz nada útil
      vi.mocked(https.get).mockImplementation(() => {
        const mockReq = createMockRequest();
        process.nextTick(() => {
          mockReq.emit('error', new Error('mock not configured'));
        });
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      const result = await resolver.resolve('time.google.com');

      // Sem https.get funcional, o resolver não consegue resolver — prova dependência exclusiva
      expect(result).toBeNull();
      expect(https.get).toHaveBeenCalled();
    });

    it('deve passar timeout na opção da requisição https', async () => {
      const mockReq = createMockRequest();

      vi.mocked(https.get).mockImplementation((_url, opts, callback) => {
        const cb = callback as (res: unknown) => void;
        cb(createMockResponse(VALID_DOH_RESPONSE));
        return mockReq as unknown as ReturnType<typeof https.get>;
      });

      await resolver.resolve('time.google.com');

      // Verifica que o timeout foi passado nas opções
      const callOpts = vi.mocked(https.get).mock.calls[0][1] as Record<string, unknown>;
      expect(callOpts).toHaveProperty('timeout');
      expect(typeof callOpts.timeout).toBe('number');
      expect(callOpts.timeout).toBe(3000); // Timeout padrão do Cloudflare
    });
  });
});
