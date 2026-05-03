/**
 * Testes unitarios para Sanitizer.
 *
 * Cobre o requisito:
 * - 1.6: Sanitizacao de dados sensiveis (tokens, senhas, chaves privadas, CPFs)
 *
 * Os testes de propriedade (PBT) estao em sanitizer.property.test.ts.
 * Aqui cobrimos exemplos especificos e edge cases com testes unitarios.
 *
 * @module sanitizer.test
 */
import { describe, it, expect } from 'vitest';
import {
  SENSITIVE_KEYS,
  sanitizeObject,
  sanitizeString,
} from '../sanitizer';

// -- SENSITIVE_KEYS --

describe('SENSITIVE_KEYS', () => {
  it('deve conter todas as chaves sensiveis especificadas no design', () => {
    const expected = [
      'password',
      'token',
      'secret',
      'api_key',
      'private_key',
      'authorization',
      'credential',
      'client_secret',
    ];
    for (const key of expected) {
      expect(SENSITIVE_KEYS).toContain(key);
    }
  });
});

// -- sanitizeObject --

describe('sanitizeObject', () => {
  it('deve mascarar valores de chaves sensiveis com [REDACTED]', () => {
    const input = {
      username: 'joao',
      password: 'minha-senha-secreta',
      token: 'eyJhbGciOiJIUzI1NiJ9',
    };

    const result = sanitizeObject(input);

    expect(result.username).toBe('joao');
    expect(result.password).toBe('[REDACTED]');
    expect(result.token).toBe('[REDACTED]');
  });

  it('deve mascarar chaves sensiveis de forma case-insensitive', () => {
    const input = {
      user_Password: 'abc123',
      API_KEY: 'key-value',
      mySecret: 'hidden',
    };

    const result = sanitizeObject(input);

    expect(result.user_Password).toBe('[REDACTED]');
    expect(result.API_KEY).toBe('[REDACTED]');
    expect(result.mySecret).toBe('[REDACTED]');
  });

  it('deve mascarar chaves sensiveis em objetos aninhados', () => {
    const input = {
      config: {
        database: {
          host: 'localhost',
          password: 'db-pass',
        },
        api: {
          api_key: 'key-123',
          endpoint: 'https://api.example.com',
        },
      },
    };

    const result = sanitizeObject(input);
    const config = result.config as Record<string, unknown>;
    const database = config.database as Record<string, unknown>;
    const api = config.api as Record<string, unknown>;

    expect(database.host).toBe('localhost');
    expect(database.password).toBe('[REDACTED]');
    expect(api.api_key).toBe('[REDACTED]');
    expect(api.endpoint).toBe('https://api.example.com');
  });

  it('deve mascarar chaves sensiveis dentro de arrays', () => {
    const input = {
      items: [
        { name: 'item1', token: 'tok-abc' },
        { name: 'item2', secret: 'sec-xyz' },
      ],
    };

    const result = sanitizeObject(input);
    const items = result.items as Record<string, unknown>[];

    expect(items[0].name).toBe('item1');
    expect(items[0].token).toBe('[REDACTED]');
    expect(items[1].name).toBe('item2');
    expect(items[1].secret).toBe('[REDACTED]');
  });

  it('deve sanitizar CPFs em valores de string', () => {
    const input = {
      mensagem: 'CPF do usuario: 123.456.789-09',
    };

    const result = sanitizeObject(input);

    expect(result.mensagem).not.toContain('123.456.789-09');
    expect(result.mensagem).toContain('***');
  });

  it('deve lidar com valores null e undefined sem erro', () => {
    const input = {
      campo1: null,
      campo2: undefined,
      campo3: 'valor',
    };

    const result = sanitizeObject(input);

    expect(result.campo1).toBeNull();
    expect(result.campo2).toBeUndefined();
    expect(result.campo3).toBe('valor');
  });

  it('deve preservar valores numericos e booleanos', () => {
    const input = {
      count: 42,
      active: true,
      ratio: 3.14,
    };

    const result = sanitizeObject(input);

    expect(result.count).toBe(42);
    expect(result.active).toBe(true);
    expect(result.ratio).toBe(3.14);
  });

  it('deve detectar referencias circulares e substituir por [Circular]', () => {
    const input: Record<string, unknown> = { name: 'root' };
    input.self = input;

    const result = sanitizeObject(input);

    expect(result.name).toBe('root');
    expect(result.self).toBe('[Circular]');
  });

  it('deve retornar copia do objeto (nao modificar o original)', () => {
    const input = {
      password: 'original',
      data: 'safe',
    };

    const result = sanitizeObject(input);

    expect(result.password).toBe('[REDACTED]');
    expect(input.password).toBe('original');
  });
});

// -- sanitizeString --

describe('sanitizeString', () => {
  it('deve mascarar CPF formatado (XXX.XXX.XXX-XX)', () => {
    const text = 'O CPF 123.456.789-09 foi registrado';
    const result = sanitizeString(text);

    expect(result).not.toContain('123.456.789-09');
    expect(result).toContain('***');
  });

  it('deve mascarar CPF não formatado (11 digitos)', () => {
    const text = 'CPF: 12345678909 encontrado';
    const result = sanitizeString(text);

    expect(result).not.toContain('12345678909');
    expect(result).toContain('***');
  });

  it('deve mascarar multiplos CPFs na mesma string', () => {
    const text = 'CPFs: 123.456.789-09 e 987.654.321-00';
    const result = sanitizeString(text);

    expect(result).not.toContain('123.456.789-09');
    expect(result).not.toContain('987.654.321-00');
  });

  it('deve mascarar hash de transacao blockchain (0x + 64 hex)', () => {
    const txHash = '0x' + 'a'.repeat(64);
    const text = `Transacao: ${txHash}`;
    const result = sanitizeString(text);

    expect(result).not.toContain(txHash);
    // Deve conter o inicio e o fim mascarados
    expect(result).toContain('0x');
    expect(result).toContain('...');
  });

  it('deve preservar strings sem dados sensiveis', () => {
    const text = 'Operacao concluida com sucesso em 150ms';
    const result = sanitizeString(text);

    expect(result).toBe(text);
  });

  it('deve preservar string vazia', () => {
    expect(sanitizeString('')).toBe('');
  });

  it('nao deve mascarar numeros com menos de 11 digitos', () => {
    const text = 'Codigo: 1234567890';
    const result = sanitizeString(text);

    expect(result).toContain('1234567890');
  });

  it('nao deve mascarar hash hex que não comeca com 0x', () => {
    const hex = 'a'.repeat(64);
    const text = `Hash: ${hex}`;
    const result = sanitizeString(text);

    expect(result).toContain(hex);
  });
});
