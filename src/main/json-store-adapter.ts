/**
 * JsonStoreAdapter — Implementação concreta de ElectronStoreAdapter
 * usando arquivo JSON no diretório userData do Electron.
 *
 * Persistência simples para configurações não-sensíveis como
 * flags de onboarding. Dados sensíveis usam secure-store.ts.
 *
 * @see ElectronStoreAdapter em shared/types
 */
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import type { ElectronStoreAdapter } from '../shared/types';

/** Caminho do arquivo JSON de configurações */
function getStorePath(): string {
  return path.join(app.getPath('userData'), 'lexato-settings.json');
}

/**
 * Adapter para persistência de configurações em arquivo JSON.
 * Thread-safe para leituras; escritas são síncronas (aceitável para
 * configurações de baixa frequência como onboarding).
 */
export class JsonStoreAdapter implements ElectronStoreAdapter {
  private data: Record<string, unknown>;
  private filePath: string;

  constructor() {
    this.filePath = getStorePath();
    this.data = this.loadFromDisk();
  }

  /**
   * Obtém valor do store pelo identificador da chave.
   *
   * @param key - Chave do valor
   * @param defaultValue - Valor padrão se a chave não existir
   * @returns Valor armazenado ou defaultValue
   */
  get<T>(key: string, defaultValue?: T): T {
    const value = this.data[key];
    if (value === undefined) {
      return defaultValue as T;
    }
    return value as T;
  }

  /**
   * Persiste valor no store pelo identificador da chave.
   * Grava imediatamente no disco.
   *
   * @param key - Chave do valor
   * @param value - Valor a persistir
   */
  set<T>(key: string, value: T): void {
    this.data[key] = value;
    this.saveToDisk();
  }

  /** Carrega dados do disco, retornando objeto vazio se inexistente ou corrompido */
  private loadFromDisk(): Record<string, unknown> {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        return JSON.parse(raw) as Record<string, unknown>;
      }
    } catch {
      // Arquivo corrompido ou inacessível — inicia com store vazio
    }
    return {};
  }

  /** Persiste dados no disco como JSON formatado */
  private saveToDisk(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch {
      // Falha na escrita não deve interromper o fluxo — fail-safe
    }
  }
}
