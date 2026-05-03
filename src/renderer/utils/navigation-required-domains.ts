/**
 * Lista de domínios que requerem navegação para captura efetiva.
 *
 * Sites nesta lista têm a opção "Captura em um clique" (screenshot)
 * desabilitada porque o conteúdo relevante depende de autenticação,
 * interação do usuário ou carregamento dinâmico.
 *
 * Categorias:
 * - Mensageiros e e-mail: conteúdo requer login e sessão ativa
 * - Redes sociais: feeds dinâmicos, stories, DMs
 * - Documentos/arquivos: conteúdo paginado ou em iframe
 * - E-commerce: preços dinâmicos, avaliações, carrinhos
 * - Financeiro: dados sensíveis, requer autenticação
 * - Streaming: conteúdo em player de vídeo
 *
 * @see CaptureTypeCards — consome esta lista para desabilitar screenshot
 */

/** Padrões de hostname que requerem captura com navegação */
const NAVIGATION_REQUIRED_PATTERNS: readonly string[] = [
  // Mensageiros e e-mail
  'web.whatsapp.com',
  'web.telegram.org',
  'mail.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'messages.google.com',
  'messenger.com',
  'slack.com',
  'discord.com',
  'teams.microsoft.com',

  // Redes sociais
  'instagram.com',
  'x.com',
  'twitter.com',
  'facebook.com',
  'linkedin.com',
  'tiktok.com',
  'reddit.com',
  'threads.net',

  // Documentos e arquivos
  'docs.google.com',
  'drive.google.com',
  'sheets.google.com',
  'slides.google.com',
  'onedrive.live.com',
  'dropbox.com',
  'notion.so',

  // E-commerce e marketplaces
  'mercadolivre.com.br',
  'amazon.com.br',
  'amazon.com',
  'shopee.com.br',
  'olx.com.br',
  'magazineluiza.com.br',
  'americanas.com.br',

  // Financeiro
  'nubank.com.br',
  'itau.com.br',
  'bb.com.br',
  'bradesco.com.br',
  'santander.com.br',
  'caixa.gov.br',
  'inter.co',

  // Streaming e vídeo
  'youtube.com',
  'twitch.tv',
  'netflix.com',
  'globoplay.globo.com',
  'primevideo.com',
  'spotify.com',
] as const;

/**
 * Extrai o hostname de uma URL, removendo o prefixo "www.".
 *
 * @param url - URL completa (ex: "https://www.instagram.com/p/123")
 * @returns Hostname normalizado (ex: "instagram.com") ou string vazia se inválida
 */
function extractHostname(url: string): string {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Verifica se uma URL pertence a um domínio que requer captura com navegação.
 *
 * A verificação usa correspondência por sufixo: "instagram.com" corresponde
 * tanto a "instagram.com" quanto a "www.instagram.com" ou "m.instagram.com".
 *
 * @param url - URL normalizada (com protocolo)
 * @returns true se o domínio requer navegação, false caso contrário
 */
export function isNavigationRequiredDomain(url: string): boolean {
  const hostname = extractHostname(url);
  if (!hostname) return false;

  return NAVIGATION_REQUIRED_PATTERNS.some(
    (pattern) => hostname === pattern || hostname.endsWith(`.${pattern}`),
  );
}
