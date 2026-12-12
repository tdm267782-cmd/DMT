import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';

interface HeartLikeButtonProps {
  isLiked: boolean;
  count: number;
  disabled?: boolean;
  onClick: () => void;
}

interface BurstParticle {
  id: number;
  kind: 'heart' | 'sparkle' | 'dot';
  tx: string;
  ty: string;
  rot: string;
  color: string;
  size: number;
  delay: string;
}

const BURST_PARTICLES: BurstParticle[] = [
  { id: 1, kind: 'heart', tx: '-15px', ty: '-17px', rot: '-22deg', color: '#EC4899', size: 8, delay: '20ms' },
  { id: 2, kind: 'sparkle', tx: '0px', ty: '-21px', rot: '15deg', color: '#F472B6', size: 9, delay: '0ms' },
  { id: 3, kind: 'heart', tx: '15px', ty: '-16px', rot: '24deg', color: '#EF4444', size: 8, delay: '35ms' },
  { id: 4, kind: 'dot', tx: '-19px', ty: '-1px', rot: '0deg', color: '#FB7185', size: 4, delay: '25ms' },
  { id: 5, kind: 'sparkle', tx: '19px', ty: '-1px', rot: '-18deg', color: '#F87171', size: 8, delay: '15ms' },
  { id: 6, kind: 'dot', tx: '-13px', ty: '14px', rot: '0deg', color: '#EC4899', size: 4, delay: '45ms' },
  { id: 7, kind: 'heart', tx: '13px', ty: '14px', rot: '18deg', color: '#DC2626', size: 7, delay: '30ms' },
  { id: 8, kind: 'sparkle', tx: '0px', ty: '18px', rot: '30deg', color: '#F43F5E', size: 7, delay: '40ms' },
];

export function HeartLikeButton({
  isLiked,
  count,
  disabled = false,
  onClick,
}: HeartLikeButtonProps) {
  const gradientId = useId();
  const [animMode, setAnimMode] = useState<'idle' | 'like' | 'unlike'>('idle');
  const [burstKey, setBurstKey] = useState(0);
  const [countAnim, setCountAnim] = useState<'none' | 'up' | 'down'>('none');

  const prevLikedRef = useRef(isLiked);
  const prevCountRef = useRef(count);
  const animTimerRef = useRef<number | null>(null);
  const countTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const wasLiked = prevLikedRef.current;
    if (wasLiked !== isLiked) {
      prevLikedRef.current = isLiked;
      if (animTimerRef.current) window.clearTimeout(animTimerRef.current);

      if (isLiked) {
        setAnimMode('like');
        setBurstKey((k) => k + 1);
        animTimerRef.current = window.setTimeout(() => setAnimMode('idle'), 560);
      } else {
        setAnimMode('unlike');
        animTimerRef.current = window.setTimeout(() => setAnimMode('idle'), 380);
      }
    }
  }, [isLiked]);

  useEffect(() => {
    const prev = prevCountRef.current;
    if (prev !== count) {
      prevCountRef.current = count;
      if (countTimerRef.current) window.clearTimeout(countTimerRef.current);
      setCountAnim(count > prev ? 'up' : 'down');
      countTimerRef.current = window.setTimeout(() => setCountAnim('none'), 260);
    }
  }, [count]);

  useEffect(() => {
    return () => {
      if (animTimerRef.current) window.clearTimeout(animTimerRef.current);
      if (countTimerRef.current) window.clearTimeout(countTimerRef.current);
    };
  }, []);

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={isLiked}
      aria-label={isLiked ? `Unlike post (${count} likes)` : `Like post (${count} likes)`}
      className={`group relative min-h-[44px] sm:min-h-[38px] px-3 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium transition-all duration-200 whitespace-nowrap shrink-0 select-none active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EF4444]/60 ${
        isLiked
          ? 'bg-gradient-to-r from-[#EC4899]/15 via-[#EF4444]/15 to-[#B91C1C]/15 text-[#FB7185] dark:text-[#FB7185] border border-[#EF4444]/40 shadow-[0_0_18px_-6px_rgba(239,68,68,0.55)]'
          : 'text-zinc-600 dark:text-[#A1A1AA] hover:text-zinc-900 dark:hover:text-[#F5F5F5] hover:bg-zinc-100 dark:hover:bg-[#202020] border border-transparent'
      }`}
    >
      <span className="relative w-5 h-5 flex items-center justify-center">
        {/* Expanding ring & particle burst when liked */}
        {animMode === 'like' && (
          <span key={burstKey} aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="dm-heart-ring absolute w-5 h-5 rounded-full border border-[#F43F5E]/70" />
            {BURST_PARTICLES.map((p) => {
              const style = {
                '--tx': p.tx,
                '--ty': p.ty,
                '--rot': p.rot,
                animationDelay: p.delay,
              } as CSSProperties;

              if (p.kind === 'dot') {
                return (
                  <span
                    key={p.id}
                    style={{
                      ...style,
                      width: `${p.size}px`,
                      height: `${p.size}px`,
                      backgroundColor: p.color,
                    }}
                    className="dm-particle-burst absolute rounded-full"
                  />
                );
              }

              if (p.kind === 'sparkle') {
                return (
                  <svg
                    key={p.id}
                    style={style}
                    width={p.size}
                    height={p.size}
                    viewBox="0 0 12 12"
                    className="dm-particle-burst absolute"
                  >
                    <path
                      d="M6 0L7.4 4.6L12 6L7.4 7.4L6 12L4.6 7.4L0 6L4.6 4.6Z"
                      fill={p.color}
                    />
                  </svg>
                );
              }

              return (
                <svg
                  key={p.id}
                  style={style}
                  width={p.size}
                  height={p.size}
                  viewBox="0 0 24 24"
                  className="dm-particle-burst absolute"
                >
                  <path
                    d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
                    fill={p.color}
                  />
                </svg>
              );
            })}
          </span>
        )}

        {/* Ambient glow on active heart */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 rounded-full blur-md transition-opacity duration-300 ${
            isLiked ? 'opacity-65 bg-[#F43F5E]/50' : 'opacity-0'
          }`}
        />

        {/* Main SVG Heart */}
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className={`relative w-[18px] h-[18px] transition-transform duration-200 group-hover:scale-110 ${
            animMode === 'like'
              ? 'dm-heart-pop'
              : animMode === 'unlike'
                ? 'dm-heart-unlike'
                : ''
          }`}
        >
          <defs>
            <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#EC4899" />
              <stop offset="52%" stopColor="#EF4444" />
              <stop offset="100%" stopColor="#B91C1C" />
            </linearGradient>
          </defs>
          <path
            d="M12 20.6c-.35 0-.7-.13-.96-.38C5.9 15.42 2.5 12.28 2.5 8.5 2.5 5.42 4.92 3 8 3c1.74 0 3.41.81 4 2.09C12.59 3.81 14.26 3 16 3c3.08 0 5.5 2.42 5.5 5.5 0 3.78-3.4 6.92-8.54 11.72-.26.25-.61.38-.96.38z"
            fill={isLiked ? `url(#${gradientId})` : 'transparent'}
            stroke={isLiked ? `url(#${gradientId})` : 'currentColor'}
            strokeWidth={isLiked ? 1.4 : 1.85}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="transition-[fill,stroke] duration-300"
          />
        </svg>
      </span>

      <span
        key={`${count}-${countAnim}`}
        className={`font-mono-tabular inline-block ${
          countAnim === 'up'
            ? 'dm-count-up'
            : countAnim === 'down'
              ? 'dm-count-down'
              : ''
        }`}
      >
        {count}
      </span>
    </button>
  );
}
