/**
 * PreviewPageSkeleton — Layout skeleton que simula a estrutura da PreviewPage.
 *
 * Exibido enquanto `captureResult` é `null` (dados carregando).
 * Simula: área de mídia (imagem/vídeo 16:9), metadados na sidebar
 * e botões de ação.
 *
 * Usa o componente `Skeleton` existente com variantes `text`, `rect` e `circle`.
 * Animação `anim-skeleton` (skeleton-pulse 1.5s) aplicada automaticamente pelo Skeleton.
 *
 * Valida: Requisitos 4.3, 4.4
 */
import React from 'react';
import { Skeleton } from '../ui/Skeleton';

/**
 * Placeholder animado que replica o layout da PreviewPage durante carregamento.
 *
 * @returns Elemento JSX decorativo com skeletons posicionados.
 */
export function PreviewPageSkeleton(): React.JSX.Element {
  return (
    <div className="h-screen flex bg-background text-foreground overflow-hidden" aria-hidden="true" role="presentation">
      {/* Área principal — placeholder de mídia */}
      <main className="flex-1 relative flex flex-col overflow-hidden min-w-0">
        {/* Header skeleton */}
        <div className="px-4 py-2.5 border-b border-white/[0.06] flex items-center gap-3 shrink-0" style={{ paddingLeft: 80 }}>
          <Skeleton variant="rect" width={72} height={24} />
          <div className="h-4 w-px bg-white/10" />
          <Skeleton variant="text" width={140} height={16} />
        </div>

        {/* Placeholder de imagem/vídeo — aspect ratio 16:9 */}
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-4xl" aria-hidden="true" role="presentation">
            <Skeleton variant="rect" className="w-full aspect-video" />
          </div>
        </div>
      </main>

      {/* Sidebar direita — metadados e ações */}
      <aside className="w-80 shrink-0 h-screen bg-card border-l border-white/[0.06] flex flex-col overflow-hidden" aria-hidden="true" role="presentation">
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {/* Skeleton — 5 linhas de metadados */}
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-start gap-3 py-2">
              <Skeleton variant="circle" width={14} height={14} />
              <div className="flex-1 space-y-1.5">
                <Skeleton variant="text" width="40%" />
                <Skeleton variant="text" width={`${60 + (i % 3) * 10}%`} />
              </div>
            </div>
          ))}
        </div>

        {/* Botões de ação skeleton */}
        <div className="p-4 border-t border-white/[0.06] space-y-3" aria-hidden="true" role="presentation">
          <Skeleton variant="rect" className="w-full h-11 rounded-xl" />
          <Skeleton variant="rect" className="w-full h-11 rounded-xl" />
        </div>
      </aside>
    </div>
  );
}
