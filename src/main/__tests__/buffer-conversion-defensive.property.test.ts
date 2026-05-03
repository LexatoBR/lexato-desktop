/**
 * Testes de propriedade (PBT) para a conversão defensiva de chunks do ReadStream.
 *
 * Gera chunks aleatórios (Buffer e string) e verifica que a conversão
 * `Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)` sempre produz
 * um Buffer com conteúdo idêntico ao original.
 *
 * Valida: Requisitos 2.1, 3.2
 * @see design.md — Propriedade 2: Preservation
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';

/**
 * Conversão defensiva extraída do callback `nodeStream.on('data', ...)`.
 * Garante que o chunk enfileirado no ReadableStream é sempre Buffer.
 *
 * @param chunk - Dado recebido do evento `data` do ReadStream (string ou Buffer)
 * @returns Buffer com o conteúdo do chunk original
 */
function toBuffer(chunk: string | Buffer): Buffer {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}

describe('PBT: Conversão defensiva de chunk para Buffer', () => {
  /**
   * Validates: Requirements 2.1, 3.2
   *
   * Para qualquer Buffer aleatório, a conversão produz Buffer
   * com bytes idênticos ao original.
   */
  it('para qualquer Buffer aleatório, a conversão preserva bytes idênticos', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 0, maxLength: 1024 }),
        (bytes) => {
          const input = Buffer.from(bytes);
          const result = toBuffer(input);

          expect(Buffer.isBuffer(result)).toBe(true);
          expect(result.equals(input)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  /**
   * Validates: Requirements 2.1, 3.2
   *
   * Para qualquer string aleatória, a conversão produz Buffer
   * cujo toString() é idêntico à string original.
   */
  it('para qualquer string aleatória, a conversão produz Buffer cujo toString() é idêntico', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 512 }),
        (input) => {
          const result = toBuffer(input);

          expect(Buffer.isBuffer(result)).toBe(true);
          expect(result.toString()).toBe(input);
        },
      ),
      { numRuns: 200 },
    );
  });

  /**
   * Validates: Requirements 2.1, 3.2
   *
   * O resultado da conversão é sempre uma instância de Buffer,
   * independentemente de o chunk ser Buffer ou string.
   */
  it('o resultado é sempre uma instância de Buffer (Buffer.isBuffer retorna true)', () => {
    // Gerador que produz tanto Buffer quanto string aleatoriamente
    const chunkArb = fc.oneof(
      fc.uint8Array({ minLength: 0, maxLength: 512 }).map((bytes) => Buffer.from(bytes) as string | Buffer),
      fc.string({ minLength: 0, maxLength: 512 }).map((s) => s as string | Buffer),
    );

    fc.assert(
      fc.property(chunkArb, (chunk) => {
        const result = toBuffer(chunk);
        expect(Buffer.isBuffer(result)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });
});
