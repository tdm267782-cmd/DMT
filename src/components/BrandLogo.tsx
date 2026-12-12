import { useEffect, useState } from 'react';

const DEFAULT_LOGO_URL = '/assets/aistudio/logo.webp';
const FALLBACK_LOGO_URL = '/assets/aistudio/image_57aafede.png';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  logoUrl?: string;
  alt?: string;
  className?: string;
}

function resolveSafeLogoUrl(raw?: string): string {
  if (!raw) return DEFAULT_LOGO_URL;
  const trimmed = raw.trim();
  if (trimmed === FALLBACK_LOGO_URL) return DEFAULT_LOGO_URL;
  if (trimmed.startsWith('/') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  return DEFAULT_LOGO_URL;
}

export function BrandLogo({
  size = 'md',
  logoUrl,
  alt = 'Dark Monastalks official shield emblem',
  className = '',
}: BrandLogoProps) {
  const safeSrc = resolveSafeLogoUrl(logoUrl);
  const [src, setSrc] = useState(safeSrc);

  useEffect(() => {
    setSrc(safeSrc);
  }, [safeSrc]);

  const dimensions =
    size === 'sm'
      ? 'w-9 h-9 rounded-lg'
      : size === 'lg'
        ? 'w-24 h-24 rounded-2xl'
        : 'w-14 h-14 rounded-xl';

  const pixelSize = size === 'sm' ? 36 : size === 'lg' ? 96 : 56;

  return (
    <div
      className={`${dimensions} bg-[#050505] border border-[#B91C1C]/40 shadow-[0_0_24px_-6px_rgba(185,28,28,0.45)] p-0.5 flex items-center justify-center shrink-0 overflow-hidden ${className}`}
    >
      <img
        src={src}
        alt={alt}
        width={pixelSize}
        height={pixelSize}
        decoding="async"
        fetchPriority="high"
        referrerPolicy="no-referrer"
        onError={() => {
          if (src === DEFAULT_LOGO_URL) {
            setSrc(FALLBACK_LOGO_URL);
          } else if (src !== FALLBACK_LOGO_URL) {
            setSrc(DEFAULT_LOGO_URL);
          }
        }}
        className="w-full h-full object-contain select-none"
      />
    </div>
  );
}
