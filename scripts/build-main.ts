/**
 * Script de build do main process do Lexato Desktop via esbuild.
 *
 * Substitui o build anterior com `tsc -p tsconfig.main.json` por um bundle
 * único otimizado via esbuild, com injeção de variáveis de ambiente
 * obrigatórias em tempo de build via `define`.
 *
 * Fluxo:
 * 1. Determina o modo (produção vs desenvolvimento) via NODE_ENV
 * 2. Carrega variáveis de ambiente (process.env em CI, .env local em dev)
 * 3. Valida variáveis obrigatórias (falha em produção se ausentes)
 * 4. Executa esbuild para o bundle principal (main.ts)
 * 5. Executa esbuild para o worker thread (hash-worker-thread.ts)
 * 6. Valida saída e exibe métricas
 *
 * Executado via: `tsx scripts/build-main.ts`
 *
 * @module build-main
 * @see Requisitos 1.1–1.10, 2.1–2.6, 6.1–6.4, 9.1–9.4, 11.1–11.6
 */

import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';

/** Variáveis obrigatórias que devem ser injetadas via define */
const REQUIRED_ENV_VARS = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'LEXATO_API_URL',
  'LEXATO_UPDATE_URL',
] as const;

/**
 * Variáveis opcionais — NÃO injetadas no define.
 * Lidas em runtime via process.env para configuração local do usuário.
 */
const OPTIONAL_ENV_VARS = [
  'LEXATO_LOG_LEVEL',
  'LEXATO_BLACKLIST_URL',
] as const;

/**
 * Configuração exportada do esbuild para o bundle principal.
 * Exportada para permitir testes unitários da configuração.
 */
export interface BuildMainConfig {
  /** Entry point do main process */
  entryPoint: string;
  /** Arquivo de saída do bundle */
  outfile: string;
  /** Mapa de substituições para injeção de variáveis */
  define: Record<string, string>;
  /**
   * Módulos externos — não incluídos no bundle:
   * - electron: fornecido pelo runtime do Electron
   * - sharp: binários nativos, resolvido em runtime
   */
  external: string[];
  /** Plataforma Node.js — externaliza builtins automaticamente */
  platform: 'node';
  /** Target ES2022 — compatível com Electron 40 (Chromium 134) */
  target: string;
  /** CommonJS — formato esperado pelo Electron no main process */
  format: 'cjs';
  /** Empacota todas as dependências locais e workspace */
  bundle: boolean;
  /** Source maps para debugging e stack traces */
  sourcemap: boolean;
  /** Metadados do bundle para análise de dependências */
  metafile: boolean;
}

/**
 * Constrói o Define Map para injeção de variáveis de ambiente via esbuild.
 *
 * Para cada variável obrigatória presente e não vazia no objeto `env`,
 * cria uma entrada `process.env.<NOME>` com o valor envolvido em
 * `JSON.stringify()` para garantir que seja um literal string válido
 * no código JavaScript gerado.
 *
 * Variáveis opcionais (LEXATO_LOG_LEVEL, LEXATO_BLACKLIST_URL) nunca
 * são incluídas no Define Map — são lidas em runtime via process.env.
 *
 * @param env - Objeto com variáveis de ambiente disponíveis
 * @param isProduction - Se true, exige todas as variáveis obrigatórias
 * @returns Objeto com o Define Map e lista de variáveis ausentes
 */
export function buildDefineMap(
  env: Record<string, string | undefined>,
  isProduction: boolean,
): { defineMap: Record<string, string>; missing: string[] } {
  const defineMap: Record<string, string> = {};
  const missing: string[] = [];

  for (const varName of REQUIRED_ENV_VARS) {
    const value = env[varName];

    if (!value || value.trim() === '') {
      missing.push(varName);
      continue;
    }

    // JSON.stringify garante que o valor seja um literal string válido
    // no código JavaScript gerado pelo esbuild
    defineMap[`process.env.${varName}`] = JSON.stringify(value);
  }

  return { defineMap, missing };
}

/**
 * Constrói a configuração completa do esbuild para o bundle principal.
 *
 * Configura o esbuild com as opções otimizadas para o main process
 * do Electron 40: CommonJS, ES2022, Node.js platform, com source maps
 * e metadados para análise.
 *
 * @param defineMap - Mapa de substituições gerado por `buildDefineMap`
 * @returns Configuração tipada do esbuild para o bundle principal
 */
export function createBuildConfig(
  defineMap: Record<string, string>,
): BuildMainConfig {
  return {
    /** Entry point do main process */
    entryPoint: 'src/main/main.ts',

    /** Arquivo de saída único — simplifica empacotamento */
    outfile: 'dist/main/main.js',

    /** Injeção de variáveis de ambiente em tempo de build */
    define: defineMap,

    /**
     * Módulos externos — não incluídos no bundle:
     * - electron: fornecido pelo runtime do Electron
     * - sharp: binários nativos, resolvido em runtime pelo Node.js do Electron
     *
     * NOTA: electron-updater é incluído no bundle (não é external) para
     * garantir que esteja disponível em runtime independente da resolução
     * de node_modules pelo electron-builder. Isso evita "Cannot find module
     * 'electron-updater'" em builds com pnpm onde o hoisting pode variar.
     *
     * NOTA: @lexato/shared-config é incluído no bundle (não é external) porque
     * o pacote é ESM-only ("type": "module") e o main process do Electron usa
     * CommonJS. O esbuild converte ESM -> CJS durante o bundling, evitando
     * ERR_PACKAGE_PATH_NOT_EXPORTED em runtime.
     *
     * Módulos nativos do Node.js (path, fs, os, crypto, etc.) são
     * externalizados automaticamente por `platform: 'node'`.
     */
    external: ['electron', 'sharp'],

    /** Plataforma Node.js — externaliza builtins automaticamente */
    platform: 'node',

    /** Target ES2022 — compatível com Electron 40 (Chromium 134) */
    target: 'es2022',

    /** CommonJS — formato esperado pelo Electron no main process */
    format: 'cjs',

    /** Empacota todas as dependências locais e workspace */
    bundle: true,

    /** Source maps para debugging e stack traces em produção */
    sourcemap: true,

    /** Metadados do bundle para análise de dependências incluídas */
    metafile: true,
  };
}

/**
 * Formata tamanho em bytes para exibição legível (KB ou MB).
 *
 * @param bytes - Tamanho em bytes
 * @returns String formatada (ex: "1.23 MB", "456.78 KB")
 */
function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / 1024).toFixed(2)} KB`;
}

/** Limite de tamanho do bundle para emissão de warning (5 MB) */
const BUNDLE_SIZE_WARNING_THRESHOLD = 5 * 1024 * 1024;

/**
 * Executa o build completo do main process: bundle principal + worker thread.
 *
 * Orquestra todo o fluxo de build:
 * 1. Determina modo (produção/desenvolvimento) via NODE_ENV
 * 2. Em desenvolvimento, carrega .env local via dotenv
 * 3. Valida variáveis obrigatórias
 * 4. Executa esbuild para main.ts (bundle principal)
 * 5. Executa esbuild para hash-worker-thread.ts (worker separado)
 * 6. Valida que os arquivos de saída existem
 * 7. Exibe métricas (tamanho, externals, warnings)
 *
 * Em produção (NODE_ENV=production), encerra com código 1 se variáveis
 * obrigatórias estiverem ausentes. Em desenvolvimento, emite aviso e
 * continua sem injeção se o .env não existir.
 */
export async function buildMain(): Promise<void> {
  const startTime = Date.now();
  const isProduction = process.env.NODE_ENV === 'production';

  console.log(`\n[build-main] Modo: ${isProduction ? 'produção' : 'desenvolvimento'}`);

  // --- Carregamento de variáveis de ambiente ---
  let env: Record<string, string | undefined> = { ...process.env };

  if (!isProduction) {
    // Em desenvolvimento, tenta carregar .env local via dotenv
    const envPath = path.resolve(process.cwd(), '.env');

    if (fs.existsSync(envPath)) {
      // dotenv já está em devDependencies — importação dinâmica para
      // não incluir no bundle de produção
      const dotenv = await import('dotenv');
      const result = dotenv.config({ path: envPath });

      if (result.parsed) {
        // Mescla variáveis do .env com as do ambiente (sem sobrescrever)
        env = { ...result.parsed, ...process.env };
        console.log(`[build-main] Variáveis carregadas de .env (${Object.keys(result.parsed).length} variáveis)`);
      }
    } else {
      console.warn('[build-main] AVISO: Arquivo .env não encontrado. Continuando sem injeção de variáveis.');
    }
  }

  // --- Validação de variáveis obrigatórias ---
  const { defineMap, missing } = buildDefineMap(env, isProduction);

  if (missing.length > 0) {
    if (isProduction) {
      console.error(
        `[build-main] ERRO: Variáveis obrigatórias ausentes: ${missing.join(', ')}\n` +
        'O build de produção exige todas as variáveis obrigatórias definidas.',
      );
      process.exit(1);
    } else {
      console.warn(
        `[build-main] AVISO: Variáveis ausentes em dev: ${missing.join(', ')}. ` +
        'O build continuará sem injeção dessas variáveis.',
      );
    }
  }

  // --- Build do bundle principal (main.ts) ---
  const config = createBuildConfig(defineMap);

  console.log('[build-main] Compilando bundle principal (main.ts)...');

  const mainResult = await esbuild.build({
    entryPoints: [config.entryPoint],
    outfile: config.outfile,
    bundle: config.bundle,
    platform: config.platform,
    target: config.target,
    format: config.format,
    external: config.external,
    sourcemap: config.sourcemap,
    metafile: config.metafile,
    define: config.define,
    /**
     * Log level — mostra warnings do esbuild (ex: dynamic require não resolvido).
     * Não confundir com LEXATO_LOG_LEVEL da aplicação.
     */
    logLevel: 'warning',
  });

  // --- Build do worker thread (hash-worker-thread.ts) ---
  const workerEntryPoint = 'src/main/hash-worker-thread.ts';
  const workerOutfile = 'dist/main/hash-worker-thread.js';
  let workerBundleSize = 0;

  if (fs.existsSync(workerEntryPoint)) {
    console.log('[build-main] Compilando worker thread (hash-worker-thread.ts)...');

    const workerResult = await esbuild.build({
      /** Entry point do worker thread — executa em thread separada */
      entryPoints: [workerEntryPoint],
      /** Arquivo de saída independente no mesmo diretório do bundle principal */
      outfile: workerOutfile,
      /** Empacota dependências (hash-wasm com WebAssembly inline) */
      bundle: true,
      /** Plataforma Node.js — externaliza builtins automaticamente */
      platform: 'node',
      /** Target ES2022 — compatível com Electron 40 */
      target: 'es2022',
      /** CommonJS — formato esperado pelo Worker Thread do Node.js */
      format: 'cjs',
      /**
       * worker_threads é externalizado porque é um módulo nativo do Node.js
       * usado pelo próprio worker para comunicação com o thread principal.
       */
      external: ['worker_threads'],
      /** Source maps para debugging do worker thread */
      sourcemap: true,
      /** Log level — mostra warnings do esbuild */
      logLevel: 'warning',
    });

    // Obtém tamanho do worker
    if (fs.existsSync(workerOutfile)) {
      workerBundleSize = fs.statSync(workerOutfile).size;
    }
  } else {
    console.warn('[build-main] AVISO: hash-worker-thread.ts não encontrado. Pulando build do worker.');
  }

  // --- Validação da saída ---
  if (!fs.existsSync(config.outfile)) {
    console.error(`[build-main] ERRO: Arquivo de saída não gerado: ${config.outfile}`);
    process.exit(1);
  }

  if (workerEntryPoint && fs.existsSync(workerEntryPoint) && !fs.existsSync(workerOutfile)) {
    console.error(`[build-main] ERRO: Arquivo de saída do worker não gerado: ${workerOutfile}`);
    process.exit(1);
  }

  // --- Métricas ---
  const mainBundleSize = fs.statSync(config.outfile).size;
  const buildTimeMs = Date.now() - startTime;

  console.log('\n[build-main] Build concluído com sucesso!');
  console.log(`  Tempo de build: ${buildTimeMs}ms`);
  console.log(`  Bundle principal: ${config.outfile} (${formatSize(mainBundleSize)})`);

  if (workerBundleSize > 0) {
    console.log(`  Worker thread: ${workerOutfile} (${formatSize(workerBundleSize)})`);
  }

  console.log(`  Externals: ${config.external.join(', ')}`);
  console.log(`  Define Map: ${Object.keys(defineMap).length} variáveis injetadas`);

  // Warning se o bundle principal exceder 5 MB
  if (mainBundleSize > BUNDLE_SIZE_WARNING_THRESHOLD) {
    console.warn(
      `\n[build-main] AVISO: Bundle principal excede 5 MB (${formatSize(mainBundleSize)}). ` +
      'Isso pode impactar o tempo de startup da aplicação.',
    );
  }

  console.log('');
}

// Executa o build quando chamado diretamente via tsx.
// A guarda evita execução automática durante testes (vitest define process.env.VITEST).
if (!process.env.VITEST) {
  buildMain().catch((err) => {
    console.error('[build-main] Erro fatal durante o build:', err);
    process.exit(1);
  });
}
