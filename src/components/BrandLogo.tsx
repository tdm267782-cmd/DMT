interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function BrandLogo({ size = 'md', className = '' }: BrandLogoProps) {
  const dimensions =
    size === 'sm'
      ? 'w-9 h-9 rounded-lg'
      : size === 'lg'
        ? 'w-24 h-24 rounded-2xl'
        : 'w-14 h-14 rounded-xl';

  return (
    <div
      className={`${dimensions} bg-[#050505] border border-[#B91C1C]/40 shadow-[0_0_24px_-6px_rgba(185,28,28,0.45)] p-0.5 flex items-center justify-center shrink-0 overflow-hidden ${className}`}
    >
      <img
        src="/assets/aistudio/image_57aafede.png"
        alt="Dark Monastalks official shield emblem"
        referrerPolicy="no-referrer"
        className="w-full h-full object-contain select-none"
      />
    </div>
  );
}
