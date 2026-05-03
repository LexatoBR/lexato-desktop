/**
 * Handlers IPC para gerenciamento de atualizações via bridge desktop.
 *
 * Registra canais IPC que permitem ao web app (your-app-domain.example.com)
 * verificar atualizações, obter status e aplicar updates baixados.
 *
 * Todos os handlers validam a origem da requisição antes de processar.
 *
 * @module ipc-update-handlers
 * @see UpdateManager — Gerenciador de atualizações do desktop
 */

import { app, ipcMain } from 'electron';
import { IPC_DESKTOP_BRIDGE } from '../shared/ipc-channels';
import { UpdateManager } from './update-manager';
import type { UpdateCheckResult } from './update-manager';
import { isAllowedWebOrigin } from './main';
import { createLogger } from './logger';

const logger = createLogger('IPC-UPDATE');

/**
 * Status atual da atualização retornado por `update:get-status`.
 */
export interface UpdateStatus {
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

/**
 * Registra handlers IPC para operações de atualização na bridge desktop.
 *
 * Canais registrados:
 * - `desktop:update-check` — Verificação manual de atualizações
 * - `desktop:update-apply` — Aplicar atualização baixada (reinicia o app)
 * - `desktop:update-get-status` — Obter status atual da atualização
 */
export function registerUpdateHandlers(): void {
  const updateManager = UpdateManager.getInstance();

  // ─── Verificar atualizações manualmente ─────────────────────
  ipcMain.handle(IPC_DESKTOP_BRIDGE.UPDATE_CHECK, async (event): Promise<UpdateCheckResult | null> => {
    const senderUrl = event.senderFrame?.url ?? '';

    if (!isAllowedWebOrigin(senderUrl)) {
      logger.warn('update:check rejeitado — origem inválida:', senderUrl);
      return null;
    }

    try {
      return await updateManager.checkForUpdatesManual();
    } catch (err) {
      logger.error('Erro ao verificar atualizações:', err);
      return null;
    }
  });

  // ─── Aplicar atualização baixada ────────────────────────────
  ipcMain.handle(IPC_DESKTOP_BRIDGE.UPDATE_APPLY, async (event): Promise<void> => {
    const senderUrl = event.senderFrame?.url ?? '';

    if (!isAllowedWebOrigin(senderUrl)) {
      logger.warn('update:apply rejeitado — origem inválida:', senderUrl);
      return;
    }

    try {
      await updateManager.applyUpdate();
    } catch (err) {
      logger.error('Erro ao aplicar atualização:', err);
    }
  });

  // ─── Obter status atual da atualização ──────────────────────
  ipcMain.handle(IPC_DESKTOP_BRIDGE.UPDATE_GET_STATUS, async (event): Promise<UpdateStatus | null> => {
    const senderUrl = event.senderFrame?.url ?? '';

    if (!isAllowedWebOrigin(senderUrl)) {
      logger.warn('update:get-status rejeitado — origem inválida:', senderUrl);
      return null;
    }

    try {
      const availableUpdate = updateManager.getAvailableUpdate();

      return {
        currentVersion: app.getVersion(),
        availableUpdate: availableUpdate
          ? {
              version: availableUpdate.version,
              releaseDate: availableUpdate.releaseDate,
              releaseNotes: availableUpdate.releaseNotes,
            }
          : null,
        isDownloaded: updateManager.isUpdateDownloaded(),
      };
    } catch (err) {
      logger.error('Erro ao obter status da atualização:', err);
      return null;
    }
  });

  logger.debug('Handlers IPC de atualização registrados');
}
