/**
 * Tooltip — Wrapper sobre @radix-ui/react-tooltip (mesmo usado pelo @lexato/ui).
 * Mantém a API simples usada nos componentes do desktop.
 * Suporta exibição de atalhos de teclado formatados por plataforma.
 */
import React from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';

interface TooltipProps {
  text: string;
  children: React.ReactNode;
  position?: 'top' | 'bottom' | 'left' | 'right';
  /** Atalho de teclado a exibir (ex: 'Ctrl+Z', 'Alt+Left') */
  shortcut?: string;
}

/**
 * Detecta a plataforma do usuário a partir do navegador.
 * Usa `navigator.platform` com fallback para `navigator.userAgent`.
 *
 * @returns Plataforma detectada: 'mac', 'win' ou 'linux'
 */
export function detectPlatform(): 'mac' | 'win' | 'linux' {
  // Tenta navigator.platform primeiro (mais confiável quando disponível)
  if (typeof navigator !== 'undefined' && navigator.platform) {
    if (navigator.platform.startsWith('Mac')) return 'mac';
    if (navigator.platform.startsWith('Win')) return 'win';
  }

  // Fallback para navigator.userAgent
  if (typeof navigator !== 'undefined' && navigator.userAgent) {
    if (navigator.userAgent.includes('Mac')) return 'mac';
    if (navigator.userAgent.includes('Win')) return 'win';
  }

  return 'linux';
}

/**
 * Formata atalho de teclado para o sistema operacional especificado.
 * Substitui 'Ctrl' por 'Cmd' no macOS, 'Meta' por 'Cmd' no macOS.
 * Mantém inalterado em Windows/Linux.
 * Retorna array de teclas individuais para renderização com estilo kbd.
 *
 * @param shortcut - Atalho no formato canônico (ex: 'Ctrl+Shift+Z', 'Alt+Left')
 * @param platform - Plataforma alvo: 'mac', 'win' ou 'linux'
 * @returns Array de teclas individuais formatadas para a plataforma
 */
export function formatShortcutForOS(
  shortcut: string,
  platform: 'mac' | 'win' | 'linux',
): string[] {
  const keys = shortcut.split('+').map((key) => key.trim());

  if (platform === 'mac') {
    return keys.map((key) => {
      if (key === 'Ctrl') return 'Cmd';
      if (key === 'Meta') return 'Cmd';
      return key;
    });
  }

  return keys;
}

export default function Tooltip({ text, children, position = 'top', shortcut }: TooltipProps): React.JSX.Element {
  const formattedKeys = shortcut ? formatShortcutForOS(shortcut, detectPlatform()) : null;

  return (
    <TooltipPrimitive.Provider delayDuration={200}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>
          <span className="inline-flex">{children}</span>
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={position}
            sideOffset={8}
            className="z-50 px-3 py-2 rounded-lg bg-[#1a1a1f]/95 border border-white/10 text-[11px] text-white/70 leading-relaxed whitespace-normal max-w-[240px] w-max shadow-xl backdrop-blur-sm animate-in fade-in-0 zoom-in-95"
          >
            <span className="inline-flex items-center gap-2">
              <span>{text}</span>
              {formattedKeys && formattedKeys.length > 0 && (
                <span className="inline-flex items-center gap-1">
                  {formattedKeys.map((key, index) => (
                    <React.Fragment key={index}>
                      {index > 0 && <span className="text-white/30">+</span>}
                      <kbd className="bg-white/[0.08] rounded px-1.5 py-0.5 text-[10px] font-mono text-white/50">
                        {key}
                      </kbd>
                    </React.Fragment>
                  ))}
                </span>
              )}
            </span>
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
