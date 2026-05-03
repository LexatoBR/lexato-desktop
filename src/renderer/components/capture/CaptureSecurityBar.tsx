/**
 * CaptureSecurityBar — Barra superior com informações de segurança e metadados da sessão.
 *
 * Exibe: identificação Lexato, encriptação, IP com bandeira do país,
 * status operacional, hash da sessão, modo de captura e responsável.
 *
 * Melhorias de UX:
 * - Fontes de 10px para 11px para legibilidade
 * - Latência removida (pouco útil para o usuário)
 * - Status OPERACIONAL com fundo sutil para destaque
 * - Informações agrupadas de forma mais limpa
 */
import React, { useMemo, useState, useEffect } from 'react';
import Tooltip from '../Tooltip';
import lexatoLogo from '../../assets/lexato-logo.svg';

interface Props {
  isLockdownActive: boolean;
  /** Nome do usuário responsável pela captura */
  userName: string | null;
  /** Email do usuário */
  userEmail: string;
  /** URL alvo da captura */
  targetUrl: string;
  /** Tipo de captura */
  captureType: 'screenshot' | 'video' | null;
  /** Timestamp de início da sessão */
  sessionStartTime: Date;
}

/** Gera hash curto simulado a partir de uma string (para exibição visual) */
function shortHash(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    const char = input.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash |= 0;
  }
  return Math.abs(hash).toString(16).toUpperCase().padStart(7, '0').slice(0, 7);
}

/** Gera hash longo (14 chars) para exibição no tooltip */
function longHash(input: string): string {
  let h1 = 0;
  let h2 = 5381;
  for (let i = 0; i < input.length; i++) {
    const char = input.charCodeAt(i);
    h1 = ((h1 << 5) - h1) + char;
    h1 |= 0;
    h2 = ((h2 << 5) + h2) + char;
    h2 |= 0;
  }
  return (Math.abs(h1).toString(16) + Math.abs(h2).toString(16)).toUpperCase().padStart(14, '0').slice(0, 14);
}

/**
 * Converte código de país ISO 3166-1 alpha-2 em emoji de bandeira.
 * Ex: "BR" -> "🇧🇷", "US" -> "🇺🇸"
 */
function countryCodeToFlag(code: string): string {
  const upper = code.toUpperCase();
  if (upper.length !== 2) return '';
  const offset = 0x1F1E6 - 65;
  return String.fromCodePoint(upper.charCodeAt(0) + offset, upper.charCodeAt(1) + offset);
}

/**
 * Detecta o código do país a partir do locale do sistema.
 * Retorna código ISO 3166-1 alpha-2 (ex: "BR", "US", "PT").
 */
function detectCountryFromLocale(): string {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    const parts = locale.split('-');
    if (parts.length >= 2) {
      const country = parts[parts.length - 1].toUpperCase();
      if (country.length === 2) return country;
    }
  } catch { /* fallback */ }
  return 'BR';
}

/** Mapa de códigos de país para nomes em pt-BR */
const COUNTRY_NAMES: Record<string, string> = {
  BR: 'Brasil', US: 'Estados Unidos', PT: 'Portugal', AR: 'Argentina',
  CL: 'Chile', CO: 'Colômbia', MX: 'México', UY: 'Uruguai',
  PY: 'Paraguai', PE: 'Peru', DE: 'Alemanha', FR: 'França',
  ES: 'Espanha', IT: 'Itália', GB: 'Reino Unido', JP: 'Japão',
  CN: 'China', CA: 'Canadá',
};

export default function CaptureSecurityBar({
  isLockdownActive,
  userName,
  userEmail,
  targetUrl,
  captureType,
  sessionStartTime,
}: Props): React.JSX.Element {
  // Hash da sessão baseado em dados da captura
  const hashSeed = useMemo(() => {
    return `${userEmail}-${targetUrl}-${sessionStartTime.toISOString()}`;
  }, [userEmail, targetUrl, sessionStartTime]);

  const sessionHash = useMemo(() => shortHash(hashSeed), [hashSeed]);
  const fullSessionHash = useMemo(() => longHash(hashSeed), [hashSeed]);

  // IP de origem real — obtido via main process
  const [publicIp, setPublicIp] = useState<string>('Obtendo...');

  useEffect(() => {
    if (typeof window.lexatoAPI?.ip?.resolve !== 'function') {
      fetch('https://api.ipify.org?format=text')
        .then((res) => res.text())
        .then((ip) => setPublicIp(ip.trim()))
        .catch(() => setPublicIp('Indisponível'));
      return;
    }

    window.lexatoAPI.ip.resolve()
      .then((info) => setPublicIp(info.publicIp))
      .catch(() => setPublicIp('Indisponível'));
  }, []);

  const countryCode = useMemo(() => detectCountryFromLocale(), []);
  const countryFlag = useMemo(() => countryCodeToFlag(countryCode), [countryCode]);
  const countryName = COUNTRY_NAMES[countryCode] ?? countryCode;

  const displayName = userName || userEmail || 'Usuário';
  const tooltipName = userName && userEmail
    ? `${userName}\n${userEmail}`
    : userName || userEmail || 'Usuário não identificado';

  const captureLabel = captureType === 'video' ? 'Navegação' : 'Um clique';

  // Data/hora formatada
  const [currentTime, setCurrentTime] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const formattedTime = useMemo(() => {
    return currentTime.toLocaleString('pt-BR', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  }, [currentTime]);

  return (
    <div
      className="flex items-center justify-between bg-[#08080a]/95 border-b border-white/[0.04] shrink-0 select-none"
      style={{ height: 40, paddingLeft: 80, paddingRight: 16, WebkitAppRegion: 'drag' } as React.CSSProperties}
      role="banner"
    >
      {/* Lado esquerdo — identificação e segurança */}
      <div className="flex items-center gap-2.5" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <img src={lexatoLogo} alt="Lexato" className="h-4 w-auto" />

        <div className="h-3.5 w-px bg-white/[0.06]" aria-hidden="true" />

        <Tooltip text="Toda comunicação é encriptada com AES-256" position="bottom">
          <div className="flex items-center gap-1.5 cursor-help">
            <svg className="h-3 w-3 text-emerald-400/80" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            <span className="text-[11px] text-white/60">Encriptado</span>
          </div>
        </Tooltip>

        <div className="h-3.5 w-px bg-white/[0.06]" aria-hidden="true" />

        <Tooltip text={`IP de origem: ${publicIp} — ${countryFlag} ${countryName}`} position="bottom">
          <div className="flex items-center gap-1.5 cursor-help">
            <span className="text-[12px] leading-none" aria-label={`Bandeira: ${countryName}`}>{countryFlag}</span>
            <span className="text-[11px] text-white/50">{publicIp}</span>
          </div>
        </Tooltip>

        <div className="h-3.5 w-px bg-white/[0.06]" aria-hidden="true" />

        {/* Status operacional — com fundo sutil para destaque */}
        <Tooltip text={isLockdownActive ? 'Modo Lockdown ativo — ambiente protegido contra interferências' : 'Aguardando ativação do Modo Lockdown'} position="bottom">
          <div className={`flex items-center gap-1.5 px-2 py-0.5 rounded-md cursor-help ${
            isLockdownActive ? 'bg-emerald-500/[0.08]' : 'bg-amber-500/[0.08]'
          }`}>
            <div className={`w-1.5 h-1.5 rounded-full ${isLockdownActive ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`} aria-hidden="true" />
            <span className={`text-[11px] font-semibold tracking-wide ${isLockdownActive ? 'text-emerald-400/90' : 'text-amber-400/90'}`}>
              {isLockdownActive ? 'PROTEGIDO' : 'PREPARANDO'}
            </span>
          </div>
        </Tooltip>
      </div>

      {/* Lado direito — metadados da sessão */}
      <div className="flex items-center gap-2.5" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        {/* Tipo de captura */}
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-white/40">Modo:</span>
          <span className="text-[11px] text-emerald-400/90 font-semibold">{captureLabel}</span>
        </div>

        <div className="h-3.5 w-px bg-white/[0.06]" aria-hidden="true" />

        {/* Responsável */}
        <Tooltip text={`Responsável: ${tooltipName}`} position="bottom">
          <div className="flex items-center gap-1.5 cursor-help">
            <svg className="h-3 w-3 text-white/40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" />
            </svg>
            <span className="text-[11px] text-white/60 max-w-[140px] truncate">{displayName}</span>
          </div>
        </Tooltip>

        <div className="h-3.5 w-px bg-white/[0.06]" aria-hidden="true" />

        {/* Hash da sessão */}
        <Tooltip text={`Hash da sessão: ${fullSessionHash}`} position="bottom">
          <div className="flex items-center gap-1.5 cursor-help">
            <span className="text-[11px] text-white/40">HASH</span>
            <span className="text-[11px] font-mono text-emerald-400/80 tracking-tight">{sessionHash}</span>
          </div>
        </Tooltip>

        <div className="h-3.5 w-px bg-white/[0.06]" aria-hidden="true" />

        {/* Data/hora atual */}
        <span className="text-[11px] text-white/40 tabular-nums">{formattedTime}</span>
      </div>
    </div>
  );
}
