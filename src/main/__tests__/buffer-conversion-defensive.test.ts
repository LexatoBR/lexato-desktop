/**
 * Testes unitários para a conversão defensiva de chunks do ReadStream.
 *
 * Verifica que a lógica `Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)`
 * produz sempre um Buffer com conteúdo idêntico ao original, independentemente
 * de o chunk ser Buffer ou string.
 *
 * Valida: Requisitos 2.1, 3.2
 * @see design.md — Implementação da Correção
 */
import { describe, it, expect } from 'vitest';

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

describe('Conversão defensiva de chunk para Buffer', () => {
  it('Buffer de entrada produz Buffer idêntico (mesma referência)', () => {
    const input = Buffer.from('dados binários de teste');
    const result = toBuffer(input);

    expect(Buffer.isBuffer(result)).toBe(true);
    // Quando a entrada já é Buffer, a referência deve ser a mesma (sem cópia)
    expect(result).toBe(input);
    expect(result.equals(input)).toBe(true);
  });

  it('String de entrada produz Buffer com conteúdo idêntico', () => {
    const input = 'texto convertido para buffer';
    const result = toBuffer(input);

    expect(Buffer.isBuffer(result)).toBe(true);
    expect(result.toString()).toBe(input);
  });

  it('String vazia produz Buffer vazio', () => {
    const result = toBuffer('');

    expect(Buffer.isBuffer(result)).toBe(true);
    expect(result.length).toBe(0);
    expect(result.toString()).toBe('');
  });

  it('Buffer vazio produz Buffer vazio', () => {
    const input = Buffer.alloc(0);
    const result = toBuffer(input);

    expect(Buffer.isBuffer(result)).toBe(true);
    expect(result.length).toBe(0);
    expect(result).toBe(input);
  });
});
