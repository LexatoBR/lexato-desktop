/**
 * @fileoverview Testes de configuração (smoke tests) para deep linking
 * @description Verifica que a configuração do electron-builder, registro de protocolo
 * e roteador de deep links estão corretos.
 *
 * @validates Requirements 1.1, 7.1, 9.1
 *
 * @author Equipe Lexato
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// =============================================================================
// TESTES DE CONFIGURAÇÃO
// =============================================================================

describe('Configuração de deep linking', () => {
  describe('package.json — configuração do electron-builder', () => {
    it('contém protocols com esquema lexato', () => {
      const packageJsonPath = path.resolve(__dirname, '../../../package.json');
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));

      expect(packageJson.build).toBeDefined();
      expect(packageJson.build.protocols).toBeDefined();
      expect(Array.isArray(packageJson.build.protocols)).toBe(true);

      const lexatoProtocol = packageJson.build.protocols.find(
        (p: { name: string; schemes: string[] }) => p.schemes?.includes('lexato')
      );

      expect(lexatoProtocol).toBeDefined();
      expect(lexatoProtocol.name).toBe('Lexato Protocol');
      expect(lexatoProtocol.schemes).toContain('lexato');
    });
  });

  describe('main.ts — registro de protocolo', () => {
    it('main.ts contém registerProtocol antes de whenReady', () => {
      const mainTsPath = path.resolve(__dirname, '../main.ts');
      const mainTsContent = fs.readFileSync(mainTsPath, 'utf-8');

      const registerIndex = mainTsContent.indexOf('registerProtocol()');
      const whenReadyIndex = mainTsContent.indexOf('app.whenReady()');

      expect(registerIndex).toBeGreaterThan(-1);
      expect(whenReadyIndex).toBeGreaterThan(-1);
      // registerProtocol deve aparecer ANTES de whenReady
      expect(registerIndex).toBeLessThan(whenReadyIndex);
    });

    it('main.ts contém registerProtocol para o esquema lexato', () => {
      const mainTsPath = path.resolve(__dirname, '../main.ts');
      const mainTsContent = fs.readFileSync(mainTsPath, 'utf-8');

      // Verifica que o AuthManager.registerProtocol() é chamado
      expect(mainTsContent).toContain('registerProtocol()');
    });
  });

  describe('deep-link-router.ts — roteador de deep links', () => {
    it('deep-link-router.ts exporta DeepLinkRouter e extractDeepLinkFromArgs', () => {
      const routerPath = path.resolve(__dirname, '../deep-link-router.ts');
      const routerContent = fs.readFileSync(routerPath, 'utf-8');

      expect(routerContent).toContain('export class DeepLinkRouter');
      expect(routerContent).toContain('export function extractDeepLinkFromArgs');
    });

    it('deep-link-router.ts registra handler de open-url para macOS', () => {
      const routerPath = path.resolve(__dirname, '../deep-link-router.ts');
      const routerContent = fs.readFileSync(routerPath, 'utf-8');

      expect(routerContent).toContain("app.on('open-url'");
    });

    it('deep-link-router.ts delega deep links do second-instance ao roteador', () => {
      const routerPath = path.resolve(__dirname, '../deep-link-router.ts');
      const routerContent = fs.readFileSync(routerPath, 'utf-8');

      expect(routerContent).toContain('extractDeepLinkFromArgs(commandLine)');
      expect(routerContent).toContain('this.handleUrl');
    });

    it('deep-link-router.ts registra listeners para second-instance', () => {
      const routerPath = path.resolve(__dirname, '../deep-link-router.ts');
      const routerContent = fs.readFileSync(routerPath, 'utf-8');

      expect(routerContent).toContain("app.on('second-instance'");
    });
  });
});
