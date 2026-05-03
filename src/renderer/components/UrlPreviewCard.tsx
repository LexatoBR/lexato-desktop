/**
 * UrlPreviewCard — Card de preview da URL capturada via BrowserWindow oculto.
 * Só renderiza quando o screenshot foi obtido com sucesso.
 */
import React from 'react';
import { Globe as GlobeIcon } from 'lucide-react';

interface PreviewData {
  screenshot: string;
  favicon: string | null;
  title: string;
  finalUrl: string;
}

interface UrlPreviewCardProps {
  preview: PreviewData;
}

function extractDomain(url: string): string {
  try { return new URL(url.trim()).hostname; } catch { return ''; }
}

export default function UrlPreviewCard({ preview }: UrlPreviewCardProps): React.JSX.Element {
  return (
    <div className="sticky top-8 rounded-2xl bg-white/[0.02] border border-white/[0.06] backdrop-blur-xl p-5 flex flex-col">
      <div className="flex items-center gap-2 mb-4">
        <GlobeIcon className="h-4 w-4 text-emerald-400/50" />
        <span className="text-xs font-medium text-emerald-400/40 uppercase tracking-wider">Preview</span>
      </div>

      {/* Mini browser mockup */}
      <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] overflow-hidden flex flex-col">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-white/[0.06] bg-white/[0.02]">
          <div className="flex gap-1.5" aria-hidden="true">
            <div className="w-2 h-2 rounded-full bg-emerald-400/15" />
            <div className="w-2 h-2 rounded-full bg-emerald-400/10" />
            <div className="w-2 h-2 rounded-full bg-emerald-400/10" />
          </div>
          <div className="flex-1 flex items-center gap-2 px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/[0.06]">
            {preview.favicon && (
              <img src={preview.favicon} alt="" className="w-3.5 h-3.5 rounded-sm"
                onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
            )}
            <span className="text-[10px] text-white/50 truncate font-mono">{extractDomain(preview.finalUrl)}</span>
          </div>
        </div>
        <div className="overflow-hidden max-h-[360px]">
          <img src={preview.screenshot} alt={`Preview de ${preview.title}`}
            className="w-full object-cover object-top" />
        </div>
      </div>

      {/* Título */}
      <div className="mt-3 flex items-center gap-2">
        {preview.favicon && (
          <img src={preview.favicon} alt="" className="w-4 h-4 rounded-sm"
            onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
        )}
        <p className="text-xs text-white/50 truncate">{preview.title}</p>
      </div>
    </div>
  );
}
