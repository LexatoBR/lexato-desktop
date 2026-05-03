/**
 * Logger estruturado para o processo renderer do Lexato Desktop.
 *
 * O renderer não tem acesso ao `createLogger` do main process (Node.js/Electron).
 * Este módulo fornece logger equivalente para o contexto de navegador com:
 * - Supressão de debug/info em produção via `process.env.NODE_ENV`
 * - Sanitização de campos sensíveis (userId, email, fullName)
 * - Agrupamento por fase via console.group/groupEnd em desenvolvimento
 *
 * @module renderer-logger
 * @see Requisitos 1, 14 | Design DC-01
 */

/** Campos que contêm dados sensíveis e devem ser sanitizados antes de logar */
const SENSITIVE_FIELDS = ['userId', 'email', 'fullName'] as const;

/** Interface do logger retornado por createRendererLogger */
export interface RendererLogger {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  group: (label: string) => void;
  groupEnd: () => void;
}

/**
 * Verifica se o ambiente atual é produção.
 * Usa `process.env.NODE_ENV` injetado pelo bundler (Vite).
 */
export function isProductionEnv(): boolean {
  try {
    return process.env.NODE_ENV === 'production';
  } catch {
    return false;
  }
}

/**
 * Trunca um valor sensível para formato `user:XXXX...`
 * preservando apenas os primeiros 4 caracteres do hash/valor.
 *
 * @param value - Valor a ser truncado
 * @returns Valor sanitizado no formato `user:a1b2...`
 */
export function truncateSensitiveValue(value: unknown): string {
  const str = String(value);
  if (str.length <= 4) return 'user:****';
  return `user:${str.slice(0, 4)}...`;
}

/**
 * Sanitiza um argumento de log, substituindo campos sensíveis
 * por identificadores truncados. Processa objetos recursivamente
 * (1 nível de profundidade) para evitar overhead em logs frequentes.
 *
 * @param arg - Argumento a ser sanitizado
 * @returns Argumento com campos sensíveis truncados
 */
export function sanitizeArg(arg: unknown): unknown {
  if (arg === null || arg === undefined) return arg;

  // Strings que parecem ser JSON com campos sensíveis
  if (typeof arg === 'string') {
    let sanitized = arg;
    for (const field of SENSITIVE_FIELDS) {
      // Padrão: "field":"valor" ou "field": "valor"
      const regex = new RegExp(`("${field}"\\s*:\\s*)"([^"]*)"`, 'g');
      sanitized = sanitized.replace(regex, (_match, prefix: string, value: string) => {
        return `${prefix}"${truncateSensitiveValue(value)}"`;
      });
    }
    return sanitized;
  }

  // Objetos planos — sanitiza campos sensíveis no primeiro nível
  if (typeof arg === 'object' && !Array.isArray(arg)) {
    const obj = arg as Record<string, unknown>;
    const keys = Object.keys(obj);
    let hasSensitive = false;

    for (const field of SENSITIVE_FIELDS) {
      if (field in obj) {
        hasSensitive = true;
        break;
      }
    }

    if (!hasSensitive) return arg;

    const sanitized: Record<string, unknown> = {};
    for (const key of keys) {
      if ((SENSITIVE_FIELDS as readonly string[]).includes(key)) {
        sanitized[key] = truncateSensitiveValue(obj[key]);
      } else {
        sanitized[key] = obj[key];
      }
    }
    return sanitized;
  }

  return arg;
}

/**
 * Cria logger estruturado para o processo renderer.
 *
 * Em produção, suprime debug e info. warn e error são sempre emitidos.
 * Todos os argumentos passam por sanitização de campos sensíveis.
 * Em desenvolvimento, suporta agrupamento por fase via group/groupEnd.
 *
 * @param moduleName - Nome do módulo para prefixo (ex: 'CAPTURE_PAGE', 'CAPTURE_STATE')
 * @returns RendererLogger com métodos debug, info, warn, error, group, groupEnd
 */
export function createRendererLogger(moduleName: string): RendererLogger {
  const prefix = `[${moduleName}]`;
  const production = isProductionEnv();

  return {
    debug: (...args: unknown[]) => {
      if (!production) {
        console.log(prefix, ...args.map(sanitizeArg));
      }
    },

    info: (...args: unknown[]) => {
      if (!production) {
        console.log(prefix, ...args.map(sanitizeArg));
      }
    },

    warn: (...args: unknown[]) => {
      console.warn(prefix, ...args.map(sanitizeArg));
    },

    error: (...args: unknown[]) => {
      console.error(prefix, ...args.map(sanitizeArg));
    },

    group: (label: string) => {
      if (!production) {
        console.group(`${prefix} ${label}`);
      }
    },

    groupEnd: () => {
      if (!production) {
        console.groupEnd();
      }
    },
  };
}
