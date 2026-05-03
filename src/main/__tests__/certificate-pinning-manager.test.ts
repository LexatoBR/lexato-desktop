/**
 * Testes unitários para CertificatePinningManager.
 *
 * Cobre os requisitos:
 * - 18.2: Certificate pinning do certificado intermediário
 * - 18.4: Bloqueio de conexão quando todos os pins falham
 * - 18.7: Fallback para pin list embarcada quando remota é inválida
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Mocks de módulos externos ─────────────────────────────────

// Mock do Electron — session.defaultSession.setCertificateVerifyProc
const mockSetCertificateVerifyProc = vi.fn();

vi.mock('electron', () => ({
  session: {
    defaultSession: {
      setCertificateVerifyProc: (...args: any[]) =>
        mockSetCertificateVerifyProc(...args),
    },
  },
}));

// Mock do módulo https — fetchRemotePinList
const mockHttpsGet = vi.fn();

vi.mock('https', () => ({
  get: (...args: any[]) => mockHttpsGet(...args),
}));

// Mock do NTPClient — timestamps forenses
const mockGetAdjustedTimestamp = vi.fn().mockReturnValue('2026-01-15T12:00:00.000Z');

vi.mock('../ntp-client', () => ({
  NTPClient: {
    getInstance: () => ({
      getAdjustedTimestamp: () => mockGetAdjustedTimestamp(),
    }),
  },
}));

// Mock do módulo crypto — createHash e createVerify
const mockHashDigest = vi.fn();
const mockVerifierVerify = vi.fn();

vi.mock('crypto', () => {
  // Cada chamada a createHash retorna um objeto encadeável independente
  const createHash = () => {
    const hashObj: any = {
      update: vi.fn(() => hashObj),
      digest: (...args: any[]) => mockHashDigest(...args),
    };
    return hashObj;
  };

  const createVerify = () => {
    const verifyObj: any = {
      update: vi.fn(() => verifyObj),
      end: vi.fn(() => verifyObj),
      verify: (...args: any[]) => mockVerifierVerify(...args),
    };
    return verifyObj;
  };

  return { createHash, createVerify };
});

// ─── Importação do módulo sob teste ─────────────────────────────

import { CertificatePinningManager } from '../certificate-pinning-manager';

// ─── Helpers ────────────────────────────────────────────────────

/** Cria um certificado Electron mock para testes */
function createMockCertificate(
  data: string,
  issuerCertData?: string,
  subjectName?: string,
): Electron.Certificate {
  const cert: any = {
    data,
    issuerName: 'Test CA',
    subjectName: subjectName ?? 'test.lexato.com.br',
    serialNumber: '01',
    validStart: Date.now() / 1000 - 86400,
    validExpiry: Date.now() / 1000 + 86400,
    fingerprint: 'AA:BB:CC',
  };

  if (issuerCertData) {
    cert.issuerCert = {
      data: issuerCertData,
      issuerName: 'Root CA',
      subjectName: 'Intermediate CA',
      serialNumber: '02',
      validStart: Date.now() / 1000 - 86400,
      validExpiry: Date.now() / 1000 + 86400,
      fingerprint: 'DD:EE:FF',
    };
  }

  return cert as Electron.Certificate;
}

/** Cria uma pin list remota válida para testes */
function createRemotePinList(overrides: Partial<{
  signature: string;
  expiresAt: number;
  source: 'embedded' | 'remote';
}> = {}) {
  return {
    pins: [
      {
        hostname: 'your-api-gateway.example.com',
        sha256Fingerprints: [
          // Fingerprints SHA-256 base64 de 44 caracteres (formato real)
          'sha256/cmVtb3RlX3Bpbl9hX2FhYWFhYWFhYWFhYWFhYWFhYWE=',
          'sha256/cmVtb3RlX3Bpbl9iX2JiYmJiYmJiYmJiYmJiYmJiYmI=',
        ],
      },
    ],
    signature: overrides.signature ?? 'valid-base64-signature',
    expiresAt: overrides.expiresAt ?? Date.now() + 7 * 24 * 60 * 60 * 1000,
    source: overrides.source ?? ('remote' as const),
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('CertificatePinningManager', () => {
  let manager: CertificatePinningManager;

  beforeEach(() => {
    vi.clearAllMocks();

    // Reseta singleton para cada teste
    (CertificatePinningManager as any).instance = null;

    // Configura mock padrão do hash — retorna fingerprint SHA-256 base64 de 44 chars
    mockHashDigest.mockReturnValue('dGVzdF9waW5fYV9hYWFhYWFhYWFhYWFhYWFhYWFhYWE=');

    manager = CertificatePinningManager.getInstance();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ─── Singleton ──────────────────────────────────────────────

  describe('getInstance', () => {
    it('deve retornar a mesma instância (singleton)', () => {
      const instance1 = CertificatePinningManager.getInstance();
      const instance2 = CertificatePinningManager.getInstance();
      expect(instance1).toBe(instance2);
    });
  });

  // ─── Verificação de certificado (Req 18.2, 18.4) ───────────

  describe('verifyCertificate', () => {
    it('deve aceitar certificado com fingerprint correspondente a um pin válido (Req 18.2)', () => {
      // Pins embarcados são reais — verifyCertificate faz verificação normal
      // mockHashDigest retorna o fingerprint primário de your-api-gateway.example.com (sem prefixo sha256/)
      mockHashDigest.mockReturnValue(
        'DxH4tt40L+eduF6szpY6TONlxhZhBd+pJ9wbHlQ2fuw=',
      );

      const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
      const result = manager.verifyCertificate(cert, 'your-api-gateway.example.com');

      // Fingerprint corresponde ao pin primário → aceita conexão
      expect(result).toBe(true);
    });

    it('deve aceitar certificado quando fingerprint do intermediário corresponde ao backup pin (Req 18.2)', () => {
      // Pins embarcados são reais — leaf não corresponde, intermediário corresponde ao backup
      mockHashDigest
        .mockReturnValueOnce('dW5rbm93bl9mcF94eHh4eHh4eHh4eHh4eHh4eHh4eHg=') // leaf — não corresponde
        .mockReturnValueOnce('++MBgDH5WGvL9Bcn5Be30cRcL0f5O+NyoXuWtQdX1aI='); // intermediário — backup pin de your-api-gateway.example.com

      const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
      const result = manager.verifyCertificate(cert, 'your-api-gateway.example.com');

      // Fingerprint do intermediário corresponde ao backup pin → aceita conexão
      expect(result).toBe(true);
    });

    it('deve rejeitar certificado quando nenhum fingerprint corresponde aos pins (Req 18.4)', () => {
      // Pins embarcados são reais — fingerprint não corresponde a nenhum pin
      mockHashDigest.mockReturnValue(
        'dW5rbm93bl9mcF94eHh4eHh4eHh4eHh4eHh4eHh4eHg=',
      );

      const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
      const result = manager.verifyCertificate(cert, 'your-api-gateway.example.com');

      // Nenhum fingerprint corresponde → rejeita conexão (Req 18.4)
      expect(result).toBe(false);
    });

    it('deve aceitar conexão para hostname sem pins configurados', () => {
      const cert = createMockCertificate('cert-data');
      const result = manager.verifyCertificate(cert, 'google.com');

      expect(result).toBe(true);
    });

    it('deve verificar certificado para hostname com wildcard (*.supabase.co)', () => {
      // Pins embarcados para *.supabase.co são reais — fingerprint corresponde ao pin primário
      mockHashDigest.mockReturnValue(
        'kIdp6NNEd8wsugYyyIYFsi1ylMCED3hZbSR8ZFsa/A4=',
      );

      const cert = createMockCertificate('cert-data');
      const result = manager.verifyCertificate(cert, 'xyz.supabase.co');

      // Fingerprint corresponde ao pin primário de *.supabase.co → aceita conexão
      expect(result).toBe(true);
    });

    it('deve rejeitar hostname que é exatamente o domínio wildcard sem subdomínio', () => {
      mockHashDigest.mockReturnValue(
        'c3VwYWJhc2VfcGluX2NjY2NjY2NjY2NjY2NjY2NjY2M=',
      );

      const cert = createMockCertificate('cert-data');
      // "supabase.co" não deve corresponder a "*.supabase.co"
      const result = manager.verifyCertificate(cert, 'supabase.co');

      // Sem pins para "supabase.co" exato → aceita (sem pins = aceita)
      expect(result).toBe(true);
    });
  });

  // ─── Verificação de assinatura da pin list (Req 18.7) ──────

  describe('verifyPinListSignature', () => {
    it('deve retornar true quando assinatura RSA-SHA256 é válida', () => {
      mockVerifierVerify.mockReturnValue(true);

      const pinList = createRemotePinList();
      const result = manager.verifyPinListSignature(pinList);

      expect(result).toBe(true);
      expect(mockVerifierVerify).toHaveBeenCalledWith(
        expect.any(String), // chave pública embarcada
        'valid-base64-signature',
        'base64',
      );
    });

    it('deve retornar false quando assinatura é inválida (Req 18.7)', () => {
      mockVerifierVerify.mockReturnValue(false);

      const pinList = createRemotePinList({ signature: 'invalid-signature' });
      const result = manager.verifyPinListSignature(pinList);

      expect(result).toBe(false);
    });

    it('deve retornar false quando pin list não tem assinatura', () => {
      const pinList = createRemotePinList({ signature: '' });
      const result = manager.verifyPinListSignature(pinList);

      expect(result).toBe(false);
    });

    it('deve retornar false quando verificação lança exceção', () => {
      mockVerifierVerify.mockImplementation(() => {
        throw new Error('Chave pública inválida');
      });

      const pinList = createRemotePinList();
      const result = manager.verifyPinListSignature(pinList);

      expect(result).toBe(false);
    });

    it('deve verificar assinatura sobre pins + expiresAt (sem campo signature)', () => {
      mockVerifierVerify.mockReturnValue(true);

      const pinList = createRemotePinList();
      const result = manager.verifyPinListSignature(pinList);

      expect(result).toBe(true);
      // Verifica que verify foi chamado com a assinatura e formato base64
      expect(mockVerifierVerify).toHaveBeenCalledWith(
        expect.any(String),
        pinList.signature,
        'base64',
      );
    });
  });

  // ─── Atualização de pin list remota (Req 18.7) ─────────────

  describe('updatePinList', () => {
    /** Helper para simular resposta HTTP do endpoint de pins */
    function mockHttpResponse(statusCode: number, body: string) {
      const mockResponse = {
        statusCode,
        on: vi.fn((event: string, handler: Function) => {
          if (event === 'data') handler(body);
          if (event === 'end') handler();
          return mockResponse;
        }),
      };

      const mockRequest = {
        on: vi.fn().mockReturnThis(),
        setTimeout: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      };

      mockHttpsGet.mockImplementation((_url: string, callback: Function) => {
        callback(mockResponse);
        return mockRequest;
      });

      return { mockRequest, mockResponse };
    }

    it('deve atualizar pin list quando resposta remota é válida e assinatura confere', async () => {
      const remotePinList = createRemotePinList();
      mockHttpResponse(200, JSON.stringify(remotePinList));
      mockVerifierVerify.mockReturnValue(true);

      await manager.updatePinList();

      const activePinList = manager.getActivePinList();
      expect(activePinList.source).toBe('remote');
      expect(activePinList.signature).toBe('valid-base64-signature');
    });

    it('deve fazer fallback para pin list embarcada quando assinatura é inválida (Req 18.7)', async () => {
      const remotePinList = createRemotePinList({ signature: 'bad-sig' });
      mockHttpResponse(200, JSON.stringify(remotePinList));
      mockVerifierVerify.mockReturnValue(false);

      await manager.updatePinList();

      const activePinList = manager.getActivePinList();
      expect(activePinList.source).toBe('embedded');
    });

    it('deve fazer fallback para pin list embarcada quando pin list remota expirou', async () => {
      const expiredPinList = createRemotePinList({
        expiresAt: Date.now() - 1000, // expirada
      });
      mockHttpResponse(200, JSON.stringify(expiredPinList));
      mockVerifierVerify.mockReturnValue(true);

      await manager.updatePinList();

      const activePinList = manager.getActivePinList();
      expect(activePinList.source).toBe('embedded');
    });

    it('deve manter pin list atual quando requisição HTTP falha', async () => {
      const mockRequest = {
        on: vi.fn().mockReturnThis(),
        setTimeout: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      };

      mockHttpsGet.mockImplementation((_url: string, callback: Function) => {
        // Simula resposta com status 500
        callback({
          statusCode: 500,
          on: vi.fn().mockReturnThis(),
        });
        return mockRequest;
      });

      const pinListBefore = manager.getActivePinList();
      await manager.updatePinList();
      const pinListAfter = manager.getActivePinList();

      expect(pinListAfter.source).toBe(pinListBefore.source);
    });

    it('deve fazer fallback para embarcada quando resposta não é JSON válido', async () => {
      mockHttpResponse(200, 'not-valid-json{{{');

      await manager.updatePinList();

      const activePinList = manager.getActivePinList();
      expect(activePinList.source).toBe('embedded');
    });

    it('deve fazer fallback para embarcada quando requisição lança erro de rede', async () => {
      const mockRequest = {
        on: vi.fn((event: string, handler: Function) => {
          if (event === 'error') {
            // Dispara erro de rede imediatamente
            setTimeout(() => handler(new Error('ECONNREFUSED')), 0);
          }
          return mockRequest;
        }),
        setTimeout: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      };

      mockHttpsGet.mockImplementation((_url: string, _callback: Function) => {
        return mockRequest;
      });

      await manager.updatePinList();

      const activePinList = manager.getActivePinList();
      expect(activePinList.source).toBe('embedded');
    });
  });

  // ─── Inicialização (Req 18.8) ──────────────────────────────

  describe('initialize', () => {
    // setCertificateVerifyProc está desabilitado temporariamente no Electron 40+
    // (interfere com requests XHR cross-origin do renderer)
    // O teste abaixo valida apenas a atualização silenciosa da pin list
    it.skip('deve configurar setCertificateVerifyProc na sessão padrão (desabilitado no Electron 40+)', () => {
      mockHttpsGet.mockImplementation(() => ({
        on: vi.fn().mockReturnThis(),
        setTimeout: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      }));

      manager.initialize();

      expect(mockSetCertificateVerifyProc).toHaveBeenCalledWith(
        expect.any(Function),
      );
    });

    it('deve tentar atualizar pin list silenciosamente ao inicializar', () => {
      mockHttpsGet.mockImplementation(() => ({
        on: vi.fn().mockReturnThis(),
        setTimeout: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      }));

      manager.initialize();

      // Verifica que https.get foi chamado (tentativa de atualização)
      expect(mockHttpsGet).toHaveBeenCalled();
    });
  });

  // ─── Detecção de placeholders no setupCertificateVerifyProc (Req 2.5, 2.6) ─
  // setCertificateVerifyProc está desabilitado temporariamente no Electron 40+
  // Testes abaixo dependem do callback registrado em setCertificateVerifyProc

  describe.skip('detecção de placeholders em setupCertificateVerifyProc (desabilitado no Electron 40+)', () => {
    /** Extrai o callback registrado em setCertificateVerifyProc */
    function getVerifyProcCallback(): (
      request: { hostname: string; certificate: Electron.Certificate; verificationResult: string },
      callback: (result: number) => void,
    ) => void {
      // Mock HTTP que resolve imediatamente com erro (evita Promises pendentes
      // que contaminam o estado dos mocks em testes subsequentes)
      mockHttpsGet.mockImplementation((_url: string, callback: Function) => {
        callback({ statusCode: 500, on: vi.fn().mockReturnThis() });
        return {
          on: vi.fn().mockReturnThis(),
          setTimeout: vi.fn().mockReturnThis(),
          destroy: vi.fn(),
        };
      });

      manager.initialize();

      return mockSetCertificateVerifyProc.mock.calls[0][0];
    }

    it('deve chamar callback(-3) quando TODOS os fingerprints do pin são placeholder (Req 2.5)', () => {
      const verifyProc = getVerifyProcCallback();
      const callback = vi.fn();

      // Injeta pin list com fingerprints placeholder APÓS initialize() mas ANTES de verifyProc()
      // O callback de setCertificateVerifyProc lê this.activePinList no momento da chamada
      (manager as any).activePinList = {
        pins: [
          {
            hostname: 'your-api-gateway.example.com',
            sha256Fingerprints: [
              'sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
              'sha256/BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=',
            ],
          },
        ],
        signature: '',
        expiresAt: 0,
        source: 'embedded' as const,
      };

      // your-api-gateway.example.com tem pins placeholder (AAAA..., BBBB...)
      // subjectName deve corresponder ao hostname para passar validação de hostname
      verifyProc(
        {
          hostname: 'your-api-gateway.example.com',
          certificate: createMockCertificate('cert-data', undefined, 'your-api-gateway.example.com'),
          verificationResult: 'net::OK',
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith(-3);
    });

    it('deve chamar callback(0) para hostname sem pins configurados', () => {
      const verifyProc = getVerifyProcCallback();
      const callback = vi.fn();

      verifyProc(
        {
          hostname: 'google.com',
          certificate: createMockCertificate('cert-data'),
          verificationResult: 'net::OK',
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith(0);
    });

    it('deve chamar callback(-2) quando verificação do Chromium já falhou', () => {
      const verifyProc = getVerifyProcCallback();
      const callback = vi.fn();

      verifyProc(
        {
          hostname: 'your-api-gateway.example.com',
          certificate: createMockCertificate('cert-data', undefined, 'your-api-gateway.example.com'),
          verificationResult: 'net::ERR_CERT_AUTHORITY_INVALID',
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith(-2);
    });

    it('deve executar verificação normal quando fingerprints são reais (não placeholder)', async () => {
      // Reseta singleton para garantir estado limpo
      (CertificatePinningManager as any).instance = null;
      const freshManager = CertificatePinningManager.getInstance();

      // Atualiza para pin list remota com fingerprints reais (44 chars base64)
      const remotePinList = createRemotePinList();
      const mockResponse = {
        statusCode: 200,
        on: vi.fn((event: string, handler: Function) => {
          if (event === 'data') handler(JSON.stringify(remotePinList));
          if (event === 'end') handler();
          return mockResponse;
        }),
      };
      mockHttpsGet.mockImplementation((_url: string, cb: Function) => {
        cb(mockResponse);
        return {
          on: vi.fn().mockReturnThis(),
          setTimeout: vi.fn().mockReturnThis(),
          destroy: vi.fn(),
        };
      });
      mockVerifierVerify.mockReturnValue(true);
      await freshManager.updatePinList();

      // Confirma que a pin list remota está ativa antes de verificar
      expect(freshManager.getActivePinList().source).toBe('remote');

      // Fingerprint do certificado corresponde ao pin remoto (44 chars base64)
      mockHashDigest.mockReset();
      mockHashDigest.mockReturnValue(
        'cmVtb3RlX3Bpbl9hX2FhYWFhYWFhYWFhYWFhYWFhYWE=',
      );

      // Chama verifyCertificate diretamente — pin list remota ativa, fingerprints reais
      const cert = createMockCertificate('cert-data', 'issuer-data');
      const result = freshManager.verifyCertificate(cert, 'your-api-gateway.example.com');

      // Fingerprints reais — verificação normal — match — true
      expect(result).toBe(true);
    });

    it('deve chamar callback(-2) quando fingerprints reais não correspondem ao certificado', async () => {
      // Atualiza para pin list remota com fingerprints reais
      const remotePinList = createRemotePinList();
      const mockResponse = {
        statusCode: 200,
        on: vi.fn((event: string, handler: Function) => {
          if (event === 'data') handler(JSON.stringify(remotePinList));
          if (event === 'end') handler();
          return mockResponse;
        }),
      };
      mockHttpsGet.mockImplementation((_url: string, callback: Function) => {
        callback(mockResponse);
        return {
          on: vi.fn().mockReturnThis(),
          setTimeout: vi.fn().mockReturnThis(),
          destroy: vi.fn(),
        };
      });
      mockVerifierVerify.mockReturnValue(true);
      await manager.updatePinList();

      // Inicializa com pin list remota
      manager.initialize();
      const verifyProc = mockSetCertificateVerifyProc.mock.calls[0][0];
      const callback = vi.fn();

      // Fingerprint do certificado NÃO corresponde a nenhum pin (44 chars base64)
      mockHashDigest.mockReturnValue(
        'dW5rbm93bl9mcF94eHh4eHh4eHh4eHh4eHh4eHh4eHg=',
      );

      // subjectName deve corresponder ao hostname para passar validação de hostname
      verifyProc(
        {
          hostname: 'your-api-gateway.example.com',
          certificate: createMockCertificate('cert-data', 'issuer-data', 'your-api-gateway.example.com'),
          verificationResult: 'net::OK',
        },
        callback,
      );

      // handlePinMiss é assíncrono — aguarda resolução antes de verificar callback
      await vi.waitFor(() => {
        expect(callback).toHaveBeenCalled();
      });

      // Fingerprints reais -> verificação normal -> sem match -> handlePinMiss -> callback(-2)
      expect(callback).toHaveBeenCalledWith(-2);
    });
  });

  // ─── Validação de hostname do certificado (Req 3, DC-03) ────
  // setCertificateVerifyProc está desabilitado temporariamente no Electron 40+
  // Testes abaixo dependem do callback registrado em setCertificateVerifyProc

  describe.skip('validação de hostname no setupCertificateVerifyProc (desabilitado no Electron 40+)', () => {
    /** Extrai o callback registrado em setCertificateVerifyProc */
    function getVerifyProcCallbackForHostname(): (
      request: { hostname: string; certificate: Electron.Certificate; verificationResult: string },
      callback: (result: number) => void,
    ) => void {
      mockHttpsGet.mockImplementation((_url: string, callback: Function) => {
        callback({ statusCode: 500, on: vi.fn().mockReturnThis() });
        return {
          on: vi.fn().mockReturnThis(),
          setTimeout: vi.fn().mockReturnThis(),
          destroy: vi.fn(),
        };
      });

      manager.initialize();
      return mockSetCertificateVerifyProc.mock.calls[0][0];
    }

    it('deve rejeitar conexão quando subjectName do certificado não corresponde ao hostname (Req 3)', () => {
      const verifyProc = getVerifyProcCallbackForHostname();
      const callback = vi.fn();

      const mockForensicLogger = { logEvent: vi.fn(), logHtmlDownload: vi.fn(), getLogHash: vi.fn(), startSession: vi.fn(), finalize: vi.fn(), getEntries: vi.fn() };
      manager.setForensicLogger(mockForensicLogger);

      // Certificado com subjectName diferente do hostname da requisição
      verifyProc(
        {
          hostname: 'your-api-gateway.example.com',
          certificate: createMockCertificate('cert-data', undefined, 'malicious.example.com'),
          verificationResult: 'net::OK',
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith(-2);
      expect(mockForensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'certificate_hostname_mismatch',
      }));
    });

    it('deve aceitar conexão quando subjectName corresponde ao hostname', () => {
      const verifyProc = getVerifyProcCallbackForHostname();
      const callback = vi.fn();

      // Pins embarcados são reais — fingerprint corresponde
      mockHashDigest.mockReturnValue('DxH4tt40L+eduF6szpY6TONlxhZhBd+pJ9wbHlQ2fuw=');

      verifyProc(
        {
          hostname: 'your-api-gateway.example.com',
          certificate: createMockCertificate('cert-data', 'issuer-data', 'your-api-gateway.example.com'),
          verificationResult: 'net::OK',
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith(0);
    });

    it('deve aceitar conexão quando subjectName é wildcard correspondente ao hostname', () => {
      const verifyProc = getVerifyProcCallbackForHostname();
      const callback = vi.fn();

      // Fingerprint corresponde ao pin de *.supabase.co
      mockHashDigest.mockReturnValue('kIdp6NNEd8wsugYyyIYFsi1ylMCED3hZbSR8ZFsa/A4=');

      verifyProc(
        {
          hostname: 'xyz.supabase.co',
          certificate: createMockCertificate('cert-data', undefined, '*.supabase.co'),
          verificationResult: 'net::OK',
        },
        callback,
      );

      expect(callback).toHaveBeenCalledWith(0);
    });

    it('deve registrar mismatch de hostname no ForensicLogger com timestamp NTP', () => {
      const verifyProc = getVerifyProcCallbackForHostname();
      const callback = vi.fn();

      const mockForensicLogger = { logEvent: vi.fn(), logHtmlDownload: vi.fn(), getLogHash: vi.fn(), startSession: vi.fn(), finalize: vi.fn(), getEntries: vi.fn() };
      manager.setForensicLogger(mockForensicLogger);

      mockGetAdjustedTimestamp.mockReturnValue('2026-03-15T10:30:00.000Z');

      verifyProc(
        {
          hostname: 'your-api-gateway.example.com',
          certificate: createMockCertificate('cert-data', undefined, 'wrong-host.com'),
          verificationResult: 'net::OK',
        },
        callback,
      );

      expect(mockForensicLogger.logEvent).toHaveBeenCalledWith('capture_event', {
        event: 'certificate_hostname_mismatch',
        timestampUTC: '2026-03-15T10:30:00.000Z',
        details: JSON.stringify({
          requestHostname: 'your-api-gateway.example.com',
          certificateSubject: 'wrong-host.com',
          action: 'connection_rejected',
        }),
      });
    });
  });

  // ─── Logging de fetchRemotePinList (Req 27.5, DC-03) ──────

  describe('logging de erros em fetchRemotePinList', () => {
    it('deve registrar erro no ForensicLogger quando status HTTP não é 200', async () => {
      const mockForensicLogger = { logEvent: vi.fn(), logHtmlDownload: vi.fn(), getLogHash: vi.fn(), startSession: vi.fn(), finalize: vi.fn(), getEntries: vi.fn() };
      manager.setForensicLogger(mockForensicLogger);

      const mockRequest = {
        on: vi.fn().mockReturnThis(),
        setTimeout: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      };

      mockHttpsGet.mockImplementation((_url: string, callback: Function) => {
        callback({
          statusCode: 503,
          on: vi.fn().mockReturnThis(),
        });
        return mockRequest;
      });

      await manager.updatePinList();

      expect(mockForensicLogger.logEvent).toHaveBeenCalledWith('capture_event', expect.objectContaining({
        event: 'pin_list_fetch_error',
      }));

      // Verifica que o detalhe contém o código HTTP
      const logCall = mockForensicLogger.logEvent.mock.calls.find(
        (call: unknown[]) => (call[1] as Record<string, unknown>).event === 'pin_list_fetch_error',
      );
      expect(logCall).toBeDefined();
      const details = JSON.parse((logCall![1] as Record<string, string>).details);
      expect(details.httpStatus).toBe(503);
      expect(details.reason).toBe('unexpected_status_code');
    });

    it('deve registrar erro no ForensicLogger quando JSON é inválido', async () => {
      const mockForensicLogger = { logEvent: vi.fn(), logHtmlDownload: vi.fn(), getLogHash: vi.fn(), startSession: vi.fn(), finalize: vi.fn(), getEntries: vi.fn() };
      manager.setForensicLogger(mockForensicLogger);

      const mockResponse = {
        statusCode: 200,
        on: vi.fn((event: string, handler: Function) => {
          if (event === 'data') handler('not-valid-json{{{');
          if (event === 'end') handler();
          return mockResponse;
        }),
      };

      mockHttpsGet.mockImplementation((_url: string, callback: Function) => {
        callback(mockResponse);
        return {
          on: vi.fn().mockReturnThis(),
          setTimeout: vi.fn().mockReturnThis(),
          destroy: vi.fn(),
        };
      });

      await manager.updatePinList();

      const logCall = mockForensicLogger.logEvent.mock.calls.find(
        (call: unknown[]) => (call[1] as Record<string, unknown>).event === 'pin_list_fetch_error',
      );
      expect(logCall).toBeDefined();
      const details = JSON.parse((logCall![1] as Record<string, string>).details);
      expect(details.reason).toBe('invalid_json_response');
    });

    it('deve registrar erro de rede no ForensicLogger', async () => {
      const mockForensicLogger = { logEvent: vi.fn(), logHtmlDownload: vi.fn(), getLogHash: vi.fn(), startSession: vi.fn(), finalize: vi.fn(), getEntries: vi.fn() };
      manager.setForensicLogger(mockForensicLogger);

      const mockRequest = {
        on: vi.fn((event: string, handler: Function) => {
          if (event === 'error') {
            setTimeout(() => handler(new Error('ECONNREFUSED')), 0);
          }
          return mockRequest;
        }),
        setTimeout: vi.fn().mockReturnThis(),
        destroy: vi.fn(),
      };

      mockHttpsGet.mockImplementation((_url: string, _callback: Function) => {
        return mockRequest;
      });

      await manager.updatePinList();

      const logCall = mockForensicLogger.logEvent.mock.calls.find(
        (call: unknown[]) => (call[1] as Record<string, unknown>).event === 'pin_list_fetch_error',
      );
      expect(logCall).toBeDefined();
      const details = JSON.parse((logCall![1] as Record<string, string>).details);
      expect(details.reason).toBe('network_error');
      expect(details.error).toBe('ECONNREFUSED');
    });
  });

  // ─── Certificate Pinning para CDN (Req 7.1, 7.2) ──────

  describe('certificate pinning para hostnames CDN', () => {
    // Fingerprints dos intermediários Let's Encrypt E5-E8 (sem prefixo sha256/)
    const LE_E5_FINGERPRINT = 'NYbU7PBwV4y9J67c4guWTki8FJ+uudrXL0a4V4aRcrg=';
    const LE_E6_FINGERPRINT = '0Bbh/jEZSKymTy3kTOhsmlHKBB32EDu1KojrP3YfV9c=';
    const LE_E7_FINGERPRINT = 'y7xVm0TVJNahMr2sZydE2jQH8SquXV9yLF9seROHHHU=';
    const LE_E8_FINGERPRINT = 'iFvwVyJSxnQdyaUvUERIf+8qk7gRze3612JMwoO3zdU=';
    // Fingerprints dos root CAs ISRG
    const ISRG_ROOT_X1_FINGERPRINT = 'C5+lpZ7tcVwmwQIMcRtPbsQtWLABXhQzejna0wHFr8M=';
    const ISRG_ROOT_X2_FINGERPRINT = 'diGVwiVYbubAI3RW4hB9xU8e/CH2GnkuvVFZE8zmgzI=';

    describe('your-update-domain.example.com (Req 7.1)', () => {
      it('deve aceitar certificado com fingerprint do intermediário E7 (atual)', () => {
        mockHashDigest.mockReturnValue(LE_E7_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-update-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do intermediário E8', () => {
        mockHashDigest.mockReturnValue(LE_E8_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-update-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do intermediário E5', () => {
        mockHashDigest.mockReturnValue(LE_E5_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-update-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do intermediário E6', () => {
        mockHashDigest.mockReturnValue(LE_E6_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-update-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do backup ISRG Root X1', () => {
        mockHashDigest.mockReturnValue(ISRG_ROOT_X1_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-update-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do backup ISRG Root X2', () => {
        mockHashDigest.mockReturnValue(ISRG_ROOT_X2_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-update-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve rejeitar certificado com fingerprint inválido', () => {
        mockHashDigest.mockReturnValue('dW5rbm93bl9mcF94eHh4eHh4eHh4eHh4eHh4eHh4eHg=');

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-update-domain.example.com');

        expect(result).toBe(false);
      });
    });

    describe('your-releases-domain.example.com (Req 7.2)', () => {
      it('deve aceitar certificado com fingerprint do intermediário E7', () => {
        mockHashDigest.mockReturnValue(LE_E7_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-releases-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do intermediário E8 (atual)', () => {
        mockHashDigest.mockReturnValue(LE_E8_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-releases-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do intermediário E5', () => {
        mockHashDigest.mockReturnValue(LE_E5_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-releases-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do intermediário E6', () => {
        mockHashDigest.mockReturnValue(LE_E6_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-releases-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do backup ISRG Root X1', () => {
        mockHashDigest.mockReturnValue(ISRG_ROOT_X1_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-releases-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve aceitar certificado com fingerprint do backup ISRG Root X2', () => {
        mockHashDigest.mockReturnValue(ISRG_ROOT_X2_FINGERPRINT);

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-releases-domain.example.com');

        expect(result).toBe(true);
      });

      it('deve rejeitar certificado com fingerprint inválido', () => {
        mockHashDigest.mockReturnValue('dW5rbm93bl9mcF94eHh4eHh4eHh4eHh4eHh4eHh4eHg=');

        const cert = createMockCertificate('leaf-cert-data', 'issuer-cert-data');
        const result = manager.verifyCertificate(cert, 'your-releases-domain.example.com');

        expect(result).toBe(false);
      });
    });

    describe('ambos os hostnames compartilham os mesmos pins (Req 7.3)', () => {
      it('deve ter os mesmos fingerprints para update e releases', () => {
        const pinList = manager.getActivePinList();
        const updatePin = pinList.pins.find(p => p.hostname === 'your-update-domain.example.com');
        const releasesPin = pinList.pins.find(p => p.hostname === 'your-releases-domain.example.com');

        expect(updatePin).toBeDefined();
        expect(releasesPin).toBeDefined();
        expect(updatePin!.sha256Fingerprints).toEqual(releasesPin!.sha256Fingerprints);
      });

      it('deve incluir pin primário (intermediários) e backup (root CAs) para your-update-domain.example.com', () => {
        const pinList = manager.getActivePinList();
        const updatePin = pinList.pins.find(p => p.hostname === 'your-update-domain.example.com');

        expect(updatePin).toBeDefined();
        // Deve ter pelo menos 4 intermediários + 2 roots = 6 pins
        expect(updatePin!.sha256Fingerprints.length).toBeGreaterThanOrEqual(6);
        // Verifica presença dos intermediários E5-E8
        expect(updatePin!.sha256Fingerprints).toContain(`sha256/${LE_E5_FINGERPRINT}`);
        expect(updatePin!.sha256Fingerprints).toContain(`sha256/${LE_E6_FINGERPRINT}`);
        expect(updatePin!.sha256Fingerprints).toContain(`sha256/${LE_E7_FINGERPRINT}`);
        expect(updatePin!.sha256Fingerprints).toContain(`sha256/${LE_E8_FINGERPRINT}`);
        // Verifica presença dos backup roots ISRG
        expect(updatePin!.sha256Fingerprints).toContain(`sha256/${ISRG_ROOT_X1_FINGERPRINT}`);
        expect(updatePin!.sha256Fingerprints).toContain(`sha256/${ISRG_ROOT_X2_FINGERPRINT}`);
      });

      it('deve incluir pin primário (intermediários) e backup (root CAs) para your-releases-domain.example.com', () => {
        const pinList = manager.getActivePinList();
        const releasesPin = pinList.pins.find(p => p.hostname === 'your-releases-domain.example.com');

        expect(releasesPin).toBeDefined();
        expect(releasesPin!.sha256Fingerprints.length).toBeGreaterThanOrEqual(6);
        expect(releasesPin!.sha256Fingerprints).toContain(`sha256/${LE_E5_FINGERPRINT}`);
        expect(releasesPin!.sha256Fingerprints).toContain(`sha256/${LE_E6_FINGERPRINT}`);
        expect(releasesPin!.sha256Fingerprints).toContain(`sha256/${LE_E7_FINGERPRINT}`);
        expect(releasesPin!.sha256Fingerprints).toContain(`sha256/${LE_E8_FINGERPRINT}`);
        expect(releasesPin!.sha256Fingerprints).toContain(`sha256/${ISRG_ROOT_X1_FINGERPRINT}`);
        expect(releasesPin!.sha256Fingerprints).toContain(`sha256/${ISRG_ROOT_X2_FINGERPRINT}`);
      });

      it('não deve conter pins placeholder para your-update-domain.example.com', () => {
        const pinList = manager.getActivePinList();
        const updatePin = pinList.pins.find(p => p.hostname === 'your-update-domain.example.com');
        const placeholderRe = /^sha256\/([A-Z])\1+={0,2}$/;

        expect(updatePin).toBeDefined();
        for (const fp of updatePin!.sha256Fingerprints) {
          expect(placeholderRe.test(fp)).toBe(false);
        }
      });

      it('não deve conter pins placeholder para your-releases-domain.example.com', () => {
        const pinList = manager.getActivePinList();
        const releasesPin = pinList.pins.find(p => p.hostname === 'your-releases-domain.example.com');
        const placeholderRe = /^sha256\/([A-Z])\1+={0,2}$/;

        expect(releasesPin).toBeDefined();
        for (const fp of releasesPin!.sha256Fingerprints) {
          expect(placeholderRe.test(fp)).toBe(false);
        }
      });
    });
  });

  // ─── getActivePinList ──────────────────────────────────────

  describe('getActivePinList', () => {
    it('deve retornar pin list embarcada por padrão', () => {
      const pinList = manager.getActivePinList();

      expect(pinList.source).toBe('embedded');
      expect(pinList.pins.length).toBeGreaterThan(0);
    });

    it('deve retornar pin list remota após atualização bem-sucedida', async () => {
      const remotePinList = createRemotePinList();

      // Simula resposta HTTP válida
      const mockResponse = {
        statusCode: 200,
        on: vi.fn((event: string, handler: Function) => {
          if (event === 'data') handler(JSON.stringify(remotePinList));
          if (event === 'end') handler();
          return mockResponse;
        }),
      };

      mockHttpsGet.mockImplementation((_url: string, callback: Function) => {
        callback(mockResponse);
        return {
          on: vi.fn().mockReturnThis(),
          setTimeout: vi.fn().mockReturnThis(),
          destroy: vi.fn(),
        };
      });

      mockVerifierVerify.mockReturnValue(true);

      await manager.updatePinList();

      const pinList = manager.getActivePinList();
      expect(pinList.source).toBe('remote');
    });
  });
});
