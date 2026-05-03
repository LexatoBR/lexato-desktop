/**
 * Declaração global para a API exposta pelo preload script.
 * Permite acesso tipado via window.lexatoAPI no renderer.
 */
import type { LexatoAPI } from '../main/preload';

declare global {
  interface Window {
    lexatoAPI: LexatoAPI;
  }
}

declare module '*.svg' {
  const content: string;
  export default content;
}

export {};
