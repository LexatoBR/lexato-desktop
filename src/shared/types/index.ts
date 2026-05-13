/**
 * Tipos compartilhados entre main process e renderer process.
 * Todas as interfaces seguem o design do Lexato Desktop MVP.
 */

// ─── Diagnóstico do Sistema ────────────────────────────────────
export * from './diagnostics';

// ─── Permissões do Sistema ─────────────────────────────────────

/**
 * Identificador de permissão por plataforma.
 *
 * @see Requisito 1.2
 */
export type PermissionId =
  | 'screen_recording'
  | 'accessibility'
  | 'notifications'
  | 'screen_capture'
  | 'uac'
  | 'geolocation'
  | 'whatsapp_installed'
  | 'whatsapp_running';

/** Nível de obrigatoriedade da permissão */
export type PermissionLevel = 'required' | 'optional';

/** Status de uma permissão verificada */
export interface PermissionStatus {
  /** Identificador da permissão */
  id: PermissionId;
  /** Nome legível da permissão */
  label: string;
  /** Se a permissão foi concedida */
  granted: boolean;
  /** Se é obrigatória ou opcional */
  level: PermissionLevel;
  /** Plataforma à qual se aplica */
  platform: 'windows' | 'macos' | 'linux';
}

/** Resultado completo da verificação de permissões */
export interface PermissionsCheckResult {
  /** Todas as permissões verificadas */
  permissions: PermissionStatus[];
  /** Permissões obrigatórias pendentes */
  requiredPending: PermissionStatus[];
  /** Permissões opcionais pendentes */
  optionalPending: PermissionStatus[];
  /** true se todas as permissões obrigatórias foram concedidas */
  allRequiredGranted: boolean;
}

// ─── Tipo de Captura ────────────────────────────────────────────

/**
 * Tipo de captura selecionado pelo usuário.
 * Extraído de `CaptureConfig` para reuso independente.
 *
 * - 'screenshot': captura de tela estática (modo web)
 * - 'video': gravação de vídeo (modo web ou whatsapp_desktop)
 * - 'whatsapp_desktop': captura de janela do WhatsApp Desktop (PermissionsChecker)
 *
 * @see Requisito 2.1
 */
export type CaptureType = 'screenshot' | 'video' | 'whatsapp_desktop';

// ─── Adapter para Electron Store ────────────────────────────────

/**
 * Adapter para electron-store, facilitando injeção de dependência e testes.
 * Abstrai o acesso ao armazenamento local persistente do Electron.
 *
 * @see Design — ElectronStoreAdapter
 */
export interface ElectronStoreAdapter {
  /** Obtém valor do store pelo identificador da chave */
  get<T>(key: string, defaultValue?: T): T;
  /** Persiste valor no store pelo identificador da chave */
  set<T>(key: string, value: T): void;
}

// ─── Autenticação ───────────────────────────────────────────────

/** Token de sessão armazenado no keychain do SO */
export interface SessionToken {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
}

/** Perfil do usuário da tabela profiles */
export interface UserProfile {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  role: 'user' | 'admin' | 'staff';
  onboardingCompleted: boolean;
}

/** Resultado da consulta de créditos */
export interface CreditsInfo {
  balance: number;
  expiringCredits: number;
  expiringAt: string | null;
}

// ─── PISA (Inicialização Segura de Ambiente) ────────────────────

/** Resultado do processo PISA */
export interface PISAResult {
  status: 'PISA_OK' | 'PISA_FALHA';
  errorCode?: string;
  errorMessage?: string;
  initHash: string;
  metadata: EnvironmentMetadata;
  ntpOffset: number;
  stepHashes: Record<string, string>;
}

/** Metadados do ambiente de execução coletados pelo PISA */
export interface EnvironmentMetadata {
  os: string;
  osVersion: string;
  arch: string;
  screenResolution: string;
  timezone: string;
  locale: string;
  lexatoVersion: string;
  electronVersion: string;
  chromiumVersion: string;
  nodeVersion: string;
  v8Version: string;
  timestampUTC: string;
}

/** Resultado da consulta NTP */
export interface NTPResult {
  /** Desvio em milissegundos entre relógio local e NTP */
  offset: number;
  /** true se offset <= 2s */
  reliable: boolean;
  /** true se offset > 30s (bloqueia captura) */
  blocked: boolean;
}

// ─── Captura ────────────────────────────────────────────────────

/** Metadados completos de uma captura */
export interface CaptureMetadata {
  captureId: string;
  sessionId: string;
  userId: string;
  captureType: 'screenshot' | 'video';
  url: string;
  pageTitle: string;
  timestamps: {
    startUTC: string;
    endUTC: string;
  };
  resolution: { width: number; height: number };
  fileFormat: 'png' | 'webm';
  fileSizeBytes: number;
  sha256: string;
  htmlFiles: HtmlFileMetadata[];
  environment: EnvironmentMetadata;
  pisaInitHash: string;
  merkleRoot: string;
  polygonTxHash?: string;
  forensicLogHash: string;
  videoDurationSeconds?: number;
  videoBitrate?: number;
  videoCodec?: string;
  audioCodec?: string;
}

/** Metadados de um arquivo HTML capturado */
export interface HtmlFileMetadata {
  url: string;
  sha256: string;
  fileSizeBytes: number;
  capturedAt: string;
  /** Caminho do thumbnail PNG da página (capturado via capturePage) */
  thumbnailPath?: string;
  /** Hash SHA-256 do thumbnail PNG (para inclusão na Merkle Tree) */
  thumbnailHash?: string;
}

// ─── Merkle Tree ────────────────────────────────────────────────

/** Árvore Merkle completa (Nível 1 do PCC) */
export interface MerkleTree {
  root: string;
  leaves: MerkleLeaf[];
  nodes: MerkleNode[];
  depth: number;
}

/** Folha da Merkle Tree */
export interface MerkleLeaf {
  type:
    | 'capture'
    | 'html'
    | 'metadata'
    | 'forensic_log'
    | 'tls_certificates'
    | 'network_forensics'
    | 'process_forensics'
    | 'periodic_screenshot';
  hash: string;
  label: string;
}

/** Nó intermediário da Merkle Tree */
export interface MerkleNode {
  hash: string;
  left?: string;
  right?: string;
  level: number;
}

// ─── Log Forense ────────────────────────────────────────────────

/** Entrada do log forense (discriminated union) */
export type ForensicLogEntry =
  | { type: 'http_request'; data: HttpRequestLog }
  | { type: 'navigation'; data: NavigationLog }
  | { type: 'html_download'; data: HtmlDownloadLog }
  | { type: 'virtual_keypress'; data: KeypressLog }
  | { type: 'lockdown_event'; data: LockdownEventLog }
  | { type: 'pisa_step'; data: PISAStepLog }
  | { type: 'capture_event'; data: CaptureEventLog }
  | { type: 'artifact_upload_started'; data: ArtifactUploadStartedLog }
  | { type: 'artifact_upload_completed'; data: ArtifactUploadCompletedLog }
  | { type: 'artifact_upload_failed'; data: ArtifactUploadFailedLog }
  | { type: 'upload_integrity_violation'; data: UploadIntegrityViolationLog }
  | { type: 'upload_partial_failure'; data: UploadPartialFailureLog }
  | { type: 'domain_info'; data: DomainInfoLog }
  | { type: 'dns_resolution'; data: DnsResolutionLog };

export interface HttpRequestLog {
  timestampUTC: string;
  ntpOffset: number;
  url: string;
  method: string;
  statusCode: number;
  redirectChain: string[];
  contentType: string;
  responseSize: number;
}

export interface NavigationLog {
  timestampUTC: string;
  actionType: 'link_click' | 'address_bar' | 'forward' | 'back' | 'reload';
  sourceUrl: string;
  destinationUrl: string;
  pageTitle: string;
}

export interface HtmlDownloadLog {
  timestampUTC: string;
  url: string;
  sha256: string;
  fileSize: number;
}

export interface KeypressLog {
  timestampUTC: string;
  key: string;
  targetField: string;
}

export interface LockdownEventLog {
  timestampUTC: string;
  event: 'activated' | 'deactivated' | 'violation_detected';
  details: string;
}

export interface PISAStepLog {
  timestampUTC: string;
  step: string;
  status: 'ok' | 'fail';
  hash: string;
  details?: string;
}

export interface CaptureEventLog {
  timestampUTC: string;
  event:
    | 'session_start'
    | 'session_end'
    | 'screenshot_taken'
    | 'recording_started'
    | 'recording_stopped'
    | 'recording_paused'
    | 'recording_resumed'
    | 'html_downloaded'
    | 'hash_calculated'
    | 'merkle_generated'
    | 'polygon_registered'
    | 'approved'
    | 'rejected'
    | 'certificate_error'
    | 'upload_started'
    | 'upload_completed'
    | 'tls_certificate_collected'
    | 'tls_certificate_error'
    | 'tls_certificate_missing'
    | 'tls_ocsp_check'
    | 'domain_info'
    | 'dns_resolution'
    | 'immediate_timestamp_result';
  details?: string;
  /** Versões das ferramentas de coleta (ISO 27037 §6.2) — presente em session_start */
  tool_versions?: {
    electron: string;
    chromium: string;
    node: string;
    hashWasm: string;
    os: string;
    app: string;
  };
  /** Número total de entradas — presente em session_end */
  totalEntries?: number;
  /** Hash da última entrada da cadeia — presente em session_end */
  lastEntryHash?: string;
  // ─── Campos de eventos TLS (Requisitos 2.1–2.4) ───
  /** Hostname do servidor — presente em tls_certificate_collected e tls_certificate_error */
  hostname?: string;
  /** Fingerprint SHA-256 do certificado leaf — presente em tls_certificate_collected */
  fingerprintSha256?: string;
  /** Número de certificados na cadeia — presente em tls_certificate_collected */
  chainLength?: number;
  /** Serial number do certificado — presente em tls_certificate_collected */
  serialNumber?: string;
  /** URL completa — presente em tls_certificate_error e tls_certificate_missing */
  url?: string;
  /** Mensagem de erro — presente em tls_certificate_error */
  errorMessage?: string;
  /** Motivo do registro — presente em tls_certificate_missing */
  reason?: string;
  // ─── Campos enriquecidos de eventos TLS (Requisitos 8.1–8.3) ───
  /** Subject CN do certificado — presente em tls_certificate_collected */
  subjectCN?: string;
  /** Issuer CN do certificado — presente em tls_certificate_collected */
  issuerCN?: string;
  /** Início da validade — presente em tls_certificate_collected */
  validFrom?: string;
  /** Fim da validade — presente em tls_certificate_collected */
  validTo?: string;
  /** Algoritmo de assinatura — presente em tls_certificate_collected */
  signatureAlgorithm?: string;
  /** Tipo da chave pública — presente em tls_certificate_collected */
  publicKeyType?: string;
  /** Tamanho da chave pública em bits — presente em tls_certificate_collected */
  publicKeyBits?: number;
  /** Número de SANs — presente em tls_certificate_collected */
  sanCount?: number;
  /** Status OCSP — presente em tls_certificate_collected e tls_ocsp_check */
  ocspStatus?: string;
  /** Timestamp da verificação OCSP — presente em tls_ocsp_check */
  checkedAt?: string;
  /** Hash da resposta OCSP — presente em tls_ocsp_check */
  responseHash?: string;
  /** URL do responder OCSP — presente em tls_ocsp_check */
  responderUrl?: string;
  /** Status da verificação OCSP — presente em tls_ocsp_check */
  status?: string;
  // ─── Enriquecimento session_start (ISO 27037 §7.1, Requisitos 1–3) ───
  /** Identidade do autor da captura — presente em session_start */
  author?: {
    userId: string;
    fullName: string;
    email: string;
  };
  /** Metadados do dispositivo de captura — presente em session_start */
  device?: {
    hostname: string;
    platform: string;
    arch: string;
    osVersion: string;
    totalMemoryMB: number;
    cpuModel: string;
    cpuCores: number;
    screenResolution: string;
  };
  /** Configuração de idioma e fuso horário — presente em session_start */
  locale?: {
    language: string;
    timezone: string;
    timezoneOffset: number;
  };
  /** Contexto de rede do dispositivo — presente em session_start */
  network?: {
    publicIp: string;
    localIp: string;
    isp: string;
    connectionType: string;
    networkInterfaces: Array<{ name: string; family: string }>;
  };
  /** Geolocalização aproximada via IP — presente em session_start, null se indisponível */
  geoLocation?: {
    country: string;
    countryCode: string;
    region: string;
    city: string;
    latitude: number;
    longitude: number;
    source: string;
  } | null;
  /** Contexto de sincronização NTP — presente em session_start */
  ntp?: {
    offsetMs: number;
    servers: string[];
    syncStatus: string;
    medianOffsetMs: number;
  };
  /** Contexto da captura solicitada — presente em session_start */
  capture?: {
    captureId: string;
    targetUrl: string;
    captureType: string;
    requestedAt: string;
  };
  /** Integridade do ambiente de execução (PISA) — presente em session_start */
  integrity?: {
    appBinaryHash: string;
    pisaResult: Record<string, unknown>;
    isPackaged: boolean;
  };
  // ─── Enriquecimento session_end (Requisito 6) ───
  /** Resumo consolidado da sessão de captura — presente em session_end */
  summary?: {
    totalArtifacts: number;
    totalBytes: number;
    captureHashes: Record<string, string>;
    sessionDurationMs: number;
    totalHttpRequests: number;
    totalDomModifications: number;
    totalLogEntries: number;
  };
  /** Raiz da Merkle Tree da sessão — presente em session_end */
  merkleRoot?: string;
  /** Verificação de integridade da cadeia de hashes — presente em session_end */
  chainIntegrity?: {
    totalEntries: number;
    firstHash: string;
    lastHash: string;
    verified: boolean;
  };
  /** Timestamps consolidados da sessão com contexto NTP — presente em session_end */
  timestamps?: {
    sessionStartUTC: string;
    sessionEndUTC: string;
    ntpSyncCount: number;
    lastNtpOffsetMs: number;
  };
  // ─── Navegação enriquecida (Requisito 7) ───
  /** Metadados completos de navegação — presente em eventos de navegação */
  navigation?: {
    url: string;
    pageTitle: string;
    httpStatusCode: number;
    loadTimeMs: number;
    referrer: string;
    navigationType: string;
  };
  /** User-Agent do navegador Electron utilizado na captura */
  userAgent?: string;
  /** User-Agent original do Electron antes da limpeza de tokens (transparência forense) */
  userAgentOriginal?: string;
  // ─── Campos de timestamping imediato (immediate_timestamp_result) ───
  /** Provedor de timestamp imediato — presente em immediate_timestamp_result */
  provider?: 'blockchain' | 'serpro';
  /** Hash da transação blockchain — presente em immediate_timestamp_result */
  txHash?: string;
  /** Token TSR do SERPRO — presente em immediate_timestamp_result */
  serproTimestampToken?: string;
  /** Rede blockchain utilizada — presente em immediate_timestamp_result */
  blockchainNetwork?: string;
  /** Estratégia de decisão — presente em immediate_timestamp_result */
  strategy?: {
    provider: string;
    network?: string;
    reason: string;
  };
}

// ─── Log Forense — Eventos de Upload de Artefatos ───────────────

/** Dados do evento `artifact_upload_started` — registrado ao iniciar upload de artefato auxiliar */
export interface ArtifactUploadStartedLog {
  timestampUTC: string;
  captureId: string;
  captureType: 'screenshot' | 'video';
  artifactType: 'mhtml' | 'forensic_log' | 'thumbnail' | 'favicon';
  artifactKey: string;
  sha256: string;
  fileSizeBytes: number;
}

/** Dados do evento `artifact_upload_completed` — registrado ao concluir upload com sucesso */
export interface ArtifactUploadCompletedLog {
  timestampUTC: string;
  captureId: string;
  captureType: 'screenshot' | 'video';
  artifactType: 'mhtml' | 'forensic_log' | 'thumbnail' | 'favicon';
  objectKey: string;
  sha256: string;
}

/** Dados do evento `artifact_upload_failed` — registrado quando upload falha após todas as tentativas */
export interface ArtifactUploadFailedLog {
  timestampUTC: string;
  captureId: string;
  captureType: 'screenshot' | 'video';
  artifactType: 'mhtml' | 'forensic_log' | 'thumbnail' | 'favicon';
  sha256: string;
  errorCode: string;
  attemptCount: number;
}

/** Dados do evento `upload_integrity_violation` — registrado quando SHA-256 diverge antes do upload */
export interface UploadIntegrityViolationLog {
  timestampUTC: string;
  captureId: string;
  artifactType: 'mhtml' | 'forensic_log' | 'thumbnail' | 'favicon';
  artifactKey: string;
  expectedSha256: string;
  actualSha256: string;
}

/** Dados do evento `upload_partial_failure` — registrado quando todos os MHTMLs falham mas upload prossegue */
export interface UploadPartialFailureLog {
  timestampUTC: string;
  captureId: string;
  failedArtifactCount: number;
  failedArtifactTypes: string[];
  reason: string;
}

// ─── Log Forense — Eventos de Domínio e DNS ────────────────────

/**
 * Dados do evento `domain_info` — informações WHOIS/RDAP do domínio alvo.
 * Registrado durante a captura para enriquecimento forense (ISO 27037).
 *
 * @see Design — Forensic Log Enrichment, Requisito 4.1
 */
export interface DomainInfoLog {
  /** Timestamp UTC da consulta (ISO 8601) */
  timestampUTC: string;
  /** Hostname consultado (domínio raiz extraído) */
  hostname: string;
  /** Hostname original antes da extração de domínio raiz (rastreabilidade ISO 27037) */
  originalHostname?: string;
  /** Registrar do domínio */
  registrar: string;
  /** Organização registrante */
  registrantOrganization: string;
  /** Data de criação do domínio (ISO 8601) */
  creationDate: string;
  /** Data de expiração do domínio (ISO 8601) */
  expirationDate: string;
  /** Servidores de nome do domínio */
  nameServers: string[];
  /** Status DNSSEC do domínio */
  dnssec: 'signed' | 'unsigned';
  /** Fonte da consulta: RDAP (preferencial) ou WHOIS (fallback) */
  source: 'rdap' | 'whois';
  /** Status da consulta */
  status: 'available' | 'unavailable';
  /** Mensagem de erro quando status é 'unavailable' */
  error?: string;
}

/**
 * Dados do evento `dns_resolution` — resolução DNS do hostname alvo.
 * Registrado durante a captura para enriquecimento forense (ISO 27037).
 *
 * @see Design — Forensic Log Enrichment, Requisito 5.1
 */
export interface DnsResolutionLog {
  /** Timestamp UTC da resolução (ISO 8601) */
  timestampUTC: string;
  /** Hostname resolvido */
  hostname: string;
  /** Endereços IP resolvidos (IPv4 e/ou IPv6) */
  addresses: string[];
  /** TTL do registro DNS em segundos, ou null se indisponível */
  ttl: number | null;
  /** Resolver utilizado na consulta */
  resolverUsed: 'system' | 'doh-cloudflare' | 'doh-google';
  /** Timestamp UTC da resolução efetiva (ISO 8601) */
  resolvedAt: string;
  /** Status da resolução */
  status: 'resolved' | 'failed';
  /** Mensagem de erro quando status é 'failed' */
  error?: string;
}

/**
 * Resolução DNS ampliada com TTL por registro e tipos adicionais (MX, TXT, NS, SOA, CAA).
 * Estende `DnsResolutionLog` com campos opcionais para registros consultados no domínio raiz.
 *
 * Registros A e AAAA incluem TTL individual via `dns.promises.resolve(hostname, type)` com `ttl: true`.
 * Registros MX, TXT, NS, SOA e CAA são consultados no domínio raiz (não no hostname completo).
 * Tipos que falharam individualmente são registrados em `failedTypes` sem bloquear os demais.
 *
 * @see Design — Componente 3: DNS local ampliado
 * @see Requisitos 3.1, 3.2, 3.3, 3.4, 3.5, 3.6
 */
export interface DnsResolutionLogV2 extends DnsResolutionLog {
  /** Registros A com TTL individual */
  aRecords?: Array<{ address: string; ttl: number }>;
  /** Registros AAAA com TTL individual */
  aaaaRecords?: Array<{ address: string; ttl: number }>;
  /** Registros MX do domínio raiz */
  mxRecords?: Array<{ exchange: string; priority: number }>;
  /** Registros TXT do domínio raiz */
  txtRecords?: string[];
  /** Registros NS do domínio raiz */
  nsRecords?: string[];
  /** Registro SOA do domínio raiz */
  soaRecord?: {
    nsname: string;
    hostmaster: string;
    serial: number;
    refresh: number;
    retry: number;
    expire: number;
    minttl: number;
  };
  /** Registros CAA do domínio raiz */
  caaRecords?: Array<{ critical: number; iodef?: string; issue?: string; issuewild?: string }>;
  /** Tipos de registro DNS que falharam individualmente */
  failedTypes?: Array<{ type: string; error: string }>;
}

// ─── Log Forense — Contextos Enriquecidos ───────────────────────

/**
 * Contexto enriquecido para session_start.
 * Agrega dados de autor, dispositivo, rede, geolocalização, NTP,
 * captura e integridade coletados no início da sessão forense.
 *
 * @see Design — Forensic Log Enrichment, Requisitos 1–3
 */
export interface EnrichedSessionContext {
  /** Identidade do autor da captura */
  author: {
    userId: string;
    fullName: string;
    email: string;
  };
  /** Metadados do dispositivo de captura */
  device: {
    hostname: string;
    platform: string;
    arch: string;
    osVersion: string;
    totalMemoryMB: number;
    cpuModel: string;
    cpuCores: number;
    screenResolution: string;
  };
  /** Configuração de idioma e fuso horário */
  locale: {
    language: string;
    timezone: string;
    timezoneOffset: number;
  };
  /** Contexto de rede do dispositivo */
  network: {
    publicIp: string;
    localIp: string;
    isp: string;
    connectionType: 'wifi' | 'ethernet' | 'cellular' | 'unknown';
    networkInterfaces: Array<{ name: string; family: 'IPv4' | 'IPv6' }>;
  };
  /** Geolocalização aproximada via IP, null se indisponível */
  geoLocation: {
    country: string;
    countryCode: string;
    region: string;
    city: string;
    latitude: number;
    longitude: number;
    source: 'ip-geolocation';
  } | null;
  /** Contexto de sincronização NTP */
  ntp: {
    offsetMs: number;
    servers: string[];
    syncStatus: 'synced' | 'failed';
    medianOffsetMs: number;
  };
  /** Contexto da captura solicitada */
  capture: {
    captureId: string;
    targetUrl: string;
    captureType: 'screenshot' | 'video';
    requestedAt: string;
  };
  /** Integridade do ambiente de execução (PISA) */
  integrity: {
    appBinaryHash: string;
    pisaResult: {
      status: 'PISA_OK' | 'PISA_FALHA';
      initHash: string;
      stepsExecuted: number;
      durationMs: number;
    };
    isPackaged: boolean;
  };
  /** User-Agent efetivamente utilizado na navegação (após limpeza de tokens) */
  userAgent?: string;
  /** User-Agent original do Electron antes da limpeza (transparência forense ISO 27037) */
  userAgentOriginal?: string;
}

/**
 * Contexto enriquecido para session_end.
 * Agrega resumo da sessão, Merkle root, integridade da cadeia
 * e timestamps consolidados com contexto NTP.
 *
 * @see Design — Forensic Log Enrichment, Requisito 6
 */
export interface EnrichedSessionEndContext {
  /** Resumo consolidado da sessão de captura */
  summary: {
    totalArtifacts: number;
    totalBytes: number;
    captureHashes: Record<string, string>;
    sessionDurationMs: number;
    totalHttpRequests: number;
    totalDomModifications: number;
    totalLogEntries: number;
  };
  /** Raiz da Merkle Tree da sessão */
  merkleRoot: string;
  /** Verificação de integridade da cadeia de hashes */
  chainIntegrity: {
    totalEntries: number;
    firstHash: string;
    lastHash: string;
    verified: boolean;
  };
  /** Timestamps consolidados da sessão com contexto NTP */
  timestamps: {
    sessionStartUTC: string;
    sessionEndUTC: string;
    ntpSyncCount: number;
    lastNtpOffsetMs: number;
  };
}

// ─── Upload ─────────────────────────────────────────────────────

/** Progresso do upload multipart */
export interface UploadProgress {
  totalParts: number;
  completedParts: number;
  failedParts: number;
  bytesUploaded: number;
  totalBytes: number;
  percentage: number;
}

/** Estado persistido localmente para upload resumível */
export interface UploadState {
  captureId: string;
  uploadId: string;
  totalParts: number;
  partSize: number;
  completedParts: CompletedPart[];
  pendingParts: number[];
  failedParts: FailedPart[];
  filePath: string;
  createdAt: string;
  expiresAt: string;
  /** Artefatos auxiliares já enviados com sucesso (para retomada após interrupção) */
  completedArtifacts?: CompletedArtifactInfo[];
  /** Tipos de artefatos auxiliares ainda pendentes de envio (para retomada) */
  pendingArtifactTypes?: string[];
  /** Se o arquivo principal (PNG/WebM) já foi enviado com sucesso */
  mainFileUploaded?: boolean;
}

/**
 * Informação mínima de um artefato auxiliar já enviado, persistida no UploadState.
 *
 * Tipo definido em shared/types para evitar dependência circular com main/artifact-uploader.
 * Espelha os campos essenciais de ArtifactUploadResult necessários para retomada.
 */
export interface CompletedArtifactInfo {
  /** Tipo do artefato */
  type: 'mhtml' | 'forensic_log' | 'thumbnail' | 'tls_certificates' | 'favicon';
  /** Chave S3 retornada pelo presign */
  objectKey: string;
  /** Content-Type do artefato */
  contentType: string;
  /** Tamanho em bytes */
  sizeBytes: number;
  /** SHA-256 do artefato (hex) */
  sha256: string;
  /** Se o upload foi bem-sucedido */
  success: boolean;
}

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface FailedPart {
  partNumber: number;
  attempts: number;
  lastError: string;
}

// ─── Pacote de Captura ──────────────────────────────────────────

/** Pacote completo de uma captura para upload */
export interface CapturePackage {
  captureFile: string;
  htmlFiles: string[];
  merkleTree: MerkleTree;
  forensicLog: ForensicLogEntry[];
  metadata: CaptureMetadata;
  polygonTxHash?: string;
  /** Caminho do relatório de certificados TLS coletados durante a captura */
  tlsCertificatesFile?: string;
  /** Hash SHA-256 do relatório de certificados TLS */
  tlsCertificatesHash?: string;
  /**
   * Seleção de frames do vídeo feita pelo usuário na PreviewPage.
   * Opcional para retrocompatibilidade com screenshots e capturas antigas sem seleção de frames.
   * Quando presente, o backend e o ECS utilizam os timestamps selecionados para extração de frames.
   */
  frameSelection?: FrameSelectionPayload;
  /**
   * Contexto forense enriquecido coletado no início da sessão (ISO 27037 §7.1).
   * Inclui dados de rede, geolocalização, dispositivo, NTP e integridade.
   * Opcional para retrocompatibilidade com capturas anteriores à implementação.
   */
  enrichedContext?: EnrichedSessionContext;
}

// ─── Scanner de Processos ───────────────────────────────────────

/** Resultado da varredura de processos */
export interface ScanResult {
  clean: boolean;
  detectedProcesses: DetectedProcess[];
}

export interface DetectedProcess {
  name: string;
  pid: number;
  category: 'screen_recorder' | 'virtual_cam' | 'debugger' | 'injector';
  platform: 'windows' | 'macos' | 'linux';
  /** Hash SHA-256 do executável detectado (hex), ou undefined se inacessível */
  executableHash?: string;
  /** Resultado da verificação de codesign (macOS): true/false ou null em timeout/não aplicável */
  codesignValid?: boolean | null;
}

// ─── Certificate Pinning ────────────────────────────────────────

/** Lista de pins de certificados */
export interface PinList {
  pins: CertificatePin[];
  signature: string;
  expiresAt: number;
  source: 'embedded' | 'remote';
}

export interface CertificatePin {
  hostname: string;
  sha256Fingerprints: string[];
}

// ─── Status de Captura ──────────────────────────────────────────

export type CaptureStatus =
  | 'idle'
  | 'pre_capture'
  | 'pisa_running'
  | 'pisa_failed'
  | 'capturing'
  | 'recording'
  | 'recording_paused'
  | 'processing_hash'
  | 'registering_polygon'
  | 'preview'
  | 'uploading'
  | 'upload_failed'
  | 'certification_pending'
  | 'completed'
  | 'rejected';

/**
 * Configuração para iniciar uma captura.
 *
 * No modo 'web' (padrão), `url` é obrigatório.
 * No modo 'whatsapp_desktop', `url` é opcional (não há URL para capturar)
 * e `captureType` é fixo como 'video'.
 */
export interface CaptureConfig {
  /** URL alvo da captura. Obrigatório no modo 'web', opcional no modo 'whatsapp_desktop'. */
  url?: string;
  captureType: CaptureType;
  /** Modo de captura: 'web' (padrão) ou 'whatsapp_desktop'. */
  captureMode?: 'web' | 'whatsapp_desktop';
}

/** Resultado de autenticação */
export interface AuthResult {
  success: boolean;
  token?: SessionToken;
  error?: string;
}

/** Resultado de uma captura */
export interface CaptureResult {
  captureId: string;
  merkleRoot: string;
  polygonTxHash?: string;
  /** Duração do vídeo em segundos (apenas para capturas de vídeo) */
  videoDurationSeconds?: number;
  /** Histórico de navegação durante a captura (URLs visitadas em ordem) */
  navigationHistory?: NavigationEntry[];
}

/** Entrada no histórico de navegação durante a captura */
export interface NavigationEntry {
  /** URL visitada */
  url: string;
  /** Título da página */
  pageTitle?: string;
  /** Timestamp UTC da navegação (ISO 8601) */
  capturedAt: string;
  /** Índice sequencial (0 = URL inicial) */
  index: number;
  /** Thumbnail da página em base64 (data:image/png;base64,...) */
  thumbnail?: string;
}

// ─── Seleção de Frames (timestamps no vídeo) ────────────────────

/**
 * Modo de extração de frames.
 * - automatic: Frames extraídos a cada 15 segundos (padrão)
 * - manual: Frames selecionados manualmente pelo usuário
 * - hybrid: Combinação de automático + manual
 */
export type FrameExtractionMode = 'automatic' | 'manual' | 'hybrid';

/**
 * Frame selecionado — representa um timestamp marcado no vídeo.
 * O backend extrai o frame real do vídeo usando este timestamp.
 * Compatível com o formato do your-app-domain.example.com.
 */
export interface SelectedFrame {
  /** ID único do frame (UUID) */
  id: string;
  /** Timestamp em segundos no vídeo */
  timestamp: number;
  /** Momento da seleção (ISO 8601) */
  selectedAt: string;
  /** Quem selecionou (userId) */
  selectedBy: string;
  /** Motivo opcional da seleção */
  reason?: string;
  /** Se é um frame gerado automaticamente */
  isAutomatic: boolean;
}

/** Limites para seleção de frames */
export interface FrameSelectionLimits {
  /** Máximo de frames selecionáveis */
  maxFrames: number;
  /** Intervalo mínimo entre frames em segundos */
  minIntervalSeconds: number;
}

/** Limites padrão: até 100 frames, mínimo 0.5s entre eles */
export const DEFAULT_FRAME_LIMITS: FrameSelectionLimits = {
  maxFrames: 100,
  minIntervalSeconds: 0.5,
};

/** Intervalo padrão para extração automática (em segundos) */
export const AUTO_FRAME_INTERVAL_SECONDS = 15;

/**
 * Payload enviado ao backend na aprovação da captura.
 * Contém os timestamps selecionados para extração de frames.
 */
export interface FrameSelectionPayload {
  extractionMode: FrameExtractionMode;
  selectedTimestamps: number[];
  selectionMetadata: Array<{
    timestamp: number;
    selectedAt: string;
    selectedBy: string;
    isAutomatic: boolean;
    reason?: string;
  }>;
  /** Hash SHA-256 do array de timestamps para verificação de integridade */
  timestampsHash: string;
}

/** Informações de atualização */
export interface UpdateInfo {
  version: string;
  releaseDate: string;
  releaseNotes?: string;
  mandatory: boolean;
}

/** Resultado do preview de URL (screenshot + favicon via BrowserWindow oculto) */
export interface UrlPreviewResult {
  /** Screenshot da parte visível em base64 (data:image/png;base64,...) */
  screenshot: string;
  /** Favicon em base64 ou URL externa */
  favicon: string | null;
  /** Título da página */
  title: string;
  /** URL final após redirecionamentos */
  finalUrl: string;
}

/** Resultado de upload */
export interface UploadResult {
  success: boolean;
  error?: string;
}

// ─── Screenshot Fullpage Forense ────────────────────────────────

/**
 * Elemento DOM removido/ocultado durante a captura forense.
 * Cada modificação é registrada para auditoria e integridade.
 */
export interface ForensicDOMModification {
  /** Seletor CSS único do elemento */
  selector: string;
  /** Tag HTML do elemento (ex: 'div', 'header', 'button') */
  tagName: string;
  /** Classes CSS do elemento */
  classNames: string[];
  /** ID do elemento (se existir) */
  elementId: string | null;
  /** Categoria da remoção */
  category: 'fixed_header' | 'fixed_footer' | 'sticky_element' | 'chat_widget' | 'cookie_banner' | 'floating_button' | 'overlay' | 'other';
  /** Ação aplicada */
  action: 'hidden' | 'repositioned';
  /** Posição CSS original (position, top, left, etc.) */
  originalStyles: Record<string, string>;
  /** Dimensões do elemento (width x height) */
  dimensions: { width: number; height: number };
  /** Posição na página (offsetTop, offsetLeft) */
  position: { top: number; left: number };
  /** Texto visível do elemento (truncado em 200 chars) */
  visibleText: string;
  /** Timestamp UTC da modificação */
  timestamp: string;
}

/**
 * Segmento capturado durante a captura fullpage.
 * Cada segmento corresponde a uma posição de scroll.
 */
export interface CaptureSegment {
  /** Índice do segmento (0 = topo) */
  index: number;
  /** Posição Y do scroll em pixels */
  scrollY: number;
  /** Altura capturada em pixels */
  height: number;
  /** Caminho do arquivo PNG do segmento */
  filePath: string;
  /** Hash SHA-256 do segmento */
  hash: string;
  /** Novos elementos detectados após scroll (lazy loading) */
  newElementsLoaded: number;
  /** Tempo de espera por lazy loading em ms */
  lazyLoadWaitMs: number;
}

/** Progresso da captura fullpage enviado ao renderer */
export interface ScreenshotProgress {
  /** Fase atual */
  phase: 'dom_analysis' | 'dom_cleanup' | 'dom_serialization' | 'preserving_html' | 'downloading_assets' | 'capturing_thumbnail' | 'preloading_content' | 'capturing_fullpage' | 'scrolling' | 'capturing_segment' | 'waiting_lazy_load' | 'stitching' | 'hashing' | 'integrity_verification' | 'complete';
  /** Segmento atual (durante captura) */
  currentSegment?: number;
  /** Total de segmentos estimados */
  totalSegments?: number;
  /** Mensagem descritiva */
  message: string;
}

/** Resultado completo da captura fullpage forense */
export interface FullpageScreenshotResult extends CaptureResult {
  /** Caminho do PNG final (fullpage stitched) */
  fullpagePath: string;
  /** Caminho do MHTML da página (HTML completo preservado antes da captura) */
  mhtmlPath: string;
  /** Hash SHA-256 do PNG fullpage */
  fullpageHash: string;
  /** Hash SHA-256 do MHTML */
  mhtmlHash: string;
  /** Segmentos individuais capturados */
  segments: CaptureSegment[];
  /** Elementos DOM modificados (registro forense) */
  domModifications: ForensicDOMModification[];
  /** Resolução total da imagem fullpage */
  resolution: { width: number; height: number };
  /** Tamanho total em bytes do PNG fullpage */
  fileSizeBytes: number;
  /** Altura total da página em pixels */
  totalPageHeight: number;
  /** Tempo total da captura em ms */
  captureTimeMs: number;
  /** Caminho do thumbnail do viewport visível (PNG ~250px largura) */
  thumbnailPath: string;
  /** Hash SHA-256 do thumbnail */
  thumbnailHash: string;
  /** Favicon da página em base64 (data:image/...) ou null se indisponível */
  favicon: string | null;
  /** Caminho do favicon salvo em disco (PNG/ICO) ou null */
  faviconPath: string | null;
  /** Hash SHA-256 do favicon ou null */
  faviconHash: string | null;
  /** Hash SHA-256 do DOM serializado antes de qualquer modificação (ISO 27037) */
  domOriginalHash: string;
  /** Resultado da verificação de integridade pós-escrita (ISO 27037 §7.1.3) */
  integrityVerified: boolean;
}

// ─── Interfaces Compartilhadas de Dependências ──────────────────

/**
 * Interface unificada do ForensicLogger para injeção de dependências.
 *
 * Superconjunto de todos os métodos utilizados pelos módulos:
 * video-capture, screenshot-capture, lockdown-manager, pisa-engine,
 * blockchain-client e ipc-handlers.
 *
 * @see Requisitos 1.25, 2.25 — Interface única compartilhada
 */
export interface IForensicLogger {
  /** Registra evento genérico no log forense */
  logEvent(type: ForensicLogEntry['type'] | string, data: ForensicLogEntry['data'] | Record<string, unknown>): void;
  /** Registra download de HTML/MHTML no log forense */
  logHtmlDownload(data: Omit<HtmlDownloadLog, 'timestampUTC'>): void;
  /** Calcula hash SHA-256 do log forense serializado */
  getLogHash(): Promise<string>;
  /** Inicia nova sessão de log forense */
  startSession(sessionId: string): void;
  /** Finaliza sessão e retorna entradas */
  finalize(): ForensicLogEntry[];
  /** Retorna cópia das entradas sem finalizar */
  getEntries(): ForensicLogEntry[];
}

/**
 * Interface unificada do HashWorker para injeção de dependências.
 *
 * Superconjunto de todos os métodos utilizados pelos módulos:
 * video-capture, screenshot-capture, lockdown-manager, pisa-engine.
 *
 * @see Requisitos 1.26, 2.26 — Interface única compartilhada
 */
export interface IHashWorker {
  /** Calcula SHA-256 de arquivo via streaming (sem carregar em memória) */
  hashFile(filePath: string): Promise<string>;
  /** Calcula SHA-256 de string UTF-8 */
  hashString(data: string): Promise<string>;
  /** Calcula SHA-256 de Buffer */
  hashBuffer(data: Buffer): Promise<string>;
  /** Encerra worker thread e libera recursos */
  terminate(): Promise<void>;
}

/**
 * Resultado tipado para handlers IPC.
 *
 * Permite ao renderer distinguir sucesso de erro com código e mensagem.
 *
 * @see Requisitos 1.24, 1.27, 2.24, 2.27
 */
export interface IpcResult<T = unknown> {
  /** Indica se a operação foi bem-sucedida */
  success: boolean;
  /** Dados retornados em caso de sucesso */
  data?: T;
  /** Detalhes do erro em caso de falha */
  error?: {
    /** Código identificador do erro (ex: 'CAPTURE_FAILED', 'NOT_IMPLEMENTED') */
    code: string;
    /** Mensagem descritiva do erro */
    message: string;
  };
}
