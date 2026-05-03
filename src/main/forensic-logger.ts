/**
 * ForensicLogger — Registro forense estruturado de eventos durante sessão de captura.
 *
 * Registra todas as ações, requisições HTTP, navegações, downloads de HTML
 * e teclas do teclado virtual em formato JSON estruturado com timestamps
 * UTC corrigidos via offset NTP.
 *
 * Cada entrada inclui:
 * - timestamp UTC com offset NTP (rastreabilidade temporal ISO/IEC 27.037)
 * - previousHash: hash SHA-256 da entrada anterior (encadeamento)
 * - sequenceNumber: índice sequencial da entrada
 * - entryHash: hash SHA-256 da entrada serializada (incluindo previousHash)
 *
 * O encadeamento de hashes garante detecção de adulteração conforme
 * ISO 27037 §7.1.3. A persistência incremental em disco (append-only)
 * garante preservação mesmo em caso de crash.
 *
 * @module forensic-logger
 * @see Requisitos 17.1, 17.2, 17.3, 17.4, 17.5, 5.12, 5.13
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { sha256 } from 'hash-wasm';
import { NTPClient } from './ntp-client';
import type {
  ForensicLogEntry,
  HttpRequestLog,
  NavigationLog,
  HtmlDownloadLog,
  KeypressLog,
  DomainInfoLog,
  DnsResolutionLog,
  EnrichedSessionContext,
  EnrichedSessionEndContext,
} from '../shared/types';

/** Genesis hash — primeira entrada da cadeia */
const GENESIS_HASH = '0'.repeat(64);

/** PERF-05: Número máximo de entradas no buffer antes de flush automático */
const PERSIST_BUFFER_FLUSH_SIZE = 50;

/** PERF-05: Intervalo máximo entre flushes do buffer de persistência (ms) */
const PERSIST_FLUSH_INTERVAL_MS = 500;

/**
 * Entrada do log forense com metadados de encadeamento.
 * Estende ForensicLogEntry com campos de integridade.
 */
export interface ChainedForensicLogEntry {
  type: ForensicLogEntry['type'];
  data: ForensicLogEntry['data'];
  previousHash: string;
  sequenceNumber: number;
  entryHash: string;
}

/**
 * Logger forense para sessões de captura do Lexato Desktop.
 *
 * Uma instância por sessão de captura — registra eventos em ordem
 * cronológica com encadeamento de hashes SHA-256 e persistência
 * incremental em disco (append-only).
 *
 * Uso:
 * ```typescript
 * const logger = new ForensicLogger();
 * logger.startSession('session-uuid');
 * logger.logNavigation({ ... });
 * const entries = logger.finalize();
 * const hash = await logger.getLogHash();
 * ```
 */
export class ForensicLogger {
  /** Entradas do log forense em ordem cronológica (com encadeamento) */
  private entries: ChainedForensicLogEntry[] = [];

  /** Identificador da sessão de captura */
  private sessionId: string = '';

  /** Indica se a sessão foi finalizada */
  private finalized: boolean = false;

  /** Hash da última entrada (para encadeamento) */
  private lastEntryHash: string = GENESIS_HASH;

  /** Caminho do arquivo append-only para persistência incremental */
  private logFilePath: string | null = null;

  /** PERF-05: Buffer de entradas pendentes para flush assíncrono em disco */
  private persistBuffer: string[] = [];

  /** PERF-05: Timer para flush periódico do buffer de persistência */
  private persistFlushTimer: NodeJS.Timeout | null = null;

  /**
   * Inicia uma nova sessão de log forense.
   * Registra automaticamente evento `session_start` com versões das ferramentas.
   *
   * @param sessionId - Identificador único da sessão de captura (UUID)
   */
  startSession(sessionId: string): void {
    this.sessionId = sessionId;
    this.entries = [];
    this.finalized = false;
    this.lastEntryHash = GENESIS_HASH;
    this.persistBuffer = [];
    if (this.persistFlushTimer) {
      clearTimeout(this.persistFlushTimer);
      this.persistFlushTimer = null;
    }

    // Cria arquivo append-only para persistência incremental
    const logDir = path.join(os.tmpdir(), 'lexato-captures', 'forensic-logs');
    try {
      fs.mkdirSync(logDir, { recursive: true });
    } catch { /* diretório já existe */ }
    this.logFilePath = path.join(logDir, `${sessionId}.jsonl`);
  }

  /**
   * Registra evento session_start com versões das ferramentas (ISO 27037 §6.2).
   * Quando um contexto enriquecido é fornecido, inclui dados de autor, dispositivo,
   * rede, geolocalização, NTP, captura e integridade na entrada.
   * Sem contexto, mantém o comportamento original (retrocompatibilidade).
   *
   * @param context - Contexto enriquecido opcional com dados forenses coletados
   * @see Design — Forensic Log Enrichment, Requisitos 1–3
   */
  logSessionStart(context?: EnrichedSessionContext): void {
    const eventData: import('../shared/types').CaptureEventLog = {
      event: 'session_start',
      timestampUTC: this.getTimestamp(),
      tool_versions: {
        electron: process.versions.electron ?? 'unknown',
        chromium: process.versions.chrome ?? 'unknown',
        node: process.versions.node,
        hashWasm: '4.11.0',
        os: `${os.platform()} ${os.release()} (${os.arch()})`,
        app: this.getAppVersion(),
      },
    };

    // Enriquecimento: quando contexto fornecido, inclui todos os campos forenses
    if (context) {
      eventData.author = context.author;
      eventData.device = context.device;
      eventData.locale = context.locale;
      eventData.network = context.network;
      eventData.geoLocation = context.geoLocation;
      eventData.ntp = context.ntp;
      eventData.capture = context.capture;
      eventData.integrity = context.integrity;
      // User-Agent: registra tanto o UA efetivo quanto o original para transparência forense
      if (context.userAgent) eventData.userAgent = context.userAgent;
      if (context.userAgentOriginal) eventData.userAgentOriginal = context.userAgentOriginal;
    }

    this.logEvent('capture_event', eventData);
  }

  /**
   * Retorna timestamp UTC corrigido com offset NTP.
   */
  private getTimestamp(): string {
    return NTPClient.getInstance().getAdjustedTimestamp();
  }

  /**
   * Retorna versão do Lexato Desktop de forma segura.
   * Em desenvolvimento, app.getVersion() retorna a versão do Electron,
   * então lemos diretamente do package.json.
   */
  private getAppVersion(): string {
    try {
      const { app } = require('electron');
      // app.isPackaged = true em produção → app.getVersion() retorna a versão do package.json
      if (app.isPackaged) {
        return app.getVersion();
      }
      // Em dev, app.getAppPath() aponta para dist/main/main/ (diretório do main.js),
      // então subimos até a raiz do projeto para encontrar o package.json
      const appPath = app.getAppPath();
      const candidates = [
        require('path').join(appPath, 'package.json'),
        require('path').join(appPath, '..', 'package.json'),
        require('path').join(appPath, '..', '..', 'package.json'),
        require('path').join(appPath, '..', '..', '..', 'package.json'),
      ];
      for (const pkgPath of candidates) {
        try {
          const pkg = JSON.parse(require('fs').readFileSync(pkgPath, 'utf-8'));
          if (pkg.name === 'lexato-desktop' && pkg.version) {
            return pkg.version;
          }
        } catch {
          // Tentar próximo candidato
        }
      }
      return app.getVersion();
    } catch {
      return 'unknown';
    }
  }

  /**
   * Adiciona uma entrada ao log com encadeamento de hashes e persiste em disco.
   * Usa crypto.createHash síncrono para garantir ordem determinística das entradas.
   */
  private appendEntry(entry: ForensicLogEntry): void {
    const chainedEntry: Omit<ChainedForensicLogEntry, 'entryHash'> & { entryHash?: string } = {
      type: entry.type,
      data: entry.data,
      previousHash: this.lastEntryHash,
      sequenceNumber: this.entries.length,
    };

    // Calcula hash da entrada sincronamente (inclui previousHash para encadeamento)
    const serialized = JSON.stringify(chainedEntry);
    const entryHash = crypto.createHash('sha256').update(serialized).digest('hex');
    chainedEntry.entryHash = entryHash;
    this.lastEntryHash = entryHash;

    const finalEntry = chainedEntry as ChainedForensicLogEntry;
    this.entries.push(finalEntry);

    // Persistência incremental em disco (append-only)
    this.persistEntry(finalEntry);
  }

  /**
   * Persiste uma entrada no arquivo append-only (JSONL).
   *
   * PERF-05: Usa buffer em memória com flush assíncrono periódico para evitar
   * bloqueio do main process a cada entrada. O encadeamento de hashes (SHA-256)
   * continua síncrono em memória (appendEntry) para garantir ordem determinística.
   * Apenas a persistência em disco é assíncrona.
   *
   * Falha silenciosa — log em memória ainda disponível.
   */
  private persistEntry(entry: ChainedForensicLogEntry): void {
    if (!this.logFilePath) return;
    this.persistBuffer.push(JSON.stringify(entry));

    // Flush imediato se buffer atingir limite, ou agenda flush periódico
    if (this.persistBuffer.length >= PERSIST_BUFFER_FLUSH_SIZE) {
      void this.flushPersistBuffer();
    } else if (!this.persistFlushTimer) {
      this.persistFlushTimer = setTimeout(() => void this.flushPersistBuffer(), PERSIST_FLUSH_INTERVAL_MS);
    }
  }

  /**
   * Drena o buffer de persistência para disco de forma assíncrona.
   * Chamado periodicamente ou quando o buffer atinge o limite.
   */
  private async flushPersistBuffer(): Promise<void> {
    if (this.persistFlushTimer) {
      clearTimeout(this.persistFlushTimer);
      this.persistFlushTimer = null;
    }
    if (this.persistBuffer.length === 0 || !this.logFilePath) return;

    const batch = this.persistBuffer.join('\n') + '\n';
    this.persistBuffer = [];

    try {
      await fsPromises.appendFile(this.logFilePath, batch, 'utf-8');
    } catch {
      // Falha silenciosa — log em memória ainda disponível
    }
  }

  /**
   * Registra uma requisição HTTP no log forense.
   * @see Requisito 17.1
   */
  logHttpRequest(data: Omit<HttpRequestLog, 'timestampUTC' | 'ntpOffset'>): void {
    if (this.finalized) return;

    const ntpClient = NTPClient.getInstance();
    const entry: ForensicLogEntry = {
      type: 'http_request',
      data: {
        ...data,
        timestampUTC: this.getTimestamp(),
        ntpOffset: ntpClient.getOffset(),
      },
    };
    this.appendEntry(entry);
  }

  /**
   * Registra uma navegação do usuário no log forense.
   * @see Requisito 17.2
   */
  logNavigation(data: Omit<NavigationLog, 'timestampUTC'>): void {
    if (this.finalized) return;

    const entry: ForensicLogEntry = {
      type: 'navigation',
      data: {
        ...data,
        timestampUTC: this.getTimestamp(),
      },
    };
    this.appendEntry(entry);
  }

  /**
   * Registra um download de HTML/MHTML no log forense.
   * @see Requisito 17.3
   */
  logHtmlDownload(data: Omit<HtmlDownloadLog, 'timestampUTC'>): void {
    if (this.finalized) return;

    const entry: ForensicLogEntry = {
      type: 'html_download',
      data: {
        ...data,
        timestampUTC: this.getTimestamp(),
      },
    };
    this.appendEntry(entry);
  }

  /**
   * Registra uma tecla do teclado virtual no log forense.
   * @see Requisitos 5.5, 17.4
   */
  logVirtualKeypress(data: Omit<KeypressLog, 'timestampUTC'>): void {
    if (this.finalized) return;

    const entry: ForensicLogEntry = {
      type: 'virtual_keypress',
      data: {
        ...data,
        timestampUTC: this.getTimestamp(),
      },
    };
    this.appendEntry(entry);
  }

  /**
   * Registra informações de domínio (WHOIS/RDAP) no log forense.
   * Utiliza o método `logEvent()` que mantém o encadeamento SHA-256 automaticamente.
   *
   * @param data - Dados da consulta WHOIS/RDAP do domínio alvo
   * @see Design — Forensic Log Enrichment, Requisito 4.1
   */
  logDomainInfo(data: DomainInfoLog): void {
    this.logEvent('domain_info', data);
  }

  /**
   * Registra resolução DNS do hostname alvo no log forense.
   * Utiliza o método `logEvent()` que mantém o encadeamento SHA-256 automaticamente.
   *
   * @param data - Dados da resolução DNS (endereços, TTL, resolver)
   * @see Design — Forensic Log Enrichment, Requisito 5.1
   */
  logDnsResolution(data: DnsResolutionLog): void {
    this.logEvent('dns_resolution', data);
  }

  /**
   * Registra um evento genérico no log forense.
   * Utilizado para eventos de lockdown, etapas PISA e eventos de captura.
   * @see Requisitos 5.12, 5.13
   */
  logEvent(type: ForensicLogEntry['type'], data: ForensicLogEntry['data']): void {
    if (this.finalized) return;

    const entry = { type, data } as ForensicLogEntry;
    this.appendEntry(entry);
  }

  /**
   * Finaliza a sessão de log, registra evento session_end e retorna entradas.
   * Após finalização, nenhuma nova entrada pode ser adicionada.
   *
   * PERF-05: Faz flush síncrono do buffer pendente para garantir que todas
   * as entradas estejam persistidas em disco antes de retornar. Usa appendFileSync
   * apenas neste momento crítico (uma única chamada com todo o buffer).
   *
   * @see Requisito 17.5
   */
  finalize(): ForensicLogEntry[] {
    // Requisito 6.5: registra session_end automaticamente se ainda não foi registrado
    const hasSessionEnd = this.entries.some(e => {
      if (e.type !== 'capture_event') return false;
      const data = e.data as import('../shared/types').CaptureEventLog;
      return data.event === 'session_end';
    });
    if (!hasSessionEnd) {
      this.logSessionEnd();
    }

    this.finalized = true;

    // PERF-05: Flush final — garante persistência completa antes de retornar
    if (this.persistFlushTimer) {
      clearTimeout(this.persistFlushTimer);
      this.persistFlushTimer = null;
    }
    if (this.persistBuffer.length > 0 && this.logFilePath) {
      try {
        fs.appendFileSync(this.logFilePath, this.persistBuffer.join('\n') + '\n', 'utf-8');
      } catch { /* falha silenciosa */ }
      this.persistBuffer = [];
    }

    // Retorna entradas com campos de encadeamento para consistência com getLogHash()
    return [...this.entries] as unknown as ForensicLogEntry[];
  }

  /**
   * Registra evento session_end explicitamente antes de finalizar.
   * Quando um contexto enriquecido é fornecido, inclui summary, merkleRoot,
   * chainIntegrity e timestamps na entrada. Sem contexto, mantém o
   * comportamento original (retrocompatibilidade).
   *
   * O summary é calculado a partir das entradas registradas na sessão,
   * contando http_request, dom_modification e total de entradas.
   * O chainIntegrity verifica sequencialmente todos os previousHash
   * para garantir integridade da cadeia (ISO 27037 §7.1.3).
   *
   * @param context - Contexto enriquecido opcional com dados consolidados da sessão
   * @see Design — Forensic Log Enrichment, Requisito 6
   */
  logSessionEnd(context?: EnrichedSessionEndContext): void {
    if (this.finalized) return;

    const endData: import('../shared/types').CaptureEventLog = {
      event: 'session_end',
      timestampUTC: this.getTimestamp(),
      totalEntries: this.entries.length,
      lastEntryHash: this.lastEntryHash,
    };

    // Enriquecimento: quando contexto fornecido, inclui campos consolidados
    if (context) {
      // Calcula summary a partir das entradas registradas na sessão
      endData.summary = {
        ...context.summary,
        totalLogEntries: this.entries.length,
        totalHttpRequests: this.countEntriesByType('http_request'),
        totalDomModifications: this.countCaptureEventsByEvent('dom_modification'),
      };

      // Calcula chainIntegrity verificando sequencialmente todos os previousHash
      const chainVerification = this.verifyChainIntegrity();
      endData.chainIntegrity = {
        totalEntries: this.entries.length,
        firstHash: this.entries.length > 0 ? this.entries[0].entryHash : GENESIS_HASH,
        lastHash: this.lastEntryHash,
        verified: chainVerification,
      };

      // Inclui merkleRoot e timestamps quando fornecidos
      endData.merkleRoot = context.merkleRoot;
      endData.timestamps = context.timestamps;
    }

    this.logEvent('capture_event', endData);
  }

  /**
   * Conta entradas do log por tipo (http_request, navigation, etc.).
   * Utilizado para calcular contadores do summary no session_end.
   *
   * @param type - Tipo da entrada a contar
   * @returns Número de entradas do tipo especificado
   */
  private countEntriesByType(type: ForensicLogEntry['type']): number {
    return this.entries.filter(e => e.type === type).length;
  }

  /**
   * Conta eventos capture_event por nome de evento específico.
   * Utilizado para contadores como dom_modification no summary.
   *
   * @param eventName - Nome do evento dentro de capture_event
   * @returns Número de capture_events com o evento especificado
   */
  private countCaptureEventsByEvent(eventName: string): number {
    return this.entries.filter(e => {
      if (e.type !== 'capture_event') return false;
      const data = e.data as import('../shared/types').CaptureEventLog;
      return data.event === eventName;
    }).length;
  }

  /**
   * Verifica integridade da cadeia de hashes sequencialmente.
   * Cada entrada na posição i > 0 deve ter previousHash igual ao
   * entryHash da entrada na posição i - 1. A primeira entrada deve
   * ter previousHash igual ao GENESIS_HASH.
   *
   * @returns true se a cadeia é íntegra, false caso contrário
   * @see ISO 27037 §7.1.3 — Verificação de integridade da cadeia
   */
  private verifyChainIntegrity(): boolean {
    if (this.entries.length === 0) return true;

    // Primeira entrada deve apontar para GENESIS_HASH
    if (this.entries[0].previousHash !== GENESIS_HASH) return false;

    // Cada entrada subsequente deve apontar para o hash da anterior
    for (let i = 1; i < this.entries.length; i++) {
      if (this.entries[i].previousHash !== this.entries[i - 1].entryHash) {
        return false;
      }
    }

    return true;
  }

  /**
   * Calcula o hash SHA-256 do log forense serializado.
   * O hash é utilizado como folha da Merkle Tree.
   */
  async getLogHash(): Promise<string> {
    const serialized = JSON.stringify(this.entries);
    return sha256(serialized);
  }

  /** Retorna o identificador da sessão atual. */
  getSessionId(): string {
    return this.sessionId;
  }

  /** Retorna o número de entradas registradas. */
  getEntryCount(): number {
    return this.entries.length;
  }

  /**
   * Retorna cópia das entradas registradas sem finalizar a sessão.
   * Inclui campos de encadeamento (previousHash, sequenceNumber) para
   * verificação de integridade conforme ISO 27037 §7.1.3.
   */
  getEntries(): (ForensicLogEntry & { previousHash: string; sequenceNumber: number })[] {
    return this.entries.map(e => ({
      type: e.type,
      data: e.data,
      previousHash: e.previousHash,
      sequenceNumber: e.sequenceNumber,
    } as ForensicLogEntry & { previousHash: string; sequenceNumber: number }));
  }

  /**
   * Retorna cópia das entradas com metadados de encadeamento.
   * Útil para verificação de integridade da cadeia.
   */
  getChainedEntries(): ChainedForensicLogEntry[] {
    return [...this.entries];
  }

  /** Retorna o hash da última entrada (topo da cadeia). */
  getLastEntryHash(): string {
    return this.lastEntryHash;
  }
}
