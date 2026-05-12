/**
 * Testes de propriedade e unitários para o script de build do main process.
 *
 * Cobre as propriedades de corretude definidas no design:
 * - Propriedade 1: Round-trip do Define Map para variáveis obrigatórias
 * - Propriedade 2: Detecção exata de variáveis ausentes em produção
 * - Propriedade 3: Variáveis opcionais nunca são injetadas no Define Map
 * - Testes unitários para createBuildConfig
 *
 * @module build-main.test
 * @see design.md — Propriedades de Corretude 1, 2, 3
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { buildDefineMap, createBuildConfig } from '../../../scripts/build-main';

// -- Constantes auxiliares --

/** Nomes das variáveis obrigatórias */
const REQUIRED_VARS = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'LEXATO_API_URL',
  'LEXATO_UPDATE_URL',
] as const;

/** Nomes das variáveis opcionais */
const OPTIONAL_VARS = [
  'LEXATO_LOG_LEVEL',
  'LEXATO_BLACKLIST_URL',
] as const;

// -- Geradores auxiliares --

/**
 * Gera uma URL aleatória com protocolo https e domínio válido.
 * Simula valores típicos de SUPABASE_URL e LEXATO_API_URL.
 */
const urlArb = fc
  .tuple(
    fc.string({ minLength: 3, maxLength: 20 }).map((s) =>
      s.replace(/[^a-z0-9]/gi, 'a').toLowerCase(),
    ),
    fc.constantFrom('.com', '.com.br', '.io', '.dev', '.app'),
    fc.option(
      fc.string({ minLength: 1, maxLength: 30 }).map((s) =>
        s.replace(/[^a-z0-9\-/]/gi, 'x').toLowerCase(),
      ),
      { nil: undefined },
    ),
  )
  .map(([domain, tld, path]) =>
    `https://${domain}${tld}${path ? `/${path}` : ''}`,
  );

/**
 * Gera strings semelhantes a JWT (header.payload.signature) com caracteres base64.
 * Simula valores típicos de SUPABASE_ANON_KEY.
 */
const jwtLikeArb = fc
  .tuple(
    fc.string({ minLength: 10, maxLength: 50 }).map((s) =>
      s.replace(/[^A-Za-z0-9\-_]/g, 'A'),
    ),
    fc.string({ minLength: 10, maxLength: 80 }).map((s) =>
      s.replace(/[^A-Za-z0-9\-_]/g, 'B'),
    ),
    fc.string({ minLength: 10, maxLength: 50 }).map((s) =>
      s.replace(/[^A-Za-z0-9\-_]/g, 'C'),
    ),
  )
  .map(([header, payload, sig]) => `${header}.${payload}.${sig}`);

/**
 * Gera strings com caracteres especiais que podem aparecer em valores de ambiente.
 * Inclui aspas, barras, espaços e caracteres unicode.
 */
const specialCharsArb = fc
  .string({ minLength: 1, maxLength: 100 })
  .filter((s) => s.trim().length > 0);

/**
 * Gera um valor não vazio para variáveis de ambiente, alternando entre
 * URLs, JWT-like strings e strings com caracteres especiais.
 */
const nonEmptyEnvValueArb = fc.oneof(urlArb, jwtLikeArb, specialCharsArb);

// -- Testes de Propriedade --

describe('buildDefineMap — Testes de Propriedade', () => {
  /**
   * Propriedade 1: Round-trip do Define Map para variáveis obrigatórias
   *
   * Para qualquer conjunto de valores não vazios atribuídos às variáveis
   * obrigatórias, `buildDefineMap` deve produzir um Define Map onde cada
   * variável possui entrada `process.env.<NOME>` e o valor, quando parseado
   * via `JSON.parse`, retorna exatamente o valor original.
   *
   * **Valida: Requisitos 2.1, 2.2, 2.3, 2.6, 12.2**
   */
  it('Propriedade 1: round-trip — JSON.parse do valor no Define Map retorna o valor original', () => {
    fc.assert(
      fc.property(
        nonEmptyEnvValueArb,
        nonEmptyEnvValueArb,
        nonEmptyEnvValueArb,
        nonEmptyEnvValueArb,
        (supabaseUrl, supabaseAnonKey, lexatoApiUrl, lexatoUpdateUrl) => {
          const env: Record<string, string | undefined> = {
            SUPABASE_URL: supabaseUrl,
            SUPABASE_ANON_KEY: supabaseAnonKey,
            LEXATO_API_URL: lexatoApiUrl,
            LEXATO_UPDATE_URL: lexatoUpdateUrl,
          };

          const { defineMap, missing } = buildDefineMap(env, true);

          // Nenhuma variável deve estar ausente
          expect(missing).toEqual([]);

          // Cada variável obrigatória deve ter entrada no Define Map
          for (const varName of REQUIRED_VARS) {
            const key = `process.env.${varName}`;
            expect(defineMap).toHaveProperty(key);

            // O valor parseado via JSON.parse deve retornar exatamente o original
            const parsed = JSON.parse(defineMap[key]);
            expect(parsed).toBe(env[varName]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 2: Detecção exata de variáveis ausentes em produção
   *
   * Para qualquer subconjunto de variáveis obrigatórias onde pelo menos uma
   * está ausente ou vazia, `buildDefineMap` em modo produção deve retornar
   * lista `missing` contendo exatamente os nomes das variáveis ausentes.
   *
   * **Valida: Requisitos 2.4, 7.3**
   */
  it('Propriedade 2: detecção exata de variáveis ausentes em produção', () => {
    /**
     * Gera um estado para cada variável: presente (valor não vazio) ou
     * ausente (undefined, string vazia, ou apenas whitespace).
     */
    const varStateArb = fc.record({
      SUPABASE_URL: fc.oneof(
        nonEmptyEnvValueArb.map((v) => ({
          present: true as const,
          value: v as string | undefined,
        })),
        fc.constantFrom(
          { present: false as const, value: undefined as string | undefined },
          { present: false as const, value: '' as string | undefined },
          { present: false as const, value: '   ' as string | undefined },
        ),
      ),
      SUPABASE_ANON_KEY: fc.oneof(
        nonEmptyEnvValueArb.map((v) => ({
          present: true as const,
          value: v as string | undefined,
        })),
        fc.constantFrom(
          { present: false as const, value: undefined as string | undefined },
          { present: false as const, value: '' as string | undefined },
          { present: false as const, value: '   ' as string | undefined },
        ),
      ),
      LEXATO_API_URL: fc.oneof(
        nonEmptyEnvValueArb.map((v) => ({
          present: true as const,
          value: v as string | undefined,
        })),
        fc.constantFrom(
          { present: false as const, value: undefined as string | undefined },
          { present: false as const, value: '' as string | undefined },
          { present: false as const, value: '   ' as string | undefined },
        ),
      ),
      LEXATO_UPDATE_URL: fc.oneof(
        nonEmptyEnvValueArb.map((v) => ({
          present: true as const,
          value: v as string | undefined,
        })),
        fc.constantFrom(
          { present: false as const, value: undefined as string | undefined },
          { present: false as const, value: '' as string | undefined },
          { present: false as const, value: '   ' as string | undefined },
        ),
      ),
    });

    fc.assert(
      fc.property(
        varStateArb.filter((states) => {
          // Pelo menos uma variável deve estar ausente
          return Object.values(states).some((s) => !s.present);
        }),
        (states) => {
          const env: Record<string, string | undefined> = {};
          const expectedMissing: string[] = [];

          for (const varName of REQUIRED_VARS) {
            const state = states[varName];
            env[varName] = state.value;

            if (!state.present) {
              expectedMissing.push(varName);
            }
          }

          const { missing } = buildDefineMap(env, true);

          // A lista de ausentes deve conter exatamente as variáveis esperadas
          expect([...missing].sort()).toEqual([...expectedMissing].sort());
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * Propriedade 3: Variáveis opcionais nunca são injetadas no Define Map
   *
   * Para qualquer configuração de variáveis de ambiente (incluindo cenários
   * onde variáveis opcionais estão definidas), o Define Map nunca deve conter
   * entradas para `process.env.LEXATO_LOG_LEVEL` nem
   * `process.env.LEXATO_BLACKLIST_URL`.
   *
   * **Valida: Requisito 2.5**
   */
  it('Propriedade 3: variáveis opcionais nunca aparecem no Define Map', () => {
    fc.assert(
      fc.property(
        // Valores para variáveis obrigatórias (podem estar presentes ou não)
        fc.option(nonEmptyEnvValueArb, { nil: undefined }),
        fc.option(nonEmptyEnvValueArb, { nil: undefined }),
        fc.option(nonEmptyEnvValueArb, { nil: undefined }),
        fc.option(nonEmptyEnvValueArb, { nil: undefined }),
        // Valores para variáveis opcionais (podem estar presentes ou não)
        fc.option(nonEmptyEnvValueArb, { nil: undefined }),
        fc.option(nonEmptyEnvValueArb, { nil: undefined }),
        // Modo produção ou desenvolvimento
        fc.boolean(),
        (
          supabaseUrl,
          supabaseAnonKey,
          lexatoApiUrl,
          lexatoUpdateUrl,
          logLevel,
          blacklistUrl,
          isProduction,
        ) => {
          const env: Record<string, string | undefined> = {
            SUPABASE_URL: supabaseUrl,
            SUPABASE_ANON_KEY: supabaseAnonKey,
            LEXATO_API_URL: lexatoApiUrl,
            LEXATO_UPDATE_URL: lexatoUpdateUrl,
            LEXATO_LOG_LEVEL: logLevel,
            LEXATO_BLACKLIST_URL: blacklistUrl,
          };

          const { defineMap } = buildDefineMap(env, isProduction);

          // Variáveis opcionais NUNCA devem aparecer no Define Map
          for (const optVar of OPTIONAL_VARS) {
            expect(defineMap).not.toHaveProperty(`process.env.${optVar}`);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// -- Testes Unitários --

describe('buildDefineMap — LEXATO_UPDATE_URL', () => {
  /**
   * Verifica que `LEXATO_UPDATE_URL` é incluída no define map quando presente
   * no objeto de variáveis de ambiente.
   *
   * **Valida: Requirements 2.3**
   */
  it('deve incluir LEXATO_UPDATE_URL no define map quando presente', () => {
    const env: Record<string, string | undefined> = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig',
      LEXATO_API_URL: 'https://your-api-gateway.example.com',
      LEXATO_UPDATE_URL: 'https://your-update-domain.example.com/desktop/',
    };

    const { defineMap, missing } = buildDefineMap(env, true);

    expect(defineMap).toHaveProperty('process.env.LEXATO_UPDATE_URL');
    expect(JSON.parse(defineMap['process.env.LEXATO_UPDATE_URL'])).toBe(
      'https://your-update-domain.example.com/desktop/',
    );
    expect(missing).not.toContain('LEXATO_UPDATE_URL');
  });

  /**
   * Verifica que `LEXATO_UPDATE_URL` é reportada como missing quando ausente
   * do objeto de variáveis de ambiente.
   *
   * **Valida: Requirements 2.3**
   */
  it('deve reportar LEXATO_UPDATE_URL como missing quando ausente', () => {
    const env: Record<string, string | undefined> = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig',
      LEXATO_API_URL: 'https://your-api-gateway.example.com',
    };

    const { defineMap, missing } = buildDefineMap(env, true);

    expect(defineMap).not.toHaveProperty('process.env.LEXATO_UPDATE_URL');
    expect(missing).toContain('LEXATO_UPDATE_URL');
  });

  /**
   * Verifica que `LEXATO_UPDATE_URL` é reportada como missing quando o valor
   * é uma string vazia ou apenas whitespace.
   *
   * **Valida: Requirements 2.3**
   */
  it('deve reportar LEXATO_UPDATE_URL como missing quando vazia ou whitespace', () => {
    for (const emptyValue of ['', '   ', '\t', '\n']) {
      const env: Record<string, string | undefined> = {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig',
        LEXATO_API_URL: 'https://your-api-gateway.example.com',
        LEXATO_UPDATE_URL: emptyValue,
      };

      const { defineMap, missing } = buildDefineMap(env, true);

      expect(defineMap).not.toHaveProperty('process.env.LEXATO_UPDATE_URL');
      expect(missing).toContain('LEXATO_UPDATE_URL');
    }
  });

  /**
   * Verifica que o valor de `LEXATO_UPDATE_URL` é preservado exatamente
   * via JSON.stringify no define map (round-trip).
   *
   * **Valida: Requirements 2.3**
   */
  it('deve preservar o valor exato de LEXATO_UPDATE_URL via JSON.stringify', () => {
    const updateUrl = 'https://your-update-domain.example.com/desktop/';
    const env: Record<string, string | undefined> = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig',
      LEXATO_API_URL: 'https://your-api-gateway.example.com',
      LEXATO_UPDATE_URL: updateUrl,
    };

    const { defineMap } = buildDefineMap(env, true);

    // O valor no define map deve ser JSON.stringify do original
    expect(defineMap['process.env.LEXATO_UPDATE_URL']).toBe(JSON.stringify(updateUrl));
  });
});

describe('createBuildConfig — Testes Unitários', () => {
  /**
   * Verifica que a configuração retornada contém as opções corretas
   * de plataforma, target e formato.
   *
   * **Valida: Requisitos 1.2, 1.3, 12.2**
   */
  it('deve retornar platform: node, target: es2022, format: cjs', () => {
    const config = createBuildConfig({});

    expect(config.platform).toBe('node');
    expect(config.target).toBe('es2022');
    expect(config.format).toBe('cjs');
  });

  /**
   * Verifica que a lista de externals inclui os módulos esperados.
   * @lexato/shared-config NÃO é external — é incluído no bundle porque é ESM-only
   * e o main process usa CJS. O esbuild converte ESM -> CJS durante o bundling.
   *
   * **Valida: Requisitos 1.5, 1.6, 1.7, 9.1, 12.3**
   */
  it('deve incluir electron e sharp nos externals e bundlar electron-updater', () => {
    const config = createBuildConfig({});

    expect(config.external).toContain('electron');
    expect(config.external).toContain('sharp');
    // electron-updater é bundlado (não external) para garantir disponibilidade
    // no app.asar independente da resolução de node_modules pelo electron-builder
    expect(config.external).not.toContain('electron-updater');
    expect(config.external).not.toContain('@lexato/shared-config');
  });

  /**
   * Verifica que sourcemap e metafile estão habilitados.
   *
   * **Valida: Requisitos 1.8, 9.1, 9.4**
   */
  it('deve configurar sourcemap: true e metafile: true', () => {
    const config = createBuildConfig({});

    expect(config.sourcemap).toBe(true);
    expect(config.metafile).toBe(true);
  });

  /**
   * Verifica que o Define Map passado é propagado corretamente
   * na configuração retornada.
   *
   * **Valida: Requisitos 2.1, 2.2, 2.3, 2.6, 12.2**
   */
  it('deve propagar o Define Map na configuração', () => {
    const defineMap = {
      'process.env.SUPABASE_URL': '"https://example.supabase.co"',
      'process.env.SUPABASE_ANON_KEY':
        '"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"',
      'process.env.LEXATO_API_URL': '"https://your-api-gateway.example.com"',
    };

    const config = createBuildConfig(defineMap);

    expect(config.define).toEqual(defineMap);
  });

  /**
   * Verifica que bundle está habilitado na configuração.
   *
   * **Valida: Requisito 1.9**
   */
  it('deve configurar bundle: true', () => {
    const config = createBuildConfig({});

    expect(config.bundle).toBe(true);
  });

  /**
   * Verifica os caminhos de entry point e saída.
   *
   * **Valida: Requisito 1.1**
   */
  it('deve configurar entry point e outfile corretos', () => {
    const config = createBuildConfig({});

    expect(config.entryPoint).toBe('src/main/main.ts');
    expect(config.outfile).toBe('dist/main/main.js');
  });
});

// -- Teste de Preservação: Build em modo desenvolvimento sem LEXATO_UPDATE_URL (Task 7.4) --

describe('buildDefineMap — Preservação: modo desenvolvimento sem LEXATO_UPDATE_URL', () => {
  /**
   * Verifica que `buildDefineMap` em modo desenvolvimento (isProduction=false)
   * não falha quando `LEXATO_UPDATE_URL` está ausente do objeto de variáveis.
   * O build deve continuar normalmente, reportando a variável como missing
   * mas sem interromper o processo.
   *
   * **Valida: Requirements 3.5**
   */
  it('deve retornar missing sem falhar quando LEXATO_UPDATE_URL está ausente em dev', () => {
    const env: Record<string, string | undefined> = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig',
      LEXATO_API_URL: 'https://your-api-gateway.example.com',
      // LEXATO_UPDATE_URL intencionalmente ausente
    };

    const { defineMap, missing } = buildDefineMap(env, false);

    // Deve reportar como missing, mas não lançar erro
    expect(missing).toContain('LEXATO_UPDATE_URL');
    // As outras variáveis presentes devem estar no define map
    expect(defineMap).toHaveProperty('process.env.SUPABASE_URL');
    expect(defineMap).toHaveProperty('process.env.SUPABASE_ANON_KEY');
    expect(defineMap).toHaveProperty('process.env.LEXATO_API_URL');
    // LEXATO_UPDATE_URL não deve estar no define map
    expect(defineMap).not.toHaveProperty('process.env.LEXATO_UPDATE_URL');
  });

  /**
   * Verifica que `buildDefineMap` em modo desenvolvimento funciona mesmo
   * quando NENHUMA variável obrigatória está presente (cenário de dev local
   * sem arquivo .env).
   *
   * **Valida: Requirements 3.5**
   */
  it('deve funcionar sem nenhuma variável obrigatória em modo desenvolvimento', () => {
    const env: Record<string, string | undefined> = {};

    const { defineMap, missing } = buildDefineMap(env, false);

    // Todas as variáveis devem estar em missing
    expect(missing).toEqual(expect.arrayContaining([
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'LEXATO_API_URL',
      'LEXATO_UPDATE_URL',
    ]));
    expect(missing).toHaveLength(4);
    // Define map deve estar vazio
    expect(Object.keys(defineMap)).toHaveLength(0);
  });

  /**
   * Verifica que o comportamento de `buildDefineMap` é idêntico para
   * isProduction=true e isProduction=false quando todas as variáveis
   * estão presentes — o define map gerado deve ser o mesmo.
   *
   * **Valida: Requirements 3.5**
   */
  it('deve gerar define map idêntico em dev e prod quando todas as variáveis estão presentes', () => {
    const env: Record<string, string | undefined> = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig',
      LEXATO_API_URL: 'https://your-api-gateway.example.com',
      LEXATO_UPDATE_URL: 'https://your-update-domain.example.com/desktop/',
    };

    const resultDev = buildDefineMap(env, false);
    const resultProd = buildDefineMap(env, true);

    expect(resultDev.defineMap).toEqual(resultProd.defineMap);
    expect(resultDev.missing).toEqual(resultProd.missing);
    expect(resultDev.missing).toHaveLength(0);
  });

  /**
   * Verifica que `buildDefineMap` em modo desenvolvimento com LEXATO_UPDATE_URL
   * como string vazia reporta como missing sem falhar.
   *
   * **Valida: Requirements 3.5**
   */
  it('deve reportar LEXATO_UPDATE_URL como missing quando vazia em dev', () => {
    const env: Record<string, string | undefined> = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig',
      LEXATO_API_URL: 'https://your-api-gateway.example.com',
      LEXATO_UPDATE_URL: '',
    };

    const { defineMap, missing } = buildDefineMap(env, false);

    expect(missing).toContain('LEXATO_UPDATE_URL');
    expect(defineMap).not.toHaveProperty('process.env.LEXATO_UPDATE_URL');
  });
});

describe('buildDefineMap — PBT-exploration: combinações aleatórias de variáveis', () => {
  /**
   * Gerador de estado para uma variável de ambiente: presente (valor não vazio),
   * ausente (undefined), vazia ('') ou apenas whitespace.
   */
  const varPresenceArb = fc.oneof(
    { weight: 3, arbitrary: nonEmptyEnvValueArb.map((v) => ({ present: true as const, value: v as string | undefined })) },
    { weight: 1, arbitrary: fc.constant({ present: false as const, value: undefined as string | undefined }) },
    { weight: 1, arbitrary: fc.constant({ present: false as const, value: '' as string | undefined }) },
    { weight: 1, arbitrary: fc.constant({ present: false as const, value: '   ' as string | undefined }) },
  );

  /**
   * Gera um record com estado aleatório para cada variável obrigatória.
   * Cada variável pode estar presente (com valor não vazio) ou ausente
   * (undefined, vazia, ou whitespace).
   */
  const envCombinationArb = fc.record({
    SUPABASE_URL: varPresenceArb,
    SUPABASE_ANON_KEY: varPresenceArb,
    LEXATO_API_URL: varPresenceArb,
    LEXATO_UPDATE_URL: varPresenceArb,
  });

  /**
   * Propriedade: para qualquer combinação aleatória de variáveis de ambiente,
   * `buildDefineMap` inclui no define map exatamente as variáveis presentes
   * (com valor não vazio) e reporta como missing exatamente as ausentes.
   *
   * A união de variáveis no define map + variáveis em missing deve ser
   * exatamente o conjunto completo de REQUIRED_ENV_VARS.
   *
   * **Valida: Requirements 2.3**
   */
  it('deve incluir todas as presentes e reportar todas as ausentes para qualquer combinação', () => {
    fc.assert(
      fc.property(
        envCombinationArb,
        fc.boolean(),
        (states, isProduction) => {
          // Montar o objeto env a partir dos estados gerados
          const env: Record<string, string | undefined> = {};
          const expectedPresent: string[] = [];
          const expectedMissing: string[] = [];

          for (const varName of REQUIRED_VARS) {
            const state = states[varName];
            env[varName] = state.value;

            if (state.present) {
              expectedPresent.push(varName);
            } else {
              expectedMissing.push(varName);
            }
          }

          const { defineMap, missing } = buildDefineMap(env, isProduction);

          // Variáveis presentes devem estar no define map com valor correto
          for (const varName of expectedPresent) {
            const key = `process.env.${varName}`;
            expect(defineMap).toHaveProperty(key);
            const parsed = JSON.parse(defineMap[key]);
            expect(parsed).toBe(env[varName]);
          }

          // Variáveis ausentes devem estar na lista missing
          expect([...missing].sort()).toEqual([...expectedMissing].sort());

          // Variáveis ausentes NÃO devem estar no define map
          for (const varName of expectedMissing) {
            const key = `process.env.${varName}`;
            expect(defineMap).not.toHaveProperty(key);
          }

          // A união de presentes + ausentes deve cobrir todas as obrigatórias
          const allVars = [...expectedPresent, ...expectedMissing].sort();
          expect(allVars).toEqual([...REQUIRED_VARS].sort());
        },
      ),
      { numRuns: 200 },
    );
  });
});
