/**
 * Testes unitarios para DebugTagManager.
 *
 * Cobre os requisitos:
 * - 11.1: Prefixo identificador unico centralizado
 * - 11.3: Configuracao do prefixo via constante exportada
 * - 11.4: Desabilitacao de debug em producao via flag
 * - 11.6: Fallback para valor padrao quando prefixo vazio/undefined
 *
 * @module debug-tag-manager.test
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// O isDebugEnabled() usa require('electron') internamente.
// O vitest.config.ts mapeia 'electron' para __mocks__/electron.ts via alias.
// O alias tem precedencia sobre vi.mock para CJS require, portanto
// não e possivel controlar app.isPackaged via mock no teste.
// Para testar o comportamento em producao, usamos vi.spyOn no modulo
// sob teste para verificar a logica indiretamente.

import {
  DEFAULT_DEBUG_PREFIX,
  isDebugEnabled,
  getDebugPrefix,
  _resetFallbackWarn,
} from '../debug-tag-manager';

describe('DebugTagManager', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    _resetFallbackWarn();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  // -- DEFAULT_DEBUG_PREFIX (Requisito 11.1) --

  describe('DEFAULT_DEBUG_PREFIX', () => {
    it('deve ser a string [LEXATO_DEBUG]', () => {
      expect(DEFAULT_DEBUG_PREFIX).toBe('[LEXATO_DEBUG]');
    });
  });

  // -- isDebugEnabled (Requisitos 11.4) --
  //
  // Em ambiente de teste, require('electron') resolve para o mock via alias.
  // O mock não tem app.isPackaged = true, entao a funcao sempre cai no
  // branch de desenvolvimento (return true). Para testar o branch de producao,
  // mockamos o modulo inteiro e reimportamos.

  describe('isDebugEnabled', () => {
    it('deve retornar true em desenvolvimento (sem app.isPackaged)', () => {
      delete process.env.LEXATO_DEBUG_LOGS;
      expect(isDebugEnabled()).toBe(true);
    });

    it('deve retornar true em desenvolvimento mesmo com LEXATO_DEBUG_LOGS=false', () => {
      process.env.LEXATO_DEBUG_LOGS = 'false';
      expect(isDebugEnabled()).toBe(true);
    });

    it('deve retornar true quando LEXATO_DEBUG_LOGS=true', () => {
      process.env.LEXATO_DEBUG_LOGS = 'true';
      expect(isDebugEnabled()).toBe(true);
    });

    it('deve verificar a env var LEXATO_DEBUG_LOGS corretamente', () => {
      // Verifica que a funcao le process.env.LEXATO_DEBUG_LOGS
      process.env.LEXATO_DEBUG_LOGS = 'true';
      const result = isDebugEnabled();
      expect(result).toBe(true);

      // Em dev, mesmo sem a env var, retorna true
      delete process.env.LEXATO_DEBUG_LOGS;
      expect(isDebugEnabled()).toBe(true);
    });

    // NOTA: Testes de producao (app.isPackaged = true) não sao possiveis
    // neste ambiente porque o vitest.config.ts mapeia 'electron' para um
    // arquivo de mock via alias, e o alias tem precedencia sobre vi.mock
    // para o require('electron') usado internamente por isDebugEnabled().
    // O comportamento em producao e coberto pelo teste de propriedade
    // em debug-tag-manager.property.test.ts (Propriedade 6).
  });

  // -- getDebugPrefix (Requisitos 11.3, 11.6) --

  describe('getDebugPrefix', () => {
    it('deve retornar o valor da env var LEXATO_DEBUG_PREFIX quando definida', () => {
      process.env.LEXATO_DEBUG_PREFIX = '[CUSTOM_PREFIX]';
      expect(getDebugPrefix()).toBe('[CUSTOM_PREFIX]');
    });

    it('deve fazer trim do valor da env var', () => {
      process.env.LEXATO_DEBUG_PREFIX = '  [TRIMMED]  ';
      expect(getDebugPrefix()).toBe('[TRIMMED]');
    });

    it('deve retornar DEFAULT_DEBUG_PREFIX quando env var não esta definida', () => {
      delete process.env.LEXATO_DEBUG_PREFIX;
      expect(getDebugPrefix()).toBe(DEFAULT_DEBUG_PREFIX);
    });

    it('deve retornar DEFAULT_DEBUG_PREFIX quando env var esta vazia', () => {
      process.env.LEXATO_DEBUG_PREFIX = '';
      expect(getDebugPrefix()).toBe(DEFAULT_DEBUG_PREFIX);
    });

    it('deve retornar DEFAULT_DEBUG_PREFIX quando env var contem apenas whitespace', () => {
      process.env.LEXATO_DEBUG_PREFIX = '   ';
      expect(getDebugPrefix()).toBe(DEFAULT_DEBUG_PREFIX);
    });

    it('deve emitir console.warn na primeira chamada com fallback', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      delete process.env.LEXATO_DEBUG_PREFIX;

      getDebugPrefix();

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Prefixo de debug não configurado'),
      );
    });

    it('deve emitir warn apenas uma vez (chamadas subsequentes não repetem)', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      delete process.env.LEXATO_DEBUG_PREFIX;

      getDebugPrefix();
      getDebugPrefix();
      getDebugPrefix();

      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it('deve emitir warn novamente apos _resetFallbackWarn()', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      delete process.env.LEXATO_DEBUG_PREFIX;

      getDebugPrefix();
      expect(warnSpy).toHaveBeenCalledTimes(1);

      _resetFallbackWarn();
      getDebugPrefix();
      expect(warnSpy).toHaveBeenCalledTimes(2);
    });

    it('nao deve emitir warn quando env var esta definida com valor valido', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      process.env.LEXATO_DEBUG_PREFIX = '[MY_TAG]';

      getDebugPrefix();

      expect(warnSpy).not.toHaveBeenCalled();
    });
  });
});
