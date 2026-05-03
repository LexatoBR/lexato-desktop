/**
 * Testes unitários para o módulo retry-utils.
 *
 * Valida o comportamento da função `withRetry` com backoff exponencial:
 * - Sucesso na primeira tentativa
 * - Sucesso após falhas intermediárias
 * - Esgotamento de tentativas (lança último erro)
 * - Cálculo de delay com backoff exponencial
 * - Callback onRetry chamado corretamente
 *
 * @see Requisito 1.4
 */
import { describe, it, expect, vi } from 'vitest';
import { withRetry, calculateDelay } from '../retry-utils';
import type { RetryOptions } from '../retry-utils';

// ─── Configuração com delays mínimos para testes rápidos ────────

const fastOptions: RetryOptions = {
  maxRetries: 3,
  baseDelayMs: 1,
  maxDelayMs: 10,
};

describe('retry-utils', () => {
  // ─── withRetry ──────────────────────────────────────────────

  describe('withRetry', () => {
    it('deve retornar resultado na primeira tentativa quando a função tem sucesso', async () => {
      const fn = vi.fn().mockResolvedValue('sucesso');

      const result = await withRetry(fn, fastOptions);

      expect(result).toBe('sucesso');
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('deve retornar resultado após falhas intermediárias', async () => {
      const fn = vi.fn()
        .mockRejectedValueOnce(new Error('falha 1'))
        .mockRejectedValueOnce(new Error('falha 2'))
        .mockResolvedValue('sucesso após retry');

      const result = await withRetry(fn, fastOptions);

      expect(result).toBe('sucesso após retry');
      expect(fn).toHaveBeenCalledTimes(3);
    });

    it('deve lançar último erro quando todas as tentativas falham', async () => {
      const fn = vi.fn()
        .mockRejectedValueOnce(new Error('falha 1'))
        .mockRejectedValueOnce(new Error('falha 2'))
        .mockRejectedValueOnce(new Error('falha 3'))
        .mockRejectedValueOnce(new Error('falha final'));

      await expect(withRetry(fn, fastOptions)).rejects.toThrow('falha final');
      expect(fn).toHaveBeenCalledTimes(4); // 1 inicial + 3 retries
    });

    it('deve chamar onRetry antes de cada re-tentativa', async () => {
      const fn = vi.fn()
        .mockRejectedValueOnce(new Error('falha 1'))
        .mockRejectedValueOnce(new Error('falha 2'))
        .mockResolvedValue('sucesso');

      const onRetry = vi.fn();

      await withRetry(fn, fastOptions, onRetry);

      expect(onRetry).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenNthCalledWith(1, 1, expect.any(Error));
      expect(onRetry).toHaveBeenNthCalledWith(2, 2, expect.any(Error));
    });

    it('deve converter erros não-Error em Error', async () => {
      const fn = vi.fn()
        .mockRejectedValueOnce('string de erro')
        .mockRejectedValueOnce(42)
        .mockResolvedValue('sucesso');

      const onRetry = vi.fn();

      await withRetry(fn, fastOptions, onRetry);

      // onRetry recebe instâncias de Error mesmo para erros não-Error
      expect(onRetry.mock.calls[0][1]).toBeInstanceOf(Error);
      expect(onRetry.mock.calls[1][1]).toBeInstanceOf(Error);
    });

    it('deve funcionar com maxRetries: 0 (sem retry)', async () => {
      const fn = vi.fn().mockRejectedValue(new Error('falha imediata'));

      await expect(
        withRetry(fn, { ...fastOptions, maxRetries: 0 }),
      ).rejects.toThrow('falha imediata');

      expect(fn).toHaveBeenCalledTimes(1);
    });
  });

  // ─── calculateDelay ─────────────────────────────────────────

  describe('calculateDelay', () => {
    it('deve calcular delay exponencial para tentativa 0', () => {
      // Mock Math.random para jitter previsível
      vi.spyOn(Math, 'random').mockReturnValue(0);

      const delay = calculateDelay(0, { baseDelayMs: 100, maxDelayMs: 5000 });

      // 100 * 2^0 = 100, jitter = 0
      expect(delay).toBe(100);
    });

    it('deve calcular delay exponencial para tentativa 1', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);

      const delay = calculateDelay(1, { baseDelayMs: 100, maxDelayMs: 5000 });

      // 100 * 2^1 = 200, jitter = 0
      expect(delay).toBe(200);
    });

    it('deve calcular delay exponencial para tentativa 2', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);

      const delay = calculateDelay(2, { baseDelayMs: 100, maxDelayMs: 5000 });

      // 100 * 2^2 = 400, jitter = 0
      expect(delay).toBe(400);
    });

    it('deve respeitar maxDelayMs como teto', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);

      const delay = calculateDelay(10, { baseDelayMs: 1000, maxDelayMs: 5000 });

      // 1000 * 2^10 = 1024000, mas capped em 5000. Jitter = 0
      expect(delay).toBe(5000);
    });

    it('deve adicionar jitter ao delay', () => {
      // Jitter = 25% do delay base quando random = 1
      vi.spyOn(Math, 'random').mockReturnValue(1);

      const delay = calculateDelay(0, { baseDelayMs: 100, maxDelayMs: 5000 });

      // 100 + (100 * 0.25 * 1) = 125
      expect(delay).toBe(125);
    });

    it('deve manter jitter proporcional ao delay capped', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);

      const delay = calculateDelay(10, { baseDelayMs: 1000, maxDelayMs: 5000 });

      // capped = 5000, jitter = 5000 * 0.25 * 0.5 = 625
      expect(delay).toBe(5625);
    });
  });
});
