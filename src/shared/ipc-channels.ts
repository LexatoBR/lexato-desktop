/**
 * Constantes tipadas para todos os canais IPC entre main process e renderer process.
 * Centraliza a definição para evitar erros de digitação e garantir consistência.
 */

// ─── Canais do Renderer para o Main (invoke/handle) ────────────

export const IPC_RENDERER_TO_MAIN = {
  /** Iniciar fluxo OAuth2/PKCE */
  AUTH_LOGIN: 'auth:login',
  /** Login com email e senha */
  AUTH_LOGIN_EMAIL: 'auth:login-email',
  /** Realizar logout e limpar sessão */
  AUTH_LOGOUT: 'auth:logout',
  /** Buscar perfil do usuário */
  AUTH_GET_PROFILE: 'auth:get-profile',
  /** Verificar saldo de créditos */
  CREDITS_CHECK: 'credits:check',
  /** Consumir 1 crédito após aprovação */
  CREDITS_CONSUME: 'credits:consume',
  /** Iniciar processo PISA antes da captura */
  CAPTURE_START_PISA: 'capture:start-pisa',
  /** Capturar screenshot do viewport */
  CAPTURE_SCREENSHOT: 'capture:screenshot',
  /** Iniciar gravação de vídeo */
  CAPTURE_START_RECORDING: 'capture:start-recording',
  /** Parar gravação de vídeo */
  CAPTURE_STOP_RECORDING: 'capture:stop-recording',
  /** Pausar gravação de vídeo */
  CAPTURE_PAUSE_RECORDING: 'capture:pause-recording',
  /** Retomar gravação de vídeo */
  CAPTURE_RESUME_RECORDING: 'capture:resume-recording',
  /** Aprovar captura (desconta crédito e inicia upload) */
  CAPTURE_APPROVE: 'capture:approve',
  /** Rejeitar captura (descarta sem descontar) */
  CAPTURE_REJECT: 'capture:reject',
  /** Iniciar upload multipart para S3 */
  UPLOAD_START: 'upload:start',
  /** Pausar upload */
  UPLOAD_PAUSE: 'upload:pause',
  /** Retomar upload */
  UPLOAD_RESUME: 'upload:resume',
  /** Criar WebContentsView com URL inicial */
  CAPTURE_VIEW_CREATE: 'capture-view:create',
  /** Destruir WebContentsView */
  CAPTURE_VIEW_DESTROY: 'capture-view:destroy',
  /** Navegar para URL no WebContentsView */
  CAPTURE_VIEW_NAVIGATE: 'capture-view:navigate',
  /** Voltar no histórico do WebContentsView */
  CAPTURE_VIEW_GO_BACK: 'capture-view:go-back',
  /** Avançar no histórico do WebContentsView */
  CAPTURE_VIEW_GO_FORWARD: 'capture-view:go-forward',
  /** Recarregar página no WebContentsView */
  CAPTURE_VIEW_RELOAD: 'capture-view:reload',
  /** Aumentar zoom do WebContentsView */
  CAPTURE_VIEW_ZOOM_IN: 'capture-view:zoom-in',
  /** Diminuir zoom do WebContentsView */
  CAPTURE_VIEW_ZOOM_OUT: 'capture-view:zoom-out',
  /** Resetar zoom do WebContentsView para 100% */
  CAPTURE_VIEW_ZOOM_RESET: 'capture-view:zoom-reset',
  /** Obter nível de zoom atual do WebContentsView */
  CAPTURE_VIEW_ZOOM_GET: 'capture-view:zoom-get',
  /** Iniciar busca na página (find-in-page) */
  CAPTURE_VIEW_FIND: 'capture-view:find',
  /** Parar busca na página */
  CAPTURE_VIEW_FIND_STOP: 'capture-view:find-stop',
  /** Exibir WebContentsView (após overlay de preparação concluir) */
  CAPTURE_VIEW_SHOW: 'capture-view:show',
  /** Enviar chunk de gravação do renderer para o main process */
  RECORDING_SEND_CHUNK: 'recording:send-chunk',
  /** Gerar preview (screenshot + favicon) de uma URL via BrowserWindow oculto */
  URL_PREVIEW: 'url:preview',
  /** Maximizar janela principal */
  WINDOW_MAXIMIZE: 'window:maximize',
  /** Restaurar janela ao tamanho original (desfaz maximize) */
  WINDOW_UNMAXIMIZE: 'window:unmaximize',
  /** Travar redimensionamento da janela */
  WINDOW_LOCK_RESIZE: 'window:lock-resize',
  /** Destravar redimensionamento da janela */
  WINDOW_UNLOCK_RESIZE: 'window:unlock-resize',
  /** Solicitar retorno ao modo web (após captura ou cancelamento) */
  SWITCH_TO_WEB: 'window:switch-to-web',
  /** Verificar permissões do SO (com captureType opcional) */
  PERMISSIONS_CHECK: 'permissions:check',
  /** Abrir configurações do SO para uma permissão específica */
  PERMISSIONS_OPEN_SETTINGS: 'permissions:open-settings',
  /** Verificar se onboarding de permissões é necessário */
  PERMISSIONS_CHECK_ONBOARDING: 'permissions:check-onboarding-needed',
  /** Marcar onboarding de permissões como concluído */
  PERMISSIONS_SET_ONBOARDING_COMPLETED: 'permissions:set-onboarding-completed',
  /** Resolver IP público do usuário (main process com fallbacks) */
  RESOLVE_IP: 'ip:resolve',
  /** Certificar evidência (aprovar ou descartar) após upload */
  EVIDENCE_CERTIFY: 'evidence:certify',

  // ─── Atualizações ─────────────────────────────────────────────
  /** Verificar atualizações manualmente */
  UPDATE_CHECK: 'update:check',
  /** Aplicar atualização baixada (reinicia o app) */
  UPDATE_APPLY: 'update:apply',
  /** Obter status atual da atualização */
  UPDATE_GET_STATUS: 'update:get-status',

  // ─── Aplicativo Externo (WhatsApp Desktop) ──────────────────
  /** Verificar se o aplicativo externo está instalado */
  EXTERNAL_APP_CHECK_INSTALLED: 'external-app:check-installed',
  /** Verificar se o aplicativo externo está em execução */
  EXTERNAL_APP_CHECK_RUNNING: 'external-app:check-running',
  /** Abrir o aplicativo externo via shell.openPath() */
  EXTERNAL_APP_OPEN: 'external-app:open',
  /** Listar janelas disponíveis via desktopCapturer */
  EXTERNAL_APP_LIST_WINDOWS: 'external-app:list-windows',
  /** Iniciar captura da janela externa (configura handler + retorna sourceId) */
  EXTERNAL_APP_START_CAPTURE: 'external-app:start-capture',
  /** Parar captura da janela externa */
  EXTERNAL_APP_STOP_CAPTURE: 'external-app:stop-capture',
  /** Pausar captura da janela externa */
  EXTERNAL_APP_PAUSE_CAPTURE: 'external-app:pause-capture',
  /** Retomar captura da janela externa */
  EXTERNAL_APP_RESUME_CAPTURE: 'external-app:resume-capture',
  /** Capturar screenshot manual da janela externa (botão "Capturar Frame") */
  EXTERNAL_APP_CAPTURE_FRAME: 'external-app:capture-frame',
} as const;

// ─── Canais do Main para o Renderer (send/on) ──────────────────

export const IPC_MAIN_TO_RENDERER = {
  /** Status do Modo Lockdown (ativo/inativo) */
  LOCKDOWN_STATUS: 'lockdown:status',
  /** Progresso do upload multipart */
  CAPTURE_PROGRESS: 'capture:progress',
  /** Progresso de cada etapa PISA */
  PISA_STEP: 'pisa:step',
  /** Mudança no estado de conectividade */
  CONNECTIVITY_CHANGE: 'connectivity:change',
  /** Atualização disponível */
  UPDATE_AVAILABLE: 'update:available',
  /** Certificação concluída */
  CERTIFICATION_COMPLETE: 'certification:complete',
  /** Duração da gravação em andamento */
  RECORDING_DURATION: 'recording:duration',
  /** Alerta de memória durante gravação */
  RECORDING_MEMORY_WARNING: 'recording:memory-warning',
  /** Auto-stop da gravação (limite de 30 minutos atingido) */
  RECORDING_AUTO_STOP: 'recording:auto-stop',
  /** URL alterada no WebContentsView */
  CAPTURE_VIEW_URL_CHANGED: 'capture-view:url-changed',
  /** Título alterado no WebContentsView */
  CAPTURE_VIEW_TITLE_CHANGED: 'capture-view:title-changed',
  /** Página carregou completamente no WebContentsView (did-finish-load) */
  CAPTURE_VIEW_PAGE_LOADED: 'capture-view:page-loaded',
  /** Falha ao carregar página no WebContentsView (did-fail-load) */
  CAPTURE_VIEW_LOAD_FAILED: 'capture-view:load-failed',
  /** Página iniciou carregamento no WebContentsView */
  CAPTURE_VIEW_LOADING_STARTED: 'capture-view:loading-started',
  /** Página parou de carregar no WebContentsView */
  CAPTURE_VIEW_LOADING_STOPPED: 'capture-view:loading-stopped',
  /** Progresso da captura fullpage (fase, segmento atual, mensagem) */
  SCREENSHOT_PROGRESS: 'screenshot:progress',
  /** Resultado da busca na página (found-in-page) */
  CAPTURE_VIEW_FIND_RESULT: 'capture-view:find-result',
  /** Solicitar toggle da busca na página (Ctrl+F pressionado no captureView) */
  CAPTURE_VIEW_TOGGLE_FIND: 'capture-view:toggle-find',
  /** Zoom do captureView foi resetado pelo main process (ex: antes de captura) */
  CAPTURE_VIEW_ZOOM_CHANGED: 'capture-view:zoom-changed',
  /** Progresso de navegação do WebContentsView (percentual heurístico 0-100) */
  CAPTURE_VIEW_NAVIGATION_PROGRESS: 'capture-view:navigation-progress',
  /** Notificação nativa clicada — navegar para action_url dentro do app */
  NOTIFICATION_DEEP_LINK: 'notification:deep-link',
  /** Sessão expirada — redirecionar para tela de login */
  AUTH_SESSION_EXPIRED: 'auth:session-expired',

  // ─── Aplicativo Externo (WhatsApp Desktop) ──────────────────
  /** Status da janela do aplicativo externo (visible/minimized/closed) */
  EXTERNAL_APP_WINDOW_STATUS: 'external-app:window-status',
  /** Atualização de metadados de rede do aplicativo externo */
  EXTERNAL_APP_NETWORK_UPDATE: 'external-app:network-update',
  /** Duração da gravação do aplicativo externo */
  EXTERNAL_APP_CAPTURE_DURATION: 'external-app:capture-duration',
} as const;

// ─── Canais da Bridge Desktop (conteúdo remoto ↔ main) ──────────

export const IPC_DESKTOP_BRIDGE = {
  /** Iniciar fluxo de captura a partir do web app (fire-and-forget via send) */
  START_CAPTURE: 'desktop:start-capture',
  /** Captura concluída — main envia ao web app (send para renderer) */
  CAPTURE_COMPLETE: 'desktop:capture-complete',
  /** Obter versão do app (sendSync no preload) */
  GET_APP_VERSION: 'desktop:get-app-version',
  /** Executar diagnóstico completo dos subsistemas (invoke/handle — request/response) */
  RUN_DIAGNOSTICS: 'desktop:run-diagnostics',
  /** Progresso individual de cada verificação de diagnóstico (send/on — tempo real) */
  DIAGNOSTICS_PROGRESS: 'desktop:diagnostics-progress',
  /** Abrir configurações do SO para uma permissão específica (invoke/handle) */
  OPEN_PERMISSION_SETTINGS: 'desktop:open-permission-settings',
  /** Créditos insuficientes — main envia ao web app quando saldo é zero (send/on) */
  INSUFFICIENT_CREDITS: 'desktop:insufficient-credits',
  /** Verificar atualizações manualmente via bridge (invoke/handle) */
  UPDATE_CHECK: 'desktop:update-check',
  /** Aplicar atualização baixada e reiniciar via bridge (invoke/handle) */
  UPDATE_APPLY: 'desktop:update-apply',
  /** Obter status atual da atualização via bridge (invoke/handle) */
  UPDATE_GET_STATUS: 'desktop:update-get-status',
  /** Copiar texto para clipboard via API do Electron (invoke/handle) */
  COPY_TO_CLIPBOARD: 'desktop:copy-to-clipboard',
  /** Retornar últimas 50 linhas do main.log sanitizadas (invoke/handle) */
  GET_RECENT_LOGS: 'desktop:get-recent-logs',
  /** Retornar histórico dos últimos 5 diagnósticos (invoke/handle) */
  GET_DIAGNOSTICS_HISTORY: 'desktop:get-diagnostics-history',
  /** Exportar relatório como arquivo .txt via dialog.showSaveDialog (invoke/handle) */
  EXPORT_REPORT: 'desktop:export-report',
  /** Evento de atualização disponível emitido pelo main para o renderer (send/on) */
  UPDATE_AVAILABLE_EVENT: 'desktop:update-available-event',
  /** Obter geolocalização via IP lookup no main process (invoke/handle) */
  GET_GEOLOCATION: 'desktop:get-geolocation',
} as const;

export type DesktopBridgeChannel =
  (typeof IPC_DESKTOP_BRIDGE)[keyof typeof IPC_DESKTOP_BRIDGE];

// ─── Canais da CaptureControlWindow (janela flutuante) ──────────

/**
 * Canais IPC dedicados à CaptureControlWindow.
 * Usados exclusivamente pelo preload da janela de controle (control-window-preload.ts).
 * Superfície mínima de API para isolamento de segurança.
 */
export const IPC_CONTROL_WINDOW = {
  /** Janela de controle pronta para receber estado */
  CONTROL_WINDOW_READY: 'control-window:ready',
  /** Ação do usuário na janela de controle (finish/cancel/capture-frame) */
  CONTROL_WINDOW_ACTION: 'control-window:action',
  /** Main envia estado atualizado (duração, status janela, conexões) */
  CONTROL_WINDOW_UPDATE_STATE: 'control-window:update-state',
  /** Main envia confirmação de frame marcado com timestamp formatado */
  CONTROL_WINDOW_FRAME_MARKED: 'control-window:frame-marked',
} as const;

export type ControlWindowChannel =
  (typeof IPC_CONTROL_WINDOW)[keyof typeof IPC_CONTROL_WINDOW];

// ─── Tipos auxiliares para tipagem dos canais ───────────────────

export type RendererToMainChannel =
  (typeof IPC_RENDERER_TO_MAIN)[keyof typeof IPC_RENDERER_TO_MAIN];

export type MainToRendererChannel =
  (typeof IPC_MAIN_TO_RENDERER)[keyof typeof IPC_MAIN_TO_RENDERER];
