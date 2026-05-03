/**
 * Testes unitários para bootstrap RDAP via IANA.
 *
 * Cenários cobertos:
 * - Sucesso com cache (Req 2.1, 2.4)
 * - Timeout do bootstrap (Req 2.3)
 * - JSON inválido (Req 2.3)
 * - TLD sem servidor RDAP (Req 2.2)
 * - Cache hit na segunda chamada (Req 2.4)
 *
 * @module rdap-bootstrap.test
 * @see requirements.md — Requisitos 2.1, 2.2, 2.3, 2.4
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos externos ─────────────────────────────────

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getLocale: () => 'pt-BR',
  },
  screen: {
    getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 } }),
  },
}));

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: () => ({
      getAdjustedTimestamp: vi.fn().mockReturnValue('2025-06-01T12:00:00.000Z'),
      getOffset: vi.fn().mockReturnValue(0),
      isSynced: vi.fn().mockReturnValue(true),
      getLastValidationDetails: () => ({
        serverOffsets: [{ server: 'a.ntp.br' }],
        medianOffset: 0,
      }),
    }),
  },
}));

vi.mock('../auth-manager', () => ({
  AuthManager: {
    getInstance: () => ({
      getToken: vi.fn().mockResolvedValue(null),
      getUserProfile: vi.fn().mockResolvedValue(null),
    }),
  },
}));

vi.mock('../ip-resolver', () => ({
  resolveIP: vi.fn().mockResolvedValue({ publicIp: 'unavailable' }),
}));

vi.mock('../observability-logger', () => ({
  createObservabilityLogger: vi.fn().mockReturnValue({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    startOperation: vi.fn().mockReturnValue('mock-span'),
    endOperation: vi.fn(),
  }),
}));

// ─── Import após mocks ─────────────────────────────────────────

import {
  loadRdapBootstrap,
  getRdapServerForTld,
  _resetRdapBootstrapCache,
} from '../forensic-enrichment-collector';

// ─── Helpers ────────────────────────────────────────────────────

const originalFetch = globalThis.fetch;

/** Resposta válida do bootstrap IANA com mapeamento de TLDs */
const VALID_BOOTSTRAP_RESPONSE = {
  services: [
    [
      ['com', 'net'],
      ['https://rdap.verisign.com/com/v1/'],
    ],
    [
      ['br'],
      ['https://rdap.registro.br/'],
    ],
    [
      ['uk'],
      ['https://rdap.nominet.uk/uk/'],
    ],
    [
      ['org'],
      ['https://rdap.org/org/v1'],
    ],
  ],
};

/**
 * Cria um mock de Response para simular respostas do fetch.
 */
function mockFetchResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'Error',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
    headers: new Headers(),
  } as unknown as Response;
}

// ─── Testes ─────────────────────────────────────────────────────

describe('Bootstrap RDAP via IANA — Testes Unitários', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetRdapBootstrapCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // ─── Req 2.1: Carregamento do bootstrap com sucesso ───────────

  describe('Carregamento do bootstrap com sucesso (Req 2.1)', () => {
    it('deve carregar e parsear o bootstrap IANA corretamente', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(VALID_BOOTSTRAP_RESPONSE),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      expect(cache).toBeInstanceOf(Map);
      expect(cache.size).toBeGreaterThan(0);
      expect(cache.get('com')).toBe('https://rdap.verisign.com/com/v1/');
      expect(cache.get('br')).toBe('https://rdap.registro.br/');
      expect(cache.get('uk')).toBe('https://rdap.nominet.uk/uk/');
    });

    it('deve normalizar URLs adicionando "/" final quando ausente', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(VALID_BOOTSTRAP_RESPONSE),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      // "org" tem URL sem "/" final no mock — deve ser normalizada
      expect(cache.get('org')).toBe('https://rdap.org/org/v1/');
    });

    it('deve normalizar TLDs para minúsculas', async () => {
      const responseWithUpperCase = {
        services: [
          [['COM', 'NET'], ['https://rdap.verisign.com/com/v1/']],
        ],
      };

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(responseWithUpperCase),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      expect(cache.get('com')).toBe('https://rdap.verisign.com/com/v1/');
      expect(cache.get('net')).toBe('https://rdap.verisign.com/com/v1/');
    });
  });

  // ─── Req 2.2: getRdapServerForTld retorna servidor correto ────

  describe('getRdapServerForTld retorna servidor correto (Req 2.2)', () => {
    it('deve retornar URL do servidor RDAP para TLD registrado', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(VALID_BOOTSTRAP_RESPONSE),
      ) as unknown as typeof globalThis.fetch;

      await loadRdapBootstrap();

      expect(getRdapServerForTld('com')).toBe('https://rdap.verisign.com/com/v1/');
      expect(getRdapServerForTld('br')).toBe('https://rdap.registro.br/');
    });

    it('deve retornar null para TLD sem servidor RDAP registrado', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(VALID_BOOTSTRAP_RESPONSE),
      ) as unknown as typeof globalThis.fetch;

      await loadRdapBootstrap();

      expect(getRdapServerForTld('xyz')).toBeNull();
      expect(getRdapServerForTld('nonexistent')).toBeNull();
    });

    it('deve retornar null quando cache não foi carregado', () => {
      // Cache resetado no beforeEach — nenhum loadRdapBootstrap chamado
      expect(getRdapServerForTld('com')).toBeNull();
    });

    it('deve ser case-insensitive na busca do TLD', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(VALID_BOOTSTRAP_RESPONSE),
      ) as unknown as typeof globalThis.fetch;

      await loadRdapBootstrap();

      expect(getRdapServerForTld('COM')).toBe('https://rdap.verisign.com/com/v1/');
      expect(getRdapServerForTld('Br')).toBe('https://rdap.registro.br/');
    });

    it('deve tratar TLD com espacos em branco', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(VALID_BOOTSTRAP_RESPONSE),
      ) as unknown as typeof globalThis.fetch;

      await loadRdapBootstrap();

      expect(getRdapServerForTld('  com  ')).toBe('https://rdap.verisign.com/com/v1/');
    });
  });

  // ─── Req 2.3: Timeout do bootstrap ────────────────────────────

  describe('Timeout do bootstrap (Req 2.3)', () => {
    it('deve retornar Map vazio quando fetch aborta por timeout', async () => {
      globalThis.fetch = vi.fn().mockRejectedValueOnce(
        new DOMException('The operation was aborted', 'AbortError'),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      expect(cache).toBeInstanceOf(Map);
      expect(cache.size).toBe(0);
    });

    it('deve retornar Map vazio quando fetch falha com erro de rede', async () => {
      globalThis.fetch = vi.fn().mockRejectedValueOnce(
        new Error('ECONNREFUSED'),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      expect(cache).toBeInstanceOf(Map);
      expect(cache.size).toBe(0);
    });

    it('deve retornar Map vazio quando HTTP status nao-OK', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse({}, false, 500),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      expect(cache).toBeInstanceOf(Map);
      expect(cache.size).toBe(0);
    });
  });

  // ─── Req 2.3: JSON inválido ───────────────────────────────────

  describe('JSON invalido no bootstrap (Req 2.3)', () => {
    it('deve retornar Map vazio quando campo services ausente', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse({ version: '1.0' }),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      expect(cache).toBeInstanceOf(Map);
      expect(cache.size).toBe(0);
    });

    it('deve retornar Map vazio quando services não e array', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse({ services: 'invalid' }),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      expect(cache).toBeInstanceOf(Map);
      expect(cache.size).toBe(0);
    });

    it('deve ignorar entradas malformadas sem quebrar', async () => {
      const partiallyInvalid = {
        services: [
          [['com'], ['https://rdap.verisign.com/com/v1/']],
          'not-an-array',
          [[], ['https://empty-tlds.example.com/']],
          [['br']],  // Sem URLs
          [['uk'], []],  // Array de URLs vazio
          [[123], ['https://numeric-tld.example.com/']],  // TLD numerico
          [['de'], [42]],  // URL nao-string
        ],
      };

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(partiallyInvalid),
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      // Apenas "com" deve estar no cache — as demais entradas sao invalidas
      expect(cache.get('com')).toBe('https://rdap.verisign.com/com/v1/');
      expect(cache.has('br')).toBe(false);
      expect(cache.has('uk')).toBe(false);
    });

    it('deve retornar Map vazio quando json() lanca excecao', async () => {
      const badResponse = {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: () => Promise.reject(new SyntaxError('Unexpected token')),
        headers: new Headers(),
      } as unknown as Response;

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        badResponse,
      ) as unknown as typeof globalThis.fetch;

      const cache = await loadRdapBootstrap();

      expect(cache).toBeInstanceOf(Map);
      expect(cache.size).toBe(0);
    });
  });

  // ─── Req 2.4: Cache hit na segunda chamada ────────────────────

  describe('Cache em memoria durante a sessao (Req 2.4)', () => {
    it('deve retornar cache na segunda chamada sem novo fetch', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockFetchResponse(VALID_BOOTSTRAP_RESPONSE));

      globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

      // Primeira chamada — carrega do fetch
      const cache1 = await loadRdapBootstrap();
      expect(cache1.size).toBeGreaterThan(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Segunda chamada — deve usar cache, sem novo fetch
      const cache2 = await loadRdapBootstrap();
      expect(cache2.size).toBeGreaterThan(0);
      expect(fetchMock).toHaveBeenCalledTimes(1); // Nao chamou fetch novamente

      // Ambas devem retornar a mesma referencia
      expect(cache1).toBe(cache2);
    });

    it('deve cachear Map vazio apos falha e não tentar novamente', async () => {
      const fetchMock = vi.fn()
        .mockRejectedValueOnce(new Error('Network error'));

      globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

      // Primeira chamada — falha
      const cache1 = await loadRdapBootstrap();
      expect(cache1.size).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Segunda chamada — retorna cache vazio sem novo fetch
      const cache2 = await loadRdapBootstrap();
      expect(cache2.size).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('getRdapServerForTld usa cache carregado por loadRdapBootstrap', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        mockFetchResponse(VALID_BOOTSTRAP_RESPONSE),
      ) as unknown as typeof globalThis.fetch;

      await loadRdapBootstrap();

      // getRdapServerForTld deve funcionar sem novo fetch
      expect(getRdapServerForTld('com')).toBe('https://rdap.verisign.com/com/v1/');
      expect(getRdapServerForTld('br')).toBe('https://rdap.registro.br/');
      expect(getRdapServerForTld('uk')).toBe('https://rdap.nominet.uk/uk/');
    });

    it('_resetRdapBootstrapCache limpa o cache para novo carregamento', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockFetchResponse(VALID_BOOTSTRAP_RESPONSE))
        .mockResolvedValueOnce(mockFetchResponse({
          services: [[['io'], ['https://rdap.nic.io/']]],
        }));

      globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

      // Carrega cache original
      await loadRdapBootstrap();
      expect(getRdapServerForTld('com')).toBe('https://rdap.verisign.com/com/v1/');

      // Reseta cache
      _resetRdapBootstrapCache();

      // Recarrega com dados diferentes
      await loadRdapBootstrap();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(getRdapServerForTld('io')).toBe('https://rdap.nic.io/');
      // TLDs antigos não devem estar no novo cache
      expect(getRdapServerForTld('com')).toBeNull();
    });
  });
});
