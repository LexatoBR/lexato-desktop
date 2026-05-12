/**
 * Testes unitários para o PISAEngine.
 *
 * Testa o fluxo completo do Processo de Inicialização Segura de Ambiente,
 * incluindo cenários de sucesso e falha para cada etapa individual.
 *
 * Todas as dependências são mockadas via injeção de dependências.
 *
 * @see Requisitos 4.1 a 4.19
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('fs', () => ({
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
}));

// Mock do electron — safeStorage não está disponível em ambiente de teste,
// forçando o fallback para PBKDF2 na derivação da chave HMAC do cache
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    encryptString: vi.fn(),
  },
}));

import {
  PISAEngine,
  PISAErrorCode,
  type PISADependencies,
  type IProcessScanner,
  type INTPClient,
  type IForensicLogger,
  type IHashWorker,
  type INetworkClient,
  type IPermissionsChecker,
  type ISystemInfo,
} from '../pisa-engine';

// ─── Helpers para criar mocks ───────────────────────────────────

function createMockProcessScanner(overrides?: Partial<IProcessScanner>): IProcessScanner {
  return {
    scan: vi.fn().mockResolvedValue({ clean: true, detectedProcesses: [] }),
    ...overrides,
  };
}

function createMockNTPClient(overrides?: Partial<INTPClient>): INTPClient {
  return {
    sync: vi.fn().mockResolvedValue({ offset: 50, reliable: true, blocked: false }),
    getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:00:00.000Z'),
    ...overrides,
  };
}

function createMockForensicLogger(overrides?: Partial<IForensicLogger>): IForensicLogger {
  return {
    logEvent: vi.fn(),
    ...overrides,
  };
}

function createMockHashWorker(overrides?: Partial<IHashWorker>): IHashWorker {
  let counter = 0;
  return {
    hashFile: vi.fn().mockImplementation(async () => `filehash${++counter}${'a'.repeat(56)}`),
    hashString: vi.fn().mockImplementation(async (data: string) => {
      // Gera hash determinístico baseado no conteúdo
      const hash = Array.from(data)
        .reduce((acc, c) => ((acc << 5) - acc + c.charCodeAt(0)) | 0, 0)
        .toString(16)
        .replace('-', 'f');
      return hash.padEnd(64, '0');
    }),
    ...overrides,
  };
}

function createMockNetworkClient(overrides?: Partial<INetworkClient>): INetworkClient {
  return {
    checkEndpoint: vi.fn().mockResolvedValue(true),
    fetchReferenceHash: vi.fn().mockResolvedValue({
      executableHash: `filehash1${'a'.repeat(56)}`,
      chromiumHash: `filehash2${'a'.repeat(56)}`,
    }),
    ...overrides,
  };
}

function createMockPermissionsChecker(overrides?: Partial<IPermissionsChecker>): IPermissionsChecker {
  return {
    checkPermissions: vi.fn().mockResolvedValue({ granted: true, missing: [] }),
    ...overrides,
  };
}

function createMockSystemInfo(overrides?: Partial<ISystemInfo>): ISystemInfo {
  return {
    getExecutablePath: vi.fn().mockReturnValue('/usr/bin/lexato'),
    getChromiumPath: vi.fn().mockReturnValue('/usr/lib/chromium/chromium'),
    getScreenResolution: vi.fn().mockReturnValue('1920x1080'),
    getAppVersion: vi.fn().mockReturnValue('1.0.0'),
    getElectronVersion: vi.fn().mockReturnValue('40.0.0'),
    getChromiumVersion: vi.fn().mockReturnValue('144.0.0'),
    ...overrides,
  };
}

function createDeps(overrides?: Partial<PISADependencies>): PISADependencies {
  return {
    processScanner: createMockProcessScanner(),
    ntpClient: createMockNTPClient(),
    forensicLogger: createMockForensicLogger(),
    hashWorker: createMockHashWorker(),
    networkClient: createMockNetworkClient(),
    permissionsChecker: createMockPermissionsChecker(),
    systemInfo: createMockSystemInfo(),
    ...overrides,
  };
}


describe('PISAEngine', () => {
  let deps: PISADependencies;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps();
  });

  // ─── Fluxo completo com sucesso ─────────────────────────────

  describe('execute() — fluxo completo com sucesso', () => {
    it('deve retornar PISA_OK quando todas as etapas passam (Requisito 4.1)', async () => {
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_OK');
      expect(result.initHash).toBeTruthy();
      expect(result.metadata).toBeDefined();
      expect(result.ntpOffset).toBe(50);
      expect(result.errorCode).toBeUndefined();
      expect(result.errorMessage).toBeUndefined();
    });

    it('deve registrar hash de cada etapa no stepHashes (Requisito 4.17)', async () => {
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.stepHashes).toHaveProperty('connectivity');
      expect(result.stepHashes).toHaveProperty('executableHash');
      expect(result.stepHashes).toHaveProperty('chromiumHash');
      expect(result.stepHashes).toHaveProperty('processScan');
      expect(result.stepHashes).toHaveProperty('permissions');
      expect(result.stepHashes).toHaveProperty('metadata');
      expect(result.stepHashes).toHaveProperty('ntp');
      expect(result.stepHashes).toHaveProperty('initHash');
    });

    it('deve registrar cada etapa no ForensicLogger (Requisito 4.17)', async () => {
      const engine = new PISAEngine(deps);
      await engine.execute();

      // 7 etapas + 1 initHash = 8 chamadas ao logEvent
      expect(deps.forensicLogger.logEvent).toHaveBeenCalledTimes(8);

      // Verifica que cada chamada é do tipo 'pisa_step'
      const calls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      for (const [type] of calls) {
        expect(type).toBe('pisa_step');
      }
    });

    it('deve coletar metadados completos do ambiente (Requisito 4.12)', async () => {
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.metadata.os).toBeTruthy();
      expect(result.metadata.osVersion).toBeTruthy();
      expect(result.metadata.arch).toBeTruthy();
      expect(result.metadata.screenResolution).toBe('1920x1080');
      expect(result.metadata.timezone).toBeTruthy();
      expect(result.metadata.locale).toBeTruthy();
      expect(result.metadata.lexatoVersion).toBe('1.0.0');
      expect(result.metadata.electronVersion).toBe('40.0.0');
      expect(result.metadata.chromiumVersion).toBe('144.0.0');
      expect(result.metadata.nodeVersion).toBeTruthy();
      expect(result.metadata.v8Version).toBeTruthy();
      expect(result.metadata.timestampUTC).toBe('2025-01-15T10:00:00.000Z');
    });
  });

  // ─── Falha na conectividade ─────────────────────────────────

  describe('execute() — falha na conectividade', () => {
    it('deve retornar PISA_FALHA quando conectividade falha (Requisito 4.3)', async () => {
      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(false),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_FALHA');
      expect(result.errorCode).toBe(PISAErrorCode.CONNECTIVITY_FAILED);
      expect(result.errorMessage).toContain('inacessíveis');
    });

    it('deve parar execução na primeira falha de conectividade', async () => {
      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(false),
      });
      const engine = new PISAEngine(deps);
      await engine.execute();

      // ProcessScanner não deve ser chamado se conectividade falhou
      expect(deps.processScanner.scan).not.toHaveBeenCalled();
    });
  });

  // ─── Falha no hash do executável ────────────────────────────

  describe('execute() — falha no hash do executável', () => {
    it('deve retornar PISA_FALHA quando hash do executável diverge (Requisito 4.5)', async () => {
      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(true),
        fetchReferenceHash: vi.fn().mockResolvedValue({
          executableHash: 'hash-diferente-do-servidor',
          chromiumHash: 'chromium-hash',
        }),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_FALHA');
      expect(result.errorCode).toBe(PISAErrorCode.EXECUTABLE_HASH_MISMATCH);
      expect(result.errorMessage).toContain('diverge');
    });
  });

  // ─── Falha no hash do Chromium ──────────────────────────────

  describe('execute() — falha no hash do Chromium', () => {
    it('deve retornar PISA_FALHA quando hash do Chromium diverge (Requisito 4.7)', async () => {
      // Hash do executável bate, mas Chromium não
      const execHash = `filehash1${'a'.repeat(56)}`;
      deps.hashWorker = createMockHashWorker({
        hashFile: vi.fn()
          .mockResolvedValueOnce(execHash) // executável OK
          .mockResolvedValueOnce('chromium-local-hash'), // Chromium diferente
        hashString: vi.fn().mockResolvedValue('a'.repeat(64)),
      });
      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(true),
        fetchReferenceHash: vi.fn().mockResolvedValue({
          executableHash: execHash,
          chromiumHash: 'chromium-referencia-hash',
        }),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_FALHA');
      expect(result.errorCode).toBe(PISAErrorCode.CHROMIUM_HASH_MISMATCH);
    });
  });

  // ─── Detecção de processos maliciosos ───────────────────────

  describe('execute() — detecção de processos maliciosos', () => {
    it('deve retornar PISA_FALHA quando processos de manipulação são detectados (Requisito 4.9)', async () => {
      deps.processScanner = createMockProcessScanner({
        scan: vi.fn().mockResolvedValue({
          clean: false,
          detectedProcesses: [
            { name: 'obs64.exe', pid: 1234, category: 'screen_recorder', platform: 'windows' },
          ],
        }),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_FALHA');
      expect(result.errorCode).toBe(PISAErrorCode.MALICIOUS_PROCESS_DETECTED);
      expect(result.errorMessage).toContain('obs64.exe');
    });
  });

  // ─── Falha nas permissões ───────────────────────────────────

  describe('execute() — falha nas permissões', () => {
    it('deve retornar PISA_FALHA quando permissões obrigatórias estão ausentes (Requisito 4.11)', async () => {
      deps.permissionsChecker = createMockPermissionsChecker({
        checkPermissions: vi.fn().mockResolvedValue({
          granted: false,
          missing: ['Screen Recording', 'Accessibility'],
        }),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_FALHA');
      expect(result.errorCode).toBe(PISAErrorCode.PERMISSIONS_MISSING);
      expect(result.errorMessage).toContain('Screen Recording');
    });
  });

  // ─── Bloqueio por NTP ───────────────────────────────────────

  describe('execute() — bloqueio por desvio NTP', () => {
    it('deve retornar PISA_FALHA quando desvio NTP > 30s (Requisito 4.15)', async () => {
      deps.ntpClient = createMockNTPClient({
        sync: vi.fn().mockResolvedValue({ offset: 35000, reliable: false, blocked: true }),
        getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:00:00.000Z'),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_FALHA');
      expect(result.errorCode).toBe(PISAErrorCode.NTP_BLOCKED);
      expect(result.errorMessage).toContain('30s');
    });

    it('deve retornar PISA_OK com alerta quando desvio NTP > 2s mas < 30s (Requisito 4.14)', async () => {
      deps.ntpClient = createMockNTPClient({
        sync: vi.fn().mockResolvedValue({ offset: 5000, reliable: false, blocked: false }),
        getAdjustedTimestamp: vi.fn().mockReturnValue('2025-01-15T10:00:00.000Z'),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      // Não bloqueia, mas registra alerta
      expect(result.status).toBe('PISA_OK');

      // Verifica que o alerta foi registrado no logger
      const logCalls = vi.mocked(deps.forensicLogger.logEvent).mock.calls;
      const ntpLog = logCalls.find(([, data]) => (data as { step: string }).step === 'checkNTP');
      expect(ntpLog).toBeDefined();
      expect((ntpLog![1] as { details?: string }).details).toContain('Alerta');
    });
  });

  // ─── Cache local do hash de referência ──────────────────────

  describe('Cache local do hash de referência (Requisito 4.19)', () => {
    it('deve usar cache local quando servidor está inacessível', async () => {
      const fs = await import('fs');
      const cryptoMod = await import('crypto');
      const osMod = await import('os');

      // Hash fixo que o hashFile retornará para ambos os arquivos
      const fixedExecHash = 'exec1234' + 'a'.repeat(56);
      const fixedChromiumHash = 'chro5678' + 'a'.repeat(56);

      // hashFile retorna hashes fixos e determinísticos
      const mockHashFile = vi.fn()
        .mockResolvedValueOnce(fixedExecHash)   // executável
        .mockResolvedValueOnce(fixedChromiumHash); // chromium
      const mockHashString = vi.fn().mockResolvedValue('b'.repeat(64));

      deps.hashWorker = {
        hashFile: mockHashFile,
        hashString: mockHashString,
      };

      // Servidor indisponível para fetchReferenceHash
      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(true),
        fetchReferenceHash: vi.fn().mockRejectedValue(new Error('Servidor indisponível')),
      });

      // Simula cache em disco com formato HMAC correto (mesmo que o código fonte)
      vi.mocked(fs.existsSync).mockReturnValue(true);

      // Reproduz a mesma lógica de updateHashCache: data é JSON com timestamp
      const dataPayload = JSON.stringify({
        executableHash: fixedExecHash,
        chromiumHash: fixedChromiumHash,
        timestamp: Date.now(),
      });

      // Deriva chave HMAC via PBKDF2 (fallback quando safeStorage indisponível)
      const salt = `lexato-pisa-${osMod.hostname()}`;
      const hmacKey = cryptoMod.pbkdf2Sync('pisa-cache-hmac-key', salt, 100_000, 32, 'sha256');
      const signature = cryptoMod.createHmac('sha256', hmacKey).update(dataPayload).digest('hex');

      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
        executableHash: fixedExecHash,
        chromiumHash: fixedChromiumHash,
        signature,
        cachedAt: new Date().toISOString(),
        data: dataPayload,
      }));

      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_OK');
    });

    it('deve usar TOFU quando servidor indisponível e cache ausente', async () => {
      const fs = await import('fs');
      vi.mocked(fs.existsSync).mockReturnValue(false);

      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(true),
        fetchReferenceHash: vi.fn()
          .mockRejectedValue(new Error('Servidor indisponível')),
      });

      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      // TOFU: quando servidor está inacessível e cache ausente,
      // o hash local é aceito como referência inicial
      expect(result.status).toBe('PISA_OK');
    });

    it('deve usar TOFU quando cache tem assinatura adulterada', async () => {
      const fs = await import('fs');
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
        executableHash: 'hash-adulterado',
        chromiumHash: 'chromium-adulterado',
        signature: 'assinatura-invalida',
        cachedAt: new Date().toISOString(),
      }));

      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(true),
        fetchReferenceHash: vi.fn()
          .mockRejectedValue(new Error('Servidor indisponível')),
      });

      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      // TOFU: cache com assinatura inválida é descartado,
      // e o hash local é aceito como referência inicial
      expect(result.status).toBe('PISA_OK');
    });

    it('não deve confundir o TOFU do executável com mismatch do Chromium quando servidor está inacessível', async () => {
      // Cenário de regressão: anteriormente, quando fetchReferenceHash falhava
      // em verifyExecutableHash, o TOFU gravava um cache com chromiumHash = "".
      // Em seguida, verifyChromiumHash encontrava esse cache e comparava o hash
      // local (não vazio) com string vazia, produzindo PISA_ERR_CHROMIUM_HASH falso.
      const fs = await import('fs');
      vi.mocked(fs.existsSync).mockReturnValue(false);

      const execHash = `execreal1${'a'.repeat(55)}`;
      const chromiumHash = `chromiumreal1${'b'.repeat(51)}`;
      deps.hashWorker = createMockHashWorker({
        hashFile: vi.fn()
          .mockResolvedValueOnce(execHash)
          .mockResolvedValueOnce(chromiumHash),
        hashString: vi.fn().mockResolvedValue('c'.repeat(64)),
      });

      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(true),
        fetchReferenceHash: vi.fn().mockRejectedValue(new Error('Servidor indisponível')),
      });

      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_OK');
      // Chama fetchReferenceHash uma única vez por execução (memoização)
      expect(deps.networkClient.fetchReferenceHash).toHaveBeenCalledTimes(1);
    });

    it('deve ignorar hashes vazios retornados pelo servidor e ativar TOFU', async () => {
      const fs = await import('fs');
      vi.mocked(fs.existsSync).mockReturnValue(false);

      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn().mockResolvedValue(true),
        fetchReferenceHash: vi.fn().mockResolvedValue({
          executableHash: '',
          chromiumHash: '',
        }),
      });

      const engine = new PISAEngine(deps);
      const result = await engine.execute();

      expect(result.status).toBe('PISA_OK');
    });
  });

  // ─── Etapas individuais ─────────────────────────────────────

  describe('checkConnectivity()', () => {
    it('deve verificar todos os 3 endpoints (Requisito 4.2)', async () => {
      const engine = new PISAEngine(deps);
      const result = await engine.checkConnectivity();

      expect(result.status).toBe('ok');
      expect(deps.networkClient.checkEndpoint).toHaveBeenCalledTimes(3);
    });

    it('deve falhar se qualquer endpoint estiver inacessível', async () => {
      deps.networkClient = createMockNetworkClient({
        checkEndpoint: vi.fn()
          .mockResolvedValueOnce(true)
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.checkConnectivity();

      expect(result.status).toBe('fail');
      expect(result.details).toContain('supabase');
    });
  });

  describe('scanProcesses()', () => {
    it('deve retornar ok quando ambiente está limpo (Requisito 4.8)', async () => {
      const engine = new PISAEngine(deps);
      const result = await engine.scanProcesses();

      expect(result.status).toBe('ok');
      expect(result.step).toBe('scanProcesses');
    });

    it('deve retornar fail com detalhes dos processos detectados', async () => {
      deps.processScanner = createMockProcessScanner({
        scan: vi.fn().mockResolvedValue({
          clean: false,
          detectedProcesses: [
            { name: 'obs64.exe', pid: 100, category: 'screen_recorder', platform: 'windows' },
            { name: 'x64dbg.exe', pid: 200, category: 'debugger', platform: 'windows' },
          ],
        }),
      });
      const engine = new PISAEngine(deps);
      const result = await engine.scanProcesses();

      expect(result.status).toBe('fail');
      expect(result.details).toContain('obs64.exe');
      expect(result.details).toContain('x64dbg.exe');
    });
  });

  describe('collectMetadata()', () => {
    it('deve retornar metadados com timestamp NTP ajustado (Requisito 4.12)', async () => {
      const engine = new PISAEngine(deps);
      const metadata = await engine.collectMetadata();

      expect(metadata.timestampUTC).toBe('2025-01-15T10:00:00.000Z');
      expect(deps.ntpClient.getAdjustedTimestamp).toHaveBeenCalled();
    });
  });

  describe('checkNTP()', () => {
    it('deve delegar ao NTPClient (Requisito 4.13)', async () => {
      const engine = new PISAEngine(deps);
      const result = await engine.checkNTP();

      expect(result.offset).toBe(50);
      expect(result.reliable).toBe(true);
      expect(result.blocked).toBe(false);
      expect(deps.ntpClient.sync).toHaveBeenCalledOnce();
    });
  });

  describe('generateInitHash()', () => {
    it('deve gerar hash SHA-256 de todos os resultados das etapas (Requisito 4.16)', async () => {
      const engine = new PISAEngine(deps);
      const steps = [
        { step: 'step1', status: 'ok' as const, hash: 'hash1' },
        { step: 'step2', status: 'ok' as const, hash: 'hash2' },
      ];
      const hash = await engine.generateInitHash(steps);

      expect(hash).toBeTruthy();
      expect(deps.hashWorker.hashString).toHaveBeenCalled();
    });

    it('deve ser determinístico para os mesmos inputs', async () => {
      const engine = new PISAEngine(deps);
      const steps = [
        { step: 'a', status: 'ok' as const, hash: 'x' },
      ];
      const hash1 = await engine.generateInitHash(steps);
      const hash2 = await engine.generateInitHash(steps);

      expect(hash1).toBe(hash2);
    });
  });
});
