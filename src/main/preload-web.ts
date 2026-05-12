/**
 * Preload mínimo para conteúdo remoto (your-app-domain.example.com).
 *
 * Expõe APENAS `window.lexatoDesktop` com API restrita:
 * - Detecção de ambiente (isDesktopApp, platform, appVersion)
 * - Bridge de navegação (startCapture, onCaptureComplete)
 * - Diagnóstico do sistema (runDiagnostics, onDiagnosticsProgress)
 *
 * Segurança:
 * - contextIsolation: true (configurado no BrowserWindow)
 * - sandbox: true (configurado no BrowserWindow)
 * - ipcRenderer.invoke usado apenas para diagnóstico (validação de origem no main process)
 * - Nenhuma API IPC sensível é exposta ao conteúdo remoto
 *
 * IMPORTANTE: Este arquivo roda em sandbox mode. Imports relativos (require)
 * NÃO funcionam no sandbox do Electron. Os canais IPC são inline aqui
 * para evitar "module not found" em runtime.
 *
 * @see design.md — Seção "Preload Mínimo (conteúdo remoto)"
 * @see ipc-channels.ts — IPC_DESKTOP_BRIDGE (fonte dos valores inline)
 * Requisitos: 1.3, 1.4
 */
import { contextBridge, ipcRenderer } from 'electron';

/**
 * Logger mínimo inline para preload-web (sandbox mode).
 * Não pode importar módulos relativos — implementação inline obrigatória.
 * Em produção, suprime debug/info para reduzir ruído no console.
 */
const __isProd = process.env.NODE_ENV === 'production' || !process.env.NODE_ENV;

const log = {
  debug: (...args: unknown[]) => { if (!__isProd) console.log('[PRELOAD-WEB]', ...args); },
  info: (...args: unknown[]) => { if (!__isProd) console.log('[PRELOAD-WEB]', ...args); },
  warn: (...args: unknown[]) => console.warn('[PRELOAD-WEB]', ...args),
  error: (...args: unknown[]) => console.error('[PRELOAD-WEB]', ...args),
};

/**
 * Canais IPC inline — espelhados de IPC_DESKTOP_BRIDGE em ipc-channels.ts.
 * Mantidos inline porque sandbox: true impede require() de módulos relativos.
 */
const CHANNELS = {
  START_CAPTURE: 'desktop:start-capture',
  CAPTURE_COMPLETE: 'desktop:capture-complete',
  INSUFFICIENT_CREDITS: 'desktop:insufficient-credits',
  GET_APP_VERSION: 'desktop:get-app-version',
  RUN_DIAGNOSTICS: 'desktop:run-diagnostics',
  DIAGNOSTICS_PROGRESS: 'desktop:diagnostics-progress',
  OPEN_PERMISSION_SETTINGS: 'desktop:open-permission-settings',
  UPDATE_CHECK: 'desktop:update-check',
  UPDATE_APPLY: 'desktop:update-apply',
  UPDATE_GET_STATUS: 'desktop:update-get-status',
  COPY_TO_CLIPBOARD: 'desktop:copy-to-clipboard',
  GET_RECENT_LOGS: 'desktop:get-recent-logs',
  GET_DIAGNOSTICS_HISTORY: 'desktop:get-diagnostics-history',
  EXPORT_REPORT: 'desktop:export-report',
  UPDATE_AVAILABLE_EVENT: 'desktop:update-available-event',
  GET_GEOLOCATION: 'desktop:get-geolocation',
} as const;

log.debug('Iniciando preload-web.ts...');

/**
 * Obtém a versão do app via IPC síncrono (chamada única na inicialização).
 */
const appVersion: string = ipcRenderer.sendSync(CHANNELS.GET_APP_VERSION) ?? '0.0.0';

/** API mínima exposta ao conteúdo remoto via window.lexatoDesktop */
const lexatoDesktop = {
  /** Indica que o web app está rodando dentro do Lexato Desktop */
  isDesktopApp: true as const,

  /** Plataforma do sistema operacional */
  platform: process.platform as 'win32' | 'darwin' | 'linux',

  /** Versão do aplicativo desktop */
  appVersion,

  /**
   * Inicia o fluxo de captura forense.
   * Fire-and-forget: usa ipcRenderer.send (não invoke).
   */
  startCapture: (): void => {
    ipcRenderer.send(CHANNELS.START_CAPTURE);
  },

  /**
   * Registra callback para quando a captura for concluída.
   * Retorna função de cleanup para remover o listener.
   */
  onCaptureComplete: (callback: (captureId: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, captureId: string) => {
      callback(captureId);
    };
    ipcRenderer.on(CHANNELS.CAPTURE_COMPLETE, handler);
    return () => {
      ipcRenderer.removeListener(CHANNELS.CAPTURE_COMPLETE, handler);
    };
  },

  /**
   * Executa diagnóstico completo dos subsistemas do Lexato Desktop.
   * Retorna relatório consolidado com status de cada subsistema.
   * @see design.md — Seção "Extensão do preload-web.ts"
   * Requisitos: 2.1, 2.5
   */
  runDiagnostics: (): Promise<import('../shared/types/diagnostics').DiagnosticsReport> =>
    ipcRenderer.invoke(CHANNELS.RUN_DIAGNOSTICS),

  /**
   * Registra callback para progresso do diagnóstico em tempo real.
   * Cada verificação de subsistema emite um evento de progresso.
   * Retorna função de cleanup para remover o listener.
   * @see design.md — Seção "Extensão do preload-web.ts"
   * Requisitos: 2.2, 2.5
   */
  onDiagnosticsProgress: (
    callback: (progress: import('../shared/types/diagnostics').DiagnosticsProgress) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: import('../shared/types/diagnostics').DiagnosticsProgress,
    ) => {
      callback(progress);
    };
    ipcRenderer.on(CHANNELS.DIAGNOSTICS_PROGRESS, handler);
    return () => {
      ipcRenderer.removeListener(CHANNELS.DIAGNOSTICS_PROGRESS, handler);
    };
  },

  /**
   * Abre as configurações do SO na seção da permissão especificada.
   * Utilizado pelo painel de permissões para ação corretiva direta.
   *
   * @param permissionId - Identificador da permissão (ex: 'screen_recording', 'accessibility')
   * @returns Promise que resolve quando a solicitação é enviada ao main process
   * @see Requisitos 3.3, 3.4
   */
  openPermissionSettings: (permissionId: string): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.OPEN_PERMISSION_SETTINGS, permissionId),

  /**
   * Registra callback para quando créditos são insuficientes ao iniciar captura.
   * Retorna função de cleanup para remover o listener.
   */
  onInsufficientCredits: (callback: (data: { balance: number }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { balance: number }) => {
      callback(data);
    };
    ipcRenderer.on(CHANNELS.INSUFFICIENT_CREDITS, handler);
    return () => {
      ipcRenderer.removeListener(CHANNELS.INSUFFICIENT_CREDITS, handler);
    };
  },

  /**
   * Verifica atualizações manualmente.
   * Retorna resultado com informações da atualização disponível.
   */
  checkForUpdates: (): Promise<unknown> =>
    ipcRenderer.invoke(CHANNELS.UPDATE_CHECK),

  /**
   * Aplica atualização baixada e reinicia o aplicativo.
   */
  applyUpdate: (): Promise<void> =>
    ipcRenderer.invoke(CHANNELS.UPDATE_APPLY),

  /**
   * Obtém status atual da atualização (versão, disponibilidade, download).
   */
  getUpdateStatus: (): Promise<unknown> =>
    ipcRenderer.invoke(CHANNELS.UPDATE_GET_STATUS),

  /**
   * Copia texto para a área de transferência via API clipboard do Electron.
   * Fallback para sandbox mode onde navigator.clipboard pode falhar.
   *
   * @param text - Texto a ser copiado (máximo 500KB)
   * @returns true se a cópia foi bem-sucedida, false caso contrário
   * @see Requisitos 14.1, 14.2
   */
  copyToClipboard: (text: string): Promise<boolean> =>
    ipcRenderer.invoke(CHANNELS.COPY_TO_CLIPBOARD, text),

  /**
   * Retorna as últimas 50 linhas do main.log sanitizadas.
   * Dados sensíveis (tokens, senhas, chaves) são substituídos por [REDACTED].
   *
   * @returns Array com as linhas do log, ou array vazio se indisponível
   * @see Requisitos 12.1, 12.4
   */
  getRecentLogs: (): Promise<string[]> =>
    ipcRenderer.invoke(CHANNELS.GET_RECENT_LOGS),

  /**
   * Retorna o histórico dos últimos 5 diagnósticos executados.
   * Persistido localmente no diretório userData.
   *
   * @returns Array de relatórios anteriores, ou array vazio se inexistente
   * @see Requisitos 13.3, 13.4
   */
  getDiagnosticsHistory: (): Promise<import('../shared/types/diagnostics').DiagnosticsReport[]> =>
    ipcRenderer.invoke(CHANNELS.GET_DIAGNOSTICS_HISTORY),

  /**
   * Exporta relatório como arquivo .txt via dialog.showSaveDialog do Electron.
   * O main process exibe o diálogo nativo de salvar arquivo.
   *
   * @param content - Conteúdo do relatório em texto plano
   * @param filename - Nome sugerido para o arquivo (ex: lexato-diagnostico-2025-07-15-143022.txt)
   * @returns true se o arquivo foi salvo, false se o usuário cancelou ou houve erro
   * @see Requisitos 15.1, 15.2
   */
  exportReport: (content: string, filename: string): Promise<boolean> =>
    ipcRenderer.invoke(CHANNELS.EXPORT_REPORT, content, filename),

  /**
   * Registra callback para evento de atualização disponível emitido pelo main process.
   * Retorna função de cleanup para remover o listener.
   *
   * @param callback - Função chamada com informações da atualização disponível
   * @returns Função de cleanup que remove o listener ao ser chamada
   * @see Requisitos 3.1
   */
  onUpdateAvailable: (callback: (info: unknown) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: unknown) => {
      callback(info);
    };
    ipcRenderer.on(CHANNELS.UPDATE_AVAILABLE_EVENT, handler);
    return () => {
      ipcRenderer.removeListener(CHANNELS.UPDATE_AVAILABLE_EVENT, handler);
    };
  },

  /**
   * Obtém geolocalização do usuário via IP lookup no main process.
   * Usa serviço de geolocalização por IP (independente de permissões do navegador).
   * Retorna dados no formato GeoLocationData esperado pelo hook use-geolocation.
   *
   * @returns Dados de geolocalização ou null se indisponível
   * @see Requisitos: enriquecimento forense com dados geográficos
   */
  getGeolocation: (): Promise<unknown> =>
    ipcRenderer.invoke(CHANNELS.GET_GEOLOCATION),
};

// Expõe a API mínima ao conteúdo remoto — acessível via window.lexatoDesktop
contextBridge.exposeInMainWorld('lexatoDesktop', lexatoDesktop);
log.debug('window.lexatoDesktop exposto com sucesso');

// Tipo exportado para referência
export type LexatoDesktopBridge = typeof lexatoDesktop;
