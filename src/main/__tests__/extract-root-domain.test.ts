/**
 * Testes unitários — extractRootDomain
 *
 * Verifica extração de domínio raiz (domínio registrável) a partir de hostnames,
 * cobrindo gTLDs, ccTLDs compostos, ccTLDs simples, novos gTLDs, IPs, localhost,
 * domínios locais e hostnames com porta.
 *
 * @module extract-root-domain.test
 * @see Requisitos 1.1, 1.2, 1.3, 1.4, 1.5, 12.1, 12.2, 12.3, 12.5, 13.1
 */
import { describe, it, expect } from 'vitest';
import { extractRootDomain } from '../forensic-enrichment-collector';

describe('extractRootDomain — Testes Unitários', () => {
  // ─── gTLDs simples (.com, .net, .org) ─────────────────────────

  describe('gTLDs simples (.com, .net, .org)', () => {
    it('extrai domínio raiz de hostname com subdomínio .com', () => {
      const result = extractRootDomain('www.google.com');
      expect(result.rootDomain).toBe('google.com');
      expect(result.isIp).toBe(false);
      expect(result.isLocalhost).toBe(false);
      expect(result.wasConverted).toBe(true);
    });

    it('extrai domínio raiz de hostname com subdomínio .net', () => {
      const result = extractRootDomain('mail.example.net');
      expect(result.rootDomain).toBe('example.net');
    });

    it('extrai domínio raiz de hostname com subdomínio .org', () => {
      const result = extractRootDomain('docs.wikipedia.org');
      expect(result.rootDomain).toBe('wikipedia.org');
    });
  });

  // ─── ccTLDs compostos (.com.br, .co.uk, .org.br, .com.au) ────

  describe('ccTLDs compostos (.com.br, .co.uk, .org.br, .com.au)', () => {
    it('preserva ccTLD .com.br na extração', () => {
      const result = extractRootDomain('www.exemplo.com.br');
      expect(result.rootDomain).toBe('exemplo.com.br');
      expect(result.wasConverted).toBe(true);
    });

    it('preserva ccTLD .co.uk na extração', () => {
      const result = extractRootDomain('shop.amazon.co.uk');
      expect(result.rootDomain).toBe('amazon.co.uk');
    });

    it('preserva ccTLD .org.br na extração', () => {
      const result = extractRootDomain('www.nic.org.br');
      expect(result.rootDomain).toBe('nic.org.br');
    });

    it('preserva ccTLD .com.au na extração', () => {
      const result = extractRootDomain('news.abc.com.au');
      expect(result.rootDomain).toBe('abc.com.au');
    });

    it('preserva ccTLD .gov.br na extração', () => {
      // "gov.br" é ccTLD composto — "www" é o domínio registrado sob gov.br
      const result = extractRootDomain('portal.governo.gov.br');
      expect(result.rootDomain).toBe('governo.gov.br');
    });

    it('preserva ccTLD .co.jp na extração', () => {
      const result = extractRootDomain('www.rakuten.co.jp');
      expect(result.rootDomain).toBe('rakuten.co.jp');
    });
  });

  // ─── ccTLDs simples (.de, .fr, .jp) ──────────────────────────

  describe('ccTLDs simples (.de, .fr, .jp)', () => {
    it('extrai domínio raiz com ccTLD .de', () => {
      const result = extractRootDomain('www.spiegel.de');
      expect(result.rootDomain).toBe('spiegel.de');
    });

    it('extrai domínio raiz com ccTLD .fr', () => {
      const result = extractRootDomain('www.lemonde.fr');
      expect(result.rootDomain).toBe('lemonde.fr');
    });

    it('extrai domínio raiz com ccTLD .jp', () => {
      const result = extractRootDomain('www.yahoo.jp');
      expect(result.rootDomain).toBe('yahoo.jp');
    });
  });

  // ─── Novos gTLDs (.app, .dev, .io) ───────────────────────────

  describe('novos gTLDs (.app, .dev, .io)', () => {
    it('extrai domínio raiz com gTLD .app', () => {
      const result = extractRootDomain('web.telegram.app');
      expect(result.rootDomain).toBe('telegram.app');
    });

    it('extrai domínio raiz com gTLD .dev', () => {
      const result = extractRootDomain('docs.flutter.dev');
      expect(result.rootDomain).toBe('flutter.dev');
    });

    it('extrai domínio raiz com gTLD .io', () => {
      const result = extractRootDomain('api.github.io');
      expect(result.rootDomain).toBe('github.io');
    });
  });

  // ─── Múltiplos subdomínios ────────────────────────────────────

  describe('múltiplos subdomínios', () => {
    it('extrai domínio raiz de hostname com 3 subdomínios', () => {
      const result = extractRootDomain('a.b.c.example.com');
      expect(result.rootDomain).toBe('example.com');
      expect(result.wasConverted).toBe(true);
    });

    it('extrai domínio raiz de hostname com 2 subdomínios e ccTLD composto', () => {
      const result = extractRootDomain('a.b.exemplo.com.br');
      expect(result.rootDomain).toBe('exemplo.com.br');
      expect(result.wasConverted).toBe(true);
    });

    it('extrai domínio raiz de hostname com muitos subdomínios', () => {
      const result = extractRootDomain('x.y.z.w.deep.example.net');
      expect(result.rootDomain).toBe('example.net');
    });
  });

  // ─── Domínio raiz sem subdomínio ──────────────────────────────

  describe('domínio raiz sem subdomínio', () => {
    it('retorna domínio raiz inalterado quando já é domínio raiz (.com)', () => {
      const result = extractRootDomain('google.com');
      expect(result.rootDomain).toBe('google.com');
      expect(result.wasConverted).toBe(false);
    });

    it('retorna domínio raiz inalterado quando já é domínio raiz (.com.br)', () => {
      const result = extractRootDomain('exemplo.com.br');
      expect(result.rootDomain).toBe('exemplo.com.br');
      expect(result.wasConverted).toBe(false);
    });

    it('retorna domínio raiz inalterado quando já é domínio raiz (.io)', () => {
      const result = extractRootDomain('github.io');
      expect(result.rootDomain).toBe('github.io');
      expect(result.wasConverted).toBe(false);
    });
  });

  // ─── IPv4 ─────────────────────────────────────────────────────

  describe('endereços IPv4', () => {
    it('retorna IPv4 diretamente com isIp: true', () => {
      const result = extractRootDomain('192.168.1.1');
      expect(result.rootDomain).toBe('192.168.1.1');
      expect(result.isIp).toBe(true);
      expect(result.isLocalhost).toBe(false);
    });

    it('retorna IPv4 público com isIp: true', () => {
      const result = extractRootDomain('8.8.8.8');
      expect(result.rootDomain).toBe('8.8.8.8');
      expect(result.isIp).toBe(true);
    });

    it('retorna IPv4 loopback com isIp: true', () => {
      const result = extractRootDomain('127.0.0.1');
      expect(result.rootDomain).toBe('127.0.0.1');
      expect(result.isIp).toBe(true);
    });
  });

  // ─── IPv6 ─────────────────────────────────────────────────────

  describe('endereços IPv6', () => {
    it('retorna IPv6 loopback com isIp: true', () => {
      const result = extractRootDomain('::1');
      expect(result.rootDomain).toBe('::1');
      expect(result.isIp).toBe(true);
      expect(result.isLocalhost).toBe(false);
    });

    it('retorna IPv6 com colchetes removidos e isIp: true', () => {
      const result = extractRootDomain('[::1]');
      expect(result.rootDomain).toBe('::1');
      expect(result.isIp).toBe(true);
    });

    it('retorna IPv6 completo com isIp: true', () => {
      const result = extractRootDomain('2001:db8::1');
      expect(result.rootDomain).toBe('2001:db8::1');
      expect(result.isIp).toBe(true);
    });
  });

  // ─── localhost ────────────────────────────────────────────────

  describe('localhost', () => {
    it('retorna localhost com isLocalhost: true', () => {
      const result = extractRootDomain('localhost');
      expect(result.rootDomain).toBe('localhost');
      expect(result.isLocalhost).toBe(true);
      expect(result.isIp).toBe(false);
    });

    it('trata LOCALHOST (maiúsculas) como localhost', () => {
      const result = extractRootDomain('LOCALHOST');
      expect(result.rootDomain).toBe('localhost');
      expect(result.isLocalhost).toBe(true);
    });
  });

  // ─── .local / .internal ──────────────────────────────────────

  describe('domínios .local e .internal', () => {
    it('retorna hostname .local com isLocalhost: true', () => {
      const result = extractRootDomain('myserver.local');
      expect(result.rootDomain).toBe('myserver.local');
      expect(result.isLocalhost).toBe(true);
      expect(result.isIp).toBe(false);
    });

    it('retorna hostname .internal com isLocalhost: true', () => {
      const result = extractRootDomain('api.internal');
      expect(result.rootDomain).toBe('api.internal');
      expect(result.isLocalhost).toBe(true);
    });

    it('retorna "local" isolado com isLocalhost: true', () => {
      const result = extractRootDomain('local');
      expect(result.rootDomain).toBe('local');
      expect(result.isLocalhost).toBe(true);
    });

    it('retorna "internal" isolado com isLocalhost: true', () => {
      const result = extractRootDomain('internal');
      expect(result.rootDomain).toBe('internal');
      expect(result.isLocalhost).toBe(true);
    });
  });

  // ─── Hostname com porta ───────────────────────────────────────

  describe('hostname com porta', () => {
    it('remove porta de hostname simples', () => {
      const result = extractRootDomain('example.com:8080');
      expect(result.rootDomain).toBe('example.com');
    });

    it('remove porta de hostname com subdomínio', () => {
      const result = extractRootDomain('www.example.com:443');
      expect(result.rootDomain).toBe('example.com');
    });

    it('remove porta de IPv6 com colchetes', () => {
      const result = extractRootDomain('[::1]:8080');
      expect(result.rootDomain).toBe('::1');
      expect(result.isIp).toBe(true);
    });

    it('remove porta de localhost', () => {
      const result = extractRootDomain('localhost:3000');
      expect(result.rootDomain).toBe('localhost');
      expect(result.isLocalhost).toBe(true);
    });
  });

  // ─── originalHostname preservado ──────────────────────────────

  describe('preservação do originalHostname', () => {
    it('preserva hostname original no resultado', () => {
      const result = extractRootDomain('www.exemplo.com.br');
      expect(result.originalHostname).toBe('www.exemplo.com.br');
    });

    it('preserva hostname original com porta', () => {
      const result = extractRootDomain('example.com:8080');
      expect(result.originalHostname).toBe('example.com:8080');
    });

    it('preserva hostname original com espaços', () => {
      const result = extractRootDomain('  Example.COM  ');
      expect(result.originalHostname).toBe('  Example.COM  ');
    });
  });

  // ─── Normalização (trim, lowercase) ──────────────────────────

  describe('normalização de entrada', () => {
    it('converte para minúsculas', () => {
      const result = extractRootDomain('WWW.GOOGLE.COM');
      expect(result.rootDomain).toBe('google.com');
    });

    it('aplica trim em espaços', () => {
      const result = extractRootDomain('  example.com  ');
      expect(result.rootDomain).toBe('example.com');
    });
  });
});
