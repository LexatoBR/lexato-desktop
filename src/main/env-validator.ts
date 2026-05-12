/**
 * Validador de variáveis de ambiente para o Lexato Desktop.
 *
 * Após a migração para esbuild, as variáveis obrigatórias são injetadas
 * como literais string via `define` em tempo de build. Referências como
 * `process.env.SUPABASE_URL` se tornam o valor literal no código gerado.
 * Se a variável não existia no ambiente de build, o esbuild injeta a
 * string `"undefined"` (literal), que este validador detecta como ausente.
 *
 * Variáveis opcionais continuam sendo lidas de `process.env` em runtime.
 *
 * Em produção (`app.isPackaged`), encerra o processo com código 1 se
 * houver variáveis ausentes. Em desenvolvimento, emite warnings no logger
 * sem interromper a execução.
 *
 * @module env-validator
 * @see Requisitos 5.1, 5.2, 5.3
 */

import { app } from 'electron';
import { createLogger } from './logger';

const logger = createLogger('EnvValidator');

/** Schema de variáveis de ambiente esperadas pela aplicação */
export const EnvSchema = {
  /** Variáveis obrigatórias — ausência impede execução em produção */
  required: ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'LEXATO_API_URL'] as const,
  /** Variáveis opcionais — ausência gera apenas warning */
  optional: ['LEXATO_LOG_LEVEL', 'LEXATO_BLACKLIST_URL'] as const,
};

/** Resultado da validação de variáveis de ambiente */
export interface EnvValidationResult {
  /** true se todas as variáveis obrigatórias estão presentes e não vazias */
  valid: boolean;
  /** Lista de nomes das variáveis obrigatórias ausentes ou vazias */
  missing: string[];
}

/**
 * Verifica se um valor de variável de ambiente é inválido.
 *
 * Um valor é considerado inválido quando:
 * - É `undefined` (variável não definida em runtime)
 * - É a string literal `"undefined"` (variável não existia no ambiente de build,
 *   e o esbuild injetou `JSON.stringify(undefined)` que resulta em `"undefined"`)
 * - É uma string vazia (`""`)
 * - Contém apenas whitespace (`"   "`)
 *
 * @param value - Valor da variável a ser verificado
 * @returns `true` se o valor é inválido (ausente, vazio ou "undefined")
 */
export function isInvalidEnvValue(value: string | undefined): boolean {
  if (!value) return true;
  if (value === 'undefined') return true;
  if (value.trim() === '') return true;
  return false;
}

/**
 * Valida as variáveis de ambiente obrigatórias e opcionais.
 *
 * Após a migração para esbuild, as variáveis obrigatórias são injetadas
 * como literais string via `define`. O validador verifica se os valores
 * resultantes são não vazios, não `"undefined"` (string literal) e não
 * compostos apenas de whitespace.
 *
 * Variáveis opcionais continuam sendo lidas de `process.env` em runtime,
 * emitindo warnings informativos quando ausentes.
 *
 * Em produção (`app.isPackaged`), encerra o processo com `process.exit(1)`
 * listando as variáveis ausentes. Em desenvolvimento, emite `logger.warn()`
 * para cada variável ausente sem interromper a execução.
 *
 * @returns Resultado com flag `valid` e lista `missing` para testabilidade
 */
export function validateEnvironment(): EnvValidationResult {
  const missing: string[] = [];

  // Variáveis obrigatórias — injetadas via define em build-time.
  // IMPORTANTE: o esbuild `define` só substitui acessos estáticos como
  // `process.env.SUPABASE_URL`. Acessos dinâmicos como `process.env[varName]`
  // NÃO são substituídos e retornam undefined no app empacotado.
  // Por isso, cada variável é verificada com acesso direto (estático).
  const requiredValues: Record<string, string | undefined> = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    LEXATO_API_URL: process.env.LEXATO_API_URL,
  };

  for (const varName of EnvSchema.required) {
    const value = requiredValues[varName];
    if (isInvalidEnvValue(value)) {
      missing.push(varName);
    }
  }

  // Verificar opcionais apenas para emitir informacoes quando relevantes
  // Variáveis opcionais são lidas de process.env em runtime (não injetadas).
  // Em produção (app empacotado), process.env nao recebe essas variaveis,
  // entao ausencia e o estado normal — nao vale emitir warning.
  if (!app.isPackaged) {
    for (const varName of EnvSchema.optional) {
      const value = process.env[varName];
      if (!value || value.trim() === '') {
        logger.debug(`Variável opcional ausente (dev): ${varName}`);
      }
    }
  }

  if (missing.length > 0) {
    if (app.isPackaged) {
      logger.error(
        `Variáveis de ambiente obrigatórias ausentes: ${missing.join(', ')}. ` +
        'A aplicação não pode iniciar sem essas configurações.',
      );
      process.exit(1);
    } else {
      for (const varName of missing) {
        logger.warn(`Variável obrigatória ausente (dev): ${varName}`);
      }
    }
  }

  return { valid: missing.length === 0, missing };
}
