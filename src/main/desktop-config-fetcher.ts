/**
 * Busca configurações dinâmicas do backend para o Lexato Desktop.
 *
 * Endpoint: GET /v1/desktop/config
 * Autenticação: Bearer token JWT do usuário autenticado
 * Cache: Resposta cacheada localmente por 24 horas
 *
 * Configurações incluem chaves de API que não devem ser embarcadas
 * no binário por segurança (ex: Google Geolocation API Key).
 *
 * @module desktop-config-fetcher
 */

import * as https from 'https';
import { AuthManager } from './auth-manager';
import { createObservabilityLogger } from './observability-logger';

const logger = createObservabilityLogger('DESKTOP_CONFIG');

/** Endpoint de configuração do desktop */
const CONFIG_ENDPOINT = 'https://your-api-gateway.example.com/v1/desktop/config';

/** Timeout para requisição (ms) */
const FETCH_TIMEOUT_MS = 8_000;

/** Resposta do endpoint de configuração */
interface DesktopConfigResponse {
  googleGeolocationApiKey: string | null;
  configVersion: number;
}

/** Cache local da configuração */
let cachedConfig: DesktopConfigResponse | null = null;
let cachedAt = 0;

/** TTL do cache local: 24 horas (ms) */
const LOCAL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Busca configurações dinâmicas do backend.
 * Usa cache local de 24 horas para minimizar requisições.
 * Não bloqueia a inicialização — falhas retornam null silenciosamente.
 *
 * @returns Configuração do desktop ou null se indisponível
 */
export async function fetchDesktopConfig(): Promise<DesktopConfigResponse | null> {
  // Verificar cache local
  if (cachedConfig && (Date.now() - cachedAt) < LOCAL_CACHE_TTL_MS) {
    return cachedConfig;
  }

  // Obter token de autenticação
  const authManager = AuthManager.getInstance();
  const token = await authManager.getToken();

  if (!token?.accessToken) {
    logger.debug('Sem token de autenticação — config remota indisponível');
    return null;
  }

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      logger.warn('Timeout ao buscar config remota');
      resolve(null);
    }, FETCH_TIMEOUT_MS);

    const req = https.get(
      CONFIG_ENDPOINT,
      {
        headers: {
          Authorization: `Bearer ${token.accessToken}`,
          'User-Agent': 'Lexato-Desktop/1.0',
        },
      },
      (res) => {
        let data = '';

        res.on('data', (chunk: Buffer) => {
          data += chunk.toString();
        });

        res.on('end', () => {
          clearTimeout(timeout);

          if (res.statusCode !== 200) {
            logger.warn(`Config remota retornou status ${res.statusCode}`);
            resolve(null);
            return;
          }

          try {
            const config = JSON.parse(data) as DesktopConfigResponse;
            cachedConfig = config;
            cachedAt = Date.now();
            logger.info('Config remota carregada com sucesso');
            resolve(config);
          } catch {
            logger.warn('Erro ao parsear config remota');
            resolve(null);
          }
        });
      },
    );

    req.on('error', () => {
      clearTimeout(timeout);
      logger.warn('Erro de rede ao buscar config remota');
      resolve(null);
    });
  });
}
