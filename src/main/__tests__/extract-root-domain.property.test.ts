/**
 * Testes property-based — extractRootDomain
 *
 * Usa fast-check para verificar propriedades universais da extração de domínio raiz.
 *
 * Property 1: Idempotência — aplicar extractRootDomain duas vezes produz
 * o mesmo resultado que aplicar uma vez.
 *
 * Property 2: Extração correta preserva TLD — para hostnames com TLDs variados,
 * IPs e localhost, o resultado preserva o TLD completo e classifica corretamente.
 *
 * Feature: certification-pipeline-enrichment
 * Validates: Requirements 11.1, 1.3, 1.1, 1.2, 1.5, 12.1, 12.3, 12.5
 *
 * @module extract-root-domain.property.test
 * @see Design — Property 1, Property 2
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { extractRootDomain } from '../forensic-enrichment-collector';

// ─── Arbitrários ────────────────────────────────────────────────

/** Labels de subdomínio válidos (letras minúsculas e dígitos, 1-10 caracteres) */
const subdomainLabelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/);

/** Gera 0 a 3 subdomínios concatenados com '.' */
const subdomainsArb = fc
  .array(subdomainLabelArb, { minLength: 0, maxLength: 3 })
  .map((labels) => labels.join('.'));

/** Label de domínio registrável (2-12 caracteres, letras e dígitos) */
const domainLabelArb = fc.stringMatching(/^[a-z][a-z0-9]{1,11}$/);

/** gTLDs simples */
const gtldArb = fc.constantFrom('com', 'net', 'org', 'info', 'biz', 'name');

/** ccTLDs compostos (presentes na lista COMPOUND_TLDS do código) */
const compoundCctldArb = fc.constantFrom(
  'com.br', 'org.br', 'net.br', 'gov.br', 'edu.br',
  'co.uk', 'org.uk', 'me.uk', 'ac.uk',
  'com.au', 'org.au', 'net.au',
  'co.jp', 'or.jp', 'ne.jp',
  'co.kr', 'or.kr',
  'com.ar', 'org.ar',
  'com.mx', 'org.mx',
  'co.za', 'org.za',
  'com.pt', 'org.pt',
  'co.in', 'org.in',
  'com.cn', 'org.cn',
  'co.nz', 'org.nz',
  'com.tw', 'org.tw',
  'co.il', 'org.il',
  'com.tr', 'org.tr',
  'com.sg', 'org.sg',
  'com.hk', 'org.hk',
);

/** ccTLDs simples (dois caracteres) */
const simpleCctldArb = fc.constantFrom('de', 'fr', 'jp', 'kr', 'it', 'es', 'nl', 'se', 'no', 'fi', 'ru', 'pl');

/** Novos gTLDs */
const newGtldArb = fc.constantFrom('app', 'dev', 'io', 'tech', 'cloud', 'ai', 'xyz', 'online', 'site');

/** Todos os TLDs possíveis (simples — não compostos) */
const simpleTldArb = fc.oneof(gtldArb, simpleCctldArb, newGtldArb);

/**
 * Gera hostname com subdomínios + domínio raiz com TLD simples.
 * Ex: "sub1.sub2.example.com"
 */
const hostnameSimpleTldArb = fc
  .tuple(subdomainsArb, domainLabelArb, simpleTldArb)
  .map(([subs, domain, tld]) => {
    const parts = subs ? `${subs}.${domain}.${tld}` : `${domain}.${tld}`;
    return parts;
  });

/**
 * Gera hostname com subdomínios + domínio raiz com ccTLD composto.
 * Ex: "www.exemplo.com.br"
 */
const hostnameCompoundTldArb = fc
  .tuple(subdomainsArb, domainLabelArb, compoundCctldArb)
  .map(([subs, domain, tld]) => {
    const parts = subs ? `${subs}.${domain}.${tld}` : `${domain}.${tld}`;
    return parts;
  });

/** Gera qualquer hostname válido (TLD simples ou composto) */
const hostnameArb = fc.oneof(hostnameSimpleTldArb, hostnameCompoundTldArb);

// ─── Arbitrários para Property 2 ───────────────────────────────

/** Gera endereço IPv4 válido (cada octeto 0-255) */
const ipv4Arb = fc
  .tuple(
    fc.integer({ min: 1, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 1, max: 254 }),
  )
  .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`);

/** Gera grupo hexadecimal IPv6 (1-4 dígitos hex) */
const ipv6GroupArb = fc.stringMatching(/^[0-9a-f]{1,4}$/);

/** Gera endereço IPv6 completo (8 grupos separados por ':') */
const ipv6Arb = fc
  .array(ipv6GroupArb, { minLength: 8, maxLength: 8 })
  .map((groups) => groups.join(':'));

/** Gera hostnames localhost ou domínios locais */
const localhostArb = fc.oneof(
  fc.constant('localhost'),
  subdomainLabelArb.map((label) => `${label}.local`),
  subdomainLabelArb.map((label) => `${label}.internal`),
  fc.constant('local'),
  fc.constant('internal'),
);

// ─── Testes de Propriedade ──────────────────────────────────────

describe('extractRootDomain — Testes de Propriedade (fast-check)', () => {
  /**
   * Feature: certification-pipeline-enrichment, Property 1: Idempotência da extração de domínio raiz
   *
   * Para qualquer hostname válido composto por subdomínios aleatórios concatenados
   * a domínios raiz válidos (gTLDs, ccTLDs compostos, ccTLDs simples, novos gTLDs),
   * aplicar extractRootDomain duas vezes deve produzir o mesmo rootDomain que
   * aplicar uma vez:
   *
   *   extractRootDomain(extractRootDomain(h).rootDomain).rootDomain
   *     === extractRootDomain(h).rootDomain
   *
   * Validates: Requirements 11.1, 1.3
   */
  describe('Property 1: Idempotência da extração de domínio raiz', () => {
    it('extractRootDomain aplicado duas vezes produz o mesmo rootDomain que uma vez', () => {
      fc.assert(
        fc.property(
          hostnameArb,
          (hostname) => {
            const firstResult = extractRootDomain(hostname);
            const secondResult = extractRootDomain(firstResult.rootDomain);

            expect(secondResult.rootDomain).toBe(firstResult.rootDomain);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  /**
   * Feature: certification-pipeline-enrichment, Property 2: Extração correta preserva TLD
   *
   * Para qualquer hostname composto por subdomínios aleatórios concatenados a um
   * domínio raiz válido (gTLDs, ccTLDs compostos, ccTLDs simples, novos gTLDs),
   * extractRootDomain deve retornar exatamente o domínio raiz sem subdomínios extras,
   * preservando o TLD completo.
   * Para IPs, deve retornar o IP com isIp: true.
   * Para localhost/.local/.internal, deve retornar com isLocalhost: true.
   *
   * Validates: Requirements 1.1, 1.2, 1.5, 12.1, 12.3, 12.5
   */
  describe('Property 2: Extração correta preserva TLD', () => {
    it('hostname com gTLD simples preserva TLD e retorna domínio raiz correto', () => {
      fc.assert(
        fc.property(
          subdomainsArb,
          domainLabelArb,
          gtldArb,
          (subs, domain, tld) => {
            const hostname = subs ? `${subs}.${domain}.${tld}` : `${domain}.${tld}`;
            const result = extractRootDomain(hostname);

            expect(result.rootDomain).toBe(`${domain}.${tld}`);
            expect(result.isIp).toBe(false);
            expect(result.isLocalhost).toBe(false);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('hostname com ccTLD composto preserva TLD completo e retorna domínio raiz correto', () => {
      fc.assert(
        fc.property(
          subdomainsArb,
          domainLabelArb,
          compoundCctldArb,
          (subs, domain, tld) => {
            const hostname = subs ? `${subs}.${domain}.${tld}` : `${domain}.${tld}`;
            const result = extractRootDomain(hostname);

            expect(result.rootDomain).toBe(`${domain}.${tld}`);
            expect(result.rootDomain.endsWith(tld)).toBe(true);
            expect(result.isIp).toBe(false);
            expect(result.isLocalhost).toBe(false);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('hostname com ccTLD simples preserva TLD e retorna domínio raiz correto', () => {
      fc.assert(
        fc.property(
          subdomainsArb,
          domainLabelArb,
          simpleCctldArb,
          (subs, domain, tld) => {
            const hostname = subs ? `${subs}.${domain}.${tld}` : `${domain}.${tld}`;
            const result = extractRootDomain(hostname);

            expect(result.rootDomain).toBe(`${domain}.${tld}`);
            expect(result.rootDomain.endsWith(tld)).toBe(true);
            expect(result.isIp).toBe(false);
            expect(result.isLocalhost).toBe(false);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('hostname com novo gTLD preserva TLD e retorna domínio raiz correto', () => {
      fc.assert(
        fc.property(
          subdomainsArb,
          domainLabelArb,
          newGtldArb,
          (subs, domain, tld) => {
            const hostname = subs ? `${subs}.${domain}.${tld}` : `${domain}.${tld}`;
            const result = extractRootDomain(hostname);

            expect(result.rootDomain).toBe(`${domain}.${tld}`);
            expect(result.rootDomain.endsWith(tld)).toBe(true);
            expect(result.isIp).toBe(false);
            expect(result.isLocalhost).toBe(false);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('endereço IPv4 retorna isIp: true', () => {
      fc.assert(
        fc.property(
          ipv4Arb,
          (ip) => {
            const result = extractRootDomain(ip);

            expect(result.rootDomain).toBe(ip);
            expect(result.isIp).toBe(true);
            expect(result.isLocalhost).toBe(false);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('endereço IPv6 retorna isIp: true', () => {
      fc.assert(
        fc.property(
          ipv6Arb,
          (ip) => {
            const result = extractRootDomain(ip);

            expect(result.isIp).toBe(true);
            expect(result.isLocalhost).toBe(false);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('localhost e domínios locais retornam isLocalhost: true', () => {
      fc.assert(
        fc.property(
          localhostArb,
          (host) => {
            const result = extractRootDomain(host);

            expect(result.isLocalhost).toBe(true);
            expect(result.isIp).toBe(false);
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
