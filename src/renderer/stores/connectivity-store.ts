/**
 * ConnectivityStore — Monitoramento de conectividade e recuperação offline.
 *
 * Gerencia estado de conexão, detecção de queda, reconexão em background,
 * armazenamento local de capturas offline e recuperação de vídeos após crash.
 *
 * Comunica com o main process via IPC (window.lexatoAPI.capture).
 * Emite eventos via window.lexatoAPI.on.connectivityChange.
 *
 * Usa backoff exponencial para adaptar o intervalo de verificação ao estado
 * da conexão: 30s quando online, 5s/10s/20s/30s(max) durante falhas.
 *
 * Valida: Requisitos 12, 13, 20.1–20.12, 21.1–21.5
 */
import { create } from 'zustand';

// ─── Tipos ──────────────────────────────────────────────────────

export type ConnectivityStatus = 'online' | 'offline' | 'reconnecting';

export interface OfflineCapture {
  captureId: string;
  filePath: string;
  criadoEm: string;
  tamanho: number;
}

export interface VideoRecoveryInfo {
  filePath: string;
  duracao: number;
  criadoEm: string;
}

export interface ConnectivityState {
  status: ConnectivityStatus;
  ultimoOnlineEm: string;
  capturaOffline: OfflineCapture[];
  recuperacaoVideosPendente?: VideoRecoveryInfo;
  erro: string | null;

  // Ações
  iniciarMonitoramento: () => void;
  pararMonitoramento: () => void;
  atualizarStatus: (status: ConnectivityStatus) => void;
  adicionarCapturaOffline: (captura: OfflineCapture) => void;
  removerCapturaOffline: (captureId: string) => void;
  definirRecuperacaoVideo: (info: VideoRecoveryInfo | undefined) => void;
  redefinir: () => void;
}

// ─── Estado Inicial ─────────────────────────────────────────────

const estadoInicial = {
  status: 'online' as ConnectivityStatus,
  ultimoOnlineEm: new Date().toISOString(),
  capturaOffline: [] as OfflineCapture[],
  recuperacaoVideosPendente: undefined as VideoRecoveryInfo | undefined,
  erro: null as string | null,
};

// ─── Constantes de Backoff Exponencial ──────────────────────────

/** Intervalo de verificação quando online (30s) */
export const INTERVALO_ONLINE = 30_000;

/** Intervalo na primeira falha de conexão (5s) */
export const INTERVALO_INICIAL_FALHA = 5_000;

/** Intervalo máximo durante falhas consecutivas (30s) */
export const INTERVALO_MAXIMO_FALHA = 30_000;

const TIMEOUT_RESPOSTA = 3000;
const LIMITE_OFFLINE = 10 * 60 * 1000; // 10 minutos
const LIMITE_RECONEXAO = 30 * 60 * 1000; // 30 minutos

// ─── Variáveis de Módulo ────────────────────────────────────────

let timeoutVerificacao: ReturnType<typeof setTimeout> | null = null;
let tempoOfflineInicio: number | null = null;
let tempoReconexaoInicio: number | null = null;
let falhasConsecutivas = 0;
let unsubConnectivity: (() => void) | null = null;

// ─── Funções Auxiliares ─────────────────────────────────────────

/**
 * Calcula o intervalo de verificação com base no número de falhas consecutivas.
 * Online: 30s. Primeira falha: 5s. Subsequentes: 10s, 20s, 30s (max).
 *
 * @param falhas - Número de falhas consecutivas (0 = online)
 * @returns Intervalo em milissegundos
 */
export function calcularIntervaloBackoff(falhas: number): number {
  if (falhas <= 0) return INTERVALO_ONLINE;

  return Math.min(
    INTERVALO_INICIAL_FALHA * Math.pow(2, falhas - 1),
    INTERVALO_MAXIMO_FALHA,
  );
}


// ─── Store Zustand ──────────────────────────────────────────────

export const useConnectivityStore = create<ConnectivityState>((set, get) => {
  /**
   * Agenda a próxima verificação de conexão via setTimeout recursivo.
   * O intervalo é dinâmico: 30s online, backoff exponencial em falhas.
   */
  function agendarProximaVerificacao(): void {
    // Limpa timeout anterior para evitar duplicação
    if (timeoutVerificacao) {
      clearTimeout(timeoutVerificacao);
      timeoutVerificacao = null;
    }

    const intervalo = calcularIntervaloBackoff(falhasConsecutivas);

    timeoutVerificacao = setTimeout(async () => {
      await verificarConexao();
      agendarProximaVerificacao();
    }, intervalo);
  }

  /**
   * Verifica conectividade via navigator.onLine e requisição GET /health.
   * Gerencia transições de estado, limites de tempo offline e backoff.
   * Definida dentro do create() para usar set/get tipados do Zustand.
   */
  async function verificarConexao(): Promise<void> {
    const estaOnline = navigator.onLine;

    if (!estaOnline) {
      const statusAtual = get().status;

      if (statusAtual !== 'offline') {
        if (statusAtual === 'online') {
          tempoOfflineInicio = Date.now();
          tempoReconexaoInicio = Date.now();
        }

        set({
          status: 'offline',
          ultimoOnlineEm: new Date().toISOString(),
        });
      }

      // Incrementa falhas para backoff
      falhasConsecutivas++;

      if (
        tempoOfflineInicio &&
        Date.now() - tempoOfflineInicio >= LIMITE_OFFLINE
      ) {
        set({ erro: 'Sem conexão por 10 minutos — salvar localmente?' });
      }

      if (
        tempoReconexaoInicio &&
        Date.now() - tempoReconexaoInicio >= LIMITE_RECONEXAO
      ) {
        set({ erro: 'Reconexão falhou após 30 minutos' });
      }

      return;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_RESPOSTA);

      const resposta = await fetch('/health', {
        method: 'GET',
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (resposta.ok) {
        if (get().status !== 'online') {
          set({
            status: 'online',
            ultimoOnlineEm: new Date().toISOString(),
            erro: null,
          });

          tempoOfflineInicio = null;
          tempoReconexaoInicio = null;
        }

        // Reconexão bem-sucedida: reseta backoff
        falhasConsecutivas = 0;
      } else {
        falhasConsecutivas++;

        if (get().status === 'online') {
          tempoOfflineInicio = Date.now();
          tempoReconexaoInicio = Date.now();
          set({ status: 'reconnecting' });
        }
      }
    } catch {
      falhasConsecutivas++;

      if (get().status === 'online') {
        tempoOfflineInicio = Date.now();
        tempoReconexaoInicio = Date.now();
        set({ status: 'reconnecting' });
      }
    }
  }

  return {
    ...estadoInicial,

    iniciarMonitoramento: () => {
      // Se já estiver monitorando, para primeiro para evitar listeners duplicados
      if (timeoutVerificacao || unsubConnectivity) {
        get().pararMonitoramento();
      }

      // Verificação inicial
      verificarConexao();

      // Monitoramento periódico com setTimeout recursivo (backoff exponencial)
      agendarProximaVerificacao();

      // Escutar eventos de conectividade do main process
      unsubConnectivity = window.lexatoAPI.on.connectivityChange(
        (online: boolean) => {
          if (online) {
            set({
              status: 'online',
              ultimoOnlineEm: new Date().toISOString(),
              erro: null,
            });
            tempoOfflineInicio = null;
            tempoReconexaoInicio = null;
            falhasConsecutivas = 0;
          } else {
            if (get().status === 'online') {
              tempoOfflineInicio = Date.now();
              tempoReconexaoInicio = Date.now();
            }
            falhasConsecutivas++;
            set({ status: 'offline' });
          }
        },
      );
    },

    pararMonitoramento: () => {
      if (timeoutVerificacao) {
        clearTimeout(timeoutVerificacao);
        timeoutVerificacao = null;
      }

      if (unsubConnectivity) {
        unsubConnectivity();
        unsubConnectivity = null;
      }
    },

    atualizarStatus: (status: ConnectivityStatus) => {
      set({ status });
    },

    adicionarCapturaOffline: (captura: OfflineCapture) => {
      set((state) => ({
        capturaOffline: [...state.capturaOffline, captura],
      }));
    },

    removerCapturaOffline: (captureId: string) => {
      set((state) => ({
        capturaOffline: state.capturaOffline.filter(
          (c) => c.captureId !== captureId,
        ),
      }));
    },

    definirRecuperacaoVideo: (info: VideoRecoveryInfo | undefined) => {
      set({ recuperacaoVideosPendente: info });
    },

    redefinir: () => {
      set(estadoInicial);
    },
  };
});

// ─── Reset para testes ──────────────────────────────────────────

/** Reseta variáveis de módulo (timers e listeners internos). Uso exclusivo em testes. */
export function resetModuleState(): void {
  if (timeoutVerificacao) {
    clearTimeout(timeoutVerificacao);
    timeoutVerificacao = null;
  }
  if (unsubConnectivity) {
    unsubConnectivity();
    unsubConnectivity = null;
  }
  tempoOfflineInicio = null;
  tempoReconexaoInicio = null;
  falhasConsecutivas = 0;
}
