import { useState } from 'react';
import { Bell, BellOff, ShieldCheck } from 'lucide-react';
import { BrandLogo } from './BrandLogo';

interface WelcomeModalProps {
  siteName: string;
  logoUrl?: string;
  onContinue: (enableNotifications: boolean) => Promise<void> | void;
}

export function WelcomeModal({ siteName, logoUrl, onContinue }: WelcomeModalProps) {
  const [notifChoice, setNotifChoice] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  async function handleContinue() {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onContinue(notifChoice);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.1] shadow-2xl overflow-hidden">
        <div className="crimson-hairline" />

        <div className="p-6 space-y-5">
          {/* Logo & Welcome Heading */}
          <div className="flex flex-col items-center text-center gap-3">
            <BrandLogo size="lg" logoUrl={logoUrl} alt={siteName} />
            <div className="space-y-1">
              <h1
                id="welcome-title"
                className="font-display text-lg font-bold tracking-wider text-zinc-900 dark:text-[#F5F5F5]"
              >
                Welcome to {siteName}
              </h1>
              <p className="text-xs font-medium text-[#B91C1C] dark:text-[#EF4444]">
                Speak freely. Enjoy &amp; have fun.
              </p>
            </div>
          </div>

          {/* Anonymous Privacy & No-Account Assurance */}
          <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.06] p-4 space-y-2 text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed">
            <div className="flex items-center gap-2 font-semibold text-zinc-900 dark:text-[#F5F5F5]">
              <ShieldCheck className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444] shrink-0" />
              <span>No Accounts · No Personal Info Saved</span>
            </div>
            <p>
              You can speak anything here openly — no rules or barriers hold back normal
              conversations. You do not need to create an account, and none of your personal
              information is saved. Only your messages are shown.
            </p>
          </div>

          {/* Browser Notification Preference Card */}
          <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.06] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {notifChoice ? (
                  <Bell className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444] shrink-0" />
                ) : (
                  <BellOff className="w-4 h-4 text-zinc-400 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-900 dark:text-[#F5F5F5]">
                    Browser Notifications
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                    You can edit this later as well.
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-200/80 dark:bg-[#151515] border border-zinc-300/60 dark:border-white/[0.08] shrink-0">
                <button
                  type="button"
                  onClick={() => setNotifChoice(true)}
                  className={`min-h-[32px] px-2.5 rounded-md text-xs font-semibold transition-colors ${
                    notifChoice
                      ? 'bg-[#B91C1C] text-white'
                      : 'text-zinc-600 dark:text-[#A1A1AA] hover:text-zinc-900 dark:hover:text-white'
                  }`}
                >
                  On
                </button>
                <button
                  type="button"
                  onClick={() => setNotifChoice(false)}
                  className={`min-h-[32px] px-2.5 rounded-md text-xs font-semibold transition-colors ${
                    !notifChoice
                      ? 'bg-zinc-700 text-white'
                      : 'text-zinc-600 dark:text-[#A1A1AA] hover:text-zinc-900 dark:hover:text-white'
                  }`}
                >
                  Off
                </button>
              </div>
            </div>

            <p className="text-[11px] text-zinc-500 dark:text-[#A1A1AA] leading-relaxed">
              Get Chrome or browser alerts when new posts go live, or when your posts receive likes
              and comments. Your browser will ask permission when you tap Continue.
            </p>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={handleContinue}
            className="w-full min-h-[44px] rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-sm font-semibold transition-colors disabled:opacity-50"
          >
            {submitting ? 'Setting up...' : 'Continue'}
          </button>
        </div>
      </div>
    </div>
  );
}
