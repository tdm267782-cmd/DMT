import { useEffect, useId, useRef, useState } from 'react';

interface DislikeFingerButtonProps {
  isDisliked: boolean;
  count: number;
  disabled?: boolean;
  onTriggerDislike: () => Promise<void> | void;
}

export function DislikeFingerButton({
  isDisliked,
  count,
  disabled = false,
  onTriggerDislike,
}: DislikeFingerButtonProps) {
  const clipId = useId();
  const [isAnimating, setIsAnimating] = useState(false);
  const [animRunId, setAnimRunId] = useState(0);
  const timerRef = useRef<number | null>(null);
  const animatingRef = useRef(false);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  function handleClick() {
    // Prevent repeated clicks from restarting or stacking animations while one is playing
    if (disabled || animatingRef.current) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (!isDisliked && !prefersReducedMotion) {
      animatingRef.current = true;
      setIsAnimating(true);
      setAnimRunId((id) => id + 1);

      timerRef.current = window.setTimeout(() => {
        animatingRef.current = false;
        setIsAnimating(false);
      }, 1340);
    }

    void onTriggerDislike();
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled}
      aria-pressed={isDisliked}
      aria-label={
        isDisliked ? `Remove dislike (${count} dislikes)` : `Dislike post (${count} dislikes)`
      }
      className={`group relative min-h-[44px] sm:min-h-[38px] px-3 rounded-xl inline-flex items-center gap-1.5 text-xs font-medium transition-all duration-200 whitespace-nowrap shrink-0 select-none active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EF4444]/60 ${
        isDisliked || isAnimating
          ? 'bg-[#B91C1C]/15 text-[#B91C1C] dark:text-[#EF4444] border border-[#B91C1C]/40 shadow-[0_0_16px_-6px_rgba(185,28,28,0.5)]'
          : 'text-zinc-600 dark:text-[#A1A1AA] hover:text-zinc-900 dark:hover:text-[#F5F5F5] hover:bg-zinc-100 dark:hover:bg-[#202020] border border-transparent'
      }`}
    >
      <span className="relative w-6 h-6 flex items-center justify-center overflow-visible">
        <svg
          viewBox="0 0 36 42"
          aria-hidden="true"
          className="w-6 h-6 overflow-visible"
        >
          <defs>
            {/* Clips the finger cleanly at the hole opening so the middle finger disappears inside the hole */}
            <clipPath id={clipId}>
              <rect
                x="-6"
                y={isAnimating ? '9' : '-10'}
                width="48"
                height="60"
              />
            </clipPath>
          </defs>

          {/* 1. Separate Fixed Hole Layer (Back Cavity — renders behind the moving finger) */}
          {isAnimating && (
            <g
              key={`hole-back-${animRunId}`}
              className="dm-dislike-hole-active"
            >
              <ellipse
                cx="18"
                cy="9"
                rx="9"
                ry="3.4"
                fill="#030303"
                stroke="#EF4444"
                strokeOpacity="0.65"
                strokeWidth="1.2"
              />
              <ellipse
                cx="18"
                cy="9.2"
                rx="6.6"
                ry="2.1"
                fill="#000000"
              />
            </g>
          )}

          {/* 2. Separate Moving Middle-Finger Hand Layer (3x smooth enter & exit cycles) */}
          <g clipPath={`url(#${clipId})`}>
            <g
              key={`hand-${animRunId}`}
              className={
                isAnimating
                  ? 'dm-dislike-hand-active'
                  : 'transition-transform duration-150 group-hover:-translate-y-0.5'
              }
            >
              {/* Raised middle finger */}
              <path
                d="M15.1 22.5V14.4C15.1 12.7 16.35 11.4 18 11.4C19.65 11.4 20.9 12.7 20.9 14.4V22.5"
                fill={isDisliked || isAnimating ? '#EF4444' : 'currentColor'}
                fillOpacity={isDisliked || isAnimating ? 0.22 : 0.14}
                stroke={isDisliked || isAnimating ? '#EF4444' : 'currentColor'}
                strokeWidth="1.85"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* Subtle fingernail / tip highlight */}
              <path
                d="M16.9 14.3C16.9 13.7 17.35 13.2 18 13.2C18.65 13.2 19.1 13.7 19.1 14.3"
                fill="none"
                stroke={isDisliked || isAnimating ? '#FCA5A5' : 'currentColor'}
                strokeOpacity="0.7"
                strokeWidth="1.2"
                strokeLinecap="round"
              />

              {/* Palm + curled index, ring, pinky fingers + wrist */}
              <path
                d="M10.2 26.2V23.4C10.2 21.8 11.4 20.7 12.9 20.7C14.1 20.7 15.1 21.5 15.1 22.6V24.8M20.9 24.8V22.6C20.9 21.5 21.9 20.7 23.1 20.7C24.5 20.7 25.6 21.8 25.6 23.3V24.6M25.6 24.4C25.6 23.2 26.5 22.3 27.6 22.3C28.8 22.3 29.7 23.2 29.7 24.5V28.6C29.7 32.8 26.6 35.8 22.4 35.8H16.4C13.2 35.8 10.2 33.4 10.2 29.5V26.2Z"
                fill={isDisliked || isAnimating ? '#EF4444' : 'currentColor'}
                fillOpacity={isDisliked || isAnimating ? 0.22 : 0.14}
                stroke={isDisliked || isAnimating ? '#EF4444' : 'currentColor'}
                strokeWidth="1.85"
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Folded thumb across palm */}
              <path
                d="M10.4 26.8C11.9 25.4 14.4 25.4 16.2 26.8C17.2 27.6 17.5 29.1 16.5 30.1C15.5 31 13.9 30.8 12.6 30"
                fill="none"
                stroke={isDisliked || isAnimating ? '#EF4444' : 'currentColor'}
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          </g>

          {/* 3. Foreground Hole Rim (Lower lip sits IN FRONT of the emerging finger for 3D depth) */}
          {isAnimating && (
            <g
              key={`hole-front-${animRunId}`}
              className="dm-dislike-hole-active"
            >
              <path
                d="M9.1 9.1C10.1 11.1 13.7 12.4 18 12.4C22.3 12.4 25.9 11.1 26.9 9.1"
                fill="none"
                stroke="#EF4444"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </g>
          )}
        </svg>
      </span>

      <span className="font-mono-tabular">{count}</span>
    </button>
  );
}
