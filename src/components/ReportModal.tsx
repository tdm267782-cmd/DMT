import { useState } from 'react';
import { Flag, Loader2, X, CheckCircle2 } from 'lucide-react';
import type { ReportReason } from '../types';
import { submitReport } from '../lib/api';

interface ReportModalProps {
  target: {
    targetType: 'post' | 'comment';
    targetId: string;
    postId: string;
    targetSnapshot?: string;
    targetAuthorAlias?: string;
  } | null;
  onClose: () => void;
}

const REPORT_REASONS: { value: ReportReason; label: string }[] = [
  { value: 'harassment', label: 'Harassment or targeted abuse' },
  { value: 'doxxing', label: 'Private personal information (doxxing)' },
  { value: 'hate_speech', label: 'Hate speech or threats' },
  { value: 'nsfw', label: 'Explicit or non-consensual media' },
  { value: 'spam', label: 'Spam or malicious links' },
  { value: 'other', label: 'Other policy violation' },
];

export function ReportModal({ target, onClose }: ReportModalProps) {
  const [reason, setReason] = useState<ReportReason>('harassment');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!target) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    setSubmitting(true);
    setError(null);
    try {
      await submitReport({
        targetType: target.targetType,
        targetId: target.targetId,
        postId: target.postId,
        reason,
        details,
        targetSnapshot: target.targetSnapshot,
        targetAuthorAlias: target.targetAuthorAlias,
      });
      setSubmitted(true);
      setTimeout(() => {
        setSubmitted(false);
        setDetails('');
        onClose();
      }, 1200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit report.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-modal-title"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/10 shadow-2xl overflow-hidden">
        <div className="crimson-hairline" />
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-200 dark:border-white/[0.06]">
          <div className="flex items-center gap-2">
            <Flag className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444]" />
            <h2 id="report-modal-title" className="text-base font-semibold">
              Report {target.targetType === 'post' ? 'Post' : 'Comment'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close report dialog"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {submitted ? (
          <div className="p-6 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 text-[#EF4444] mx-auto" />
            <p className="text-sm font-medium">Report received for moderation review.</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-5 space-y-4">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-zinc-600 dark:text-[#A1A1AA]">
                Select reason
              </label>
              <div className="space-y-1.5">
                {REPORT_REASONS.map((opt) => (
                  <label
                    key={opt.value}
                    className={`flex items-center gap-2.5 p-2.5 rounded-xl border cursor-pointer text-sm transition-colors ${
                      reason === opt.value
                        ? 'border-[#B91C1C] bg-[#B91C1C]/10 text-zinc-900 dark:text-[#F5F5F5]'
                        : 'border-zinc-200 dark:border-white/[0.06] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-[#202020]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="report-reason"
                      value={opt.value}
                      checked={reason === opt.value}
                      onChange={() => setReason(opt.value)}
                      className="accent-[#B91C1C]"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="report-details"
                className="block text-xs font-medium text-zinc-600 dark:text-[#A1A1AA]"
              >
                Additional context (optional)
              </label>
              <textarea
                id="report-details"
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                maxLength={500}
                rows={2}
                placeholder="Describe why this violates guidelines..."
                className="w-full rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 py-2 text-sm focus:outline-none focus:border-[#B91C1C]"
              />
            </div>

            {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold disabled:opacity-50"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Submit Report
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
