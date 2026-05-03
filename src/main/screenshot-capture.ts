/**
 * ScreenshotCapture — Captura fullpage forense com limpeza de DOM.
 *
 * Fluxo completo:
 * 1. Análise do DOM: detecta altura total, elementos fixos/sticky, widgets
 * 2. Limpeza forense: oculta elementos repetitivos (headers fixos, WhatsApp,
 *    cookie banners, overlays) com registro detalhado de cada modificação
 * 3. Captura por segmentos: scroll incremental com espera por lazy loading
 *    - Cada segmento é capturado via webContents.capturePage()
 *    - Após cada scroll, aguarda estabilização do DOM (MutationObserver)
 *    - Detecta novos elementos carregados (lazy loading, infinite scroll)
 * 4. Stitching: combina segmentos em PNG fullpage via Sharp (ou raw concat)
 * 5. MHTML: salva página completa como MHTML para preservação forense
 * 6. Hashing: SHA-256 de cada segmento, fullpage, MHTML e metadados
 * 7. Merkle Tree: constrói árvore com todas as folhas (Nível 1 PCC)
 *
 * Registro forense: cada elemento removido/ocultado é documentado com
 * seletor CSS, tag, classes, dimensões, posição, texto visível e timestamp.
 *
 * @module screenshot-capture
 * @see Requisitos 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 17.3
 */

import * as fsPromises from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { createObservabilityLogger, type ObservabilityLogger, type SpanHandle } from './observability-logger';
import type {
  MerkleLeaf,
  CaptureSegment,
  ForensicDOMModification,
  FullpageScreenshotResult,
  ScreenshotProgress,
  IForensicLogger,
  IHashWorker,
} from '../shared/types';

// Re-exporta interfaces compartilhadas para compatibilidade com imports existentes
export type { IForensicLogger, IHashWorker } from '../shared/types';

/** Logger estruturado do módulo de screenshot com observabilidade */
const logger: ObservabilityLogger = createObservabilityLogger('SCREENSHOT');

// ─── Interfaces para injeção de dependências ────────────────────

/** WebContents do WebContentsView para captura */
export interface IScreenshotWebContents {
  capturePage(): Promise<{ toPNG(): Buffer; getSize(): { width: number; height: number } }>;
  savePage(fullPath: string, saveType: 'MHTML'): Promise<void>;
  getURL(): string;
  getTitle(): string;
  /** Executa JavaScript no contexto da página */
  executeJavaScript(code: string): Promise<unknown>;

}

/** MerkleTreeBuilder */
export interface IMerkleTreeBuilder {
  build(leaves: MerkleLeaf[]): Promise<{ root: string }>;
}

/** NTPClient */
export interface INTPClient {
  getAdjustedTimestamp(): string;
}

/** Callback de progresso enviado ao renderer via IPC */
export type ProgressCallback = (progress: ScreenshotProgress) => void;

/**
 * Interface para o CaptureRequestInterceptor.
 * Intercepta requisições HTTP durante a captura para registro forense.
 */
export interface IRequestInterceptor {
  attach(webContents: unknown): void;
  detach(): void;
}

/** Dependências injetáveis */
export interface ScreenshotCaptureDeps {
  hashWorker: IHashWorker;
  merkleTreeBuilder: IMerkleTreeBuilder;
  forensicLogger: IForensicLogger;
  ntpClient: INTPClient;
  /** Interceptor de requisições HTTP (opcional — se fornecido, registra todas as requests) */
  requestInterceptor?: IRequestInterceptor;
  onProgress?: ProgressCallback;
}

/** Metadados da sessão */
export interface ScreenshotSessionMetadata {
  sessionId: string;
  userId: string;
  pisaInitHash: string;
  environment: {
    os: string;
    osVersion: string;
    arch: string;
    lexatoVersion: string;
    electronVersion: string;
    chromiumVersion: string;
  };
}

/** Diretório base para capturas temporárias */
const CAPTURES_DIR = path.join(os.tmpdir(), 'lexato-captures');

/** Tempo máximo de espera por lazy loading após scroll para páginas COM lazy content (ms) */
const LAZY_LOAD_TIMEOUT_WITH_LAZY_MS = 8000;

/** Tempo máximo de espera por lazy loading após scroll para páginas SEM lazy content (ms) */
const LAZY_LOAD_TIMEOUT_WITHOUT_LAZY_MS = 3000;

/** Tempo de estabilidade visual sem mutações para considerar carregamento completo (ms) */
const VISUAL_STABILITY_MS = 2000;

/** Tempo mínimo de estabilização do DOM após scroll (ms) */
const DOM_SETTLE_MS = 500;

/** Tempo de espera entre scrolls no pré-carregamento de conteúdo lazy (ms) */
const PRELOAD_SCROLL_DELAY_MS = 400;

/** Tempo de espera após estabilização visual antes de capturar (ms) */
const PRE_CAPTURE_SETTLE_MS = 250;

/** Altura máxima de página suportada (evita loops infinitos em infinite scroll) */
const MAX_PAGE_HEIGHT = 50_000;

/**
 * Script injetado no DOM para análise e limpeza forense.
 *
 * Detecta e oculta elementos fixos/sticky que causariam repetição
 * na captura fullpage. Cada modificação é registrada com detalhes
 * completos para auditoria forense.
 *
 * Categorias detectadas:
 * - fixed_header: headers com position:fixed/sticky no topo
 * - fixed_footer: footers com position:fixed/sticky no fundo
 * - sticky_element: qualquer elemento sticky fora de header/footer
 * - chat_widget: widgets de chat (WhatsApp, Intercom, Drift, Tawk, Crisp, etc.)
 * - cookie_banner: banners de consentimento de cookies (LGPD/GDPR)
 * - floating_button: botões flutuantes (back-to-top, CTA, FAB)
 * - overlay: overlays e modais que cobrem conteúdo
 */
const DOM_CLEANUP_SCRIPT = `
(function() {
  'use strict';

  const modifications = [];
  const timestamp = '__NTP_TIMESTAMP__';

  /**
   * Gera seletor CSS único para um elemento.
   * Usa ID quando disponível, senão constrói caminho com nth-child.
   */
  function getUniqueSelector(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    let current = el;
    while (current && current !== document.body && current !== document.documentElement) {
      let selector = current.tagName.toLowerCase();
      if (current.id) {
        parts.unshift('#' + CSS.escape(current.id));
        break;
      }
      const parent = current.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(c => c.tagName === current.tagName);
        if (siblings.length > 1) {
          const idx = siblings.indexOf(current) + 1;
          selector += ':nth-of-type(' + idx + ')';
        }
      }
      parts.unshift(selector);
      current = current.parentElement;
    }
    return parts.join(' > ');
  }

  /**
   * Detecta a categoria de um elemento fixo/sticky.
   */
  function categorize(el, style) {
    const tag = el.tagName.toLowerCase();
    const cls = (el.className || '').toString().toLowerCase();
    const id = (el.id || '').toLowerCase();
    const text = (el.textContent || '').substring(0, 500).toLowerCase();
    const rect = el.getBoundingClientRect();

    // Chat widgets (WhatsApp, Intercom, Drift, Tawk, Crisp, Zendesk, etc.)
    const chatPatterns = [
      'whatsapp', 'wa-widget', 'intercom', 'drift', 'tawk', 'crisp',
      'zendesk', 'hubspot', 'livechat', 'tidio', 'freshchat', 'olark',
      'chat-widget', 'chat-button', 'chat-launcher', 'messenger-widget',
      'fb-customerchat', 'fb_dialog', 'zopim'
    ];
    if (chatPatterns.some(p => cls.includes(p) || id.includes(p) || tag === 'iframe' && (el.src || '').toLowerCase().includes(p))) {
      return 'chat_widget';
    }

    // Cookie banners (LGPD/GDPR)
    const cookiePatterns = [
      'cookie', 'consent', 'lgpd', 'gdpr', 'privacy-banner',
      'cookie-banner', 'cookie-notice', 'cookie-bar', 'cc-banner',
      'onetrust', 'cookiebot', 'termly'
    ];
    if (cookiePatterns.some(p => cls.includes(p) || id.includes(p) || text.includes('aceitar cookies') || text.includes('accept cookies'))) {
      return 'cookie_banner';
    }

    // Overlays e modais
    if (cls.includes('overlay') || cls.includes('modal') || cls.includes('popup') || cls.includes('lightbox')) {
      if (style.position === 'fixed' && rect.width > window.innerWidth * 0.8 && rect.height > window.innerHeight * 0.8) {
        return 'overlay';
      }
    }

    // Headers fixos (topo da página)
    if (tag === 'header' || tag === 'nav' || cls.includes('header') || cls.includes('navbar') || cls.includes('nav-bar') || cls.includes('top-bar') || id.includes('header') || id.includes('navbar')) {
      if (rect.top < 100) return 'fixed_header';
    }

    // Footers fixos (fundo da página)
    if (tag === 'footer' || cls.includes('footer') || cls.includes('bottom-bar') || id.includes('footer')) {
      if (rect.bottom > window.innerHeight - 100) return 'fixed_footer';
    }

    // Botões flutuantes (back-to-top, FAB, CTA)
    const btnPatterns = ['back-to-top', 'scroll-top', 'fab', 'floating-btn', 'floating-button', 'float-btn'];
    if (btnPatterns.some(p => cls.includes(p) || id.includes(p)) || (tag === 'button' && rect.width < 80 && rect.height < 80)) {
      return 'floating_button';
    }

    // Elemento sticky genérico
    if (style.position === 'sticky') return 'sticky_element';

    // Posição no viewport determina header vs footer vs genérico
    if (rect.top < window.innerHeight * 0.3) return 'fixed_header';
    if (rect.bottom > window.innerHeight * 0.7) return 'fixed_footer';

    return 'sticky_element';
  }

  /**
   * Oculta um elemento e registra a modificação forense.
   * Centraliza a lógica de ocultação para evitar duplicação.
   */
  const hiddenSet = new Set();
  function hideElement(el, category) {
    if (hiddenSet.has(el)) return;
    hiddenSet.add(el);

    var style = window.getComputedStyle(el);
    var rect = el.getBoundingClientRect();

    var mod = {
      selector: getUniqueSelector(el),
      tagName: el.tagName.toLowerCase(),
      classNames: el.className ? el.className.toString().split(/\\s+/).filter(Boolean) : [],
      elementId: el.id || null,
      category: category,
      action: 'hidden',
      originalStyles: {
        position: style.position,
        top: style.top,
        bottom: style.bottom,
        left: style.left,
        right: style.right,
        zIndex: style.zIndex,
        display: style.display,
        width: style.width,
        height: style.height,
      },
      dimensions: { width: Math.round(rect.width), height: Math.round(rect.height) },
      position: { top: Math.round(rect.top + window.scrollY), left: Math.round(rect.left) },
      visibleText: (el.textContent || '').trim().substring(0, 200),
      timestamp: timestamp,
    };

    el.style.setProperty('visibility', 'hidden', 'important');
    el.style.setProperty('pointer-events', 'none', 'important');
    if (style.position === 'fixed') {
      el.style.setProperty('position', 'absolute', 'important');
      el.style.setProperty('top', '-99999px', 'important');
      mod.action = 'repositioned';
    }

    modifications.push(mod);
  }

  // ─── Passo 1: Coleta elementos com position fixed ou sticky ───
  const allElements = document.querySelectorAll('*');

  for (const el of allElements) {
    const style = window.getComputedStyle(el);
    if (style.position === 'fixed' || style.position === 'sticky') {
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) continue;

      hideElement(el, categorize(el, style));
    }
  }

  // ─── Passo 2: Seletores conhecidos de widgets e elementos intrusivos ───
  // Baseado em padrões de ScreenshotOne, Hyperping, Hunchly e Evidence Collector.
  // Cada entrada: [seletor CSS, categoria forense]
  var knownSelectors = [
    // Chat widgets — WhatsApp
    ['[class*="whatsapp"]', 'chat_widget'],
    ['[id*="whatsapp"]', 'chat_widget'],
    ['[class*="wa-widget"]', 'chat_widget'],
    ['iframe[src*="wa.me"]', 'chat_widget'],
    ['iframe[src*="whatsapp"]', 'chat_widget'],
    // Chat widgets — Intercom
    ['#intercom-container', 'chat_widget'],
    ['.intercom-launcher', 'chat_widget'],
    ['.intercom-messenger', 'chat_widget'],
    ['.intercom-lightweight-app', 'chat_widget'],
    ['iframe[name="intercom-messenger-frame"]', 'chat_widget'],
    // Chat widgets — Drift
    ['#drift-widget', 'chat_widget'],
    ['#drift-frame-controller', 'chat_widget'],
    ['iframe[title*="Drift"]', 'chat_widget'],
    // Chat widgets — Tawk.to
    ['.tawk-min-container', 'chat_widget'],
    ['#tawk-bubble-container', 'chat_widget'],
    ['[class*="tawk"]', 'chat_widget'],
    ['iframe[title*="chat widget"]', 'chat_widget'],
    // Chat widgets — Crisp
    ['.crisp-client', 'chat_widget'],
    ['#crisp-chatbox', 'chat_widget'],
    // Chat widgets — Zendesk
    ['#launcher', 'chat_widget'],
    ['iframe#webWidget', 'chat_widget'],
    ['[class*="zopim"]', 'chat_widget'],
    ['#zendesk_widget', 'chat_widget'],
    // Chat widgets — HubSpot
    ['#hubspot-messages-iframe-container', 'chat_widget'],
    ['#hs-chat-open', 'chat_widget'],
    // Chat widgets — Tidio
    ['#tidio-chat', 'chat_widget'],
    ['iframe[title*="Tidio"]', 'chat_widget'],
    // Chat widgets — Freshchat
    ['#fc_frame', 'chat_widget'],
    ['.freshchat-widget', 'chat_widget'],
    // Chat widgets — Olark
    ['#olark-wrapper', 'chat_widget'],
    ['#habla_window_div', 'chat_widget'],
    // Chat widgets — LiveChat
    ['#chat-widget-container', 'chat_widget'],
    ['iframe[title*="LiveChat"]', 'chat_widget'],
    // Chat widgets — JivoChat (popular no Brasil)
    ['#jivo-iframe-container', 'chat_widget'],
    ['.jivo_shadow_container', 'chat_widget'],
    ['jdiv', 'chat_widget'],
    // Chat widgets — Smartsupp
    ['#smartsupp-widget-container', 'chat_widget'],
    // Chat widgets — RD Station (popular no Brasil)
    ['.rdstation-popup', 'chat_widget'],
    ['#rd-floating-button', 'chat_widget'],
    // Chat widgets — Chatwoot
    ['.woot-widget-holder', 'chat_widget'],
    // Cookie banners — plataformas conhecidas
    ['#onetrust-banner-sdk', 'cookie_banner'],
    ['#onetrust-consent-sdk', 'cookie_banner'],
    ['#CybotCookiebotDialog', 'cookie_banner'],
    ['#CybotCookiebotDialogBodyUnderlay', 'cookie_banner'],
    ['.cc-window', 'cookie_banner'],
    ['.cc-banner', 'cookie_banner'],
    ['#cookie-law-info-bar', 'cookie_banner'],
    ['[class*="cookie-consent"]', 'cookie_banner'],
    ['[class*="cookie-banner"]', 'cookie_banner'],
    ['[id*="cookie-banner"]', 'cookie_banner'],
    ['[id*="cookie-notice"]', 'cookie_banner'],
    ['[class*="cookie-notice"]', 'cookie_banner'],
    ['[class*="lgpd"]', 'cookie_banner'],
    ['[id*="lgpd"]', 'cookie_banner'],
    ['[class*="gdpr"]', 'cookie_banner'],
    ['#termly-code-snippet-support', 'cookie_banner'],
    ['.osano-cm-window', 'cookie_banner'],
    // Botões flutuantes genéricos
    ['[class*="back-to-top"]', 'floating_button'],
    ['[class*="scroll-to-top"]', 'floating_button'],
    ['[id*="back-to-top"]', 'floating_button'],
    ['[class*="floating-btn"]', 'floating_button'],
    ['[class*="floating-button"]', 'floating_button'],
    ['[class*="fab-button"]', 'floating_button'],
  ];

  for (var i = 0; i < knownSelectors.length; i++) {
    try {
      var matches = document.querySelectorAll(knownSelectors[i][0]);
      for (var j = 0; j < matches.length; j++) {
        var el = matches[j];
        var rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) continue;
        var elStyle = window.getComputedStyle(el);
        if (elStyle.display === 'none' && elStyle.visibility === 'hidden') continue;
        hideElement(el, knownSelectors[i][1]);
      }
    } catch(e) {
      // Seletor inválido — ignora silenciosamente
    }
  }

  // ─── Passo 3: Overlays com z-index alto cobrindo grande parte do viewport ───
  for (const el of allElements) {
    if (hiddenSet.has(el)) continue;
    var style = window.getComputedStyle(el);
    var zIndex = parseInt(style.zIndex, 10);
    if (isNaN(zIndex) || zIndex < 9999) continue;
    if (style.position !== 'fixed' && style.position !== 'absolute') continue;

    var rect = el.getBoundingClientRect();
    var coversViewport = rect.width > window.innerWidth * 0.5 && rect.height > window.innerHeight * 0.5;
    if (coversViewport) {
      hideElement(el, 'overlay');
    }
  }

  // Retorna dados da página e modificações
  return {
    modifications: modifications,
    pageHeight: Math.min(document.documentElement.scrollHeight, ${MAX_PAGE_HEIGHT}),
    pageWidth: document.documentElement.scrollWidth,
    viewportHeight: window.innerHeight,
    viewportWidth: window.innerWidth,
    devicePixelRatio: window.devicePixelRatio || 1,
  };
})();
`;

/**
 * Script injetado para restaurar elementos ocultados após a captura.
 */
const DOM_RESTORE_SCRIPT = `
(function() {
  'use strict';
  const allElements = document.querySelectorAll('*');
  for (const el of allElements) {
    // Remove overrides inline aplicados pela limpeza
    el.style.removeProperty('visibility');
    el.style.removeProperty('pointer-events');
    // Restaura position se foi alterado para absolute
    if (el.dataset.lexatoOriginalPosition) {
      el.style.position = el.dataset.lexatoOriginalPosition;
      el.style.top = el.dataset.lexatoOriginalTop || '';
      delete el.dataset.lexatoOriginalPosition;
      delete el.dataset.lexatoOriginalTop;
    }
  }
})();
`;

/**
 * Script injetado após cada scroll para detectar lazy loading e aguardar
 * estabilização visual completa (imagens, fontes, animações CSS, DOM).
 *
 * Combina:
 * - MutationObserver para mudanças no DOM
 * - Espera por img.complete para imagens visíveis no viewport
 * - Espera por document.fonts.ready
 * - requestAnimationFrame para garantir que o frame foi pintado
 *
 * Retorna o número de novos elementos carregados.
 *
 * DC-15: Timeout adaptativo — usa timeout maior para páginas com lazy content
 * e estabilidade visual de 2s sem mutações para considerar carregamento completo.
 */
function createLazyLoadDetectScript(timeoutMs: number, stabilityMs: number): string {
  return `
(function() {
  'use strict';
  return new Promise(function(resolve) {
    var newElements = 0;
    var observer = new MutationObserver(function(mutations) {
      for (var i = 0; i < mutations.length; i++) {
        newElements += mutations[i].addedNodes.length;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    function waitForVisibleImages() {
      var imgs = document.querySelectorAll('img');
      var promises = [];
      var vh = window.innerHeight;
      var scrollY = window.scrollY || window.pageYOffset;

      for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        var rect = img.getBoundingClientRect();
        var inViewport = rect.top < vh + 200 && rect.bottom > -200;
        if (!inViewport) continue;
        if (img.loading === 'lazy') { img.loading = 'eager'; }
        if (img.src && !img.complete) {
          promises.push(new Promise(function(res) {
            var imgRef = img;
            var timeout = setTimeout(function() { res(); }, 4000);
            imgRef.addEventListener('load', function() { clearTimeout(timeout); res(); }, { once: true });
            imgRef.addEventListener('error', function() { clearTimeout(timeout); res(); }, { once: true });
          }));
        }
        if (img.srcset && img.naturalWidth === 0) {
          promises.push(new Promise(function(res) {
            var imgRef = img;
            var timeout = setTimeout(function() { res(); }, 4000);
            imgRef.addEventListener('load', function() { clearTimeout(timeout); res(); }, { once: true });
            imgRef.addEventListener('error', function() { clearTimeout(timeout); res(); }, { once: true });
          }));
        }
      }

      var bgElements = document.querySelectorAll('[style*="background-image"], [style*="background"]');
      for (var j = 0; j < bgElements.length; j++) {
        var el = bgElements[j];
        var elRect = el.getBoundingClientRect();
        if (elRect.top >= vh + 200 || elRect.bottom <= -200) continue;
        var bgStyle = window.getComputedStyle(el).backgroundImage;
        var urlMatch = bgStyle && bgStyle.match(/url\\\\(["']?([^"')]+)["']?\\\\)/);
        if (urlMatch && urlMatch[1]) {
          promises.push(new Promise(function(res) {
            var testImg = new Image();
            var timeout = setTimeout(function() { res(); }, 4000);
            testImg.onload = function() { clearTimeout(timeout); res(); };
            testImg.onerror = function() { clearTimeout(timeout); res(); };
            testImg.src = urlMatch[1];
          }));
        }
      }

      return promises.length > 0 ? Promise.all(promises) : Promise.resolve();
    }

    function waitForDOMSettle() {
      return new Promise(function(res) {
        var timer = null;
        var settleObserver = new MutationObserver(function() {
          clearTimeout(timer);
          timer = setTimeout(function() {
            settleObserver.disconnect();
            res();
          }, ${stabilityMs});
        });
        settleObserver.observe(document.body, { childList: true, subtree: true, attributes: true });
        timer = setTimeout(function() {
          settleObserver.disconnect();
          res();
        }, ${stabilityMs});
      });
    }

    function waitForPaint() {
      return new Promise(function(res) {
        requestAnimationFrame(function() {
          requestAnimationFrame(function() {
            res();
          });
        });
      });
    }

    Promise.all([
      waitForVisibleImages(),
      waitForDOMSettle(),
      typeof document.fonts !== 'undefined' && document.fonts.ready ? document.fonts.ready : Promise.resolve(),
    ])
    .then(function() { return waitForPaint(); })
    .then(function() { observer.disconnect(); resolve(newElements); })
    .catch(function() { observer.disconnect(); resolve(newElements); });

    setTimeout(function() { observer.disconnect(); resolve(newElements); }, ${timeoutMs});
  });
})();
`;
}

/**
 * Script injetado para detectar se a página possui conteúdo lazy loading.
 * Verifica presença de imagens com loading="lazy", data-src, IntersectionObserver, etc.
 * Retorna informações sobre lazy content para ajustar timeout de captura (DC-15).
 */
const DETECT_LAZY_CONTENT_SCRIPT = `
(function() {
  'use strict';
  var lazyImages = document.querySelectorAll('img[loading="lazy"], img[data-src], img[data-srcset]');
  var lazyIframes = document.querySelectorAll('iframe[loading="lazy"]');
  var lazyScripts = document.querySelectorAll('script[src*="lazy"], script[src*="intersection"]');
  return {
    hasLazyContent: lazyImages.length > 0 || lazyIframes.length > 0 || lazyScripts.length > 0,
    lazyImageCount: lazyImages.length,
    lazyIframeCount: lazyIframes.length,
  };
})();
`;

/**
 * Script injetado para serializar o DOM completo antes de qualquer modificação.
 * Retorna o outerHTML do documentElement — snapshot fiel do estado original.
 * Conforme ISO/IEC 27037: preservação do estado original da evidência.
 */
const DOM_SERIALIZE_SCRIPT = `
(function() {
  'use strict';
  return document.documentElement.outerHTML;
})();
`;

/**
 * Script injetado para efeito visual de flash durante captura de cada segmento.
 * Cria um overlay branco semi-transparente que desaparece rapidamente,
 * simulando o "flash" de uma câmera. Não interfere na captura pois é
 * executado APÓS a captura do segmento.
 */
const CAPTURE_FLASH_SCRIPT = `
(function() {
  'use strict';
  const flash = document.createElement('div');
  flash.id = '__lexato_capture_flash__';
  flash.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(255,255,255,0.35);pointer-events:none;transition:opacity 0.3s ease-out;opacity:1;';
  document.body.appendChild(flash);
  requestAnimationFrame(function() {
    setTimeout(function() {
      flash.style.opacity = '0';
      setTimeout(function() { flash.remove(); }, 350);
    }, 80);
  });
})();
`;

/**
 * Script para forçar carregamento de imagens lazy e conteúdo dinâmico.
 * Percorre toda a página via scroll programático, aguardando que imagens
 * visíveis no viewport carreguem completamente entre cada passo.
 * Retorna a altura real da página após todo o conteúdo ser carregado.
 */
const PRELOAD_LAZY_CONTENT_SCRIPT = `
(function() {
  'use strict';
  return new Promise(function(resolve) {
    var scrollStep = Math.floor(window.innerHeight * 0.8);
    var maxHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    var currentY = 0;
    var passes = 0;
    var maxPasses = 200;

    // Força carregamento de imagens com loading="lazy"
    document.querySelectorAll('img[loading="lazy"]').forEach(function(img) {
      img.loading = 'eager';
    });

    // Força carregamento de iframes lazy
    document.querySelectorAll('iframe[loading="lazy"]').forEach(function(iframe) {
      iframe.loading = 'eager';
    });

    // Força carregamento de imagens com data-src (padrão comum de lazy loading)
    document.querySelectorAll('img[data-src]').forEach(function(img) {
      if (!img.src || img.src === '' || img.src.includes('placeholder') || img.src.includes('data:')) {
        img.src = img.dataset.src;
      }
    });

    // Força carregamento de imagens com data-srcset
    document.querySelectorAll('img[data-srcset]').forEach(function(img) {
      if (!img.srcset) {
        img.srcset = img.dataset.srcset;
      }
    });

    /**
     * Espera que imagens visíveis no viewport atual estejam carregadas.
     * Timeout individual de 3s por imagem para não travar.
     */
    function waitForViewportImages() {
      return new Promise(function(res) {
        var imgs = document.querySelectorAll('img');
        var promises = [];
        var vh = window.innerHeight;

        for (var i = 0; i < imgs.length; i++) {
          var img = imgs[i];
          var rect = img.getBoundingClientRect();
          if (rect.top > vh + 100 || rect.bottom < -100) continue;
          if (img.src && !img.complete && img.naturalWidth === 0) {
            promises.push(new Promise(function(imgRes) {
              var ref = img;
              var t = setTimeout(function() { imgRes(); }, 3000);
              ref.addEventListener('load', function() { clearTimeout(t); imgRes(); }, { once: true });
              ref.addEventListener('error', function() { clearTimeout(t); imgRes(); }, { once: true });
            }));
          }
        }

        if (promises.length > 0) {
          Promise.all(promises).then(res);
        } else {
          res();
        }
      });
    }

    function scrollAndWait() {
      if (currentY >= maxHeight || passes >= maxPasses) {
        // Retorna ao topo e resolve com a altura final
        window.scrollTo(0, 0);
        // Espera estabilização final após retornar ao topo
        setTimeout(function() {
          // Espera fontes carregarem
          var fontsReady = typeof document.fonts !== 'undefined' && document.fonts.ready
            ? document.fonts.ready
            : Promise.resolve();

          fontsReady.then(function() {
            var finalHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
            resolve(finalHeight);
          });
        }, 500);
        return;
      }

      window.scrollTo(0, currentY);
      passes++;

      // Atualiza maxHeight caso a página tenha crescido (infinite scroll)
      var newMax = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
      if (newMax > maxHeight) maxHeight = Math.min(newMax, ${MAX_PAGE_HEIGHT});

      currentY += scrollStep;

      // Espera imagens do viewport carregarem + delay mínimo entre scrolls
      waitForViewportImages().then(function() {
        setTimeout(scrollAndWait, ${PRELOAD_SCROLL_DELAY_MS});
      });
    }

    scrollAndWait();
  });
})();
`;





/**
 * Garante que o diretório de capturas temporárias existe.
 * PERF-08: Usa mkdir assíncrono com recursive (idempotente).
 */
async function ensureCapturesDir(): Promise<string> {
  await fsPromises.mkdir(CAPTURES_DIR, { recursive: true });
  return CAPTURES_DIR;
}

/**
 * Combina múltiplos buffers PNG verticalmente (stitching simples).
 *
 * Usa concatenação raw dos pixels via NativeImage do Electron.
 * Para produção com qualidade máxima, considerar Sharp.
 *
 * @param segments - Buffers PNG de cada segmento
 * @param segmentWidth - Largura de cada segmento em pixels
 * @param segmentHeights - Altura de cada segmento em pixels
 * @returns Buffer PNG da imagem fullpage
 */
/**
 * Combina segmentos PNG verticalmente em uma imagem fullpage.
 *
 * Estratégia:
 * 1. Sharp (preferido): composição direta de PNGs
 * 2. nativeImage do Electron (fallback): decodifica PNGs, concatena bitmaps
 *    raw em device pixels, reconstrói a imagem
 *
 * IMPORTANTE: nativeImage.getBitmap() retorna referência ao bitmap interno
 * que pode ser invalidada. Usamos Buffer.from() para copiar imediatamente.
 * nativeImage.getSize() retorna CSS pixels; o bitmap real pode ser maior
 * em displays Retina (DPR 2x).
 *
 * @param segments - Buffers PNG de cada segmento com altura CSS
 * @param segmentWidth - Largura CSS de cada segmento
 * @returns Buffer PNG da imagem fullpage
 */
async function stitchSegments(
  segments: { buffer: Buffer; height: number }[],
  segmentWidth: number,
): Promise<Buffer> {
  if (segments.length === 0) return Buffer.alloc(0);
  if (segments.length === 1) return segments[0].buffer;

  // Tenta usar Sharp se disponível (melhor qualidade e performance)
  try {
    const sharp = require('sharp');
    const totalHeight = segments.reduce((sum, s) => sum + s.height, 0);

    const composites = [];
    let yOffset = 0;
    for (const seg of segments) {
      composites.push({
        input: seg.buffer,
        top: yOffset,
        left: 0,
      });
      yOffset += seg.height;
    }

    return await sharp({
      create: {
        width: segmentWidth,
        height: totalHeight,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      },
    })
      .composite(composites)
      .png({ compressionLevel: 6 })
      .toBuffer();
  } catch {
    // Sharp não disponível — usa nativeImage do Electron para stitching
    logger.warn('Sharp não disponível — usando nativeImage do Electron para stitching');

    try {
      const { nativeImage } = require('electron');

      // Passo 1: Decodifica cada segmento e copia o bitmap imediatamente.
      // IMPORTANTE: Buffer.from(getBitmap()) copia os dados antes que o GC
      // do nativeImage invalide a referência interna.
      const rawSegments: { bitmap: Buffer; width: number; height: number }[] = [];
      for (let i = 0; i < segments.length; i++) {
        // Copia o buffer PNG para evitar que nativeImage detach o original
        const pngCopy = Buffer.from(segments[i].buffer);
        const img = nativeImage.createFromBuffer(pngCopy);
        const cssSize = img.getSize();

        if (cssSize.width === 0 || cssSize.height === 0) {
          logger.warn(`Segmento ${i}: createFromBuffer retornou dimensões CSS zero — tentando createFromBuffer com options`);
          continue;
        }

        // getBitmap() retorna referência interna — copiar imediatamente
        const bitmapRef = img.getBitmap();
        const bitmap = Buffer.from(bitmapRef);
        const bitmapLen = bitmap.length;

        // Calcula dimensões reais em device pixels a partir do tamanho do bitmap
        // bitmap = width_dev * height_dev * 4 (BGRA)
        // Sabemos cssWidth e cssHeight; DPR = sqrt(bitmapLen / (cssW * cssH * 4))
        // Ou mais simples: devWidth = bitmapLen / (cssHeight * 4) se DPR afeta só width... não.
        // Na verdade: devWidth = cssWidth * DPR, devHeight = cssHeight * DPR
        // bitmapLen = devWidth * devHeight * 4 = cssW * DPR * cssH * DPR * 4
        // DPR = sqrt(bitmapLen / (cssW * cssH * 4))
        const dprSquared = bitmapLen / (cssSize.width * cssSize.height * 4);
        const dpr = Math.round(Math.sqrt(dprSquared));
        const devWidth = cssSize.width * dpr;
        const devHeight = cssSize.height * dpr;

        // Sanity check
        const expectedLen = devWidth * devHeight * 4;
        if (expectedLen !== bitmapLen) {
          logger.warn(`Segmento ${i}: bitmap size mismatch — esperado=${expectedLen}, real=${bitmapLen}, css=${cssSize.width}x${cssSize.height}, dpr=${dpr}`);
          // Tenta calcular diretamente
          // devWidth é constante (todos os segmentos têm mesma largura)
          // devHeight = bitmapLen / (devWidth * 4)
          if (rawSegments.length > 0) {
            const knownDevWidth = rawSegments[0].width;
            const calcDevHeight = bitmapLen / (knownDevWidth * 4);
            if (Number.isInteger(calcDevHeight) && calcDevHeight > 0) {
              rawSegments.push({ bitmap, width: knownDevWidth, height: calcDevHeight });
              continue;
            }
          }
          continue;
        }

        rawSegments.push({ bitmap, width: devWidth, height: devHeight });
      }

      if (rawSegments.length === 0) {
        logger.error('Nenhum segmento válido para stitching — retornando primeiro segmento');
        return segments[0].buffer;
      }

      const devTotalWidth = rawSegments[0].width;
      const devTotalHeight = rawSegments.reduce((sum, s) => sum + s.height, 0);
      const dpr = devTotalWidth / segmentWidth;

      logger.debug(`nativeImage stitching: ${rawSegments.length} segmentos, device=${devTotalWidth}x${devTotalHeight}, DPR=${dpr}`);

      // Passo 2: Concatena bitmaps BGRA verticalmente
      const totalBytes = devTotalWidth * devTotalHeight * 4;
      const combined = Buffer.alloc(totalBytes);
      let offset = 0;
      for (const seg of rawSegments) {
        const segBytes = seg.width * seg.height * 4;
        seg.bitmap.copy(combined, offset, 0, Math.min(segBytes, seg.bitmap.length));
        offset += segBytes;
      }

      // Passo 3: Reconstrói imagem PNG via createFromBitmap
      const stitchedImage = nativeImage.createFromBitmap(combined, {
        width: devTotalWidth,
        height: devTotalHeight,
        scaleFactor: dpr,
      });

      const pngResult = stitchedImage.toPNG();
      if (pngResult.length > 0) {
        logger.debug(`nativeImage stitching concluído: ${pngResult.length} bytes`);
        return pngResult;
      }

      // Fallback: tenta sem scaleFactor
      logger.warn('toPNG() retornou vazio com scaleFactor — tentando sem scaleFactor');
      const fallbackImage = nativeImage.createFromBitmap(combined, {
        width: devTotalWidth,
        height: devTotalHeight,
      });
      const fallbackPng = fallbackImage.toPNG();
      if (fallbackPng.length > 0) {
        return fallbackPng;
      }

      logger.error('nativeImage.toPNG() retornou buffer vazio — usando primeiro segmento');
      return segments[0].buffer;
    } catch (electronErr) {
      logger.error('Falha no stitching via nativeImage:', electronErr);
      logger.warn('Retornando primeiro segmento como fallback');
      return segments[0].buffer;
    }
  }
}

/**
 * Combina segmentos com crop do último segmento parcial.
 *
 * Quando a altura da página não é múltiplo exato do viewport, o último
 * segmento captura mais do que o necessário (viewport inteiro). Esta função
 * recorta o último segmento para incluir apenas a parte visível restante,
 * evitando sobreposição na imagem final.
 *
 * @param segments - Buffers PNG de cada segmento
 * @param segmentWidth - Largura de cada segmento em pixels CSS
 * @param lastSegmentVisibleHeight - Altura visível do último segmento (pixels CSS)
 * @returns Buffer PNG da imagem fullpage
 */
async function stitchSegmentsWithCrop(
  segments: { buffer: Buffer; height: number }[],
  segmentWidth: number,
  lastSegmentVisibleHeight: number,
): Promise<Buffer> {
  if (segments.length === 0) return Buffer.alloc(0);
  if (segments.length === 1) return segments[0].buffer;

  try {
    const sharp = require('sharp');

    const lastSegment = segments[segments.length - 1];
    const lastMeta = await sharp(lastSegment.buffer).metadata();
    const lastFullHeight = lastMeta.height ?? lastSegment.height;
    const lastFullWidth = lastMeta.width ?? segmentWidth;

    const firstMeta = await sharp(segments[0].buffer).metadata();
    const dpr = firstMeta.width ? firstMeta.width / segmentWidth : 1;
    const cropHeight = Math.round(lastSegmentVisibleHeight * dpr);

    const croppedLast = await sharp(lastSegment.buffer)
      .extract({
        left: 0,
        top: lastFullHeight - cropHeight,
        width: lastFullWidth,
        height: cropHeight,
      })
      .toBuffer();

    const allSegments = [
      ...segments.slice(0, -1),
      { buffer: croppedLast, height: cropHeight },
    ];

    const composites = [];
    let yOffset = 0;
    for (let i = 0; i < allSegments.length; i++) {
      const meta = i < segments.length - 1
        ? await sharp(allSegments[i].buffer).metadata()
        : { height: cropHeight };
      const h = meta.height ?? allSegments[i].height;

      composites.push({
        input: allSegments[i].buffer,
        top: yOffset,
        left: 0,
      });
      yOffset += h;
    }

    return await sharp({
      create: {
        width: firstMeta.width ?? segmentWidth,
        height: yOffset,
        channels: 4 as const,
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      },
    })
      .composite(composites)
      .png({ compressionLevel: 6 })
      .toBuffer();
  } catch {
    // Sharp não disponível — fallback com crop via nativeImage.crop()
    logger.warn('Sharp indisponível para crop — usando nativeImage.crop() + stitching');

    try {
      const { nativeImage } = require('electron');

      // Copia buffer do último segmento para evitar detach
      const lastPngCopy = Buffer.from(segments[segments.length - 1].buffer);
      const lastImg = nativeImage.createFromBuffer(lastPngCopy);
      const lastSize = lastImg.getSize();

      if (lastSize.width === 0 || lastSize.height === 0) {
        logger.warn('Último segmento com dimensões zero — stitching sem crop');
        return stitchSegments(segments, segmentWidth);
      }

      const cropY = lastSize.height - lastSegmentVisibleHeight;
      const croppedLastImg = lastImg.crop({
        x: 0,
        y: Math.max(0, cropY),
        width: lastSize.width,
        height: Math.min(lastSegmentVisibleHeight, lastSize.height),
      });
      const croppedLastBuffer = croppedLastImg.toPNG();

      if (croppedLastBuffer.length === 0) {
        logger.warn('Crop do último segmento retornou vazio — stitching sem crop');
        return stitchSegments(segments, segmentWidth);
      }

      // Monta segmentos com o último cropado — copia buffers originais
      const croppedSegments = [
        ...segments.slice(0, -1).map(s => ({ buffer: Buffer.from(s.buffer), height: s.height })),
        { buffer: croppedLastBuffer, height: lastSegmentVisibleHeight },
      ];

      return stitchSegments(croppedSegments, segmentWidth);
    } catch (cropErr) {
      logger.error('Falha no crop via nativeImage:', cropErr);
      return stitchSegments(segments, segmentWidth);
    }
  }
}

/**
 * Largura do thumbnail do viewport visível (px).
 * Gera miniatura proporcional para prévia rápida.
 */
const THUMBNAIL_WIDTH = 250;

/**
 * Script injetado para extrair a URL do favicon da página.
 * Busca em <link rel="icon">, <link rel="shortcut icon"> e fallback /favicon.ico.
 */
const FAVICON_EXTRACT_SCRIPT = `
(function() {
  'use strict';
  // Busca link[rel] com ícone
  const selectors = [
    'link[rel="icon"]',
    'link[rel="shortcut icon"]',
    'link[rel="apple-touch-icon"]',
    'link[rel="apple-touch-icon-precomposed"]',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.href) return el.href;
  }
  // Fallback: /favicon.ico
  try {
    return new URL('/favicon.ico', window.location.origin).href;
  } catch {
    return null;
  }
})();
`;

/**
 * Baixa um recurso via HTTP(S) e retorna o Buffer.
 * Timeout de 5 segundos para não travar a captura.
 */
async function downloadResource(url: string): Promise<Buffer | null> {
  try {
    const { net } = require('electron');
    return new Promise<Buffer | null>((resolve) => {
      const request = net.request(url);
      const chunks: Buffer[] = [];
      let resolved = false;

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          request.abort();
          resolve(null);
        }
      }, 5000);

      request.on('response', (response: { statusCode: number; on: (event: string, cb: (...args: unknown[]) => void) => void }) => {
        if (response.statusCode !== 200) {
          clearTimeout(timeout);
          resolved = true;
          resolve(null);
          return;
        }
        response.on('data', (...args: unknown[]) => {
          chunks.push(Buffer.from(args[0] as Buffer));
        });
        response.on('end', () => {
          clearTimeout(timeout);
          if (!resolved) {
            resolved = true;
            resolve(Buffer.concat(chunks));
          }
        });
      });

      request.on('error', () => {
        clearTimeout(timeout);
        if (!resolved) {
          resolved = true;
          resolve(null);
        }
      });

      request.end();
    });
  } catch {
    return null;
  }
}

/**
 * Gera thumbnail redimensionado de um buffer PNG.
 * Usa Sharp se disponível, senão retorna o buffer original.
 */
async function generateThumbnail(pngBuffer: Buffer, targetWidth: number): Promise<Buffer> {
  try {
    const sharp = require('sharp');
    return await sharp(pngBuffer)
      .resize({ width: targetWidth, withoutEnlargement: true })
      .png({ compressionLevel: 8 })
      .toBuffer();
  } catch {
    // Sharp indisponível — retorna buffer original
    logger.warn('Sharp indisponível para thumbnail — usando imagem original');
    return pngBuffer;
  }
}

/**
 * Verificação de integridade pós-escrita (ISO/IEC 27037 §7.1.3).
 *
 * Re-lê o arquivo do disco e recalcula o hash SHA-256 para confirmar
 * que o conteúdo gravado corresponde ao hash original. Detecta corrupção
 * silenciosa de disco, falhas de I/O e adulteração.
 *
 * @param filePath - Caminho do arquivo a verificar
 * @param expectedHash - Hash SHA-256 esperado (calculado do buffer original)
 * @param hashWorker - Worker para cálculo de hash
 * @param label - Rótulo descritivo para logs
 * @returns true se íntegro, false se corrompido
 */
async function verifyFileIntegrity(
  filePath: string,
  expectedHash: string,
  hashWorker: IHashWorker,
  label: string,
): Promise<boolean> {
  try {
    // PERF-08: Usa hashFile (streaming no worker thread) em vez de readFileSync + hashBuffer.
    // Evita carregar o arquivo inteiro em memória do main process.
    const reReadHash = await hashWorker.hashFile(filePath);
    const match = reReadHash === expectedHash;
    if (!match) {
      logger.error(`FALHA DE INTEGRIDADE: ${label} — esperado=${expectedHash}, obtido=${reReadHash}`);
    }
    return match;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    logger.error(`FALHA DE INTEGRIDADE: ${label} — arquivo inacessível (${code ?? 'erro desconhecido'})`);
    return false;
  }
}

/**
 * Orquestra a captura fullpage forense completa.
 *
 * Fluxo otimizado:
 * 1. Preservação do HTML (MHTML) ANTES de qualquer modificação no DOM
 * 2. Download do favicon da página
 * 3. Captura do thumbnail do viewport visível (miniatura ~250px)
 * 4. Análise e limpeza forense do DOM (oculta elementos fixos/sticky)
 * 5. Captura por segmentos com detecção de lazy loading
 * 6. Restauração do DOM original
 * 7. Stitching dos segmentos em imagem fullpage
 * 8. Hashing SHA-256 de todos os artefatos
 * 9. Construção da Merkle Tree
 *
 * @param webContents - WebContents do WebContentsView
 * @param deps - Dependências injetadas
 * @param sessionMetadata - Metadados da sessão
 * @returns Resultado completo com caminhos, hashes, segmentos e registro forense
 */
export async function captureFullpageScreenshot(
  webContents: IScreenshotWebContents,
  deps: ScreenshotCaptureDeps,
  sessionMetadata: ScreenshotSessionMetadata,
): Promise<FullpageScreenshotResult> {
  const { hashWorker, merkleTreeBuilder, forensicLogger, ntpClient, requestInterceptor, onProgress } = deps;
  const t0 = Date.now();
  const captureId = crypto.randomUUID();
  const capturesDir = await ensureCapturesDir();

  const currentUrl = webContents.getURL();

  // Span de operacao para medir duracao total da captura (Requisito 2.4, 2.5)
  const captureSpan: SpanHandle = logger.startOperation('captureFullpageScreenshot', {
    captureId,
    sessionId: sessionMetadata.sessionId,
  });

  // Log INFO de inicio da captura (Requisito 2.4)
  logger.info('Captura de screenshot iniciada', JSON.stringify({
    url: currentUrl,
    method: 'fullpage',
    captureId,
    sessionId: sessionMetadata.sessionId,
  }));

  const progress = (p: ScreenshotProgress) => {
    logger.debug(`${p.phase}: ${p.message}`);
    onProgress?.(p);
  };

  // ─── Passo 0: Acopla interceptor de requisições HTTP (ISO 27037 — rastreabilidade) ──
  if (requestInterceptor) {
    requestInterceptor.attach(webContents);
    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'html_preserved',
      details: 'Interceptor de requisições HTTP acoplado ao webContents',
    });
  }

  try {
    // ─── Passo 1: Serialização do DOM original (ISO 27037 — preservação do estado) ──
    // Hash do outerHTML ANTES de qualquer modificação — prova de estado original
    progress({ phase: 'dom_serialization', message: 'Serializando DOM original para hash de integridade...' });

    const domOriginalHtml = await webContents.executeJavaScript(DOM_SERIALIZE_SCRIPT) as string;
    const domOriginalHash = await hashWorker.hashString(domOriginalHtml);

    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'html_preserved',
      details: `DOM original serializado: ${domOriginalHtml.length} chars, hash=${domOriginalHash}`,
    });

    // ─── Passo 2: Preservação do HTML (MHTML) — ANTES de qualquer modificação ──
    progress({ phase: 'preserving_html', message: 'Salvando HTML completo da página (MHTML) antes de modificações...' });

    const pageTitle = webContents.getTitle();

    const mhtmlPath = path.join(capturesDir, `${captureId}.mhtml`);
    await webContents.savePage(mhtmlPath, 'MHTML');

    // PERF-08: Usa stat/hashFile assíncronos para não bloquear o main process
    const mhtmlStats = await fsPromises.stat(mhtmlPath);
    const mhtmlHash = await hashWorker.hashFile(mhtmlPath);

    forensicLogger.logHtmlDownload({
      url: currentUrl,
      sha256: mhtmlHash,
      fileSize: mhtmlStats.size,
    });

    // Log INFO para download de MHTML (Requisito 2.10)
    logger.info('Download de MHTML concluido', JSON.stringify({
      url: currentUrl,
      fileSize: mhtmlStats.size,
      hash: mhtmlHash,
    }));

    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'html_preserved',
      details: `MHTML salvo ANTES da limpeza do DOM: ${mhtmlStats.size} bytes, hash=${mhtmlHash}`,
    });

    // ─── Passo 3: Download do favicon ──────────────────────────────
    progress({ phase: 'downloading_assets', message: 'Baixando favicon da página...' });

    let faviconPath: string | null = null;
    let faviconHash: string | null = null;
    let faviconBase64: string | null = null;

    try {
      const faviconUrl = await webContents.executeJavaScript(FAVICON_EXTRACT_SCRIPT) as string | null;

      if (faviconUrl) {
        const faviconBuffer = await downloadResource(faviconUrl);

        if (faviconBuffer && faviconBuffer.length > 0) {
          const isPng = faviconBuffer[0] === 0x89 && faviconBuffer[1] === 0x50;
          const ext = isPng ? 'png' : 'ico';
          faviconPath = path.join(capturesDir, `${captureId}_favicon.${ext}`);
          // PERF-08: Escrita assíncrona para não bloquear o main process
          await fsPromises.writeFile(faviconPath, faviconBuffer);

          faviconHash = await hashWorker.hashBuffer(faviconBuffer);

          const mimeType = isPng ? 'image/png' : 'image/x-icon';
          faviconBase64 = `data:${mimeType};base64,${faviconBuffer.toString('base64')}`;

          forensicLogger.logEvent('capture_event', {
            timestampUTC: ntpClient.getAdjustedTimestamp(),
            event: 'favicon_downloaded',
            details: `Favicon salvo: ${faviconUrl} → ${faviconPath} (${faviconBuffer.length} bytes, hash=${faviconHash})`,
          });
        }
      }
    } catch (err) {
      logger.warn('Falha ao baixar favicon (não-crítico):', err);
    }

    // ─── Passo 4: Captura do thumbnail do viewport visível ─────────
    progress({ phase: 'capturing_thumbnail', message: 'Gerando thumbnail do viewport visível...' });

    const viewportImage = await webContents.capturePage();
    const viewportBuffer = viewportImage.toPNG();
    const viewportSize = viewportImage.getSize();

    const thumbnailBuffer = await generateThumbnail(viewportBuffer, THUMBNAIL_WIDTH);
    const thumbnailPath = path.join(capturesDir, `${captureId}_thumb.png`);
    // PERF-08: Escrita assíncrona para não bloquear o main process
    await fsPromises.writeFile(thumbnailPath, thumbnailBuffer);

    const thumbnailHash = await hashWorker.hashBuffer(thumbnailBuffer);

    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'thumbnail_captured',
      details: `Thumbnail do viewport: ${viewportSize.width}x${viewportSize.height} → ${THUMBNAIL_WIDTH}px largura, hash=${thumbnailHash}`,
    });

    // ─── Passo 4.5: Pré-carregamento de conteúdo lazy ─────────────
    progress({ phase: 'preloading_content', message: 'Pré-carregando conteúdo lazy (imagens, iframes)...' });

    const preloadedPageHeight = await webContents.executeJavaScript(PRELOAD_LAZY_CONTENT_SCRIPT) as number;
    const effectivePageHeight = Math.min(preloadedPageHeight, MAX_PAGE_HEIGHT);

    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'lazy_content_preloaded',
      details: `Conteúdo lazy pré-carregado. Altura final: ${effectivePageHeight}px (original: ${preloadedPageHeight}px)`,
    });

    // ─── Passo 5: Análise e limpeza do DOM ──────────────────────────
    progress({ phase: 'dom_analysis', message: 'Analisando estrutura do DOM...' });

    const domResult = await webContents.executeJavaScript(
      DOM_CLEANUP_SCRIPT.replace('__NTP_TIMESTAMP__', ntpClient.getAdjustedTimestamp()),
    ) as {
      modifications: ForensicDOMModification[];
      pageHeight: number;
      pageWidth: number;
      viewportHeight: number;
      viewportWidth: number;
      devicePixelRatio: number;
    };

    const { modifications, viewportHeight, viewportWidth } = domResult;
    // Usa a altura pré-carregada (mais precisa após lazy loading)
    const pageHeight = Math.max(domResult.pageHeight, effectivePageHeight);

    progress({
      phase: 'dom_cleanup',
      message: `${modifications.length} elementos fixos ocultados para captura forense`,
    });

    for (const mod of modifications) {
      forensicLogger.logEvent('dom_modification', {
        captureId,
        ...mod,
      });
    }

    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'dom_cleanup_complete',
      details: `${modifications.length} elementos ocultados. Altura da página: ${pageHeight}px`,
    });

    // ─── Passo 6: Captura fullpage via scroll+stitch (método comprovado) ──────
    // Baseado no padrão usado por ScreenshotOne, puppeteer-full-page-screenshot,
    // fullpage-puppeteer-screenshot e ferramentas forenses (Hunchly, Evidence Collector):
    //
    // 1. Scroll incremental com window.scrollBy(0, viewportHeight)
    // 2. capturePage() captura apenas o viewport visível (sem redimensionar)
    // 3. Espera entre scrolls para lazy loading, animações e fontes
    // 4. Crop do último segmento (que pode ser parcial)
    // 5. Stitch vertical dos segmentos via Sharp ou nativeImage
    //
    // Este método é mais confiável que CDP Page.captureScreenshot com
    // captureBeyondViewport:true, que causa reflow massivo e quebra
    // lazy loading, animações CSS e elementos dependentes do viewport.

    let fullpageBuffer: Buffer;
    const segments: CaptureSegment[] = [];

    const totalSegments = Math.ceil(pageHeight / viewportHeight);
    const extraHeight = pageHeight % viewportHeight;
    const segmentBuffers: { buffer: Buffer; height: number }[] = [];

    // DC-15: Detecta se a página possui lazy loading para ajustar timeout
    let lazyLoadTimeout = LAZY_LOAD_TIMEOUT_WITHOUT_LAZY_MS;
    let lazyStabilityMs = DOM_SETTLE_MS;
    try {
      const lazyInfo = await webContents.executeJavaScript(DETECT_LAZY_CONTENT_SCRIPT) as {
        hasLazyContent: boolean;
        lazyImageCount: number;
        lazyIframeCount: number;
      };
      if (lazyInfo.hasLazyContent) {
        lazyLoadTimeout = LAZY_LOAD_TIMEOUT_WITH_LAZY_MS;
        lazyStabilityMs = VISUAL_STABILITY_MS;
        forensicLogger.logEvent('capture_event', {
          timestampUTC: ntpClient.getAdjustedTimestamp(),
          event: 'lazy_content_detected',
          details: `Página com lazy loading: ${lazyInfo.lazyImageCount} imagens, ${lazyInfo.lazyIframeCount} iframes. Timeout ajustado para ${lazyLoadTimeout}ms, estabilidade=${lazyStabilityMs}ms`,
        });
      }
    } catch {
      // Falha na detecção não bloqueia — usa timeout conservador
      lazyLoadTimeout = LAZY_LOAD_TIMEOUT_WITH_LAZY_MS;
      lazyStabilityMs = VISUAL_STABILITY_MS;
    }

    // Gera script de detecção com timeout adaptativo
    const lazyLoadScript = createLazyLoadDetectScript(lazyLoadTimeout, lazyStabilityMs);

    progress({
      phase: 'capturing_fullpage',
      currentSegment: 0,
      totalSegments,
      message: `Iniciando captura de ${totalSegments} segmentos (${pageHeight}px total, viewport=${viewportHeight}px)`,
    });

    // Posiciona no topo antes de iniciar
    await webContents.executeJavaScript('window.scrollTo(0, 0)');
    await new Promise((r) => setTimeout(r, 500));

    for (let i = 0; i < totalSegments; i++) {
      progress({
        phase: 'capturing_segment',
        currentSegment: i + 1,
        totalSegments,
        message: `Capturando segmento ${i + 1}/${totalSegments}`,
      });

      // Scroll para a posição do segmento (exceto o primeiro que já está no topo)
      if (i > 0) {
        await webContents.executeJavaScript(`window.scrollBy(0, ${viewportHeight})`);
      }

      // Aguarda estabilização: lazy loading, imagens, fontes, DOM, animações
      progress({
        phase: 'waiting_lazy_load',
        currentSegment: i + 1,
        totalSegments,
        message: `Aguardando estabilização visual (segmento ${i + 1})...`,
      });

      const lazyT0 = Date.now();
      const newElements = await webContents.executeJavaScript(lazyLoadScript) as number;
      const lazyWaitMs = Date.now() - lazyT0;

      // Espera pré-captura: duplo rAF + settle para garantir pintura completa
      await webContents.executeJavaScript(`
        new Promise(function(resolve) {
          requestAnimationFrame(function() {
            requestAnimationFrame(function() {
              setTimeout(resolve, ${PRE_CAPTURE_SETTLE_MS});
            });
          });
        });
      `);

      // Captura o viewport visível (sem redimensionar — captura fiel)
      const nativeImage = await webContents.capturePage();
      const pngBuffer = nativeImage.toPNG();
      const size = nativeImage.getSize();

      // Efeito visual de flash APÓS a captura (não interfere na imagem)
      webContents.executeJavaScript(CAPTURE_FLASH_SCRIPT).catch(() => {});

      const segmentPath = path.join(capturesDir, `${captureId}_seg${i}.png`);
      // PERF-08: Escrita assíncrona para não bloquear o main process
      await fsPromises.writeFile(segmentPath, pngBuffer);

      const segmentHash = await hashWorker.hashBuffer(pngBuffer);

      // O último segmento pode ser parcial (altura < viewportHeight)
      // O crop será feito no stitching
      const isLastSegment = i === totalSegments - 1;
      const segmentEffectiveHeight = (isLastSegment && extraHeight > 0)
        ? extraHeight
        : size.height;

      segments.push({
        index: i,
        scrollY: i * viewportHeight,
        height: segmentEffectiveHeight,
        filePath: segmentPath,
        hash: segmentHash,
        newElementsLoaded: newElements,
        lazyLoadWaitMs: lazyWaitMs,
      });

      segmentBuffers.push({ buffer: pngBuffer, height: size.height });

      forensicLogger.logEvent('capture_event', {
        timestampUTC: ntpClient.getAdjustedTimestamp(),
        event: 'segment_captured',
        details: `Segmento ${i + 1}/${totalSegments}: scrollY=${i * viewportHeight}, ${size.width}x${size.height}px, ${newElements} novos elementos, espera=${lazyWaitMs}ms${isLastSegment && extraHeight > 0 ? `, parcial=${extraHeight}px` : ''}`,
      });
    }

    // Stitching dos segmentos (com crop do último se parcial)
    progress({ phase: 'stitching', message: `Combinando ${segments.length} segmentos em imagem fullpage...` });

    if (totalSegments === 1) {
      fullpageBuffer = segmentBuffers[0].buffer;
    } else if (extraHeight > 0) {
      // Último segmento é parcial — precisa de crop antes do stitch
      fullpageBuffer = await stitchSegmentsWithCrop(
        segmentBuffers,
        viewportWidth,
        extraHeight,
      );
    } else {
      fullpageBuffer = await stitchSegments(segmentBuffers, viewportWidth);
    }

    // ─── Passo 7: Restaura DOM original ─────────────────────────────
    await webContents.executeJavaScript(DOM_RESTORE_SCRIPT);
    await webContents.executeJavaScript('window.scrollTo(0, 0)');

    // ─── Passo 8: Salva imagem fullpage ─────────────────────────────
    const fullpagePath = path.join(capturesDir, `${captureId}_fullpage.png`);
    // PERF-08: Escrita assíncrona para não bloquear o main process
    await fsPromises.writeFile(fullpagePath, fullpageBuffer);

    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'fullpage_saved',
      details: `Imagem fullpage salva: ${fullpageBuffer.length} bytes, método=scroll+stitch, segmentos=${segments.length}`,
    });

    // ─── Passo 9: Hashing SHA-256 de todos os artefatos ─────────────
    progress({ phase: 'hashing', message: 'Calculando hashes SHA-256...' });

    const fullpageHash = await hashWorker.hashBuffer(fullpageBuffer);

    const fullMetadata = {
      captureId,
      ...sessionMetadata,
      url: currentUrl,
      pageTitle,
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      resolution: { width: viewportWidth, height: pageHeight },
      totalSegments: segments.length,
      domModificationsCount: modifications.length,
      domOriginalHash,
      mhtmlHash,
      fullpageHash,
      thumbnailHash,
      faviconHash,
    };

    const metadataJson = JSON.stringify(fullMetadata);
    const [metadataHash, forensicLogHash] = await Promise.all([
      hashWorker.hashString(metadataJson),
      forensicLogger.getLogHash(),
    ]);

    // ─── Passo 10: Verificação de integridade pós-escrita (ISO 27037 §7.1.3) ──
    progress({ phase: 'integrity_verification', message: 'Verificando integridade dos arquivos gravados...' });

    const integrityChecks = await Promise.all([
      verifyFileIntegrity(fullpagePath, fullpageHash, hashWorker, 'fullpage PNG'),
      verifyFileIntegrity(mhtmlPath, mhtmlHash, hashWorker, 'MHTML'),
      verifyFileIntegrity(thumbnailPath, thumbnailHash, hashWorker, 'thumbnail'),
      ...(faviconPath && faviconHash
        ? [verifyFileIntegrity(faviconPath, faviconHash, hashWorker, 'favicon')]
        : []),
      ...segments.map((seg) => verifyFileIntegrity(seg.filePath, seg.hash, hashWorker, `segmento ${seg.index}`)),
    ]);

    const integrityVerified = integrityChecks.every(Boolean);

    if (!integrityVerified) {
      logger.error('ALERTA: falha na verificação de integridade pós-escrita');
    }

    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'hash_calculated',
      details: `Verificação de integridade pós-escrita: ${integrityVerified ? 'APROVADA' : 'FALHA'} (${integrityChecks.length} arquivos verificados)`,
    });

    // ─── Passo 11: Merkle Tree ──────────────────────────────────────
    const leaves: MerkleLeaf[] = [
      { type: 'capture', hash: fullpageHash, label: `${captureId}_fullpage.png` },
      { type: 'html', hash: mhtmlHash, label: `${captureId}.mhtml` },
      { type: 'html', hash: domOriginalHash, label: 'dom_original_serialized' },
      { type: 'metadata', hash: metadataHash, label: 'metadados da sessão' },
      { type: 'forensic_log', hash: forensicLogHash, label: 'log forense' },
      { type: 'capture', hash: thumbnailHash, label: `${captureId}_thumb.png` },
      ...segments.map((seg) => ({
        type: 'capture' as const,
        hash: seg.hash,
        label: `${captureId}_seg${seg.index}.png`,
      })),
    ];

    if (faviconHash) {
      leaves.push({ type: 'metadata', hash: faviconHash, label: `${captureId}_favicon` });
    }

    const merkleTree = await merkleTreeBuilder.build(leaves);

    const captureTimeMs = Date.now() - t0;

    forensicLogger.logEvent('capture_event', {
      timestampUTC: ntpClient.getAdjustedTimestamp(),
      event: 'fullpage_screenshot_complete',
      details: `Captura fullpage concluída em ${captureTimeMs}ms: ${segments.length} segmentos, ${modifications.length} elementos ocultados, favicon=${!!faviconPath}, integridade=${integrityVerified}, merkleRoot=${merkleTree.root}`,
    });

    progress({ phase: 'complete', message: `Captura concluída em ${captureTimeMs}ms` });

    // Log INFO de conclusao da captura (Requisito 2.5)
    logger.info('Captura de screenshot concluida', JSON.stringify({
      captureId,
      fileSizeBytes: fullpageBuffer.length,
      fullpageHash,
      captureTimeMs,
      segments: segments.length,
      resolution: { width: viewportWidth, height: pageHeight },
      integrityVerified,
    }));

    // Finaliza span de operacao com sucesso (Requisito 2.5)
    logger.endOperation(captureSpan, 'success', {
      captureId,
      fileSizeBytes: fullpageBuffer.length,
      fullpageHash,
      captureTimeMs,
    });

    return {
      captureId,
      merkleRoot: merkleTree.root,
      fullpagePath,
      mhtmlPath,
      fullpageHash,
      mhtmlHash,
      segments,
      domModifications: modifications,
      resolution: { width: viewportWidth, height: pageHeight },
      fileSizeBytes: fullpageBuffer.length,
      totalPageHeight: pageHeight,
      captureTimeMs,
      thumbnailPath,
      thumbnailHash,
      favicon: faviconBase64,
      faviconPath,
      faviconHash,
      domOriginalHash,
      integrityVerified,
    };
  } catch (err: unknown) {
    // Log ERROR em caso de falha na captura (Requisito 2.9)
    const captureTimeMs = Date.now() - t0;
    const errorInfo = err instanceof Error
      ? { name: err.name, message: err.message, stack: err.stack }
      : { name: 'UnknownError', message: String(err) };

    logger.error('Falha na captura de screenshot', JSON.stringify({
      captureId,
      url: currentUrl,
      errorInfo,
      captureTimeMs,
      recoverable: false,
    }));

    logger.endOperation(captureSpan, 'failure', {
      captureId,
      error: err,
      recoverable: false,
    });

    throw err;
  } finally {
    // ─── Passo 12: Desacopla interceptor de requisições (cleanup garantido) ──
    if (requestInterceptor) {
      requestInterceptor.detach();
      logger.debug('Interceptor de requisições HTTP desacoplado');
    }
  }
}
