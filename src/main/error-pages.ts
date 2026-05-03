/**
 * Páginas de erro forense para o WebContentsView.
 *
 * Gera HTML inline para exibição quando a navegação falha (DNS, rede,
 * certificado, timeout, etc.). Segue diretrizes ISO 27037 para
 * preservação de evidências digitais:
 *
 * - Registra o erro com timestamp UTC para rastreabilidade
 * - Exibe código de erro Chromium para diagnóstico técnico
 * - Orienta o operador sobre ações seguras (não comprometer a sessão)
 * - Mantém a sessão de captura ativa (não redireciona nem fecha)
 * - Visual consistente com a identidade Lexato
 */

import { NTPClient } from './ntp-client';

/** Mapa de códigos de erro Chromium para descrições em pt-BR */
const ERROR_DESCRIPTIONS: Record<number, { title: string; description: string; suggestion: string }> = {
  // DNS
  [-105]: {
    title: 'Endereço não encontrado',
    description: 'O servidor DNS não conseguiu resolver o domínio informado. O endereço pode estar incorreto ou o domínio não existe.',
    suggestion: 'Verifique a ortografia do endereço na barra de navegação e tente novamente.',
  },
  [-106]: {
    title: 'DNS indisponível',
    description: 'Não foi possível conectar ao servidor DNS. Pode haver um problema com a conexão de rede.',
    suggestion: 'Verifique sua conexão com a internet e tente novamente.',
  },
  // Internet / Rede
  [-2]: {
    title: 'Falha na conexão',
    description: 'Não foi possível estabelecer conexão com o servidor de destino.',
    suggestion: 'Verifique se o endereço está correto e se o servidor está acessível.',
  },
  [-7]: {
    title: 'Conexão recusada',
    description: 'O servidor de destino recusou a conexão. O serviço pode estar indisponível.',
    suggestion: 'Verifique se o endereço e a porta estão corretos.',
  },
  [-15]: {
    title: 'Endereço inacessível',
    description: 'O endereço de rede não pôde ser alcançado. Pode haver um problema de roteamento.',
    suggestion: 'Verifique sua conexão de rede e tente novamente.',
  },
  [-21]: {
    title: 'Rede alterada',
    description: 'A conexão de rede foi alterada durante o carregamento da página.',
    suggestion: 'Aguarde a estabilização da rede e tente novamente.',
  },
  [-100]: {
    title: 'Conexão fechada',
    description: 'A conexão com o servidor foi encerrada inesperadamente.',
    suggestion: 'Tente recarregar a página. Se o problema persistir, verifique sua conexão.',
  },
  [-101]: {
    title: 'Conexão resetada',
    description: 'A conexão foi resetada pelo servidor ou pela rede.',
    suggestion: 'Tente novamente em alguns instantes.',
  },
  [-109]: {
    title: 'Sem conexão com a internet',
    description: 'Seu dispositivo parece estar desconectado da internet. Verifique se o Wi-Fi ou cabo de rede está conectado.',
    suggestion: 'Reconecte-se à internet e tente novamente. A sessão de captura permanece ativa.',
  },
  [-137]: {
    title: 'Servidor inacessível',
    description: 'Não foi possível alcançar o servidor. Ele pode estar fora do ar ou sua conexão pode estar instável.',
    suggestion: 'Verifique sua conexão e tente novamente.',
  },
  // Timeout
  [-118]: {
    title: 'Tempo limite excedido',
    description: 'O servidor não respondeu dentro do tempo limite. O site pode estar lento ou indisponível.',
    suggestion: 'Tente novamente em alguns instantes ou verifique se o endereço está correto.',
  },
  // SSL/TLS
  [-200]: {
    title: 'Erro de certificado',
    description: 'O certificado de segurança do site apresentou um problema.',
    suggestion: 'Verifique se o endereço está correto. Em ambiente forense, não prossiga com certificados inválidos.',
  },
  [-201]: {
    title: 'Certificado expirado',
    description: 'O certificado de segurança do site expirou.',
    suggestion: 'O site pode estar com problemas de configuração. Registre esta ocorrência.',
  },
  [-202]: {
    title: 'Autoridade não confiável',
    description: 'O certificado foi emitido por uma autoridade não reconhecida.',
    suggestion: 'Em ambiente forense, não prossiga com certificados de autoridades desconhecidas.',
  },
  // Protocolo
  [-301]: {
    title: 'Protocolo não suportado',
    description: 'O protocolo da URL não é suportado pelo navegador de captura.',
    suggestion: 'Use endereços com protocolo HTTP ou HTTPS.',
  },
  [-302]: {
    title: 'URL inválida',
    description: 'O endereço informado não é uma URL válida.',
    suggestion: 'Verifique a formatação do endereço e tente novamente.',
  },
};

/** Retorna descrição do erro ou fallback genérico */
function getErrorInfo(errorCode: number, errorDescription: string): { title: string; description: string; suggestion: string } {
  return ERROR_DESCRIPTIONS[errorCode] ?? {
    title: 'Falha ao carregar página',
    description: errorDescription || `Erro de rede (código ${errorCode}).`,
    suggestion: 'Verifique o endereço digitado e sua conexão de rede.',
  };
}

/**
 * Gera HTML da página de erro forense para injeção no WebContentsView.
 * O HTML é autossuficiente (CSS inline, sem dependências externas).
 */
export function generateErrorPageHTML(
  failedUrl: string,
  errorCode: number,
  errorDescription: string,
): string {
  const info = getErrorInfo(errorCode, errorDescription);
  const timestamp = NTPClient.getInstance().getAdjustedTimestamp();
  // Sanitiza a URL para evitar XSS na exibição
  const safeUrl = failedUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Erro de Navegação — Lexato</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #0a0a0c;
      color: #e0e0e0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 40px 24px;
      overflow: hidden;
    }
    .aurora {
      position: fixed; inset: 0; z-index: 0; overflow: hidden;
    }
    .aurora-orb {
      position: absolute; border-radius: 50%; filter: blur(120px);
    }
    .aurora-orb-1 {
      width: 50vw; height: 50vw; max-width: 600px; max-height: 600px;
      top: -15%; right: -5%;
      background: radial-gradient(circle, hsla(0,60%,50%,0.06) 0%, transparent 70%);
      animation: drift1 20s ease-in-out infinite;
    }
    .aurora-orb-2 {
      width: 40vw; height: 40vw; max-width: 500px; max-height: 500px;
      bottom: -10%; left: -8%;
      background: radial-gradient(circle, hsla(160,70%,40%,0.04) 0%, transparent 70%);
      animation: drift2 25s ease-in-out infinite;
    }
    @keyframes drift1 {
      0%,100% { transform: translate(0,0) scale(1); }
      50% { transform: translate(-30px,20px) scale(1.05); }
    }
    @keyframes drift2 {
      0%,100% { transform: translate(0,0) scale(1); }
      50% { transform: translate(20px,-25px) scale(1.08); }
    }
    .container {
      position: relative; z-index: 1;
      max-width: 520px; width: 100%;
      animation: fadeIn 0.5s ease-out;
    }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(12px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .icon-wrapper {
      width: 56px; height: 56px; border-radius: 14px;
      background: rgba(239, 68, 68, 0.08);
      border: 1px solid rgba(239, 68, 68, 0.12);
      display: flex; align-items: center; justify-content: center;
      margin-bottom: 24px;
    }
    .icon-wrapper svg {
      width: 24px; height: 24px; color: #ef4444; opacity: 0.8;
    }
    h1 {
      font-size: 18px; font-weight: 600; color: #f0f0f0;
      margin-bottom: 8px; line-height: 1.3;
    }
    .description {
      font-size: 13px; color: rgba(255,255,255,0.45);
      line-height: 1.6; margin-bottom: 24px;
    }
    .url-box {
      background: rgba(255,255,255,0.03);
      border: 1px solid rgba(255,255,255,0.06);
      border-radius: 10px; padding: 12px 16px;
      margin-bottom: 20px; overflow: hidden;
    }
    .url-label {
      font-size: 10px; text-transform: uppercase;
      letter-spacing: 0.5px; color: rgba(255,255,255,0.25);
      margin-bottom: 6px;
    }
    .url-value {
      font-size: 12px; font-family: 'SF Mono', 'Fira Code', monospace;
      color: rgba(255,255,255,0.5); word-break: break-all; line-height: 1.5;
    }
    .suggestion {
      background: rgba(16, 185, 129, 0.06);
      border: 1px solid rgba(16, 185, 129, 0.12);
      border-radius: 10px; padding: 14px 16px; margin-bottom: 24px;
    }
    .suggestion-label {
      font-size: 11px; font-weight: 600;
      color: rgba(16, 185, 129, 0.7); margin-bottom: 4px;
    }
    .suggestion-text {
      font-size: 13px; color: rgba(255,255,255,0.45); line-height: 1.5;
    }
    .forensic-info {
      border-top: 1px solid rgba(255,255,255,0.04);
      padding-top: 20px; display: flex; flex-direction: column; gap: 8px;
    }
    .forensic-row {
      display: flex; align-items: center; gap: 8px;
    }
    .forensic-label {
      font-size: 10px; text-transform: uppercase;
      letter-spacing: 0.5px; color: rgba(255,255,255,0.18); min-width: 100px;
    }
    .forensic-value {
      font-size: 11px; font-family: 'SF Mono', 'Fira Code', monospace;
      color: rgba(255,255,255,0.3);
    }
    .notice {
      margin-top: 24px; padding: 12px 16px;
      background: rgba(255,255,255,0.02);
      border: 1px solid rgba(255,255,255,0.04); border-radius: 8px;
    }
    .notice-text {
      font-size: 11px; color: rgba(255,255,255,0.25); line-height: 1.5;
    }
    .notice-text strong {
      color: rgba(255,255,255,0.4); font-weight: 500;
    }
  </style>
</head>
<body>
  <div class="aurora">
    <div class="aurora-orb aurora-orb-1"></div>
    <div class="aurora-orb aurora-orb-2"></div>
  </div>

  <div class="container">
    <div class="icon-wrapper">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="10"/>
        <line x1="12" y1="8" x2="12" y2="12"/>
        <line x1="12" y1="16" x2="12.01" y2="16"/>
      </svg>
    </div>

    <h1>${info.title}</h1>
    <p class="description">${info.description}</p>

    <div class="url-box">
      <div class="url-label">Endereço solicitado</div>
      <div class="url-value">${safeUrl}</div>
    </div>

    <div class="suggestion">
      <div class="suggestion-label">Recomendação</div>
      <div class="suggestion-text">${info.suggestion}</div>
    </div>

    <div class="forensic-info">
      <div class="forensic-row">
        <span class="forensic-label">Código</span>
        <span class="forensic-value">ERR_${Math.abs(errorCode)} (${errorDescription})</span>
      </div>
      <div class="forensic-row">
        <span class="forensic-label">Timestamp</span>
        <span class="forensic-value">${timestamp}</span>
      </div>
      <div class="forensic-row">
        <span class="forensic-label">Sessão</span>
        <span class="forensic-value">Ativa — captura em andamento</span>
      </div>
    </div>

    <div class="notice">
      <p class="notice-text">
        <strong>ISO 27037:</strong> Este erro foi registrado no log forense da sessão.
        A sessão de captura permanece ativa. Corrija o endereço na barra de navegação
        para continuar a captura.
      </p>
    </div>
  </div>
</body>
</html>`;
}
