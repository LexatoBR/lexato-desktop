/**
 * ConnectivityBanner — Banner de aviso de perda de conexão.
 *
 * Exibe um banner fixo abaixo da drag-region quando o status de
 * conectividade não é 'online'. Ao reconectar, dispara toast de
 * sucesso via Sonner e oculta o banner com animação slide-up.
 *
 * @see Requisitos 12.1, 12.2
 */
import React, { useEffect, useRef, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { toast } from 'sonner';
import {
  useConnectivityStore,
  type ConnectivityStatus,
} from '../stores/connectivity-store';

/**
 * Banner de conectividade com animação de entrada/saída.
 *
 * - Offline/reconnecting: slide-down 300ms, fundo warning/10, borda warning/20
 * - Reconexão (offline/reconnecting -> online): toast.success + slide-up 300ms
 * - Posicionado abaixo da drag-region (top: 38px)
 */
export function ConnectivityBanner(): React.JSX.Element | null {
  const status = useConnectivityStore((s) => s.status);
  const prevStatusRef = useRef<ConnectivityStatus>(status);
  const [visible, setVisible] = useState(status !== 'online');
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;

    if (status !== 'online') {
      // Ficou offline ou reconnecting — mostrar banner
      setExiting(false);
      setVisible(true);
      return;
    }

    // Transição para online
    if (prev !== 'online' && prev !== undefined) {
      // Reconexão detectada — toast + animação de saída
      toast.success('Conexão restabelecida');
      setExiting(true);

      const timer = setTimeout(() => {
        setVisible(false);
        setExiting(false);
      }, 300);

      return () => clearTimeout(timer);
    }

    // Já estava online — garantir banner oculto
    setVisible(false);
    setExiting(false);
  }, [status]);

  if (!visible) return null;

  return (
    <div
      role="alert"
      aria-live="polite"
      className={`fixed left-0 right-0 z-50 flex items-center justify-center gap-2 px-4 py-2 bg-warning/10 border-b border-warning/20 text-warning text-sm ${
        exiting ? 'anim-slide-up-exit' : 'anim-slide-down'
      }`}
      style={{ top: 38 }}
    >
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Sem conexão com a internet</span>
    </div>
  );
}
