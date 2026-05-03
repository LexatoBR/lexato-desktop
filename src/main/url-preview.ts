/**
 * UrlPreview — Gera preview de URL usando BrowserWindow oculto.
 *
 * Abre a URL em uma janela invisível, aguarda carregamento,
 * captura screenshot da parte visível e extrai favicon.
 * A janela é destruída após a captura.
 *
 * Segurança:
 * - nodeIntegration desabilitado
 * - contextIsolation habilitado
 * - sandbox habilitado
 * - Timeout de 15 segundos para evitar travamento
 */
import { BrowserWindow } from 'electron';
import type { UrlPreviewResult } from '../shared/types';

/** Timeout máximo para carregamento da página (ms) */
const PREVIEW_TIMEOUT_MS = 15_000;

/** Dimensões da janela oculta para captura */
const PREVIEW_WIDTH = 1280;
const PREVIEW_HEIGHT = 800;

/**
 * Gera preview de uma URL: screenshot da parte visível + favicon + título.
 *
 * @param url - URL para gerar preview (deve ser http:// ou https://)
 * @returns Resultado com screenshot base64, favicon, título e URL final
 */
export async function generateUrlPreview(url: string): Promise<UrlPreviewResult> {
  // Validação básica da URL
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocolo inválido: apenas HTTP e HTTPS são permitidos');
  }

  // Cria janela oculta com segurança máxima
  const win = new BrowserWindow({
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: false,
    },
  });

  try {
    // Carrega a URL com timeout
    await Promise.race([
      win.loadURL(url),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timeout ao carregar URL')), PREVIEW_TIMEOUT_MS),
      ),
    ]);

    // Pequeno delay para renderização completa
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Captura screenshot da parte visível
    const nativeImage = await win.webContents.capturePage();
    const pngBuffer = nativeImage.toPNG();
    const screenshot = `data:image/png;base64,${pngBuffer.toString('base64')}`;

    // Extrai título
    const title = win.webContents.getTitle();

    // URL final (após redirecionamentos)
    const finalUrl = win.webContents.getURL();

    // Extrai favicon via JavaScript injetado na página
    let favicon: string | null = null;
    try {
      favicon = await win.webContents.executeJavaScript(`
        (function() {
          var link = document.querySelector('link[rel~="icon"]')
            || document.querySelector('link[rel="shortcut icon"]')
            || document.querySelector('link[rel="apple-touch-icon"]');
          return link ? link.href : null;
        })()
      `);
    } catch {
      // Fallback: usar Google Favicons API
      favicon = `https://www.google.com/s2/favicons?domain=${parsed.hostname}&sz=64`;
    }

    // Se não encontrou favicon na página, usar fallback
    if (!favicon) {
      favicon = `https://www.google.com/s2/favicons?domain=${parsed.hostname}&sz=64`;
    }

    return { screenshot, favicon, title, finalUrl };
  } finally {
    // Sempre destrói a janela oculta
    win.destroy();
  }
}
