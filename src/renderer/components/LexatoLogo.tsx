/**
 * Logo da Lexato em SVG.
 * Versão vetorial para uso no desktop app.
 */
import React from 'react';

interface LexatoLogoProps {
  className?: string;
  variant?: 'full' | 'icon';
}

export function LexatoLogo({ className = '', variant = 'full' }: LexatoLogoProps): React.JSX.Element {
  if (variant === 'icon') {
    return (
      <svg className={className} viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="logoGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#3B82F6" />
            <stop offset="100%" stopColor="#8B5CF6" />
          </linearGradient>
        </defs>
        <rect width="100" height="100" rx="20" fill="url(#logoGradient)" />
        <path d="M25 70V30h8v32h20v8H25z" fill="white" />
        <circle cx="70" cy="50" r="8" fill="white" fillOpacity="0.9" />
        <circle cx="70" cy="50" r="4" fill="url(#logoGradient)" />
      </svg>
    );
  }

  return (
    <svg className={className} viewBox="0 0 200 50" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="textGradient" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#3B82F6" />
          <stop offset="100%" stopColor="#8B5CF6" />
        </linearGradient>
      </defs>
      <text x="0" y="38" fontFamily="system-ui, -apple-system, sans-serif" fontSize="40" fontWeight="700" fill="url(#textGradient)">
        LEXATO
      </text>
    </svg>
  );
}
