/**
 * SecureStore — Armazenamento seguro usando safeStorage do Electron.
 *
 * Substitui o keytar por uma solução nativa do Electron que não requer
 * compilação de módulos nativos externos.
 *
 * Funcionamento:
 * - Usa `safeStorage.encryptString()` para criptografar dados via keychain do SO
 *   (macOS Keychain, Windows DPAPI, Linux Secret Service)
 * - Persiste o buffer criptografado em arquivo no diretório userData do app
 * - Descriptografa com `safeStorage.decryptString()` na leitura
 *
 * API compatível com o padrão keytar (setPassword/getPassword/deletePassword).
 */
import { safeStorage, app } from 'electron';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** Diretório onde os dados criptografados são armazenados */
function getStorePath(): string {
  return path.join(app.getPath('userData'), 'secure-store');
}

/** Gera o caminho legado do arquivo (sanitização por regex — sujeito a colisões) */
function getLegacyFilePath(service: string, account: string): string {
  const safeName = `${service}_${account}`.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(getStorePath(), `${safeName}.enc`);
}

/**
 * Gera o caminho do arquivo para um par service/account usando SHA-256.
 * Elimina colisões que existiam no esquema antigo (ex: auth/token vs auth_token).
 */
function getFilePath(service: string, account: string): string {
  const key = `${service}:${account}`;
  const hash = createHash('sha256').update(key).digest('hex');
  return path.join(getStorePath(), `${hash}.enc`);
}

/** Garante que o diretório de armazenamento existe */
function ensureStoreDir(): void {
  const dir = getStorePath();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Armazena uma senha/valor criptografado.
 * Equivalente a `keytar.setPassword(service, account, password)`.
 */
export async function setPassword(service: string, account: string, password: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Criptografia do sistema não disponível');
  }

  ensureStoreDir();
  const encrypted = safeStorage.encryptString(password);
  const filePath = getFilePath(service, account);
  fs.writeFileSync(filePath, encrypted);
}

/**
 * Recupera uma senha/valor descriptografado.
 * Equivalente a `keytar.getPassword(service, account)`.
 * Retorna null se não existir.
 *
 * Implementa migração transparente: tenta formato novo (SHA-256) primeiro,
 * depois fallback para formato legado (regex). Se legado encontrado, migra
 * para novo formato e remove arquivo antigo.
 */
export async function getPassword(service: string, account: string): Promise<string | null> {
  const newPath = getFilePath(service, account);
  const legacyPath = getLegacyFilePath(service, account);

  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Criptografia do sistema não disponível');
  }

  // Tenta formato novo primeiro
  if (fs.existsSync(newPath)) {
    try {
      const encrypted = fs.readFileSync(newPath);
      const value = safeStorage.decryptString(encrypted);

      // Se legado também existe, remove-o (limpeza)
      if (newPath !== legacyPath && fs.existsSync(legacyPath)) {
        try { fs.unlinkSync(legacyPath); } catch { /* melhor esforço */ }
      }

      return value;
    } catch {
      fs.unlinkSync(newPath);
      return null;
    }
  }

  // Fallback: tenta formato legado e migra
  if (fs.existsSync(legacyPath)) {
    try {
      const encrypted = fs.readFileSync(legacyPath);
      const value = safeStorage.decryptString(encrypted);

      // Migra para formato novo
      ensureStoreDir();
      fs.writeFileSync(newPath, encrypted);

      // Remove arquivo legado após migração bem-sucedida
      if (newPath !== legacyPath) {
        try { fs.unlinkSync(legacyPath); } catch { /* melhor esforço */ }
      }

      return value;
    } catch {
      fs.unlinkSync(legacyPath);
      return null;
    }
  }

  return null;
}

/**
 * Remove uma senha/valor armazenado.
 * Equivalente a `keytar.deletePassword(service, account)`.
 * Retorna true se existia e foi removido, false caso contrário.
 *
 * Remove ambos os formatos (novo e legado) para limpeza completa.
 */
export async function deletePassword(service: string, account: string): Promise<boolean> {
  const newPath = getFilePath(service, account);
  const legacyPath = getLegacyFilePath(service, account);
  let deleted = false;

  if (fs.existsSync(newPath)) {
    fs.unlinkSync(newPath);
    deleted = true;
  }

  if (newPath !== legacyPath && fs.existsSync(legacyPath)) {
    fs.unlinkSync(legacyPath);
    deleted = true;
  }

  return deleted;
}
