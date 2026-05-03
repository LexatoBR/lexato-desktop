/**
 * Declaração de tipo global para window.lexatoDesktop.
 *
 * Esta interface é injetada pelo preload-web.ts quando o web app
 * (your-app-domain.example.com) é carregado dentro do Lexato Desktop.
 *
 * Em navegadores comuns, window.lexatoDesktop é undefined.
 * Use: window.lexatoDesktop?.isDesktopApp === true para detecção.
 *
 * Requisitos: 1.3, 1.4, 2.1, 2.2, 2.5
 */

import type { DiagnosticsReport, DiagnosticsProgress } from './diagnostics';
import type { IpcResult } from './index';

/**
 * Resultado da verificação manual de atualizações.
 * Espelha `UpdateCheckResult` de `update-manager.ts`.
 */
interface UpdateCheckResult {
  /** Se há uma atualização disponível */
  updateAvailable: boolean;
  /** Versão atual do aplicativo */
  currentVersion: string;
  /** Versão mais recente disponível (quando há atualização) */
  latestVersion?: string;
  /** Data de lançamento da atualização (ISO 8601) */
  releaseDate?: string;
  /** Notas de lançamento em texto */
  releaseNotes?: string;
  /** Se a atualização já foi baixada e está pronta para instalar */
  isDownloaded: boolean;
}

/**
 * Status atual da atualização retornado por `getUpdateStatus`.
 */
interface UpdateStatus {
  /** Versão atual do aplicativo */
  currentVersion: string;
  /** Informações da atualização disponível (null se não houver) */
  availableUpdate: {
    version: string;
    releaseDate: string;
    releaseNotes?: string;
  } | null;
  /** Se a atualização já foi baixada e está pronta para instalar */
  isDownloaded: boolean;
}

/** API mínima exposta ao conteúdo remoto pelo Lexato Desktop */
interface LexatoDesktopBridge {
  /** Sempre true — indica que o web app está dentro do Electron */
  readonly isDesktopApp: true;

  /** Plataforma do SO: 'win32' | 'darwin' | 'linux' */
  readonly platform: 'win32' | 'darwin' | 'linux';

  /** Versão do aplicativo desktop (ex: '1.0.0') */
  readonly appVersion: string;

  /** Inicia o fluxo de captura forense (fire-and-forget) */
  startCapture: () => void;

  /**
   * Registra callback para quando a captura for concluída.
   * Retorna função de cleanup para remover o listener.
   */
  onCaptureComplete: (callback: (captureId: string) => void) => () => void;

  /** Executa diagnóstico completo dos subsistemas do Lexato Desktop */
  runDiagnostics: () => Promise<DiagnosticsReport>;

  /** Registra callback para progresso do diagnóstico em tempo real. Retorna cleanup. */
  onDiagnosticsProgress: (callback: (progress: DiagnosticsProgress) => void) => () => void;

  /**
   * Abre as configurações do SO na seção da permissão especificada.
   * @param permissionId - Identificador da permissão (ex: 'screen_recording', 'accessibility')
   */
  openPermissionSettings: (permissionId: string) => Promise<void>;

  /**
   * Registra callback para quando créditos são insuficientes ao iniciar captura.
   * Retorna função de cleanup para remover o listener.
   */
  onInsufficientCredits: (callback: (data: { balance: number }) => void) => () => void;

  /**
   * Verifica atualizações manualmente.
   * Retorna resultado com informações da atualização disponível.
   */
  checkForUpdates: () => Promise<UpdateCheckResult | null>;

  /**
   * Aplica atualização baixada e reinicia o aplicativo.
   */
  applyUpdate: () => Promise<void>;

  /**
   * Obtém status atual da atualização (versão, disponibilidade, download).
   */
  getUpdateStatus: () => Promise<UpdateStatus | null>;

  /** Operações de certificação de evidências */
  evidence: {
    /**
     * Certifica ou descarta uma evidência após upload.
     * @param captureId - UUID da captura
     * @param action - Ação a executar: aprovar ou descartar
     * @returns Resultado com status da certificação e ID da cadeia de custódia
     */
    certify(captureId: string, action: 'approve' | 'discard'): Promise<IpcResult<{ status: string; chainOfCustodyId?: string }>>;
  };
}

declare global {
  interface Window {
    /**
     * Bridge do Lexato Desktop — disponível apenas quando o web app
     * é carregado dentro do Electron via preload-web.ts.
     * Em navegadores comuns, este valor é undefined.
     */
    lexatoDesktop?: LexatoDesktopBridge;
  }
}

export {};
