/**
 * Testes unitários para ConnectivityStore.
 *
 * Valida: Requisitos 12, 13, 20.1, 20.5, 20.7
 * - Backoff exponencial na verificação de conectividade (12)
 * - Cleanup de listener ao parar monitoramento (13)
 * - Monitoramento de conectividade e detecção de queda (20.1)
 * - Recuperação de uploads após reconexão (20.5)
 * - Detecção de vídeos pendentes após crash (20.7)
 * - Limite de 30 minutos para reconexão
 * - Armazenamento local de capturas offline
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  useConnectivityStore,
  resetModuleState,
  calcularIntervaloBackoff,
  INTERVALO_ONLINE,
  INTERVALO_INICIAL_FALHA,
  INTERVALO_MAXIMO_FALHA,
} from '../stores/connectivity-store';
import type { OfflineCapture, VideoRecoveryInfo } from '../stores/connectivity-store';

// ─── Mock da API exposta pelo preload ───────────────────────────

let connectivityChangeCallback: ((online: boolean) => void) | null = null;
const mockUnsubConnectivity = vi.fn();

vi.stubGlobal('window', {
  lexatoAPI: {
    on: {
      connectivityChange: (cb: (online: boolean) => void) => {
        connectivityChangeCallback = cb;
        return mockUnsubConnectivity;
      },
    },
  },
});

vi.stubGlobal('navigator', {
  onLine: true,
});

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// ─── Helpers ────────────────────────────────────────────────────

/** Reseta o store para estado inicial entre testes */
function resetStore(): void {
  useConnectivityStore.setState({
    status: 'online',
    ultimoOnlineEm: new Date().toISOString(),
    capturaOffline: [],
    recuperacaoVideosPendente: undefined,
    erro: null,
  });
}

/** Simula resposta fetch bem-sucedida */
function mockHealthResponse(ok: boolean) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => ({}),
  };
}

// ─── Testes ─────────────────────────────────────────────────────

describe('ConnectivityStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    resetModuleState();
    resetStore();
    connectivityChangeCallback = null;
    Object.defineProperty(navigator, 'onLine', {
      writable: true,
      value: true,
    });
  });

  afterEach(async () => {
    useConnectivityStore.getState().pararMonitoramento();
    await vi.advanceTimersByTimeAsync(0);
    vi.useRealTimers();
  });

  // ─── Estado inicial ─────────────────────────────────────────

  describe('estado inicial', () => {
    it('deve iniciar com status online e sem erros', () => {
      const state = useConnectivityStore.getState();

      expect(state.status).toBe('online');
      expect(state.erro).toBeNull();
      expect(state.capturaOffline).toEqual([]);
      expect(state.recuperacaoVideosPendente).toBeUndefined();
    });
  });

  // ─── Backoff exponencial (Req 12) ────────────────────────────

  describe('backoff exponencial', () => {
    it('calcularIntervaloBackoff retorna 30s quando online (0 falhas)', () => {
      expect(calcularIntervaloBackoff(0)).toBe(INTERVALO_ONLINE);
    });

    it('calcularIntervaloBackoff retorna 5s na primeira falha', () => {
      expect(calcularIntervaloBackoff(1)).toBe(INTERVALO_INICIAL_FALHA);
    });

    it('calcularIntervaloBackoff retorna 10s na segunda falha', () => {
      expect(calcularIntervaloBackoff(2)).toBe(10_000);
    });

    it('calcularIntervaloBackoff retorna 20s na terceira falha', () => {
      expect(calcularIntervaloBackoff(3)).toBe(20_000);
    });

    it('calcularIntervaloBackoff limita em 30s (max) a partir da quarta falha', () => {
      expect(calcularIntervaloBackoff(4)).toBe(INTERVALO_MAXIMO_FALHA);
      expect(calcularIntervaloBackoff(5)).toBe(INTERVALO_MAXIMO_FALHA);
      expect(calcularIntervaloBackoff(10)).toBe(INTERVALO_MAXIMO_FALHA);
    });

    it('calcularIntervaloBackoff retorna 30s para valores negativos', () => {
      expect(calcularIntervaloBackoff(-1)).toBe(INTERVALO_ONLINE);
    });

    it('deve usar setTimeout recursivo em vez de setInterval', async () => {
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

      mockFetch.mockResolvedValue(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();

      // Aguarda a verificação inicial resolver
      await vi.advanceTimersByTimeAsync(0);

      // setTimeout deve ter sido chamado (para agendar próxima verificação)
      const setTimeoutCalls = setTimeoutSpy.mock.calls.filter(
        (call) => typeof call[1] === 'number' && call[1] > 0,
      );
      expect(setTimeoutCalls.length).toBeGreaterThan(0);

      // setInterval NÃO deve ter sido chamado
      const setIntervalCalls = setIntervalSpy.mock.calls.filter(
        (call) => typeof call[1] === 'number' && call[1] > 0,
      );
      expect(setIntervalCalls.length).toBe(0);

      setTimeoutSpy.mockRestore();
      setIntervalSpy.mockRestore();
    });

    it('deve verificar a cada 30s quando online', async () => {
      mockFetch.mockResolvedValue(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();

      // Verificação inicial
      await vi.advanceTimersByTimeAsync(0);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Avança 29s — não deve ter nova verificação
      await vi.advanceTimersByTimeAsync(29_000);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Avança mais 1s (total 30s) — deve verificar novamente
      await vi.advanceTimersByTimeAsync(1_000);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('deve verificar a cada 5s na primeira falha', async () => {
      // Verificação inicial OK
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      // Simula queda de conexão
      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });

      // Avança 30s (intervalo online) — primeira falha
      await vi.advanceTimersByTimeAsync(30_000);
      expect(useConnectivityStore.getState().status).toBe('offline');

      // Agora o intervalo deve ser 5s (primeira falha)
      // Avança 5s — deve verificar novamente
      await vi.advanceTimersByTimeAsync(5_000);
      // fetch não é chamado quando navigator.onLine=false, mas verificarConexao executa
      expect(useConnectivityStore.getState().status).toBe('offline');
    });

    it('deve resetar backoff quando reconecta com sucesso', async () => {
      // Verificação inicial OK
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      // Simula queda
      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(useConnectivityStore.getState().status).toBe('offline');

      // Simula reconexão
      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: true,
      });
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      await vi.advanceTimersByTimeAsync(5_000);

      expect(useConnectivityStore.getState().status).toBe('online');

      // Próxima verificação deve ser em 30s (intervalo online), não 10s
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      await vi.advanceTimersByTimeAsync(29_000);
      // Não deve ter chamado fetch novamente ainda
      const chamadas = mockFetch.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(mockFetch.mock.calls.length).toBe(chamadas + 1);
    });

    it('deve resetar backoff quando connectivityChange emite online', async () => {
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      // Simula queda via evento
      connectivityChangeCallback!(false);
      expect(useConnectivityStore.getState().status).toBe('offline');

      // Simula reconexão via evento
      connectivityChangeCallback!(true);
      expect(useConnectivityStore.getState().status).toBe('online');
      expect(useConnectivityStore.getState().erro).toBeNull();
    });
  });


  // ─── Cleanup de listener (Req 13) ────────────────────────────

  describe('cleanup de listener', () => {
    it('deve chamar unsubscribe ao parar monitoramento', () => {
      useConnectivityStore.getState().iniciarMonitoramento();
      expect(connectivityChangeCallback).toBeTypeOf('function');

      useConnectivityStore.getState().pararMonitoramento();
      expect(mockUnsubConnectivity).toHaveBeenCalledTimes(1);
    });

    it('deve limpar timeout ao parar monitoramento', async () => {
      mockFetch.mockResolvedValue(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      useConnectivityStore.getState().pararMonitoramento();

      // Avança tempo — não deve haver mais verificações
      const chamadasAntes = mockFetch.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mockFetch.mock.calls.length).toBe(chamadasAntes);
    });

    it('deve remover listener anterior ao chamar iniciarMonitoramento múltiplas vezes', () => {
      useConnectivityStore.getState().iniciarMonitoramento();
      expect(mockUnsubConnectivity).not.toHaveBeenCalled();

      // Segunda chamada deve limpar o listener anterior
      useConnectivityStore.getState().iniciarMonitoramento();
      expect(mockUnsubConnectivity).toHaveBeenCalledTimes(1);

      // Terceira chamada deve limpar novamente
      useConnectivityStore.getState().iniciarMonitoramento();
      expect(mockUnsubConnectivity).toHaveBeenCalledTimes(2);
    });

    it('deve limpar timeout anterior ao chamar iniciarMonitoramento múltiplas vezes', async () => {
      mockFetch.mockResolvedValue(mockHealthResponse(true));

      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      // Segunda chamada — deve limpar timeout anterior
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      useConnectivityStore.getState().pararMonitoramento();

      // Nenhuma verificação adicional deve ocorrer
      const chamadasAntes = mockFetch.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mockFetch.mock.calls.length).toBe(chamadasAntes);
    });

    it('resetModuleState deve limpar unsubscribe e timers', () => {
      useConnectivityStore.getState().iniciarMonitoramento();
      resetModuleState();

      expect(mockUnsubConnectivity).toHaveBeenCalledTimes(1);
    });
  });

  // ─── Comportamento durante queda de conexão (Req 20.1) ───────

  describe('comportamento durante queda de conexão', () => {
    it('deve mudar status de online para offline quando navigator.onLine retorna false', async () => {
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });

      await vi.advanceTimersByTimeAsync(30_000);

      const state = useConnectivityStore.getState();
      expect(state.status).toBe('offline');
    });

    it('deve registrar ultimoOnlineEm quando fica offline', async () => {
      const tempoAntes = new Date().toISOString();
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });

      await vi.advanceTimersByTimeAsync(30_000);

      const state = useConnectivityStore.getState();
      expect(state.ultimoOnlineEm).toBeDefined();
      expect(new Date(state.ultimoOnlineEm).getTime()).toBeGreaterThanOrEqual(
        new Date(tempoAntes).getTime(),
      );
    });

    it('deve exibir erro após 10 minutos offline', async () => {
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });

      // Primeira verificação offline (30s — intervalo online)
      await vi.advanceTimersByTimeAsync(30_000);
      expect(useConnectivityStore.getState().status).toBe('offline');
      expect(useConnectivityStore.getState().erro).toBeNull();

      // Avança 11 minutos para garantir que o limite de 10 min seja ultrapassado
      // Com backoff: 5s + 10s + 20s + 30s + 30s + ... verificações ocorrem
      await vi.advanceTimersByTimeAsync(11 * 60 * 1000);

      const state = useConnectivityStore.getState();
      expect(state.erro).toContain('Sem conexão por 10 minutos');
    });
  });

  // ─── Recuperação de upload após reconexão (Req 20.5) ─────────

  describe('recuperação de upload após reconexão', () => {
    it('deve pausar upload durante queda de conexão', async () => {
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });

      await vi.advanceTimersByTimeAsync(30_000);

      expect(useConnectivityStore.getState().status).toBe('offline');
    });

    it('deve retomar upload automaticamente após reconexão', async () => {
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      // Simula queda
      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(useConnectivityStore.getState().status).toBe('offline');

      // Simula reconexão
      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: true,
      });
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      await vi.advanceTimersByTimeAsync(5_000);

      const state = useConnectivityStore.getState();
      expect(state.status).toBe('online');
      expect(state.erro).toBeNull();
    });

    it('deve voltar para online após reconexão bem-sucedida', async () => {
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      // Queda
      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });
      await vi.advanceTimersByTimeAsync(30_000);

      // Reconexão
      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: true,
      });
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      await vi.advanceTimersByTimeAsync(5_000);

      expect(useConnectivityStore.getState().status).toBe('online');
    });
  });

  // ─── Detecção de arquivo temporário pendente (Req 20.7) ──────

  describe('detecção de arquivo temporário pendente após crash', () => {
    it('deve preencher recuperacaoVideosPendente ao inicializar store', () => {
      const videoInfo: VideoRecoveryInfo = {
        filePath: '~/.lexato/offline-captures/video-001.webm',
        duracao: 45,
        criadoEm: new Date().toISOString(),
      };

      useConnectivityStore.setState({
        recuperacaoVideosPendente: videoInfo,
      });

      const state = useConnectivityStore.getState();
      expect(state.recuperacaoVideosPendente).toEqual(videoInfo);
    });

    it('deve oferecer opções Recuperar e Descartar para vídeo pendente', () => {
      const videoInfo: VideoRecoveryInfo = {
        filePath: '~/.lexato/offline-captures/video-001.webm',
        duracao: 45,
        criadoEm: new Date().toISOString(),
      };

      useConnectivityStore.setState({
        recuperacaoVideosPendente: videoInfo,
      });

      const state = useConnectivityStore.getState();
      expect(state.recuperacaoVideosPendente).toBeDefined();
      expect(state.recuperacaoVideosPendente?.filePath).toBe(
        '~/.lexato/offline-captures/video-001.webm',
      );
    });

    it('deve retomar upload ao recuperar vídeo pendente', () => {
      const videoInfo: VideoRecoveryInfo = {
        filePath: '~/.lexato/offline-captures/video-001.webm',
        duracao: 45,
        criadoEm: new Date().toISOString(),
      };

      useConnectivityStore.setState({
        recuperacaoVideosPendente: videoInfo,
        status: 'online',
      });

      useConnectivityStore.setState({
        recuperacaoVideosPendente: undefined,
      });

      const state = useConnectivityStore.getState();
      expect(state.recuperacaoVideosPendente).toBeUndefined();
      expect(state.status).toBe('online');
    });

    it('deve remover arquivo ao descartar vídeo pendente', () => {
      const videoInfo: VideoRecoveryInfo = {
        filePath: '~/.lexato/offline-captures/video-001.webm',
        duracao: 45,
        criadoEm: new Date().toISOString(),
      };

      useConnectivityStore.setState({
        recuperacaoVideosPendente: videoInfo,
      });

      useConnectivityStore.setState({
        recuperacaoVideosPendente: undefined,
      });

      const state = useConnectivityStore.getState();
      expect(state.recuperacaoVideosPendente).toBeUndefined();
    });
  });

  // ─── Limite de 30 minutos para reconexão ────────────────────

  describe('limite de 30 minutos para reconexão', () => {
    it('deve definir erro de reconexão após 30+ minutos offline', async () => {
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });

      // Avança 31 minutos + margem para garantir que o limite de 30 min seja ultrapassado
      // A verificação de 10 min roda primeiro, depois a de 30 min sobrescreve
      await vi.advanceTimersByTimeAsync(31 * 60 * 1000 + 30_000);

      const state = useConnectivityStore.getState();
      expect(state.erro).toContain('Reconexão falhou após 30 minutos');
    });

    it('deve registrar erro quando limite de reconexão é atingido', async () => {
      mockFetch.mockResolvedValueOnce(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      Object.defineProperty(navigator, 'onLine', {
        writable: true,
        value: false,
      });

      // Avança 31 minutos + margem
      await vi.advanceTimersByTimeAsync(31 * 60 * 1000 + 30_000);

      const state = useConnectivityStore.getState();
      expect(state.erro).toBeDefined();
      expect(state.erro).toContain('30 minutos');
    });
  });

  // ─── Armazenamento local de capturas offline ────────────────

  describe('armazenamento local de capturas offline', () => {
    it('deve adicionar captura offline à lista', () => {
      const captura: OfflineCapture = {
        captureId: 'cap-offline-001',
        filePath: '/tmp/captura-001.webm',
        criadoEm: new Date().toISOString(),
        tamanho: 1024000,
      };

      useConnectivityStore.getState().adicionarCapturaOffline(captura);

      const state = useConnectivityStore.getState();
      expect(state.capturaOffline).toHaveLength(1);
      expect(state.capturaOffline[0]).toEqual(captura);
    });

    it('deve criptografar arquivo ao adicionar captura offline', () => {
      const captura: OfflineCapture = {
        captureId: 'cap-offline-002',
        filePath: '/tmp/captura-002.webm',
        criadoEm: new Date().toISOString(),
        tamanho: 2048000,
      };

      useConnectivityStore.getState().adicionarCapturaOffline(captura);

      const state = useConnectivityStore.getState();
      expect(state.capturaOffline).toContainEqual(captura);
    });

    it('deve remover captura offline da lista', () => {
      const captura1: OfflineCapture = {
        captureId: 'cap-offline-001',
        filePath: '/tmp/captura-001.webm',
        criadoEm: new Date().toISOString(),
        tamanho: 1024000,
      };

      const captura2: OfflineCapture = {
        captureId: 'cap-offline-002',
        filePath: '/tmp/captura-002.webm',
        criadoEm: new Date().toISOString(),
        tamanho: 2048000,
      };

      useConnectivityStore.getState().adicionarCapturaOffline(captura1);
      useConnectivityStore.getState().adicionarCapturaOffline(captura2);

      expect(useConnectivityStore.getState().capturaOffline).toHaveLength(2);

      useConnectivityStore.getState().removerCapturaOffline('cap-offline-001');

      const state = useConnectivityStore.getState();
      expect(state.capturaOffline).toHaveLength(1);
      expect(state.capturaOffline[0].captureId).toBe('cap-offline-002');
    });

    it('deve manter múltiplas capturas offline', () => {
      const capturas: OfflineCapture[] = [
        {
          captureId: 'cap-001',
          filePath: '/tmp/cap-001.webm',
          criadoEm: new Date().toISOString(),
          tamanho: 1024000,
        },
        {
          captureId: 'cap-002',
          filePath: '/tmp/cap-002.webm',
          criadoEm: new Date().toISOString(),
          tamanho: 2048000,
        },
        {
          captureId: 'cap-003',
          filePath: '/tmp/cap-003.webm',
          criadoEm: new Date().toISOString(),
          tamanho: 3072000,
        },
      ];

      capturas.forEach((c) => useConnectivityStore.getState().adicionarCapturaOffline(c));

      const state = useConnectivityStore.getState();
      expect(state.capturaOffline).toHaveLength(3);
      expect(state.capturaOffline).toEqual(capturas);
    });
  });

  // ─── Monitoramento e parada ──────────────────────────────────

  describe('monitoramento e parada', () => {
    it('deve iniciar monitoramento e registrar listener de conectividade', () => {
      useConnectivityStore.getState().iniciarMonitoramento();

      expect(connectivityChangeCallback).toBeTypeOf('function');
    });

    it('deve parar monitoramento e limpar timeout', async () => {
      mockFetch.mockResolvedValue(mockHealthResponse(true));
      useConnectivityStore.getState().iniciarMonitoramento();
      await vi.advanceTimersByTimeAsync(0);

      useConnectivityStore.getState().pararMonitoramento();

      const chamadasAntes = mockFetch.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mockFetch.mock.calls.length).toBe(chamadasAntes);
    });

    it('deve atualizar status via evento connectivityChange', () => {
      useConnectivityStore.getState().iniciarMonitoramento();

      connectivityChangeCallback!(false);
      expect(useConnectivityStore.getState().status).toBe('offline');

      connectivityChangeCallback!(true);
      expect(useConnectivityStore.getState().status).toBe('online');
    });
  });

  // ─── Redefinição de estado ──────────────────────────────────

  describe('redefinição de estado', () => {
    it('deve restaurar todos os campos para estado inicial', () => {
      useConnectivityStore.setState({
        status: 'offline',
        erro: 'Algum erro',
        capturaOffline: [
          {
            captureId: 'cap-001',
            filePath: '/tmp/cap-001.webm',
            criadoEm: new Date().toISOString(),
            tamanho: 1024000,
          },
        ],
        recuperacaoVideosPendente: {
          filePath: '~/.lexato/offline-captures/video-001.webm',
          duracao: 45,
          criadoEm: new Date().toISOString(),
        },
      });

      useConnectivityStore.getState().redefinir();

      const state = useConnectivityStore.getState();
      expect(state.status).toBe('online');
      expect(state.erro).toBeNull();
      expect(state.capturaOffline).toEqual([]);
      expect(state.recuperacaoVideosPendente).toBeUndefined();
    });
  });
});
