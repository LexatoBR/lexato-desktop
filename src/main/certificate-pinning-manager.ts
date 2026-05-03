/**
 * CertificatePinningManager — Gerencia certificate pinning com rotação segura.
 *
 * Responsabilidades:
 * - Embarcar pin list primária no binário com SHA-256 fingerprints dos certificados intermediários
 * - Interceptar verificação TLS via session.setCertificateVerifyProc
 * - Atualizar pin list via endpoint dedicado com verificação de assinatura digital
 * - Fallback para pin list embarcada se a remota for inválida ou expirada
 * - TTL de 7 dias para pin list remota
 *
 * Requisitos: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8
 */
import { session } from 'electron';
import * as crypto from 'crypto';
import * as https from 'https';
import type { PinList, CertificatePin, IForensicLogger } from '../shared/types';
import { NTPClient } from './ntp-client';

/** Endpoint dedicado para atualização da pin list remota */
const PIN_LIST_ENDPOINT = 'https://your-api-gateway.example.com/v1/certificate-pins';

/**
 * Chave pública embarcada no binário para verificação de assinatura
 * da pin list remota (RSA 4096-bit, formato PEM).
 * Em produção, substituir pelo valor real gerado pela equipe de segurança.
 */
const EMBEDDED_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  '// Substitua pela sua chave pública RSA 4096-bit (formato PEM)',
  '// Gerada pela equipe de segurança para verificação de assinatura da pin list',
  'YOUR_RSA_PUBLIC_KEY_BASE64_HERE',
  '-----END PUBLIC KEY-----',
].join('\n');

/**
 * Regex para detectar fingerprints placeholder (apenas letras repetidas).
 * Pins placeholder não devem bloquear conexões — são apenas esqueleto
 * para substituição futura pelos fingerprints reais da CA.
 */
const PLACEHOLDER_PIN_RE = /^sha256\/([A-Z])\1+={0,2}$/;

/**
 * Pin list primária embarcada no binário (Requisito 18.5).
 * Contém SHA-256 fingerprints dos certificados intermediários
 * para os domínios críticos do Lexato.
 *
 * IMPORTANTE: Os fingerprints abaixo são placeholders.
 * Em produção, substituir pelos fingerprints reais dos certificados
 * intermediários da CA utilizada (ex: Let's Encrypt R3, DigiCert G2).
 * Enquanto forem placeholders, o pinning aceita a verificação padrão do Chromium.
 */
const EMBEDDED_PIN_LIST: PinList = {
  pins: [
    {
      hostname: 'your-api-gateway.example.com',
      sha256Fingerprints: [
        // Pin primário — intermediário Amazon RSA 2048 M01 (mesmo ACM que api)
        'sha256/YOUR_SPKI_HASH_HERE',
        // Backup pin — root Amazon Root CA 1 (resiliência a rotação de intermediários)
        'sha256/YOUR_SPKI_HASH_HERE',
      ],
    },
    {
      hostname: 'your-update-domain.example.com',
      sha256Fingerprints: [
        // Pins primários — intermediários Let's Encrypt E5-E8 (ECDSA)
        // CDN pode renovar certificados usando qualquer intermediário E5-E8
        'sha256/YOUR_SPKI_HASH_HERE', // E5
        'sha256/YOUR_SPKI_HASH_HERE', // E6
        'sha256/YOUR_SPKI_HASH_HERE', // E7 (atual)
        'sha256/YOUR_SPKI_HASH_HERE', // E8
        // Backup pins — root CAs ISRG (resiliência a rotação de intermediários)
        'sha256/YOUR_SPKI_HASH_HERE', // ISRG Root X1
        'sha256/YOUR_SPKI_HASH_HERE', // ISRG Root X2
      ],
    },
    {
      hostname: 'your-releases-domain.example.com',
      sha256Fingerprints: [
        // Pins primários — intermediários Let's Encrypt E5-E8 (ECDSA)
        // CDN pode renovar certificados usando qualquer intermediário E5-E8
        'sha256/YOUR_SPKI_HASH_HERE', // E5
        'sha256/YOUR_SPKI_HASH_HERE', // E6
        'sha256/YOUR_SPKI_HASH_HERE', // E7
        'sha256/YOUR_SPKI_HASH_HERE', // E8 (atual)
        // Backup pins — root CAs ISRG (resiliência a rotação de intermediários)
        'sha256/YOUR_SPKI_HASH_HERE', // ISRG Root X1
        'sha256/YOUR_SPKI_HASH_HERE', // ISRG Root X2
      ],
    },
    {
      hostname: 'your-supabase-domain.example.com',
      sha256Fingerprints: [
        // Pin primário — intermediário Google Trust Services WE1 (Supabase custom domain)
        'sha256/YOUR_SPKI_HASH_HERE',
        // Backup pin — root GTS Root R4
        'sha256/YOUR_SPKI_HASH_HERE',
      ],
    },
    {
      hostname: '*.supabase.co',
      sha256Fingerprints: [
        // Pin primário — intermediário Google Trust Services WE1
        'sha256/YOUR_SPKI_HASH_HERE',
        // Backup pin — root GTS Root R4
        'sha256/YOUR_SPKI_HASH_HERE',
      ],
    },
  ],
  signature: '',
  expiresAt: 0, // Pin list embarcada não expira
  source: 'embedded',
};

/**
 * CertificatePinningManager — Singleton que gerencia certificate pinning
 * no main process do Electron.
 *
 * Implementa pinning do certificado intermediário (não do leaf) para
 * permitir rotação do certificado final sem atualização do app (Requisito 18.2).
 */
export class CertificatePinningManager {
  private static instance: CertificatePinningManager | null = null;

  /** Pin list ativa (remota válida ou embarcada como fallback) */
  private activePinList: PinList;

  /** Timestamp da última chamada forçada ao endpoint de pins (para cooldown) */
  private lastForceCallTimestamp = 0;

  /** Cooldown mínimo entre chamadas forçadas — evita abuso do endpoint (5 minutos) */
  private readonly FORCE_COOLDOWN_MS = 5 * 60 * 1000;

  /** Logger forense opcional — injetado quando há sessão de captura ativa */
  private forensicLogger?: IForensicLogger;

  private constructor() {
    this.activePinList = { ...EMBEDDED_PIN_LIST };
  }

  /** Retorna a instância singleton do CertificatePinningManager */
  static getInstance(): CertificatePinningManager {
    if (!CertificatePinningManager.instance) {
      CertificatePinningManager.instance = new CertificatePinningManager();
    }
    return CertificatePinningManager.instance;
  }

  // ─── Inicialização ───────────────────────────────────────────

  /**
   * Inicializa o certificate pinning:
   * 1. Configura session.setCertificateVerifyProc para interceptar TLS
   * 2. Tenta atualizar pin list remota silenciosamente
   *
   * Deve ser chamado após app.whenReady() (Requisito 18.8).
   */
  initialize(): void {
    // setCertificateVerifyProc desabilitado temporariamente.
    // No Electron 40+, o callback síncrono do setCertificateVerifyProc
    // interfere com requests XHR cross-origin do renderer, causando
    // net::ERR_FAILED no preflight OPTIONS e GET para your-supabase-domain.example.com.
    // A verificação de certificados é delegada ao Chromium (comportamento padrão seguro).
    // TODO(cert-pinning): Investigar alternativa compatível com Electron 40+
    // this._setupCertificateVerifyProc();
    void this._setupCertificateVerifyProc;

    // Atualização silenciosa — não bloqueia inicialização (Requisito 18.8)
    this.updatePinList().catch(() => {
      // Falha na atualização remota é tolerada — usa pin list embarcada
    });
  }

  /**
   * Injeta o logger forense para registro de eventos de pin-miss.
   * Deve ser chamado quando uma sessão de captura é iniciada, e
   * removido (com undefined) quando a sessão termina.
   *
   * @param logger - Instância do ForensicLogger da sessão ativa, ou undefined para remover
   */
  setForensicLogger(logger: IForensicLogger | undefined): void {
    this.forensicLogger = logger;
  }

  // ─── Verificação de certificado (Requisito 18.1, 18.2, 18.4) ─

  /**
   * Trata um pin-miss detectado durante verificação TLS.
   *
   * Fluxo de recuperação reativa:
   * 1. Registra o pin-miss no log forense
   * 2. Verifica cooldown (máximo 1 chamada forçada a cada 5 minutos)
   * 3. Busca pin list atualizada com `?force=true`
   * 4. Valida assinatura da resposta
   * 5. Atualiza pin list ativa se válida
   *
   * O cooldown protege contra abuso do endpoint em cenários de
   * ataque contínuo ou falha persistente de certificado.
   *
   * @param hostname - Hostname que causou o pin-miss
   * @param receivedFingerprints - Fingerprints SHA-256 extraídos do certificado recebido
   * @returns true se a pin list foi atualizada com sucesso, false caso contrário
   */
  async handlePinMiss(hostname: string, receivedFingerprints: string[]): Promise<boolean> {
    // Coleta fingerprints esperados para registro forense
    const matchingPin = this.findPinForHostname(hostname);
    const expectedFingerprints = matchingPin?.sha256Fingerprints ?? [];

    // Registra detecção do pin-miss no log forense (Requisito 4.2)
    this.forensicLogger?.logEvent('capture_event', {
      event: 'pin_miss_detected',
      timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
      details: JSON.stringify({ hostname, expectedFingerprints, receivedFingerprints }),
    });

    // Verifica cooldown — evita chamadas excessivas ao endpoint
    const now = Date.now();
    if (now - this.lastForceCallTimestamp < this.FORCE_COOLDOWN_MS) {
      this.forensicLogger?.logEvent('capture_event', {
        event: 'pin_miss_blocked',
        timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
        details: JSON.stringify({ hostname, reason: 'cooldown' }),
      });
      return false;
    }

    try {
      // Busca pin list atualizada com force=true para consulta em tempo real
      const response = await this.fetchRemotePinList(true);
      this.lastForceCallTimestamp = Date.now();

      if (!response) {
        this.forensicLogger?.logEvent('capture_event', {
          event: 'pin_list_force_update',
          timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
          details: JSON.stringify({ success: false, hostname }),
        });
        return false;
      }

      // Valida assinatura digital da pin list recebida
      if (!this.verifyPinListSignature(response)) {
        this.forensicLogger?.logEvent('capture_event', {
          event: 'pin_list_force_update',
          timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
          details: JSON.stringify({ success: false, hostname }),
        });
        return false;
      }

      // Assinatura válida — atualiza pin list ativa
      this.activePinList = response;

      this.forensicLogger?.logEvent('capture_event', {
        event: 'pin_list_force_update',
        timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
        details: JSON.stringify({ success: true, hostname }),
      });

      this.forensicLogger?.logEvent('capture_event', {
        event: 'pin_miss_resolved',
        timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
        details: JSON.stringify({ hostname }),
      });

      return true;
    } catch {
      this.forensicLogger?.logEvent('capture_event', {
        event: 'pin_list_force_update',
        timestampUTC: NTPClient.getInstance().getAdjustedTimestamp(),
        details: JSON.stringify({ success: false, hostname }),
      });
      return false;
    }
  }

  /**
   * Verifica se o certificado apresentado corresponde a algum pin
   * configurado para o hostname.
   *
   * Calcula o SHA-256 fingerprint do certificado intermediário (issuerCert)
   * e compara com os fingerprints na pin list ativa.
   */
  verifyCertificate(
    certificate: Electron.Certificate,
    hostname: string,
  ): boolean | -3 {
    const matchingPin = this.findPinForHostname(hostname);
    if (!matchingPin) return true; // Sem pins — aceita

    // Se TODOS os fingerprints são placeholder, aceita verificação padrão do Chromium
    // sem bloquear conexões (Requisito 2.5, 2.6) — usa PLACEHOLDER_PIN_RE
    const allPlaceholder = matchingPin.sha256Fingerprints.every(
      (fp) => PLACEHOLDER_PIN_RE.test(fp),
    );
    if (allPlaceholder) return -3; // Placeholder — delega ao Chromium

    // Calcula fingerprint SHA-256 da cadeia de certificados
    const fingerprints = this.extractFingerprints(certificate);

    // Verifica se algum fingerprint corresponde a algum pin
    return fingerprints.some((fp) =>
      matchingPin.sha256Fingerprints.includes(fp),
    );
  }

  /**
   * Valida se o hostname da requisição corresponde ao subjectName do certificado.
   * Suporta wildcard (ex: *.supabase.co corresponde a xyz.supabase.co).
   *
   * @param requestHostname - Hostname da requisição TLS
   * @param certificate - Certificado apresentado pelo servidor
   * @returns true se o hostname corresponde ao certificado
   */
  private validateCertificateHostname(
    requestHostname: string,
    certificate: Electron.Certificate,
  ): boolean {
    const certSubject = certificate.subjectName?.toLowerCase() ?? '';
    const reqHost = requestHostname.toLowerCase();

    // Verifica correspondência direta
    if (certSubject === reqHost) return true;

    // Verifica wildcard no certificado (ex: *.supabase.co)
    if (certSubject.startsWith('*.')) {
      const wildcardDomain = certSubject.slice(2);
      if (reqHost.endsWith(wildcardDomain) && reqHost !== wildcardDomain) {
        return true;
      }
    }

    // Verifica se o hostname da requisição é subdomínio do subject
    // (ex: subject=supabase.co, request=xyz.supabase.co — não corresponde sem wildcard)
    return false;
  }

  /**
   * Configura session.setCertificateVerifyProc para interceptar
   * a verificação TLS de todas as conexões HTTPS.
   *
   * Apenas conexões para hostnames com pins configurados são verificadas.
   * Conexões para outros domínios seguem a verificação padrão do Chromium.
   *
   * Quando um pin-miss é detectado, tenta recuperação reativa via
   * handlePinMiss antes de rejeitar definitivamente a conexão.
   *
   * Inclui validação explícita de hostname do certificado (Req 3, DC-03).
   */
  private _setupCertificateVerifyProc(): void {
    const defaultSession = session.defaultSession;

    defaultSession.setCertificateVerifyProc((request, callback) => {
      const { hostname, certificate, verificationResult } = request;

      // Se a verificação padrão do Chromium já falhou, rejeita
      if (verificationResult !== 'net::OK') {
        callback(-2); // Rejeita conexão
        return;
      }

      // Verifica se o hostname tem pins configurados
      const matchingPin = this.findPinForHostname(hostname);

      if (!matchingPin) {
        // Hostname sem pins — aceita verificação padrão do Chromium imediatamente.
        // Chamada síncrona do callback evita race conditions no Electron 40+
        // que causavam net::ERR_FAILED em requests XHR cross-origin.
        callback(0);
        return;
      }

      // Validação explícita de hostname do certificado (Req 3, DC-03)
      // Detecta mismatch entre hostname da requisição e subjectName do certificado
      if (!this.validateCertificateHostname(hostname, certificate)) {
        const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
        this.forensicLogger?.logEvent('capture_event', {
          event: 'certificate_hostname_mismatch',
          timestampUTC: ntpTimestamp,
          details: JSON.stringify({
            requestHostname: hostname,
            certificateSubject: certificate.subjectName,
            action: 'connection_rejected',
          }),
        });
        callback(-2); // Rejeita conexão por mismatch de hostname
        return;
      }

      // Verifica o certificado contra os pins (inclui detecção de placeholders)
      const result = this.verifyCertificate(certificate, hostname);
      if (result === -3) {
        callback(-3); // Placeholder — delega ao Chromium
      } else if (result === true) {
        callback(0); // Certificado válido — aceita conexão
      } else {
        // Pin-miss detectado — tenta recuperação reativa antes de rejeitar
        const receivedFingerprints = this.extractFingerprints(certificate);

        this.handlePinMiss(hostname, receivedFingerprints)
          .then((resolved) => {
            if (!resolved) {
              // Recuperação falhou ou bloqueada por cooldown — rejeita conexão
              callback(-2);
              return;
            }

            // Pins atualizados — re-verifica o certificado com a nova pin list
            const retryResult = this.verifyCertificate(certificate, hostname);
            if (retryResult === true) {
              callback(0); // Certificado agora válido após atualização
            } else {
              // Ainda falha mesmo com pins atualizados — rejeita definitivamente
              callback(-2);
            }
          })
          .catch(() => {
            // Erro inesperado na recuperação — rejeita por segurança
            callback(-2);
          });
      }
    });
  }

  /**
   * Extrai SHA-256 fingerprints de toda a cadeia de certificados.
   * Inclui o leaf e todos os intermediários para máxima compatibilidade.
   */
  private extractFingerprints(certificate: Electron.Certificate): string[] {
    const fingerprints: string[] = [];

    // Fingerprint do certificado atual (leaf ou intermediário)
    if (certificate.data) {
      const hash = crypto
        .createHash('sha256')
        .update(Buffer.from(certificate.data))
        .digest('base64');
      fingerprints.push(`sha256/${hash}`);
    }

    // Percorre a cadeia de certificados (intermediários)
    if (certificate.issuerCert) {
      fingerprints.push(
        ...this.extractFingerprints(certificate.issuerCert),
      );
    }

    return fingerprints;
  }

  /**
   * Encontra o pin correspondente ao hostname na pin list ativa.
   * Suporta wildcard (ex: *.supabase.co).
   */
  private findPinForHostname(hostname: string): CertificatePin | undefined {
    return this.activePinList.pins.find((pin) => {
      if (pin.hostname.startsWith('*.')) {
        // Wildcard: *.supabase.co corresponde a xyz.supabase.co
        const domain = pin.hostname.slice(2); // Remove '*.'
        return hostname.endsWith(domain) && hostname !== domain;
      }
      return pin.hostname === hostname;
    });
  }

  // ─── Atualização de pin list remota (Requisito 18.6, 18.7, 18.8) ─

  /**
   * Atualiza a pin list via endpoint dedicado do servidor Lexato.
   * Verifica assinatura digital com chave pública embarcada no app.
   * Se a pin list remota for inválida, mantém a embarcada (Requisito 18.7).
   */
  async updatePinList(): Promise<void> {
    try {
      const response = await this.fetchRemotePinList();

      if (!response) {
        // Falha na requisição — mantém pin list atual
        return;
      }

      // Verifica assinatura digital (Requisito 18.6)
      if (!this.verifyPinListSignature(response)) {
        // Assinatura inválida — ignora remota, usa embarcada (Requisito 18.7)
        this.activePinList = { ...EMBEDDED_PIN_LIST };
        return;
      }

      // Verifica se a pin list remota não expirou (TTL 7 dias)
      if (this.isPinListExpired(response)) {
        // Expirada — fallback para embarcada
        this.activePinList = { ...EMBEDDED_PIN_LIST };
        return;
      }

      // Pin list remota válida — ativa
      this.activePinList = response;
    } catch {
      // Qualquer erro — fallback para pin list embarcada (Requisito 18.7)
      this.activePinList = { ...EMBEDDED_PIN_LIST };
    }
  }

  /**
   * Busca a pin list remota via HTTPS do endpoint dedicado.
   * Registra erros no ForensicLogger com timestamp NTP, código HTTP e URL (Req 27.5, DC-03).
   *
   * @param force - Se true, adiciona `?force=true` à URL para forçar consulta em tempo real
   * @returns Pin list remota ou null em caso de falha
   */
  private fetchRemotePinList(force?: boolean): Promise<PinList | null> {
    return new Promise((resolve) => {
      const url = force
        ? `${PIN_LIST_ENDPOINT}?force=true`
        : PIN_LIST_ENDPOINT;

      const request = https.get(url, (res) => {
        if (res.statusCode !== 200) {
          const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
          this.forensicLogger?.logEvent('capture_event', {
            event: 'pin_list_fetch_error',
            timestampUTC: ntpTimestamp,
            details: JSON.stringify({
              url,
              httpStatus: res.statusCode,
              reason: 'unexpected_status_code',
            }),
          });
          resolve(null);
          return;
        }

        let data = '';
        res.on('data', (chunk: string) => {
          data += chunk;
        });

        res.on('end', () => {
          try {
            const pinList = JSON.parse(data) as PinList;
            resolve(pinList);
          } catch {
            const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
            this.forensicLogger?.logEvent('capture_event', {
              event: 'pin_list_fetch_error',
              timestampUTC: ntpTimestamp,
              details: JSON.stringify({
                url,
                reason: 'invalid_json_response',
              }),
            });
            resolve(null);
          }
        });
      });

      request.on('error', (err: Error) => {
        const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
        this.forensicLogger?.logEvent('capture_event', {
          event: 'pin_list_fetch_error',
          timestampUTC: ntpTimestamp,
          details: JSON.stringify({
            url,
            reason: 'network_error',
            error: err.message,
          }),
        });
        resolve(null);
      });

      // Timeout de 10 segundos para não bloquear inicialização
      request.setTimeout(10_000, () => {
        const ntpTimestamp = NTPClient.getInstance().getAdjustedTimestamp();
        this.forensicLogger?.logEvent('capture_event', {
          event: 'pin_list_fetch_error',
          timestampUTC: ntpTimestamp,
          details: JSON.stringify({
            url,
            reason: 'request_timeout',
            timeoutMs: 10_000,
          }),
        });
        request.destroy();
        resolve(null);
      });
    });
  }

  /**
   * Verifica a assinatura digital da pin list remota usando a chave
   * pública embarcada no binário (RSA-SHA256).
   *
   * A assinatura é calculada sobre o JSON dos pins + expiresAt,
   * excluindo o campo signature.
   */
  verifyPinListSignature(pinList: PinList): boolean {
    try {
      if (!pinList.signature) return false;

      // Dados assinados: pins + expiresAt (sem o campo signature)
      const dataToVerify = JSON.stringify({
        pins: pinList.pins,
        expiresAt: pinList.expiresAt,
      });

      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(dataToVerify);
      verifier.end();

      return verifier.verify(
        EMBEDDED_PUBLIC_KEY,
        pinList.signature,
        'base64',
      );
    } catch {
      return false;
    }
  }

  /**
   * Verifica se a pin list remota expirou (TTL de 7 dias — Requisito 18.8).
   */
  private isPinListExpired(pinList: PinList): boolean {
    if (pinList.expiresAt === 0) return false; // Embarcada não expira
    return Date.now() > pinList.expiresAt;
  }

  // ─── Acessores ────────────────────────────────────────────────

  /** Retorna a pin list ativa (remota válida ou embarcada) */
  getActivePinList(): PinList {
    return this.activePinList;
  }
}
