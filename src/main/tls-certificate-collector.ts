/**
 * TLS Certificate Collector — Coleta forense de certificados TLS durante sessões de captura.
 *
 * Intercepta conexões HTTPS durante a captura e extrai dados dos certificados
 * X.509 apresentados pelos servidores. Opera de forma independente do
 * CertificatePinningManager, coletando dados sem interferir na verificação de pinning.
 *
 * Gera relatório Markdown (`tls-certificates.md`) com dados completos dos
 * certificados, incluído no CapturePackage e enviado ao S3.
 *
 * @module tls-certificate-collector
 * @see Requisitos 1.1–1.6, 2.1–2.4, 3.1–3.5, 7.1–7.5, 8.1–8.3
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import * as tls from 'tls';
import type { ForensicLogger } from './forensic-logger';
import type { NTPClient } from './ntp-client';

/** Resultado de uma verificação OCSP em tempo real */
export interface OCSPResult {
  status: 'good' | 'revoked' | 'unknown' | 'error';
  checkedAt: string;
  responseHash?: string;
}

// ─── Interfaces de Dados de Certificados TLS ───────────────────

/**
 * Dados extraídos de um certificado X.509 (leaf).
 *
 * Contém todos os campos relevantes para identificação do servidor,
 * validade, integridade e algoritmos utilizados.
 *
 * @see Requisito 1.2
 */
export interface TLSCertificateData {
  /** Subject completo do certificado */
  subject: {
    /** Common Name (CN) — nome de domínio do servidor */
    commonName: string;
    /** Organization (O) — organização proprietária */
    organization: string;
    /** Organizational Unit (OU) — unidade organizacional */
    organizationalUnit: string;
    /** Country (C) — país */
    country: string;
    /** State (ST) — estado/província */
    state: string;
    /** Locality (L) — cidade/localidade */
    locality: string;
  };
  /** Issuer (autoridade certificadora emissora) */
  issuer: {
    /** Common Name (CN) da CA emissora */
    commonName: string;
    /** Organization (O) da CA emissora */
    organization: string;
    /** Country (C) da CA emissora */
    country: string;
  };
  /** Número serial do certificado em formato hexadecimal */
  serialNumber: string;
  /** Início da validade em ISO 8601 UTC */
  validFrom: string;
  /** Fim da validade em ISO 8601 UTC */
  validTo: string;
  /** Fingerprint SHA-256 em formato AA:BB:CC:... */
  fingerprintSha256: string;
  /** Algoritmo de assinatura (ex: SHA256withRSA) */
  signatureAlgorithm: string;
  /** Informações da chave pública */
  publicKeyInfo: {
    /** Tipo da chave (ex: RSA, ECDSA) */
    type: string;
    /** Tamanho da chave em bits */
    bits: number;
  };

  // ─── Campos de enriquecimento forense (opcionais) ───────────

  /** Chave pública completa em formato PEM (SPKI) */
  publicKeyPem?: string;
  /** Fingerprint SHA-256 da chave pública em formato AA:BB:CC:... */
  publicKeyFingerprint?: string;
  /** Certificado leaf completo em formato PEM */
  certificatePem?: string;
  /** Subject Alternative Names (DNS names e IP addresses) */
  subjectAltNames?: string[];
  /** Fingerprint SHA-1 do certificado em formato AA:BB:CC:... */
  fingerprintSha1?: string;
  /** URLs dos responders OCSP (extensão AIA) */
  ocspUrls?: string[];
  /** URLs dos CRL Distribution Points */
  crlUrls?: string[];
  /** Resultado da verificação OCSP em tempo real */
  ocspStatus?: {
    status: 'good' | 'revoked' | 'unknown' | 'error';
    checkedAt: string;
    responseHash?: string;
  };
  /** Key Usage flags (ex: ['Digital Signature', 'Key Encipherment']) */
  keyUsage?: string[];
  /** Extended Key Usage em formato legível (ex: ['TLS Web Server Authentication']) */
  extendedKeyUsage?: string[];
}

/**
 * Certificado intermediário ou root na cadeia de certificados.
 *
 * Contém dados resumidos de cada certificado na cadeia de confiança,
 * do intermediário até o root CA.
 *
 * @see Requisito 1.3
 */
export interface ChainCertificate {
  /** Issuer do certificado na cadeia */
  issuer: {
    /** Common Name (CN) da CA */
    commonName: string;
    /** Organization (O) da CA */
    organization: string;
  };
  /** Fingerprint SHA-256 em formato AA:BB:CC:... */
  fingerprintSha256: string;
  /** Início da validade em ISO 8601 UTC */
  validFrom: string;
  /** Fim da validade em ISO 8601 UTC */
  validTo: string;

  // ─── Campos de enriquecimento forense (opcionais) ───────────

  /** Subject do certificado intermediário/root */
  subject?: { commonName: string; organization: string };
  /** Serial Number em hexadecimal */
  serialNumber?: string;
  /** Algoritmo de assinatura */
  signatureAlgorithm?: string;
  /** Informações da chave pública */
  publicKeyInfo?: { type: string; bits: number };
  /** Certificado completo em formato PEM */
  certificatePem?: string;
  /** Fingerprint SHA-1 em formato AA:BB:CC:... */
  fingerprintSha1?: string;
}

/**
 * Entrada completa de um hostname coletado durante a captura.
 *
 * Representa um certificado TLS coletado para um hostname específico,
 * incluindo dados do certificado leaf e cadeia completa.
 *
 * @see Requisitos 1.1, 1.4
 */
export interface TLSCertificateEntry {
  /** Hostname do servidor (ex: www.example.com) */
  hostname: string;
  /** URL completa de acesso (ex: https://www.example.com/page) */
  url: string;
  /** Timestamp UTC (NTP) da coleta em ISO 8601 */
  collectedAt: string;
  /** Dados do certificado leaf do servidor */
  certificate: TLSCertificateData;
  /** Cadeia de certificados (intermediários + root) */
  chain: ChainCertificate[];
}

/**
 * Entrada para conexões HTTP (sem TLS) detectadas durante a captura.
 *
 * Registra URLs acessadas via HTTP puro, sem certificado TLS disponível.
 *
 * @see Requisito 1.6
 */
export interface HTTPConnectionEntry {
  /** URL completa da conexão HTTP */
  url: string;
  /** Timestamp UTC (NTP) da detecção em ISO 8601 */
  collectedAt: string;
  /** Motivo do registro (ex: 'conexão sem TLS') */
  reason: string;
}

/**
 * Resultado da geração do relatório TLS Markdown.
 *
 * Retornado por `finalize()` com o caminho do arquivo gerado,
 * hash SHA-256 para inclusão na Merkle Tree e contagem de certificados.
 *
 * @see Requisitos 3.1, 3.5
 */
export interface TLSReportResult {
  /** Caminho absoluto do arquivo tls-certificates.md gerado */
  filePath: string;
  /** Hash SHA-256 do conteúdo do arquivo (hexadecimal) */
  sha256: string;
  /** Número de certificados coletados */
  certificateCount: number;
}

/**
 * Metadados do relatório de certificados TLS.
 *
 * Informações da sessão de captura e ambiente de execução
 * incluídas no cabeçalho e rodapé do relatório Markdown.
 *
 * @see Requisitos 3.2, 7.4
 */
export interface ReportMetadata {
  /** Identificador único da sessão de captura (UUID) */
  captureId: string;
  /** Timestamp UTC de início da coleta em ISO 8601 */
  startedAt: string;
  /** Timestamp UTC de fim da coleta em ISO 8601 */
  endedAt: string;
  /** Versão do Electron utilizada na coleta */
  electronVersion: string;
  /** Versão do Chromium utilizada na coleta */
  chromiumVersion: string;
}

/**
 * Dependências injetáveis do TLSCertificateCollector.
 *
 * Permite injeção de dependências para facilitar testes
 * e desacoplar o coletor dos singletons do main process.
 *
 * @see Requisito 7.2
 */
export interface TLSCertificateCollectorDeps {
  /** Logger forense para registro de eventos com cadeia de custódia */
  forensicLogger: ForensicLogger;
  /** Cliente NTP para timestamps UTC corrigidos */
  ntpClient: NTPClient;
  /**
   * Função customizada para obter certificado TLS de um hostname.
   * Se não fornecida, usa tls.connect() do Node.js.
   * Injetável para facilitar testes.
   */
  fetchCertificate?: (hostname: string, port: number) => Promise<{
    certificate: TLSCertificateData;
    chain: ChainCertificate[];
  }>;
}

// ─── Funções Auxiliares de Enriquecimento Forense ───────────────

/**
 * Converte dados binários DER para formato PEM (base64 com delimitadores).
 *
 * @param rawDer - Buffer contendo dados DER (certificado ou chave pública)
 * @param type - Tipo do bloco PEM (ex: 'CERTIFICATE', 'PUBLIC KEY')
 * @returns String PEM com delimitadores BEGIN/END e linhas de 64 caracteres
 */
export function derToPem(rawDer: Buffer, type: string): string {
  const b64 = rawDer.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${type}-----\n${lines.join('\n')}\n-----END ${type}-----`;
}

/**
 * Extrai a chave pública em formato PEM (SPKI) a partir do certificado DER.
 *
 * Usa `crypto.X509Certificate` para parsear o certificado e exportar
 * a chave pública no formato SPKI/PEM.
 *
 * @param rawDer - Buffer DER do certificado X.509
 * @returns Chave pública em formato PEM, ou string vazia em caso de erro
 */
export function extractPublicKeyPem(rawDer: Buffer): string {
  try {
    const x509 = new crypto.X509Certificate(rawDer);
    return x509.publicKey.export({ type: 'spki', format: 'pem' }) as string;
  } catch {
    return '';
  }
}

/**
 * Calcula o fingerprint SHA-1 de um certificado DER.
 *
 * Formato de saída: AA:BB:CC:DD:... (hexadecimal maiúsculo separado por dois-pontos).
 * Compatível com o formato usado por navegadores e ferramentas como OpenSSL.
 *
 * @param rawDer - Buffer DER do certificado X.509
 * @returns Fingerprint SHA-1 em formato AA:BB:CC:..., ou string vazia em caso de erro
 */
export function calculateFingerprintSha1(rawDer: Buffer): string {
  try {
    const hash = crypto.createHash('sha1').update(rawDer).digest('hex').toUpperCase();
    return hash.match(/.{2}/g)?.join(':') ?? '';
  } catch {
    return '';
  }
}

/**
 * Parseia Subject Alternative Names do formato Node.js.
 *
 * O campo `subjectaltname` do `DetailedPeerCertificate` usa o formato:
 * `"DNS:example.com, DNS:*.example.com, IP Address:1.2.3.4"`
 *
 * @param subjectaltname - String de SANs do Node.js, ou undefined
 * @returns Array de nomes (sem prefixo DNS:/IP Address:), ou array vazio
 */
export function parseSANs(subjectaltname: string | undefined): string[] {
  if (!subjectaltname) return [];
  return subjectaltname
    .split(',')
    .map((s) => s.trim())
    .map((s) => s.replace(/^(DNS|IP Address):/, '').trim())
    .filter(Boolean);
}

/**
 * Extrai URLs OCSP e CRL da extensão Authority Information Access.
 *
 * O campo `infoAccess` do `DetailedPeerCertificate` é um objeto com chaves
 * como `'OCSP - URI'` e `'CA Issuers - URI'`, cada uma mapeando para string[].
 *
 * CRL Distribution Points não vêm de infoAccess — são extraídos separadamente
 * quando disponíveis via `crypto.X509Certificate`.
 *
 * @param infoAccess - Objeto infoAccess do certificado Node.js
 * @returns Objeto com arrays de URLs OCSP e CRL
 */
export function parseInfoAccess(infoAccess: Record<string, string[]> | undefined): {
  ocspUrls: string[];
  crlUrls: string[];
} {
  if (!infoAccess) return { ocspUrls: [], crlUrls: [] };
  const ocspUrls = infoAccess['OCSP - URI'] ?? [];
  // CRL Distribution Points não estão em infoAccess; retornar vazio
  return { ocspUrls, crlUrls: [] };
}

/**
 * Extrai Key Usage e Extended Key Usage de um certificado.
 *
 * Usa `crypto.X509Certificate` para obter `keyUsage` (string[]) que contém
 * os OIDs de uso. Para Extended Key Usage, usa o campo `ext_key_usage`
 * do `DetailedPeerCertificate` e mapeia OIDs para nomes legíveis.
 *
 * @param cert - Certificado DetailedPeerCertificate do Node.js
 * @returns Objeto com arrays de Key Usage e Extended Key Usage
 */
export function parseKeyUsage(cert: tls.DetailedPeerCertificate): {
  keyUsage: string[];
  extendedKeyUsage: string[];
} {
  let keyUsage: string[] = [];
  let extendedKeyUsage: string[] = [];

  try {
    if (cert.raw) {
      const x509 = new crypto.X509Certificate(cert.raw);
      keyUsage = x509.keyUsage ?? [];
    }
  } catch {
    // Falha ao parsear — retornar vazio
  }

  // Extended Key Usage: mapear OIDs para nomes legíveis
  const ekuOidMap: Record<string, string> = {
    '1.3.6.1.5.5.7.3.1': 'TLS Web Server Authentication',
    '1.3.6.1.5.5.7.3.2': 'TLS Web Client Authentication',
    '1.3.6.1.5.5.7.3.3': 'Code Signing',
    '1.3.6.1.5.5.7.3.4': 'E-mail Protection',
    '1.3.6.1.5.5.7.3.8': 'Time Stamping',
    '1.3.6.1.5.5.7.3.9': 'OCSP Signing',
  };

  const certAny = cert as unknown as Record<string, unknown>;
  const rawEku = certAny.ext_key_usage as string[] | undefined;
  if (rawEku && Array.isArray(rawEku)) {
    extendedKeyUsage = rawEku.map((oid) => ekuOidMap[oid] ?? oid);
  }

  return { keyUsage, extendedKeyUsage };
}

// ─── Funções de Extração de Certificados ────────────────────────

/**
 * Extrai informações do algoritmo de assinatura e chave pública de dados PEM.
 *
 * Tenta parsear o campo `data` do certificado Electron (PEM-encoded) para
 * obter o algoritmo de assinatura e informações da chave pública.
 * Retorna valores padrão quando o parsing falha.
 *
 * @param pemData - Dados PEM do certificado (campo `data` do Electron.Certificate)
 * @returns Objeto com signatureAlgorithm e publicKeyInfo
 */
function parsePemMetadata(pemData: string): {
  signatureAlgorithm: string;
  publicKeyInfo: { type: string; bits: number };
} {
  const defaults = {
    signatureAlgorithm: 'unknown',
    publicKeyInfo: { type: 'RSA', bits: 0 },
  };

  if (!pemData) return defaults;

  try {
    // Algoritmos de assinatura comuns em certificados X.509
    const sigAlgPatterns: Array<{ pattern: RegExp; name: string }> = [
      { pattern: /sha256WithRSAEncryption/i, name: 'SHA256withRSA' },
      { pattern: /sha384WithRSAEncryption/i, name: 'SHA384withRSA' },
      { pattern: /sha512WithRSAEncryption/i, name: 'SHA512withRSA' },
      { pattern: /sha1WithRSAEncryption/i, name: 'SHA1withRSA' },
      { pattern: /ecdsa-with-SHA256/i, name: 'SHA256withECDSA' },
      { pattern: /ecdsa-with-SHA384/i, name: 'SHA384withECDSA' },
      { pattern: /ecdsa-with-SHA512/i, name: 'SHA512withECDSA' },
      { pattern: /ED25519/i, name: 'Ed25519' },
    ];

    let signatureAlgorithm = defaults.signatureAlgorithm;
    for (const { pattern, name } of sigAlgPatterns) {
      if (pattern.test(pemData)) {
        signatureAlgorithm = name;
        break;
      }
    }

    // Tipo e tamanho da chave pública
    let keyType = defaults.publicKeyInfo.type;
    let keyBits = defaults.publicKeyInfo.bits;

    if (/rsaEncryption/i.test(pemData) || /RSA/i.test(pemData)) {
      keyType = 'RSA';
    } else if (/id-ecPublicKey/i.test(pemData) || /EC/i.test(pemData)) {
      keyType = 'ECDSA';
    } else if (/ED25519/i.test(pemData)) {
      keyType = 'Ed25519';
    }

    // Tentar extrair tamanho da chave de padrões comuns no PEM textual
    const bitsMatch = pemData.match(/(\d{3,5})\s*bit/i);
    if (bitsMatch) {
      keyBits = parseInt(bitsMatch[1], 10);
    }

    return {
      signatureAlgorithm,
      publicKeyInfo: { type: keyType, bits: keyBits },
    };
  } catch {
    return defaults;
  }
}

/**
 * Extrai e mapeia dados de um certificado Electron para a estrutura TLSCertificateData.
 *
 * Converte os campos do `Electron.Certificate` para o formato padronizado
 * utilizado no relatório forense de certificados TLS. Trata campos ausentes
 * ou vazios com fallback para strings vazias e valores padrão.
 *
 * @param cert - Certificado Electron obtido via `webContents.session.getCertificate()`
 * @returns Dados estruturados do certificado no formato TLSCertificateData
 *
 * @example
 * ```typescript
 * const cert = await webContents.session.getCertificate('example.com');
 * const data = extractCertificateData(cert);
 * // data.subject.commonName === 'example.com'
 * // data.fingerprintSha256 === 'AA:BB:CC:...'
 * ```
 *
 * @see Requisitos 1.1, 1.2
 */
export function extractCertificateData(cert: Electron.Certificate): TLSCertificateData {
  // Subject: mapear CertificatePrincipal para objeto estruturado
  const subject = {
    commonName: cert.subject?.commonName ?? '',
    organization: cert.subject?.organizations?.[0] ?? '',
    organizationalUnit: cert.subject?.organizationUnits?.[0] ?? '',
    country: cert.subject?.country ?? '',
    state: cert.subject?.state ?? '',
    locality: cert.subject?.locality ?? '',
  };

  // Issuer: mapear CertificatePrincipal para objeto estruturado
  const issuer = {
    commonName: cert.issuer?.commonName ?? '',
    organization: cert.issuer?.organizations?.[0] ?? '',
    country: cert.issuer?.country ?? '',
  };

  // Fingerprint: Electron fornece "sha256/AA:BB:CC:...", remover prefixo
  const rawFingerprint = cert.fingerprint ?? '';
  const fingerprintSha256 = rawFingerprint.startsWith('sha256/')
    ? rawFingerprint.slice(7)
    : rawFingerprint;

  // Validade: converter epoch seconds para ISO 8601 UTC
  const validFrom = typeof cert.validStart === 'number'
    ? new Date(cert.validStart * 1000).toISOString()
    : '';
  const validTo = typeof cert.validExpiry === 'number'
    ? new Date(cert.validExpiry * 1000).toISOString()
    : '';

  // Serial number
  const serialNumber = cert.serialNumber ?? '';

  // Algoritmo de assinatura e chave pública: tentar extrair do PEM
  const { signatureAlgorithm, publicKeyInfo } = parsePemMetadata(cert.data ?? '');

  return {
    subject,
    issuer,
    serialNumber,
    validFrom,
    validTo,
    fingerprintSha256,
    signatureAlgorithm,
    publicKeyInfo,
  };
}

/** Profundidade máxima para percorrer a cadeia de certificados (previne recursão infinita). */
const MAX_CHAIN_DEPTH = 10;

/**
 * Extrai a cadeia de certificados intermediários e root a partir de um certificado Electron.
 *
 * Percorre recursivamente a propriedade `issuerCert` do certificado leaf até encontrar
 * `null`/`undefined` (root CA auto-assinado) ou atingir a profundidade máxima de segurança.
 * Protege contra referências circulares via Set de fingerprints já visitados.
 *
 * @param cert - Certificado Electron leaf cujo `issuerCert` inicia a cadeia
 * @returns Array de certificados intermediários e root na ordem da cadeia (do mais próximo ao leaf até o root)
 *
 * @example
 * ```typescript
 * const chain = extractCertificateChain(leafCert);
 * // chain[0] = intermediário mais próximo do leaf
 * // chain[chain.length - 1] = root CA (se a cadeia estiver completa)
 * ```
 *
 * @see Requisito 1.3
 */
export function extractCertificateChain(cert: Electron.Certificate): ChainCertificate[] {
  const chain: ChainCertificate[] = [];
  const visitedFingerprints = new Set<string>();

  let current: Electron.Certificate | null | undefined = cert.issuerCert;
  let depth = 0;

  while (current && depth < MAX_CHAIN_DEPTH) {
    // Fingerprint: remover prefixo "sha256/" (mesmo padrão de extractCertificateData)
    const rawFingerprint = current.fingerprint ?? '';
    const fingerprintSha256 = rawFingerprint.startsWith('sha256/')
      ? rawFingerprint.slice(7)
      : rawFingerprint;

    // Proteger contra referências circulares
    if (visitedFingerprints.has(fingerprintSha256)) {
      break;
    }
    visitedFingerprints.add(fingerprintSha256);

    // Validade: converter epoch seconds para ISO 8601 UTC
    const validFrom = typeof current.validStart === 'number'
      ? new Date(current.validStart * 1000).toISOString()
      : '';
    const validTo = typeof current.validExpiry === 'number'
      ? new Date(current.validExpiry * 1000).toISOString()
      : '';

    chain.push({
      issuer: {
        commonName: current.issuer?.commonName ?? '',
        organization: current.issuer?.organizations?.[0] ?? '',
      },
      fingerprintSha256,
      validFrom,
      validTo,
    });

    current = current.issuerCert;
    depth++;
  }

  return chain;
}

// ─── Funções de Extração de Certificados via Node.js tls ────────

/**
 * Extrai dados de um certificado obtido via `tls.TLSSocket.getPeerCertificate()`.
 *
 * O formato `tls.DetailedPeerCertificate` do Node.js difere do `Electron.Certificate`:
 * - `subject` e `issuer` são objetos com campos como `CN`, `O`, `OU`, `C`, `ST`, `L`
 * - `fingerprint256` já está em formato `AA:BB:CC:...`
 * - `valid_from` e `valid_to` são strings de data (não epoch seconds)
 * - `serialNumber` é string hexadecimal
 *
 * @param cert - Certificado obtido via `getPeerCertificate(true)`
 * @returns Dados estruturados no formato TLSCertificateData
 */
export function extractNodeCertificateData(cert: tls.DetailedPeerCertificate): TLSCertificateData {
  // Helper: campos do PeerCertificate podem ser string | string[]
  const str = (v: string | string[] | undefined): string =>
    Array.isArray(v) ? v[0] ?? '' : v ?? '';

  const subject = {
    commonName: str(cert.subject?.CN),
    organization: str(cert.subject?.O),
    organizationalUnit: str(cert.subject?.OU),
    country: str(cert.subject?.C),
    state: str(cert.subject?.ST),
    locality: str(cert.subject?.L),
  };

  const issuer = {
    commonName: str(cert.issuer?.CN),
    organization: str(cert.issuer?.O),
    country: str(cert.issuer?.C),
  };

  // fingerprint256 do Node.js já está em formato AA:BB:CC:...
  const fingerprintSha256 = cert.fingerprint256 ?? '';

  // valid_from e valid_to são strings como "Jun 15 00:00:00 2024 GMT"
  const validFrom = cert.valid_from ? new Date(cert.valid_from).toISOString() : '';
  const validTo = cert.valid_to ? new Date(cert.valid_to).toISOString() : '';

  const serialNumber = cert.serialNumber ?? '';

  // Extrair algoritmo e chave pública dos campos disponíveis
  const { signatureAlgorithm, publicKeyInfo } = parsePemMetadata(cert.raw?.toString('base64') ?? '');

  // Inferir tipo de chave e bits de campos do certificado Node.js
  const certAny = cert as unknown as Record<string, unknown>;
  const keyBits = certAny.bits as number | undefined;
  if (keyBits && keyBits > 0) {
    publicKeyInfo.bits = keyBits;
  }

  if (certAny.asn1Curve) {
    publicKeyInfo.type = 'ECDSA';
  } else if (certAny.modulus) {
    publicKeyInfo.type = 'RSA';
    if (publicKeyInfo.bits === 0) {
      const modulus = certAny.modulus as string | undefined;
      if (modulus) {
        publicKeyInfo.bits = (modulus.replace(/:/g, '').length / 2) * 8;
      }
    }
  }

  return {
    subject,
    issuer,
    serialNumber,
    validFrom,
    validTo,
    fingerprintSha256,
    signatureAlgorithm,
    publicKeyInfo,
    // Campos de enriquecimento forense — cada extração isolada para resiliência
    ...extractEnrichedFields(cert),
  };
}

/**
 * Extrai campos de enriquecimento forense de um DetailedPeerCertificate.
 *
 * Cada campo é extraído individualmente com try/catch para que falhas
 * em um campo não bloqueiem a extração dos demais.
 *
 * @param cert - Certificado DetailedPeerCertificate do Node.js
 * @returns Objeto parcial com campos opcionais de TLSCertificateData
 */
function extractEnrichedFields(cert: tls.DetailedPeerCertificate): Partial<TLSCertificateData> {
  const result: Partial<TLSCertificateData> = {};

  // certificatePem — certificado leaf completo em PEM
  try {
    if (cert.raw && cert.raw.length > 0) {
      result.certificatePem = derToPem(cert.raw, 'CERTIFICATE');
    }
  } catch { /* campo fica ausente */ }

  // publicKeyPem — chave pública em formato SPKI/PEM
  try {
    if (cert.raw && cert.raw.length > 0) {
      const pem = extractPublicKeyPem(cert.raw);
      if (pem) result.publicKeyPem = pem;
    }
  } catch { /* campo fica ausente */ }

  // publicKeyFingerprint — SHA-256 da chave pública em formato AA:BB:CC
  try {
    if (cert.raw && cert.raw.length > 0) {
      const x509 = new crypto.X509Certificate(cert.raw);
      const pubKeyDer = x509.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      const hash = crypto.createHash('sha256').update(pubKeyDer).digest('hex').toUpperCase();
      result.publicKeyFingerprint = hash.match(/.{2}/g)?.join(':') ?? '';
    }
  } catch { /* campo fica ausente */ }

  // subjectAltNames — SANs do certificado
  try {
    result.subjectAltNames = parseSANs(cert.subjectaltname);
  } catch { result.subjectAltNames = []; }

  // fingerprintSha1 — SHA-1 do certificado DER
  try {
    if (cert.raw && cert.raw.length > 0) {
      result.fingerprintSha1 = calculateFingerprintSha1(cert.raw);
    }
  } catch { /* campo fica ausente */ }

  // ocspUrls e crlUrls — URLs de verificação de revogação
  try {
    const certAny = cert as unknown as Record<string, unknown>;
    const infoAccess = certAny.infoAccess as Record<string, string[]> | undefined;
    const { ocspUrls, crlUrls } = parseInfoAccess(infoAccess);
    result.ocspUrls = ocspUrls;
    result.crlUrls = crlUrls;
  } catch {
    result.ocspUrls = [];
    result.crlUrls = [];
  }

  // keyUsage e extendedKeyUsage
  try {
    const { keyUsage, extendedKeyUsage } = parseKeyUsage(cert);
    result.keyUsage = keyUsage;
    result.extendedKeyUsage = extendedKeyUsage;
  } catch {
    result.keyUsage = [];
    result.extendedKeyUsage = [];
  }

  return result;
}

// ─── Verificação OCSP em Tempo Real ─────────────────────────────

/** Timeout para requisições OCSP (5 segundos conforme requisito) */
const OCSP_TIMEOUT_MS = 5_000;

/**
 * Verifica o status de revogação de um certificado via OCSP.
 *
 * Constrói uma requisição OCSP simplificada (RFC 6960) usando hashes SHA-1
 * do issuer name, issuer key e serial number do certificado. Envia via
 * HTTP POST ao responder OCSP com timeout de 5s.
 *
 * A resposta OCSP é parseada de forma simplificada: busca o byte de status
 * no corpo da resposta (0x00=good, 0x01=revoked, 0x02=unknown).
 *
 * @param cert - Certificado leaf a verificar
 * @param issuerCert - Certificado do issuer (necessário para construir a requisição)
 * @param ocspUrl - URL do responder OCSP
 * @returns Resultado da verificação com status, timestamp e hash da resposta
 */
export async function checkOCSPStatus(
  cert: tls.DetailedPeerCertificate,
  issuerCert: tls.DetailedPeerCertificate,
  ocspUrl: string,
): Promise<OCSPResult> {
  const checkedAt = new Date().toISOString();

  try {
    // Construir requisição OCSP via crypto.X509Certificate
    const leafX509 = new crypto.X509Certificate(cert.raw);
    const issuerX509 = new crypto.X509Certificate(issuerCert.raw);

    // Hash SHA-1 do issuer name (DER do subject do issuer)
    const issuerNameHash = crypto.createHash('sha1')
      .update(Buffer.from(issuerX509.subject, 'utf-8'))
      .digest();

    // Hash SHA-1 da chave pública do issuer
    const issuerKeyDer = issuerX509.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    const issuerKeyHash = crypto.createHash('sha1').update(issuerKeyDer).digest();

    // Serial number do certificado leaf em bytes
    const serialHex = leafX509.serialNumber;
    const serialBytes = Buffer.from(serialHex, 'hex');

    // Construir requisição OCSP (ASN.1 DER simplificado)
    const ocspRequest = buildOCSPRequest(issuerNameHash, issuerKeyHash, serialBytes);

    // Enviar POST HTTP ao responder OCSP
    const responseBody = await sendOCSPRequest(ocspUrl, ocspRequest);

    // Hash SHA-256 da resposta OCSP raw
    const responseHash = crypto.createHash('sha256').update(responseBody).digest('hex');

    // Parsear status da resposta OCSP
    const status = parseOCSPResponse(responseBody);

    return { status, checkedAt, responseHash };
  } catch {
    return { status: 'error', checkedAt };
  }
}

/**
 * Constrói uma requisição OCSP em formato ASN.1 DER simplificado.
 *
 * Estrutura: OCSPRequest -> TBSRequest -> RequestList -> Request -> CertID
 * CertID contém: hashAlgorithm (SHA-1), issuerNameHash, issuerKeyHash, serialNumber
 *
 * @param issuerNameHash - Hash SHA-1 do issuer name (20 bytes)
 * @param issuerKeyHash - Hash SHA-1 da chave pública do issuer (20 bytes)
 * @param serialNumber - Serial number do certificado em bytes
 * @returns Buffer com a requisição OCSP em DER
 */
function buildOCSPRequest(
  issuerNameHash: Buffer,
  issuerKeyHash: Buffer,
  serialNumber: Buffer,
): Buffer {
  // OID SHA-1: 1.3.14.3.2.26
  const sha1Oid = Buffer.from([0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a]);
  // AlgorithmIdentifier: SEQUENCE { OID, NULL }
  const algId = wrapSequence(Buffer.concat([sha1Oid, Buffer.from([0x05, 0x00])]));
  // CertID: SEQUENCE { algId, issuerNameHash, issuerKeyHash, serialNumber }
  const certId = wrapSequence(Buffer.concat([
    algId,
    wrapOctetString(issuerNameHash),
    wrapOctetString(issuerKeyHash),
    wrapInteger(serialNumber),
  ]));
  // Request: SEQUENCE { CertID }
  const request = wrapSequence(certId);
  // RequestList: SEQUENCE OF Request
  const requestList = wrapSequence(request);
  // TBSRequest: SEQUENCE { RequestList }
  const tbsRequest = wrapSequence(requestList);
  // OCSPRequest: SEQUENCE { TBSRequest }
  return wrapSequence(tbsRequest);
}

/** Wraps data in ASN.1 SEQUENCE (tag 0x30) */
function wrapSequence(data: Buffer): Buffer {
  return wrapAsn1(0x30, data);
}

/** Wraps data in ASN.1 OCTET STRING (tag 0x04) */
function wrapOctetString(data: Buffer): Buffer {
  return wrapAsn1(0x04, data);
}

/** Wraps data in ASN.1 INTEGER (tag 0x02) */
function wrapInteger(data: Buffer): Buffer {
  // Se o bit mais significativo é 1, adicionar byte 0x00 na frente
  if (data.length > 0 && (data[0] & 0x80) !== 0) {
    data = Buffer.concat([Buffer.from([0x00]), data]);
  }
  return wrapAsn1(0x02, data);
}

/** Wraps data with ASN.1 tag and length */
function wrapAsn1(tag: number, data: Buffer): Buffer {
  const len = data.length;
  if (len < 128) {
    return Buffer.concat([Buffer.from([tag, len]), data]);
  } else if (len < 256) {
    return Buffer.concat([Buffer.from([tag, 0x81, len]), data]);
  } else {
    return Buffer.concat([Buffer.from([tag, 0x82, (len >> 8) & 0xff, len & 0xff]), data]);
  }
}

/**
 * Envia requisição OCSP via HTTP POST com timeout.
 *
 * @param ocspUrl - URL do responder OCSP
 * @param requestBody - Corpo da requisição OCSP em DER
 * @returns Buffer com a resposta OCSP
 */
function sendOCSPRequest(ocspUrl: string, requestBody: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const url = new URL(ocspUrl);
    const options: http.RequestOptions = {
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/ocsp-request',
        'Content-Length': requestBody.length,
      },
      timeout: OCSP_TIMEOUT_MS,
    };

    const req = http.request(options, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('OCSP request timeout'));
    });

    req.write(requestBody);
    req.end();
  });
}

/**
 * Parseia a resposta OCSP para extrair o status do certificado.
 *
 * Busca o padrão de certStatus na resposta ASN.1 DER:
 * - Tag 0x80 (context [0], primitive) = good
 * - Tag 0xA1 (context [1], constructed) = revoked
 * - Tag 0x82 (context [2], primitive) = unknown
 *
 * @param response - Buffer com a resposta OCSP em DER
 * @returns Status do certificado
 */
function parseOCSPResponse(response: Buffer): 'good' | 'revoked' | 'unknown' {
  // Verificar responseStatus (primeiro byte após SEQUENCE tag+length)
  // OCSPResponse ::= SEQUENCE { responseStatus, responseBytes }
  // responseStatus: ENUMERATED (0=successful, 1=malformedRequest, etc.)
  // Buscar o certStatus dentro da resposta
  for (let i = 0; i < response.length - 1; i++) {
    // certStatus [0] EXPLICIT good (tag 0x80, length 0x00)
    if (response[i] === 0x80 && response[i + 1] === 0x00) {
      return 'good';
    }
    // certStatus [1] EXPLICIT revoked (tag 0xA1)
    if (response[i] === 0xa1) {
      return 'revoked';
    }
    // certStatus [2] EXPLICIT unknown (tag 0x82, length 0x00)
    if (response[i] === 0x82 && response[i + 1] === 0x00) {
      return 'unknown';
    }
  }
  return 'unknown';
}

/**
 * Extrai a cadeia de certificados de um `DetailedPeerCertificate` do Node.js.
 *
 * O Node.js expõe a cadeia via `cert.issuerCertificate` (recursivo).
 * Protege contra referências circulares via Set de fingerprints.
 *
 * @param cert - Certificado leaf obtido via `getPeerCertificate(true)`
 * @returns Array de certificados intermediários e root
 */
export function extractNodeCertificateChain(cert: tls.DetailedPeerCertificate): ChainCertificate[] {
  const chain: ChainCertificate[] = [];
  const visitedFingerprints = new Set<string>();

  let current: tls.DetailedPeerCertificate | undefined = cert.issuerCertificate;
  let depth = 0;

  while (current && depth < MAX_CHAIN_DEPTH) {
    const fingerprintSha256 = current.fingerprint256 ?? '';

    // Proteger contra referências circulares (root CA aponta para si mesmo)
    if (visitedFingerprints.has(fingerprintSha256)) break;
    visitedFingerprints.add(fingerprintSha256);

    // Ignorar se é o mesmo certificado que o leaf (auto-assinado)
    if (fingerprintSha256 === (cert.fingerprint256 ?? '') && depth === 0) {
      current = current.issuerCertificate;
      depth++;
      continue;
    }

    const validFrom = current.valid_from ? new Date(current.valid_from).toISOString() : '';
    const validTo = current.valid_to ? new Date(current.valid_to).toISOString() : '';

    // Helper para extrair string de campos que podem ser string | string[]
    const str = (v: string | string[] | undefined): string =>
      Array.isArray(v) ? v[0] ?? '' : v ?? '';

    // Campos enriquecidos — cada extração isolada para resiliência
    let subject: { commonName: string; organization: string } | undefined;
    let serialNumber: string | undefined;
    let chainSignatureAlgorithm: string | undefined;
    let chainPublicKeyInfo: { type: string; bits: number } | undefined;
    let chainCertificatePem: string | undefined;
    let chainFingerprintSha1: string | undefined;

    try {
      subject = {
        commonName: str(current.subject?.CN),
        organization: str(current.subject?.O),
      };
    } catch { /* campo fica ausente */ }

    try {
      serialNumber = current.serialNumber ?? '';
    } catch { /* campo fica ausente */ }

    try {
      if (current.raw && current.raw.length > 0) {
        chainCertificatePem = derToPem(current.raw, 'CERTIFICATE');
      }
    } catch { /* campo fica ausente */ }

    try {
      if (current.raw && current.raw.length > 0) {
        chainFingerprintSha1 = calculateFingerprintSha1(current.raw);
      }
    } catch { /* campo fica ausente */ }

    try {
      if (current.raw && current.raw.length > 0) {
        const { signatureAlgorithm: sigAlg, publicKeyInfo: pkInfo } = parsePemMetadata(current.raw.toString('base64'));
        chainSignatureAlgorithm = sigAlg;
        chainPublicKeyInfo = pkInfo;
        // Tentar inferir tipo/bits de campos do certificado
        const curAny = current as unknown as Record<string, unknown>;
        const bits = curAny.bits as number | undefined;
        if (bits && bits > 0) chainPublicKeyInfo.bits = bits;
        if (curAny.asn1Curve) chainPublicKeyInfo.type = 'ECDSA';
        else if (curAny.modulus) {
          chainPublicKeyInfo.type = 'RSA';
          if (chainPublicKeyInfo.bits === 0) {
            const mod = curAny.modulus as string | undefined;
            if (mod) chainPublicKeyInfo.bits = (mod.replace(/:/g, '').length / 2) * 8;
          }
        }
      }
    } catch { /* campo fica ausente */ }

    chain.push({
      issuer: {
        commonName: Array.isArray(current.issuer?.CN) ? current.issuer.CN[0] ?? '' : current.issuer?.CN ?? '',
        organization: Array.isArray(current.issuer?.O) ? current.issuer.O[0] ?? '' : current.issuer?.O ?? '',
      },
      fingerprintSha256,
      validFrom,
      validTo,
      subject,
      serialNumber,
      signatureAlgorithm: chainSignatureAlgorithm,
      publicKeyInfo: chainPublicKeyInfo,
      certificatePem: chainCertificatePem,
      fingerprintSha1: chainFingerprintSha1,
    });

    current = current.issuerCertificate;
    depth++;
  }

  return chain;
}

// ─── Funções de Serialização Markdown (round-trip) ──────────────

/**
 * Gera relatório Markdown a partir de entradas de certificados TLS.
 *
 * Determinístico: mesmas entradas produzem mesmo Markdown.
 * Entradas são ordenadas cronologicamente por `collectedAt`.
 * O hash SHA-256 no rodapé é calculado sobre o conteúdo antes do rodapé.
 *
 * @param entries - Entradas de certificados TLS coletados
 * @param httpConnections - Conexões HTTP detectadas (sem TLS)
 * @param metadata - Metadados da sessão de captura
 * @returns Conteúdo Markdown do relatório completo
 *
 * @see Requisitos 3.1, 3.2, 3.3, 3.4, 7.1–7.5, 8.2
 */
export function generateReport(
  entries: TLSCertificateEntry[],
  httpConnections: HTTPConnectionEntry[],
  metadata: ReportMetadata,
): string {
  // Ordenar entradas cronologicamente por collectedAt (Req 7.5)
  const sorted = [...entries].sort((a, b) =>
    a.collectedAt.localeCompare(b.collectedAt),
  );

  const totalSites = sorted.length + httpConnections.length;
  const lines: string[] = [];

  // Cabeçalho
  lines.push('# Relatório de Certificados TLS');
  lines.push('');
  lines.push('## Informações da Sessão');
  lines.push('');
  lines.push('| Campo | Valor |');
  lines.push('|-------|-------|');
  lines.push(`| ID da Captura | ${metadata.captureId} |`);
  lines.push(`| Início da Coleta | ${metadata.startedAt} |`);
  lines.push(`| Fim da Coleta | ${metadata.endedAt} |`);
  lines.push(`| Sites Visitados | ${totalSites} |`);
  lines.push(`| Certificados Coletados | ${sorted.length} |`);
  lines.push('');

  // Seção de certificados
  if (sorted.length === 0) {
    // Nenhum certificado coletado (Req 3.4)
    lines.push('## Nenhum certificado TLS coletado — todas as conexões foram HTTP');
    lines.push('');
  } else {
    lines.push('## Certificados Coletados');
    lines.push('');

    sorted.forEach((entry, idx) => {
      if (idx > 0) {
        lines.push('---');
        lines.push('');
      }

      lines.push(`### ${idx + 1}. ${entry.hostname}`);
      lines.push('');
      lines.push(`**URL:** ${entry.url}`);
      lines.push(`**Coletado em:** ${entry.collectedAt}`);
      lines.push('');

      // Certificado leaf
      const cert = entry.certificate;
      lines.push('#### Certificado do Servidor (Leaf)');
      lines.push('');
      lines.push('| Campo | Valor |');
      lines.push('|-------|-------|');
      lines.push(`| Subject (CN) | ${cert.subject.commonName} |`);
      lines.push(`| Subject (O) | ${cert.subject.organization} |`);
      lines.push(`| Subject (OU) | ${cert.subject.organizationalUnit} |`);
      lines.push(`| Subject (C) | ${cert.subject.country} |`);
      lines.push(`| Subject (ST) | ${cert.subject.state} |`);
      lines.push(`| Subject (L) | ${cert.subject.locality} |`);
      lines.push(`| Issuer (CN) | ${cert.issuer.commonName} |`);
      lines.push(`| Issuer (O) | ${cert.issuer.organization} |`);
      lines.push(`| Issuer (C) | ${cert.issuer.country} |`);
      lines.push(`| Serial Number | ${cert.serialNumber} |`);
      lines.push(`| Válido de | ${cert.validFrom} |`);
      lines.push(`| Válido até | ${cert.validTo} |`);
      lines.push(`| Fingerprint SHA-256 | ${cert.fingerprintSha256} |`);
      lines.push(`| Algoritmo de Assinatura | ${cert.signatureAlgorithm} |`);
      lines.push(`| Chave Pública | ${cert.publicKeyInfo.type} ${cert.publicKeyInfo.bits} bits |`);
      // Campos enriquecidos (condicionais)
      if (cert.fingerprintSha1) {
        lines.push(`| Fingerprint SHA-1 | ${cert.fingerprintSha1} |`);
      }
      if (cert.subjectAltNames && cert.subjectAltNames.length > 0) {
        lines.push(`| Subject Alternative Names | ${cert.subjectAltNames.join(', ')} |`);
      }
      if (cert.keyUsage && cert.keyUsage.length > 0) {
        lines.push(`| Key Usage | ${cert.keyUsage.join(', ')} |`);
      }
      if (cert.extendedKeyUsage && cert.extendedKeyUsage.length > 0) {
        lines.push(`| Extended Key Usage | ${cert.extendedKeyUsage.join(', ')} |`);
      }
      if (cert.ocspUrls && cert.ocspUrls.length > 0) {
        lines.push(`| OCSP URLs | ${cert.ocspUrls.join(', ')} |`);
      }
      if (cert.crlUrls && cert.crlUrls.length > 0) {
        lines.push(`| CRL URLs | ${cert.crlUrls.join(', ')} |`);
      }
      lines.push('');

      // Seção de Status de Revogação (OCSP) — condicional
      if (cert.ocspStatus) {
        lines.push('#### Status de Revogação (OCSP)');
        lines.push('');
        lines.push('| Campo | Valor |');
        lines.push('|-------|-------|');
        lines.push(`| Status | ${cert.ocspStatus.status} |`);
        lines.push(`| Verificado em | ${cert.ocspStatus.checkedAt} |`);
        if (cert.ocspStatus.responseHash) {
          lines.push(`| Hash da Resposta OCSP | ${cert.ocspStatus.responseHash} |`);
        }
        if (cert.ocspUrls && cert.ocspUrls.length > 0) {
          lines.push(`| Responder URL | ${cert.ocspUrls[0]} |`);
        }
        lines.push('');
      }

      // Seção de Chave Pública — condicional
      if (cert.publicKeyPem) {
        lines.push('#### Chave Pública');
        lines.push('');
        lines.push('```');
        lines.push(cert.publicKeyPem.trim());
        lines.push('```');
        lines.push('');
      }

      // Seção de Certificado PEM — condicional
      if (cert.certificatePem) {
        lines.push('#### Certificado PEM');
        lines.push('');
        lines.push('```');
        lines.push(cert.certificatePem.trim());
        lines.push('```');
        lines.push('');
      }

      // Cadeia de certificados — tabela expandida
      lines.push('#### Cadeia de Certificados');
      lines.push('');
      // Verificar se há campos enriquecidos significativos na cadeia
      const hasEnrichedChain = entry.chain.some((c) =>
        (c.subject && (c.subject.commonName || c.subject.organization)) || c.serialNumber,
      );
      if (hasEnrichedChain) {
        lines.push('| # | Subject (CN) | Issuer (CN) | Issuer (O) | Serial | Algoritmo | Chave | SHA-256 | SHA-1 | Válido de | Válido até |');
        lines.push('|---|-------------|-------------|------------|--------|-----------|-------|---------|-------|-----------|------------|');
        entry.chain.forEach((chainCert, chainIdx) => {
          const subCN = chainCert.subject?.commonName ?? '';
          const serial = chainCert.serialNumber ?? '';
          const sigAlg = chainCert.signatureAlgorithm ?? '';
          const pkInfo = chainCert.publicKeyInfo ? `${chainCert.publicKeyInfo.type} ${chainCert.publicKeyInfo.bits}` : '';
          const sha1 = chainCert.fingerprintSha1 ?? '';
          lines.push(
            `| ${chainIdx + 1} | ${subCN} | ${chainCert.issuer.commonName} | ${chainCert.issuer.organization} | ${serial} | ${sigAlg} | ${pkInfo} | ${chainCert.fingerprintSha256} | ${sha1} | ${chainCert.validFrom} | ${chainCert.validTo} |`,
          );
        });
      } else {
        lines.push('| # | Issuer (CN) | Issuer (O) | Fingerprint SHA-256 | Válido de | Válido até |');
        lines.push('|---|-------------|------------|---------------------|-----------|------------|');
        entry.chain.forEach((chainCert, chainIdx) => {
          lines.push(
            `| ${chainIdx + 1} | ${chainCert.issuer.commonName} | ${chainCert.issuer.organization} | ${chainCert.fingerprintSha256} | ${chainCert.validFrom} | ${chainCert.validTo} |`,
          );
        });
      }
      lines.push('');

      // Seção de Cadeia PEM Completa — condicional
      const chainPems = entry.chain
        .filter((c) => c.certificatePem)
        .map((c) => c.certificatePem!.trim());
      if (cert.certificatePem && chainPems.length > 0) {
        lines.push('#### Cadeia PEM Completa');
        lines.push('');
        lines.push('```');
        lines.push(cert.certificatePem.trim());
        chainPems.forEach((pem) => {
          lines.push(pem);
        });
        lines.push('```');
        lines.push('');
      }
    });
  }

  // Conexões HTTP (Req 1.6) — só aparece se houver conexões
  if (httpConnections.length > 0) {
    lines.push('## Conexões HTTP (sem TLS)');
    lines.push('');
    lines.push('| # | URL | Coletado em | Motivo |');
    lines.push('|---|-----|-------------|--------|');
    httpConnections.forEach((conn, idx) => {
      lines.push(`| ${idx + 1} | ${conn.url} | ${conn.collectedAt} | ${conn.reason} |`);
    });
    lines.push('');
  }

  // Conteúdo antes do rodapé — para cálculo do hash
  const contentBeforeFooter = lines.join('\n');

  // Hash SHA-256 do conteúdo antes do rodapé (Req 7.4)
  const contentHash = crypto
    .createHash('sha256')
    .update(contentBeforeFooter, 'utf-8')
    .digest('hex');

  // Rodapé
  lines.push('## Rodapé');
  lines.push('');
  lines.push('| Campo | Valor |');
  lines.push('|-------|-------|');
  lines.push(`| Hash de Conteúdo (SHA-256) | ${contentHash} |`);
  lines.push(`| Versão Electron | ${metadata.electronVersion} |`);
  lines.push(`| Versão Chromium | ${metadata.chromiumVersion} |`);
  lines.push(`| Gerado em | ${metadata.endedAt} |`);
  lines.push('');

  return lines.join('\n');
}

/**
 * Parseia relatório Markdown de volta para estrutura de dados.
 *
 * Propriedade round-trip: `generateReport(parseReport(md).entries, ...) === md`
 *
 * @param markdown - Conteúdo Markdown do relatório gerado por `generateReport`
 * @returns Estrutura com entries, httpConnections e metadata reconstruídos
 *
 * @see Requisito 8.1
 */
export function parseReport(markdown: string): {
  entries: TLSCertificateEntry[];
  httpConnections: HTTPConnectionEntry[];
  metadata: ReportMetadata;
} {
  const lines = markdown.split('\n');

  // --- Parsear tabela de metadados da sessão ---
  const headerTable = parseTableAfterHeading(lines, '## Informações da Sessão');
  const captureId = headerTable.get('ID da Captura') ?? '';
  const startedAt = headerTable.get('Início da Coleta') ?? '';
  const endedAt = headerTable.get('Fim da Coleta') ?? '';

  // --- Parsear rodapé para extrair versões ---
  const footerTable = parseTableAfterHeading(lines, '## Rodapé');
  const electronVersion = footerTable.get('Versão Electron') ?? '';
  const chromiumVersion = footerTable.get('Versão Chromium') ?? '';

  const metadata: ReportMetadata = {
    captureId,
    startedAt,
    endedAt,
    electronVersion,
    chromiumVersion,
  };

  // --- Verificar se é relatório vazio (sem certificados) ---
  const emptyIdx = lines.findIndex(
    (l) => l.startsWith('## Nenhum certificado TLS coletado'),
  );
  if (emptyIdx !== -1) {
    // Pode ter conexões HTTP mesmo sem certificados
    const httpConnections = parseHttpConnections(lines);
    return { entries: [], httpConnections, metadata };
  }

  // --- Parsear seções de certificados ---
  const entries = parseCertificateEntries(lines);

  // --- Parsear conexões HTTP ---
  const httpConnections = parseHttpConnections(lines);

  return { entries, httpConnections, metadata };
}

// ─── Helpers internos de parsing ────────────────────────────────

/**
 * Extrai pares campo/valor de uma tabela Markdown que segue um heading específico.
 * Espera formato: `| Campo | Valor |` com separador `|-------|-------|`.
 */
function parseTableAfterHeading(lines: string[], heading: string): Map<string, string> {
  const result = new Map<string, string>();
  let idx = lines.findIndex((l) => l.trim() === heading);
  if (idx === -1) return result;

  // Avançar até a linha do header da tabela (| Campo | Valor |)
  idx++;
  while (idx < lines.length && !lines[idx].startsWith('|')) idx++;
  if (idx >= lines.length) return result;

  // Pular header e separador
  idx += 2;

  // Ler linhas de dados
  while (idx < lines.length && lines[idx].startsWith('|')) {
    const cells = lines[idx].split('|').map((c) => c.trim()).filter(Boolean);
    if (cells.length >= 2) {
      result.set(cells[0], cells[1]);
    }
    idx++;
  }

  return result;
}

/**
 * Parseia todas as seções de hostname (### N. hostname) para reconstruir TLSCertificateEntry[].
 */
function parseCertificateEntries(lines: string[]): TLSCertificateEntry[] {
  const entries: TLSCertificateEntry[] = [];

  // Encontrar todas as linhas ### N. hostname
  const hostnamePattern = /^### \d+\. (.+)$/;
  const hostnameIndices: Array<{ idx: number; hostname: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(hostnamePattern);
    if (match) {
      hostnameIndices.push({ idx: i, hostname: match[1] });
    }
  }

  for (let h = 0; h < hostnameIndices.length; h++) {
    const startIdx = hostnameIndices[h].idx;
    const endIdx = h + 1 < hostnameIndices.length
      ? hostnameIndices[h + 1].idx
      : lines.length;

    const sectionLines = lines.slice(startIdx, endIdx);
    const hostname = hostnameIndices[h].hostname;

    // Extrair URL e collectedAt
    let url = '';
    let collectedAt = '';
    for (const line of sectionLines) {
      if (line.startsWith('**URL:** ')) {
        url = line.slice('**URL:** '.length);
      } else if (line.startsWith('**Coletado em:** ')) {
        collectedAt = line.slice('**Coletado em:** '.length);
      }
    }

    // Parsear tabela do certificado leaf
    const leafTable = parseTableAfterSubheading(sectionLines, '#### Certificado do Servidor (Leaf)');
    const certificate = leafTableToData(leafTable);

    // Parsear tabela da cadeia (antes das seções PEM que dependem dela)
    const chain = parseChainTable(sectionLines);

    // Parsear seção "Status de Revogação (OCSP)" — condicional
    const ocspTable = parseTableAfterSubheading(sectionLines, '#### Status de Revogação (OCSP)');
    if (ocspTable.size > 0) {
      const ocspStatusStr = ocspTable.get('Status') as 'good' | 'revoked' | 'unknown' | 'error' | undefined;
      const checkedAt = ocspTable.get('Verificado em') ?? '';
      const responseHash = ocspTable.get('Hash da Resposta OCSP');
      if (ocspStatusStr && checkedAt) {
        certificate.ocspStatus = {
          status: ocspStatusStr,
          checkedAt,
          ...(responseHash ? { responseHash } : {}),
        };
      }
    }

    // Parsear seção "Chave Pública" — extrair PEM do bloco de código
    const publicKeyPem = parseCodeBlock(sectionLines, '#### Chave Pública');
    if (publicKeyPem) certificate.publicKeyPem = publicKeyPem;

    // Parsear seção "Certificado PEM" — extrair PEM do bloco de código
    const certificatePem = parseCodeBlock(sectionLines, '#### Certificado PEM');
    if (certificatePem) certificate.certificatePem = certificatePem;

    // Parsear seção "Cadeia PEM Completa" — separar certificados individuais
    const fullChainPem = parseCodeBlock(sectionLines, '#### Cadeia PEM Completa');
    if (fullChainPem) {
      const pemBlocks = fullChainPem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
      // O primeiro PEM é o leaf (já parseado), os demais são da cadeia
      for (let ci = 1; ci < pemBlocks.length && ci - 1 < chain.length; ci++) {
        chain[ci - 1].certificatePem = pemBlocks[ci];
      }
    }

    entries.push({ hostname, url, collectedAt, certificate, chain });
  }

  return entries;
}

/**
 * Extrai pares campo/valor de uma tabela que segue um sub-heading (####) dentro de uma seção.
 */
function parseTableAfterSubheading(sectionLines: string[], subheading: string): Map<string, string> {
  const result = new Map<string, string>();
  let idx = sectionLines.findIndex((l) => l.trim() === subheading);
  if (idx === -1) return result;

  idx++;
  while (idx < sectionLines.length && !sectionLines[idx].startsWith('|')) idx++;
  if (idx >= sectionLines.length) return result;

  // Pular header e separador
  idx += 2;

  while (idx < sectionLines.length && sectionLines[idx].startsWith('|')) {
    const cells = sectionLines[idx].split('|').map((c) => c.trim()).filter(Boolean);
    if (cells.length >= 2) {
      result.set(cells[0], cells[1]);
    }
    idx++;
  }

  return result;
}

/**
 * Extrai conteúdo de um bloco de código Markdown (```) que segue um sub-heading.
 *
 * @param sectionLines - Linhas da seção do hostname
 * @param subheading - Sub-heading que precede o bloco de código (ex: '#### Chave Pública')
 * @returns Conteúdo do bloco de código, ou undefined se não encontrado
 */
function parseCodeBlock(sectionLines: string[], subheading: string): string | undefined {
  let idx = sectionLines.findIndex((l) => l.trim() === subheading);
  if (idx === -1) return undefined;

  // Avançar até encontrar abertura do bloco de código
  idx++;
  while (idx < sectionLines.length && sectionLines[idx].trim() !== '```') idx++;
  if (idx >= sectionLines.length) return undefined;

  // Pular a linha de abertura ```
  idx++;
  const codeLines: string[] = [];
  while (idx < sectionLines.length && sectionLines[idx].trim() !== '```') {
    codeLines.push(sectionLines[idx]);
    idx++;
  }

  return codeLines.length > 0 ? codeLines.join('\n') : undefined;
}

/**
 * Converte a tabela do certificado leaf em TLSCertificateData.
 */
function leafTableToData(table: Map<string, string>): TLSCertificateData {
  // Parsear "Chave Pública" no formato "TYPE BITS bits"
  const publicKeyRaw = table.get('Chave Pública') ?? 'RSA 0 bits';
  const pkMatch = publicKeyRaw.match(/^(.+?)\s+(\d+)\s+bits$/);
  const pkType = pkMatch ? pkMatch[1] : 'RSA';
  const pkBits = pkMatch ? parseInt(pkMatch[2], 10) : 0;

  const data: TLSCertificateData = {
    subject: {
      commonName: table.get('Subject (CN)') ?? '',
      organization: table.get('Subject (O)') ?? '',
      organizationalUnit: table.get('Subject (OU)') ?? '',
      country: table.get('Subject (C)') ?? '',
      state: table.get('Subject (ST)') ?? '',
      locality: table.get('Subject (L)') ?? '',
    },
    issuer: {
      commonName: table.get('Issuer (CN)') ?? '',
      organization: table.get('Issuer (O)') ?? '',
      country: table.get('Issuer (C)') ?? '',
    },
    serialNumber: table.get('Serial Number') ?? '',
    validFrom: table.get('Válido de') ?? '',
    validTo: table.get('Válido até') ?? '',
    fingerprintSha256: table.get('Fingerprint SHA-256') ?? '',
    signatureAlgorithm: table.get('Algoritmo de Assinatura') ?? '',
    publicKeyInfo: { type: pkType, bits: pkBits },
  };

  // Campos enriquecidos (opcionais — presentes apenas em relatórios novos)
  const sha1 = table.get('Fingerprint SHA-1');
  if (sha1) data.fingerprintSha1 = sha1;

  const sans = table.get('Subject Alternative Names');
  if (sans) data.subjectAltNames = sans.split(',').map((s) => s.trim()).filter(Boolean);

  const ku = table.get('Key Usage');
  if (ku) data.keyUsage = ku.split(',').map((s) => s.trim()).filter(Boolean);

  const eku = table.get('Extended Key Usage');
  if (eku) data.extendedKeyUsage = eku.split(',').map((s) => s.trim()).filter(Boolean);

  const ocspUrlsStr = table.get('OCSP URLs');
  if (ocspUrlsStr) data.ocspUrls = ocspUrlsStr.split(',').map((s) => s.trim()).filter(Boolean);

  const crlUrlsStr = table.get('CRL URLs');
  if (crlUrlsStr) data.crlUrls = crlUrlsStr.split(',').map((s) => s.trim()).filter(Boolean);

  return data;
}

/**
 * Parseia a tabela de cadeia de certificados de uma seção de hostname.
 */
function parseChainTable(sectionLines: string[]): ChainCertificate[] {
  const chain: ChainCertificate[] = [];
  let idx = sectionLines.findIndex((l) => l.trim() === '#### Cadeia de Certificados');
  if (idx === -1) return chain;

  idx++;
  while (idx < sectionLines.length && !sectionLines[idx].startsWith('|')) idx++;
  if (idx >= sectionLines.length) return chain;

  // Detectar formato da tabela pelo header
  const headerLine = sectionLines[idx];
  const isEnriched = headerLine.includes('Subject (CN)');

  // Pular header e separador
  idx += 2;

  while (idx < sectionLines.length && sectionLines[idx].startsWith('|')) {
    // Para tabela enriquecida, usar slice para preservar celulas vazias
    const rawCells = sectionLines[idx].split('|').map((c) => c.trim());
    // Remover primeiro e ultimo elemento vazio (antes do primeiro | e depois do ultimo |)
    const cells = rawCells.slice(1, rawCells.length - 1);

    if (isEnriched && cells.length >= 11) {
      // Formato enriquecido: #, Subject (CN), Issuer (CN), Issuer (O), Serial, Algoritmo, Chave, SHA-256, SHA-1, Válido de, Válido até
      const pkRaw = cells[6];
      const pkMatch = pkRaw.match(/^(.+?)\s+(\d+)$/);
      const subjectCN = cells[1];
      const serial = cells[4];
      const sigAlg = cells[5];
      const sha1 = cells[8];

      const chainEntry: ChainCertificate = {
        issuer: { commonName: cells[2], organization: cells[3] },
        fingerprintSha256: cells[7],
        validFrom: cells[9],
        validTo: cells[10],
      };

      if (subjectCN) chainEntry.subject = { commonName: subjectCN, organization: '' };
      if (serial) chainEntry.serialNumber = serial;
      if (sigAlg) chainEntry.signatureAlgorithm = sigAlg;
      if (pkMatch) chainEntry.publicKeyInfo = { type: pkMatch[1], bits: parseInt(pkMatch[2], 10) };
      if (sha1) chainEntry.fingerprintSha1 = sha1;

      chain.push(chainEntry);
    } else {
      // Formato original: #, Issuer (CN), Issuer (O), Fingerprint SHA-256, Válido de, Válido até
      const filteredCells = cells.filter(Boolean);
      if (filteredCells.length >= 6) {
        chain.push({
          issuer: { commonName: filteredCells[1], organization: filteredCells[2] },
          fingerprintSha256: filteredCells[3],
          validFrom: filteredCells[4],
          validTo: filteredCells[5],
        });
      }
    }
    idx++;
  }

  return chain;
}

/**
 * Parseia a seção de conexões HTTP (sem TLS).
 */
function parseHttpConnections(lines: string[]): HTTPConnectionEntry[] {
  const connections: HTTPConnectionEntry[] = [];
  let idx = lines.findIndex((l) => l.trim() === '## Conexões HTTP (sem TLS)');
  if (idx === -1) return connections;

  idx++;
  while (idx < lines.length && !lines[idx].startsWith('|')) idx++;
  if (idx >= lines.length) return connections;

  // Pular header e separador
  idx += 2;

  while (idx < lines.length && lines[idx].startsWith('|')) {
    const cells = lines[idx].split('|').map((c) => c.trim()).filter(Boolean);
    // Colunas: #, URL, Coletado em, Motivo
    if (cells.length >= 4) {
      connections.push({
        url: cells[1],
        collectedAt: cells[2],
        reason: cells[3],
      });
    }
    idx++;
  }

  return connections;
}

// ─── Classe TLSCertificateCollector ─────────────────────────────

/**
 * Coletor forense de certificados TLS durante sessões de captura.
 *
 * Intercepta navegações via evento `did-navigate` do webContents,
 * extrai certificados X.509 de conexões HTTPS e registra conexões
 * HTTP sem TLS. Cada coleta é registrada no ForensicLogger com
 * timestamp NTP para cadeia de custódia.
 *
 * Ciclo de vida:
 * 1. `constructor(deps)` — inicializa com dependências injetáveis
 * 2. `start(webContents)` — vincula ao webContents e inicia interceptação
 * 3. `stop()` — para interceptação, mantém dados coletados
 * 4. `finalize(outputDir, captureId)` — gera relatório e retorna resultado
 * 5. `discard()` — descarta todos os dados sem gerar relatório
 *
 * @see Requisitos 1.1–1.6, 2.1–2.4, 3.1, 3.5, 6.1–6.5
 */
export class TLSCertificateCollector {
  /** Mapa de certificados coletados por hostname (deduplicação) */
  private certificates: Map<string, TLSCertificateEntry>;
  /** Conexões HTTP detectadas (sem TLS) */
  private httpConnections: HTTPConnectionEntry[];
  /** Flag indicando se o coletor está ativo */
  private active: boolean;
  /** Referência ao webContents para cleanup */
  private webContents: Electron.WebContents | null;
  /** Timestamp UTC (NTP) de início da coleta */
  private startedAt: string;
  /** Dependências injetadas (ForensicLogger, NTPClient) */
  private deps: TLSCertificateCollectorDeps;
  /** Referência ao handler de did-navigate para remoção no stop() */
  private navigateHandler: ((event: Event, url: string) => void) | null;

  /**
   * Cria uma nova instância do coletor de certificados TLS.
   *
   * @param deps - Dependências injetáveis (forensicLogger, ntpClient)
   */
  constructor(deps: TLSCertificateCollectorDeps) {
    this.deps = deps;
    this.certificates = new Map<string, TLSCertificateEntry>();
    this.httpConnections = [];
    this.active = false;
    this.webContents = null;
    this.startedAt = '';
    this.navigateHandler = null;
  }

  /**
   * Inicia a coleta de certificados TLS vinculada ao webContents.
   *
   * Registra listener `did-navigate` para interceptar navegações.
   * Para cada navegação HTTPS, extrai o certificado via
   * `webContents.session.getCertificate()`. Conexões HTTP são
   * registradas como "conexão sem TLS".
   *
   * @param webContents - WebContents do BrowserView da captura
   * @see Requisitos 1.1, 1.4, 1.6, 6.1
   */
  start(webContents: Electron.WebContents): void {
    this.webContents = webContents;
    this.active = true;
    this.startedAt = this.deps.ntpClient.getAdjustedTimestamp();
    this.certificates = new Map<string, TLSCertificateEntry>();
    this.httpConnections = [];

    this.navigateHandler = (_event: Event, url: string) => {
      // Ignorar se o coletor foi parado ou webContents destruído
      if (!this.active) return;
      if (this.webContents?.isDestroyed()) return;

      this.handleNavigation(url);
    };

    this.webContents.on('did-navigate', this.navigateHandler as any);
  }

  /**
   * Coleta retroativamente o certificado da URL atual do webContents.
   *
   * Usado no fluxo de screenshot onde o collector é instanciado após
   * a navegação já ter ocorrido. Extrai o certificado do hostname
   * atual via tls.connect() se a URL for HTTPS.
   */
  collectCurrentUrl(): void {
    if (!this.active || !this.webContents || this.webContents.isDestroyed()) return;

    try {
      const currentUrl = this.webContents.getURL();
      if (currentUrl) {
        this.handleNavigation(currentUrl);
      }
    } catch {
      // webContents pode estar em estado inválido — ignorar silenciosamente
    }
  }

  /**
   * Processa uma navegação detectada pelo evento did-navigate.
   *
   * Verifica o protocolo (HTTPS vs HTTP), extrai certificado para
   * HTTPS ou registra como conexão sem TLS para HTTP. Erros na
   * extração são capturados e registrados no ForensicLogger.
   *
   * @param url - URL completa da navegação
   */
  private handleNavigation(url: string): void {
    try {
      const parsedUrl = new URL(url);
      const protocol = parsedUrl.protocol;

      if (protocol === 'https:') {
        this.handleHttpsNavigation(parsedUrl, url);
      } else if (protocol === 'http:') {
        this.handleHttpNavigation(url);
      }
      // Ignora protocolos internos (about:, chrome:, file:, etc.)
    } catch (err) {
      // URL inválida — registrar erro e continuar
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.logCertificateError('unknown', url, errorMessage);
    }
  }

  /**
   * Processa navegação HTTPS: extrai certificado via tls.connect() do Node.js.
   *
   * Usa `tls.connect()` para estabelecer uma conexão TLS direta ao hostname
   * e obter o certificado via `getPeerCertificate(true)`. Essa abordagem é
   * independente do Chromium e do CertificatePinningManager, funcionando
   * de forma confiável em todas as versões do Electron.
   *
   * Verifica deduplicação por hostname antes de coletar. Em caso de
   * erro na extração, registra evento `tls_certificate_error` e continua.
   *
   * @param parsedUrl - URL parseada da navegação
   * @param fullUrl - URL completa como string
   */
  private handleHttpsNavigation(parsedUrl: URL, fullUrl: string): void {
    const hostname = parsedUrl.hostname;
    const port = parsedUrl.port ? parseInt(parsedUrl.port, 10) : 443;

    // Deduplicação: ignorar se já coletamos para este hostname
    if (this.certificates.has(hostname)) return;

    this.fetchCertificateViaTls(hostname, port, fullUrl);
  }

  /**
   * Obtém certificado TLS via conexão direta com tls.connect() do Node.js.
   *
   * Estabelece conexão TLS ao hostname:port, extrai o certificado do peer
   * via `getPeerCertificate(true)` (com cadeia completa) e encerra a conexão.
   * Timeout de 10 segundos para evitar bloqueio em servidores lentos.
   *
   * @param hostname - Hostname do servidor
   * @param port - Porta TLS (geralmente 443)
   * @param fullUrl - URL completa para registro
   */
  private fetchCertificateViaTls(hostname: string, port: number, fullUrl: string): void {
    // Se há função customizada injetada (testes), usar ela
    if (this.deps.fetchCertificate) {
      this.deps.fetchCertificate(hostname, port)
        .then(({ certificate: certificateData, chain }) => {
          if (!this.active) return;
          if (this.certificates.has(hostname)) return;

          const timestampUTC = this.deps.ntpClient.getAdjustedTimestamp();
          const entry: TLSCertificateEntry = {
            hostname, url: fullUrl, collectedAt: timestampUTC,
            certificate: certificateData, chain,
          };
          this.certificates.set(hostname, entry);

          this.deps.forensicLogger.logEvent('capture_event', {
            event: 'tls_certificate_collected', timestampUTC, hostname,
            fingerprintSha256: certificateData.fingerprintSha256,
            chainLength: chain.length, serialNumber: certificateData.serialNumber,
            subjectCN: certificateData.subject.commonName,
            issuerCN: certificateData.issuer.commonName,
            validFrom: certificateData.validFrom,
            validTo: certificateData.validTo,
            signatureAlgorithm: certificateData.signatureAlgorithm,
            publicKeyType: certificateData.publicKeyInfo.type,
            publicKeyBits: certificateData.publicKeyInfo.bits,
            sanCount: certificateData.subjectAltNames?.length ?? 0,
            ocspStatus: certificateData.ocspStatus?.status ?? 'not_checked',
          } as import('../shared/types').CaptureEventLog);
        })
        .catch((err: unknown) => {
          this.logCertificateError(hostname, fullUrl, err instanceof Error ? err.message : String(err));
        });
      return;
    }

    const socket = tls.connect(
      { host: hostname, port, servername: hostname, rejectUnauthorized: false, timeout: 10_000 },
      () => {
        try {
          if (!this.active) { socket.destroy(); return; }
          if (this.certificates.has(hostname)) { socket.destroy(); return; }

          const peerCert = socket.getPeerCertificate(true);
          if (!peerCert || !peerCert.subject) {
            socket.destroy();
            this.logCertificateError(hostname, fullUrl, 'Certificado do peer não disponível');
            return;
          }

          const timestampUTC = this.deps.ntpClient.getAdjustedTimestamp();
          const certificateData = extractNodeCertificateData(peerCert);
          const chain = extractNodeCertificateChain(peerCert);

          const entry: TLSCertificateEntry = {
            hostname,
            url: fullUrl,
            collectedAt: timestampUTC,
            certificate: certificateData,
            chain,
          };

          this.certificates.set(hostname, entry);

          // Registro forense: tls_certificate_collected (enriquecido)
          this.deps.forensicLogger.logEvent('capture_event', {
            event: 'tls_certificate_collected',
            timestampUTC,
            hostname,
            fingerprintSha256: certificateData.fingerprintSha256,
            chainLength: chain.length,
            serialNumber: certificateData.serialNumber,
            subjectCN: certificateData.subject.commonName,
            issuerCN: certificateData.issuer.commonName,
            validFrom: certificateData.validFrom,
            validTo: certificateData.validTo,
            signatureAlgorithm: certificateData.signatureAlgorithm,
            publicKeyType: certificateData.publicKeyInfo.type,
            publicKeyBits: certificateData.publicKeyInfo.bits,
            sanCount: certificateData.subjectAltNames?.length ?? 0,
            ocspStatus: certificateData.ocspStatus?.status ?? 'not_checked',
          } as import('../shared/types').CaptureEventLog);

          // Verificação OCSP assíncrona — não bloqueia a captura
          if (certificateData.ocspUrls && certificateData.ocspUrls.length > 0 && peerCert.issuerCertificate) {
            const ocspUrl = certificateData.ocspUrls[0];
            checkOCSPStatus(peerCert, peerCert.issuerCertificate, ocspUrl)
              .then((ocspResult) => {
                // Atualizar o certificado com o resultado OCSP
                entry.certificate.ocspStatus = ocspResult;
                // Registro forense: tls_ocsp_check
                this.deps.forensicLogger.logEvent('capture_event', {
                  event: 'tls_ocsp_check',
                  timestampUTC: ocspResult.checkedAt,
                  hostname,
                  status: ocspResult.status,
                  checkedAt: ocspResult.checkedAt,
                  responseHash: ocspResult.responseHash ?? '',
                  responderUrl: ocspUrl,
                } as import('../shared/types').CaptureEventLog);
              })
              .catch(() => {
                const errorCheckedAt = new Date().toISOString();
                entry.certificate.ocspStatus = { status: 'error', checkedAt: errorCheckedAt };
                this.deps.forensicLogger.logEvent('capture_event', {
                  event: 'tls_ocsp_check',
                  timestampUTC: errorCheckedAt,
                  hostname,
                  status: 'error',
                  checkedAt: errorCheckedAt,
                  responderUrl: ocspUrl,
                } as import('../shared/types').CaptureEventLog);
              });
          }
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          this.logCertificateError(hostname, fullUrl, errorMessage);
        } finally {
          socket.destroy();
        }
      },
    );

    socket.on('error', (err: Error) => {
      this.logCertificateError(hostname, fullUrl, err.message);
    });

    socket.on('timeout', () => {
      socket.destroy();
      this.logCertificateError(hostname, fullUrl, 'Timeout na conexão TLS (10s)');
    });
  }

  /**
   * Processa navegação HTTP: registra como conexão sem TLS.
   *
   * @param url - URL completa da conexão HTTP
   */
  private handleHttpNavigation(url: string): void {
    const timestampUTC = this.deps.ntpClient.getAdjustedTimestamp();

    this.httpConnections.push({
      url,
      collectedAt: timestampUTC,
      reason: 'conexão sem TLS',
    });

    // Registro forense: tls_certificate_missing
    this.deps.forensicLogger.logEvent('capture_event', {
      event: 'tls_certificate_missing',
      timestampUTC,
      url,
      reason: 'conexão sem TLS',
    });
  }

  /**
   * Registra erro de coleta de certificado no ForensicLogger.
   *
   * @param hostname - Hostname do servidor
   * @param url - URL completa da navegação
   * @param errorMessage - Mensagem de erro
   */
  private logCertificateError(hostname: string, url: string, errorMessage: string): void {
    const timestampUTC = this.deps.ntpClient.getAdjustedTimestamp();

    this.deps.forensicLogger.logEvent('capture_event', {
      event: 'tls_certificate_error',
      timestampUTC,
      hostname,
      url,
      errorMessage,
    });
  }

  /**
   * Para a interceptação de navegações.
   *
   * Remove o listener `did-navigate` do webContents e marca o coletor
   * como inativo. Os dados coletados são preservados para uso em `finalize()`.
   *
   * @see Requisito 6.2
   */
  stop(): void {
    if (this.navigateHandler && this.webContents && !this.webContents.isDestroyed()) {
      this.webContents.removeListener('did-navigate', this.navigateHandler as any);
    }
    this.navigateHandler = null;
    this.active = false;
  }

  /**
   * Descarta todos os dados coletados sem gerar relatório.
   *
   * Chama `stop()` para remover listeners e limpa o Map de certificados
   * e o array de conexões HTTP. Usado quando a captura é rejeitada.
   *
   * @see Requisito 6.3
   */
  discard(): void {
    this.stop();
    this.certificates.clear();
    this.httpConnections = [];
  }

  /**
   * Finaliza a coleta, gera relatório Markdown e retorna resultado.
   *
   * Para a coleta se ainda ativa, gera o relatório via `generateReport()`,
   * escreve o arquivo `tls-certificates.md` no diretório de saída e
   * calcula o hash SHA-256 do conteúdo para inclusão na Merkle Tree.
   *
   * @param outputDir - Diretório onde o arquivo será escrito
   * @param captureId - Identificador único da sessão de captura
   * @returns Resultado com caminho do arquivo, hash SHA-256 e contagem
   * @see Requisitos 3.1, 3.5
   */
  async finalize(outputDir: string, captureId: string): Promise<TLSReportResult> {
    // Parar coleta se ainda ativa
    if (this.active) {
      this.stop();
    }

    const endedAt = this.deps.ntpClient.getAdjustedTimestamp();

    const metadata: ReportMetadata = {
      captureId,
      startedAt: this.startedAt,
      endedAt,
      electronVersion: process.versions.electron ?? 'unknown',
      chromiumVersion: process.versions.chrome ?? 'unknown',
    };

    const entries = Array.from(this.certificates.values());
    const reportContent = generateReport(entries, this.httpConnections, metadata);

    // Escrever arquivo tls-certificates.md
    const filePath = path.join(outputDir, 'tls-certificates.md');
    fs.writeFileSync(filePath, reportContent, 'utf-8');

    // Calcular hash SHA-256 do conteúdo
    const sha256 = crypto.createHash('sha256').update(reportContent, 'utf-8').digest('hex');

    return {
      filePath,
      sha256,
      certificateCount: entries.length,
    };
  }

  /**
   * Retorna as entradas de certificados TLS coletados.
   *
   * @returns Array de entradas coletadas (cópia dos valores do Map)
   */
  getEntries(): TLSCertificateEntry[] {
    return Array.from(this.certificates.values());
  }

  /**
   * Retorna as conexões HTTP (sem TLS) detectadas.
   *
   * @returns Array de conexões HTTP registradas
   */
  getHTTPConnections(): HTTPConnectionEntry[] {
    return [...this.httpConnections];
  }
}
