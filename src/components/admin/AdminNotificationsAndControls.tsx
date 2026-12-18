import { useEffect, useState } from 'react';
import {
  Bell,
  CalendarDays,
  CheckCircle2,
  Clock,
  Globe,
  Loader2,
  Megaphone,
  Save,
  Send,
  SlidersHorizontal,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  cleanupInvalidSubscribers,
  saveAdminControls,
  sendAdminAnnouncementNotification,
  sendAdminTestNotification,
  type AdminPushDiagnostics,
} from '../../lib/adminApi';
import {
  DAY_OF_WEEK_LABELS,
  isScheduledMaintenanceActive,
  parseTimeToMinutes,
} from '../../lib/viewsAndSchedule';
import type { SiteConfig } from '../../types';
import {
  AdminEmptyState,
  AdminSkeletonBlock,
  formatAdminDate,
  type ConfirmDialogState,
} from './AdminShared';

export function AdminNotificationsCenter({
  diagnostics,
  loading,
  onReload,
  onToast,
  onConfirm,
}: {
  diagnostics: AdminPushDiagnostics | null;
  loading: boolean;
  onReload: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const [testBusy, setTestBusy] = useState(false);
  const [announceTitle, setAnnounceTitle] = useState('Dark Monastalks Update');
  const [announceBody, setAnnounceBody] = useState('');
  const [announceUrl, setAnnounceUrl] = useState('/');
  const [announceBusy, setAnnounceBusy] = useState(false);

  async function handleTestPush() {
    setTestBusy(true);
    try {
      const res = await sendAdminTestNotification({
        title: 'Dark Monastalks Test Alert',
        body: 'Live Web Push pipeline check from the Admin Control Center.',
      });
      if (res.ok) {
        onToast(
          'success',
          `Test push dispatched: ${res.sent}/${res.attempted} delivered (${res.invalidFound} invalid deactivated).`
        );
      } else {
        onToast('error', res.error || 'Test push completed with delivery errors.');
      }
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Test notification failed.');
    } finally {
      setTestBusy(false);
    }
  }

  async function handleSendAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    if (!announceBody.trim()) {
      onToast('error', 'Enter an announcement notification message.');
      return;
    }
    setAnnounceBusy(true);
    try {
      const res = await sendAdminAnnouncementNotification({
        title: announceTitle.trim() || 'Dark Monastalks',
        body: announceBody.trim(),
        url: announceUrl.trim() || '/',
      });
      if (res.ok) {
        onToast(
          'success',
          `Announcement push sent: ${res.sent}/${res.attempted} delivered.`
        );
        setAnnounceBody('');
      } else {
        onToast('error', res.error || 'Announcement push failed.');
      }
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to dispatch announcement.');
    } finally {
      setAnnounceBusy(false);
    }
  }

  if (loading && !diagnostics) {
    return <AdminSkeletonBlock rows={6} />;
  }

  if (!diagnostics) {
    return (
      <AdminEmptyState
        title="Push diagnostics unavailable"
        description="Check server configuration and Supabase connectivity."
      />
    );
  }

  return (
    <div className="space-y-5">
      {/* Diagnostics Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-1">
          <div className="text-xs text-slate-400">Active Subscribers</div>
          <div className="text-2xl font-bold font-mono-tabular text-slate-100">
            {diagnostics.activeSubscribers}
          </div>
          <div className="text-[11px] text-slate-400">
            {diagnostics.totalSubscribers} total · {diagnostics.invalidSubscribers} invalid
          </div>
        </div>
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-1">
          <div className="text-xs text-slate-400">Push Dispatches</div>
          <div className="text-2xl font-bold font-mono-tabular text-slate-100">
            {diagnostics.totalDispatches}
          </div>
          <div className="text-[11px] text-slate-400">
            {diagnostics.failedDeliveries} failed subscriber deliveries
          </div>
        </div>
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-1">
          <div className="text-xs text-slate-400">VAPID Credentials</div>
          <div
            className={`text-sm font-semibold flex items-center gap-1.5 pt-1 ${
              diagnostics.vapidConfigured ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{diagnostics.vapidConfigured ? 'Configured' : 'Missing Env Vars'}</span>
          </div>
          <div className="text-[11px] text-slate-400 truncate">{diagnostics.vapidSubject}</div>
        </div>
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-1">
          <div className="text-xs text-slate-400">Push Storage & Logs</div>
          <div
            className={`text-sm font-semibold flex items-center gap-1.5 pt-1 ${
              diagnostics.schemaReady
                ? 'text-emerald-400'
                : diagnostics.dbError || !diagnostics.storageReady
                  ? 'text-rose-400'
                  : 'text-amber-400'
            }`}
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {diagnostics.schemaReady
                ? 'Schema Ready'
                : !diagnostics.storageReady
                  ? 'Missing Service Key'
                  : diagnostics.dbError
                    ? 'DB Auth Error'
                    : 'Run SQL Migration'}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 truncate" title={diagnostics.dbError || undefined}>
            {diagnostics.dbError || 'Service Worker + /api/push/*'}
          </div>
        </div>
      </div>

      {/* Quick Actions & Custom Announcement Composer */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
            <Bell className="w-4 h-4 text-blue-400" />
            <span>Push Pipeline Actions</span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Test live Web Push delivery across active subscribed browsers or clean up expired
            endpoints (HTTP 404/410) automatically flagged during sends.
          </p>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={testBusy}
              onClick={() => void handleTestPush()}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {testBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Send Test Notification</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onConfirm({
                  title: 'Remove invalid subscriptions?',
                  description: `Delete ${diagnostics.invalidSubscribers} deactivated or unreachable push subscription(s) from Supabase.`,
                  confirmLabel: 'Clean Up Invalid',
                  tone: 'danger',
                  onConfirm: async () => {
                    const res = await cleanupInvalidSubscribers();
                    onToast('success', `Removed ${res.removed} invalid subscription(s).`);
                    await onReload();
                  },
                })
              }
              className="px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-200 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5 text-rose-400" />
              <span>Remove Invalid ({diagnostics.invalidSubscribers})</span>
            </button>
          </div>
        </section>

        <form
          onSubmit={handleSendAnnouncement}
          className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
            <Megaphone className="w-4 h-4 text-purple-400" />
            <span>Send Announcement Push</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            <input
              type="text"
              value={announceTitle}
              onChange={(e) => setAnnounceTitle(e.target.value)}
              maxLength={80}
              placeholder="Notification title"
              className="h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100"
            />
            <input
              type="text"
              value={announceUrl}
              onChange={(e) => setAnnounceUrl(e.target.value)}
              placeholder="Target path (e.g. /)"
              className="h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100"
            />
          </div>
          <textarea
            value={announceBody}
            onChange={(e) => setAnnounceBody(e.target.value)}
            maxLength={180}
            rows={2}
            placeholder="Message sent to all active push subscribers..."
            className="w-full rounded-lg bg-[#090D16] border border-white/10 px-3 py-2 text-xs text-slate-100"
          />
          <button
            type="submit"
            disabled={announceBusy || !announceBody.trim()}
            className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {announceBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>Dispatch Announcement Push</span>
          </button>
        </form>
      </div>

      {/* Recent Push Logs */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.06] text-xs font-semibold uppercase tracking-wider text-slate-300">
          Recent Push Delivery Logs
        </div>
        {diagnostics.recentLogs.length === 0 ? (
          <div className="p-6 text-xs text-slate-400">
            No push delivery logs yet. Publish a post or click Send Test Notification above.
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {diagnostics.recentLogs.map((log) => (
              <div key={log.id} className="px-3.5 sm:px-4 py-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="space-y-0.5 min-w-0 flex-1">
                  <div className="font-semibold text-slate-200 break-words">
                    [{log.event_type}] {log.title}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-slate-400 break-words">
                    {formatAdminDate(log.created_at)} · Sent: {log.sent_count}/{log.subscriber_count} ·
                    Failed: {log.failed_count} · Invalid deactivated: {log.invalid_removed}
                  </div>
                  {log.error_summary && (
                    <div className="text-[11px] text-rose-400 break-words">
                      {log.error_summary}
                    </div>
                  )}
                </div>
                <span className="text-[11px] font-semibold uppercase text-blue-300 shrink-0">
                  {log.status_summary}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Subscriber Table */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.06] text-xs font-semibold uppercase tracking-wider text-slate-300">
          Registered Push Subscriptions ({diagnostics.subscribers.length})
        </div>
        {diagnostics.subscribers.length === 0 ? (
          <div className="p-6 text-xs text-slate-400">No browser push subscriptions stored yet.</div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {diagnostics.subscribers.map((sub) => (
              <div key={sub.id} className="px-3.5 sm:px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular font-semibold text-slate-200">
                      {sub.endpointHash.slice(0, 14)}...
                    </span>
                    <span className="text-slate-400">{sub.deviceBrowser}</span>
                    <span
                      className={`text-[10px] font-semibold uppercase ${
                        sub.isActive ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {sub.isActive ? 'Active' : 'Invalid'}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-slate-400 break-words">
                    Prefs: {[sub.notifyNewPosts && 'NewPosts', sub.notifyComments && 'Comments', sub.notifyLikes && 'Likes'].filter(Boolean).join(', ') || 'None'} · Fails: {sub.failCount} · HTTP: {sub.lastHttpStatus ?? '—'}
                  </div>
                  {sub.lastError && (
                    <div className="text-[11px] text-rose-400 break-words">{sub.lastError}</div>
                  )}
                </div>
                <span className="text-[11px] font-mono-tabular text-slate-500">
                  Last seen {formatAdminDate(sub.lastSeenAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

type ControlsState = Omit<SiteConfig, 'updatedAt'> & { updatedAt: string | null };

export function AdminWebsiteControls({
  controls,
  schemaReady,
  dbError,
  loading,
  onSaved,
  onToast,
}: {
  controls: ControlsState | null;
  schemaReady: boolean;
  dbError?: string | null;
  loading: boolean;
  onSaved: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [draft, setDraft] = useState<ControlsState | null>(controls);
  const [guidelinesText, setGuidelinesText] = useState('');
  const [watchlistText, setWatchlistText] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (controls) {
      setDraft({
        ...controls,
        composerNoticeEnabled: controls.composerNoticeEnabled !== false,
        composerNoticeText:
          controls.composerNoticeText ??
          'Speak freely, stay respectful, and never share private details, phone numbers, or personal addresses.',
      });
      setGuidelinesText(controls.guidelines.join('\n'));
      setWatchlistText((controls.watchlistKeywords || []).join(', '));
    }
  }, [controls]);

  if (loading && !draft) {
    return <AdminSkeletonBlock rows={8} />;
  }
  if (!draft) {
    return (
      <AdminEmptyState
        title="Website controls unavailable"
        description="Unable to load site control configuration."
      />
    );
  }

  const featureSwitches: Array<{
    key: keyof Pick<
      ControlsState,
      | 'enablePublicFeed'
      | 'postingEnabled'
      | 'enableTextPosts'
      | 'enableImagePosts'
      | 'enableComments'
      | 'enableReplies'
      | 'enableLikes'
      | 'enableDislikes'
      | 'enableViews'
      | 'enableNotifications'
      | 'enableReporting'
      | 'enableNewVisitorInteractions'
    >;
    label: string;
    desc: string;
  }> = [
    { key: 'enablePublicFeed', label: 'Public Feed Visible', desc: 'Show or pause public home feed browsing.' },
    { key: 'postingEnabled', label: 'Master Posting Enabled', desc: 'Allow publishing new posts across the platform.' },
    { key: 'enableTextPosts', label: 'Text-Only Posts', desc: 'Allow permanent text confessions and posts.' },
    { key: 'enableImagePosts', label: 'Image Posts (30d)', desc: 'Allow compressed WebP/JPEG image uploads.' },
    { key: 'enableComments', label: 'Comments Enabled', desc: 'Allow visitors to comment on posts.' },
    { key: 'enableReplies', label: 'Threaded Replies', desc: 'Allow replying to existing comments.' },
    { key: 'enableLikes', label: 'Likes Enabled', desc: 'Allow heart likes on posts.' },
    { key: 'enableDislikes', label: 'Dislikes Enabled', desc: 'Allow dislikes on posts.' },
    { key: 'enableViews', label: 'Post Views Visible', desc: 'Show or hide post view counts across the public website.' },
    { key: 'enableNotifications', label: 'Web Push Notifications', desc: 'Dispatch push alerts and allow browser subscriptions.' },
    { key: 'enableReporting', label: 'Abuse Reporting', desc: 'Show report buttons and accept report submissions.' },
    { key: 'enableNewVisitorInteractions', label: 'Visitor Interactions', desc: 'Master gate for all new visitor posts, comments, and reactions.' },
  ];

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    try {
      await saveAdminControls({
        ...draft,
        guidelines: guidelinesText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 12),
        watchlistKeywords: Array.from(
          new Set(
            watchlistText
              .split(/[,\n]/)
              .map((w) => w.trim().toLowerCase())
              .filter(Boolean)
          )
        ).slice(0, 40),
      });
      onToast('success', 'Website controls saved and applied immediately.');
      await onSaved();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to save controls.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSave} className="space-y-5">
      {dbError ? (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 px-4 py-3 text-xs text-rose-200">
          Supabase connection error: {dbError}
        </div>
      ) : (
        !schemaReady && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-4 py-3 text-xs text-amber-200">
            Run <code className="font-mono">supabase/admin_control_center.sql</code> before saving
            website controls persistently.
          </div>
        )
      )}

      {/* Feature Toggles */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
          <SlidersHorizontal className="w-4 h-4 text-blue-400" />
          <span>Platform Feature Controls</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {featureSwitches.map((item) => {
            const checked = Boolean(draft[item.key]);
            return (
              <div
                key={item.key}
                className="rounded-lg bg-[#090D16] border border-white/[0.06] px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-100">{item.label}</div>
                  <div className="text-[11px] text-slate-400">{item.desc}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={checked}
                  onClick={() => setDraft({ ...draft, [item.key]: !checked })}
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${
                    checked ? 'bg-blue-600' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-white transition ${
                      checked ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Write a Post Page Top Notice Bar */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-300 block">
              Write a Post Page Notice Bar
            </span>
            <span className="text-[11px] text-slate-400">
              Always appears pinned at the top of the Write a Post page above the composer.
            </span>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={draft.composerNoticeEnabled !== false}
              onChange={(e) =>
                setDraft({ ...draft, composerNoticeEnabled: e.target.checked })
              }
              className="accent-blue-500"
            />
            <span>Notice Enabled</span>
          </label>
        </div>
        <textarea
          value={draft.composerNoticeText ?? ''}
          onChange={(e) => setDraft({ ...draft, composerNoticeText: e.target.value })}
          rows={2}
          maxLength={500}
          placeholder="Custom notice always shown at the top of the Write a Post page..."
          className="w-full rounded-lg bg-[#090D16] border border-white/10 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
        />
      </section>

      {/* Scheduled Announcement Banner */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Announcement Banner & Scheduling
          </span>
          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.announcementEnabled}
              onChange={(e) => setDraft({ ...draft, announcementEnabled: e.target.checked })}
              className="accent-purple-500"
            />
            <span>Banner Enabled</span>
          </label>
        </div>
        <textarea
          value={draft.announcementBanner}
          onChange={(e) => setDraft({ ...draft, announcementBanner: e.target.value })}
          rows={2}
          maxLength={280}
          placeholder="Optional top announcement displayed across the public feed..."
          className="w-full rounded-lg bg-[#090D16] border border-white/10 px-3 py-2 text-xs text-slate-100"
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="space-y-1">
            <label className="text-slate-400 block">Schedule Start (ISO / optional)</label>
            <input
              type="text"
              value={draft.announcementStartAt || ''}
              onChange={(e) =>
                setDraft({ ...draft, announcementStartAt: e.target.value.trim() || null })
              }
              placeholder="e.g. 2026-12-13T10:00:00Z"
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-200"
            />
          </div>
          <div className="space-y-1">
            <label className="text-slate-400 block">Schedule End (ISO / optional)</label>
            <input
              type="text"
              value={draft.announcementEndAt || ''}
              onChange={(e) =>
                setDraft({ ...draft, announcementEndAt: e.target.value.trim() || null })
              }
              placeholder="e.g. 2026-12-20T23:59:59Z"
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-200"
            />
          </div>
        </div>
      </section>

      {/* Branding, Limits & Community Guidelines */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Branding, Content Limits & Guidelines
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="space-y-1">
            <label className="text-slate-400 block">Site Name</label>
            <input
              type="text"
              value={draft.siteName}
              onChange={(e) => setDraft({ ...draft, siteName: e.target.value })}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label className="text-slate-400 block">Site Subtitle</label>
            <input
              type="text"
              value={draft.siteSubtitle}
              onChange={(e) => setDraft({ ...draft, siteSubtitle: e.target.value })}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label className="text-slate-400 block">Logo URL</label>
            <input
              type="text"
              value={draft.logoUrl}
              onChange={(e) => setDraft({ ...draft, logoUrl: e.target.value })}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="space-y-1">
            <label className="text-slate-400 block">Max Post Length</label>
            <input
              type="number"
              min={100}
              max={5000}
              value={draft.maxPostLength}
              onChange={(e) => setDraft({ ...draft, maxPostLength: Number(e.target.value) || 2000 })}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 font-mono-tabular"
            />
          </div>
          <div className="space-y-1">
            <label className="text-slate-400 block">Max Images Per Post (0–3)</label>
            <input
              type="number"
              min={0}
              max={3}
              value={draft.maxImagesPerPost}
              onChange={(e) => setDraft({ ...draft, maxImagesPerPost: Number(e.target.value) || 0 })}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 font-mono-tabular"
            />
          </div>
          <div className="space-y-1">
            <label className="text-slate-400 block">Image Post Retention (Days)</label>
            <input
              type="number"
              min={1}
              max={30}
              value={draft.postRetentionDays}
              onChange={(e) =>
                setDraft({ ...draft, postRetentionDays: Number(e.target.value) || 30 })
              }
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 font-mono-tabular"
            />
          </div>
        </div>

        <div className="space-y-1 text-xs">
          <label className="text-slate-400 block">Community Description</label>
          <textarea
            value={draft.communityDescription}
            onChange={(e) => setDraft({ ...draft, communityDescription: e.target.value })}
            rows={2}
            className="w-full rounded-lg bg-[#090D16] border border-white/10 px-3 py-2 text-slate-100"
          />
        </div>

        <div className="space-y-1 text-xs">
          <label className="text-slate-400 block">Community Guidelines (one rule per line)</label>
          <textarea
            value={guidelinesText}
            onChange={(e) => setGuidelinesText(e.target.value)}
            rows={4}
            className="w-full rounded-lg bg-[#090D16] border border-white/10 px-3 py-2 text-slate-100"
          />
        </div>

        <div className="space-y-1 text-xs">
          <label className="text-slate-400 block">
            Flagged Queue Watchlist Keywords (comma-separated)
          </label>
          <input
            type="text"
            value={watchlistText}
            onChange={(e) => setWatchlistText(e.target.value)}
            placeholder="e.g. dox, leak, scam, phone number, address"
            className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 placeholder:text-slate-500"
          />
          <p className="text-[11px] text-slate-400">
            Posts matching these words (plus built-in safety terms, 1+ report, or 3+ real dislikes)
            automatically surface in Posts &rarr; Flagged Queue.
          </p>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          <span>Save Website Controls</span>
        </button>
      </div>
    </form>
  );
}

function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const COMMON_SCHEDULE_TIMEZONES = [
  'UTC',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Australia/Sydney',
];

function getDetectedBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function AdminMaintenancePanel({
  controls,
  loading,
  onSaved,
  onToast,
  onConfirm,
}: {
  controls: ControlsState | null;
  loading: boolean;
  onSaved: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const browserTz = getDetectedBrowserTimeZone();

  const [enabled, setEnabled] = useState(Boolean(controls?.maintenanceMode));
  const [message, setMessage] = useState(controls?.maintenanceMessage || '');
  const [eta, setEta] = useState(isoToLocalInput(controls?.maintenanceEta));

  const [scheduleEnabled, setScheduleEnabled] = useState(Boolean(controls?.maintenanceScheduleEnabled));
  const [scheduleDays, setScheduleDays] = useState<number[]>(
    controls?.maintenanceScheduleDays && controls.maintenanceScheduleDays.length > 0
      ? controls.maintenanceScheduleDays
      : [0, 1, 2, 3, 4, 5, 6]
  );
  const [scheduleStartTime, setScheduleStartTime] = useState(
    controls?.maintenanceScheduleStartTime || '00:00'
  );
  const [scheduleEndTime, setScheduleEndTime] = useState(
    controls?.maintenanceScheduleEndTime || '06:00'
  );
  const [scheduleTimezone, setScheduleTimezone] = useState(
    controls?.maintenanceScheduleTimezone || browserTz
  );

  const [saving, setSaving] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);

  useEffect(() => {
    if (controls) {
      setEnabled(controls.maintenanceMode);
      setMessage(controls.maintenanceMessage);
      setEta(isoToLocalInput(controls.maintenanceEta));
      setScheduleEnabled(Boolean(controls.maintenanceScheduleEnabled));
      setScheduleDays(
        controls.maintenanceScheduleDays && controls.maintenanceScheduleDays.length > 0
          ? controls.maintenanceScheduleDays
          : [0, 1, 2, 3, 4, 5, 6]
      );
      setScheduleStartTime(controls.maintenanceScheduleStartTime || '00:00');
      setScheduleEndTime(controls.maintenanceScheduleEndTime || '06:00');
      setScheduleTimezone(controls.maintenanceScheduleTimezone || browserTz);
    }
  }, [controls, browserTz]);

  if (loading && !controls) {
    return <AdminSkeletonBlock rows={4} />;
  }

  const startMin = parseTimeToMinutes(scheduleStartTime);
  const endMin = parseTimeToMinutes(scheduleEndTime);
  const isOvernightWindow = startMin !== null && endMin !== null && endMin < startMin;
  const isInvalidSameTime = startMin !== null && endMin !== null && startMin === endMin;

  const scheduleActiveNow = isScheduledMaintenanceActive({
    maintenanceScheduleEnabled: scheduleEnabled,
    maintenanceScheduleDays: scheduleDays,
    maintenanceScheduleStartTime: scheduleStartTime,
    maintenanceScheduleEndTime: scheduleEndTime,
    maintenanceScheduleTimezone: scheduleTimezone,
  });

  const effectiveHiddenNow = enabled || scheduleActiveNow;

  const timezoneChoices = Array.from(
    new Set([browserTz, scheduleTimezone, ...COMMON_SCHEDULE_TIMEZONES].filter(Boolean))
  );

  function toggleDay(dayIdx: number) {
    setScheduleDays((prev) =>
      prev.includes(dayIdx)
        ? prev.filter((d) => d !== dayIdx)
        : [...prev, dayIdx].sort((a, b) => a - b)
    );
  }

  async function persistMaintenance(nextEnabled: boolean) {
    setSaving(true);
    try {
      const parsedEta = eta.trim() ? new Date(eta.trim()) : null;
      const etaIso = parsedEta && !Number.isNaN(parsedEta.getTime()) ? parsedEta.toISOString() : null;
      await saveAdminControls({
        maintenanceMode: nextEnabled,
        maintenanceMessage:
          message.trim() ||
          'Dark Monastalks is temporarily down for scheduled maintenance. Check back shortly.',
        maintenanceEta: etaIso,
      });
      setEnabled(nextEnabled);
      onToast(
        'success',
        nextEnabled
          ? 'Maintenance mode enabled — public visitors now see a 404 Not Found error.'
          : 'Manual maintenance disabled.'
      );
      await onSaved();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to save maintenance state.');
    } finally {
      setSaving(false);
    }
  }

  async function persistSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (scheduleEnabled && scheduleDays.length === 0) {
      onToast('error', 'Select at least one day of the week for the maintenance schedule.');
      return;
    }
    if (scheduleEnabled && isInvalidSameTime) {
      onToast('error', 'Start time and stop time cannot be identical.');
      return;
    }

    setSavingSchedule(true);
    try {
      await saveAdminControls({
        maintenanceScheduleEnabled: scheduleEnabled,
        maintenanceScheduleDays: scheduleDays,
        maintenanceScheduleStartTime: scheduleStartTime,
        maintenanceScheduleEndTime: scheduleEndTime,
        maintenanceScheduleTimezone: scheduleTimezone,
      });
      onToast(
        'success',
        scheduleEnabled
          ? 'Maintenance schedule saved. Only this single active schedule applies.'
          : 'Weekly maintenance schedule disabled.'
      );
      await onSaved();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to save maintenance schedule.');
    } finally {
      setSavingSchedule(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Effective Status Banner */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="space-y-0.5">
          <div className="text-slate-400">Current Public Visitor Experience</div>
          <div
            className={`text-sm font-semibold flex items-center gap-2 ${
              effectiveHiddenNow ? 'text-rose-400' : 'text-emerald-400'
            }`}
          >
            <span
              className={`inline-block w-2 h-2 rounded-full ${
                effectiveHiddenNow ? 'bg-rose-500 animate-pulse' : 'bg-emerald-500'
              }`}
            />
            {enabled
              ? 'Offline Stealth 404 Active (Manual Override)'
              : scheduleActiveNow
                ? 'Offline Stealth 404 Active (Scheduled Window)'
                : 'Live & Publicly Accessible'}
          </div>
        </div>
        <span className="text-[11px] font-mono-tabular text-slate-400">
          Admin dashboard (/admin) always remains accessible
        </span>
      </section>

      {/* Manual Override Control */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Wrench className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Manual Maintenance Mode</h3>
              <p className="text-xs text-slate-400">
                Immediately disguises the public website as a nonexistent 404 error page and blocks
                public write APIs while keeping <code className="font-mono text-slate-200">/admin</code> unlocked.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => {
              const target = !enabled;
              onConfirm({
                title: target ? 'Enable Maintenance Mode?' : 'Disable Manual Maintenance Mode?',
                description: target
                  ? 'All public visitors will immediately see a generic 404 Page Not Found error (as if the site does not exist) and public writes will be blocked.'
                  : 'Manual maintenance will turn off immediately (unless a scheduled window is currently active).',
                confirmLabel: target ? 'Enable Stealth 404' : 'Turn Off Manual Mode',
                tone: target ? 'danger' : 'primary',
                onConfirm: () => persistMaintenance(target),
              });
            }}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 ${
              enabled
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                : 'bg-rose-600 hover:bg-rose-500 text-white'
            }`}
          >
            {enabled ? 'Turn Off Manual Mode' : 'Enable Maintenance Mode'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="sm:col-span-2 space-y-1">
            <label className="text-slate-400 block">Internal Note / Fallback Message</label>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={2}
              maxLength={400}
              className="w-full rounded-lg bg-[#090D16] border border-white/10 px-3 py-2 text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label className="text-slate-400 block">Internal Reopen Note (Optional)</label>
            <input
              type="datetime-local"
              value={eta}
              onChange={(e) => setEta(e.target.value)}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100"
            />
            <button
              type="button"
              disabled={saving}
              onClick={() => void persistMaintenance(enabled)}
              className="mt-2 w-full h-9 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold"
            >
              Save Maintenance Notes
            </button>
          </div>
        </div>
      </section>

      {/* Weekly Recurring Schedule (Strictly 1 Non-Overlapping Schedule) */}
      <form
        onSubmit={persistSchedule}
        className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CalendarDays className="w-5 h-5 text-purple-400" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Scheduled Maintenance Window
              </h3>
              <p className="text-xs text-slate-400">
                Automatically activates Stealth 404 maintenance on selected days. Strictly limited to
                1 active schedule so windows never overlap.
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={scheduleEnabled}
            onClick={() => setScheduleEnabled((v) => !v)}
            className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-200"
          >
            <span>{scheduleEnabled ? 'Schedule Active' : 'Schedule Off'}</span>
            <span
              className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${
                scheduleEnabled ? 'bg-purple-600' : 'bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-white transition ${
                  scheduleEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </span>
          </button>
        </div>

        {/* Days of Week Selector */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-400">Days of the Week</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setScheduleDays([0, 1, 2, 3, 4, 5, 6])}
                className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-[11px]"
              >
                Every Day
              </button>
              <button
                type="button"
                onClick={() => setScheduleDays([1, 2, 3, 4, 5])}
                className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-[11px]"
              >
                Weekdays
              </button>
              <button
                type="button"
                onClick={() => setScheduleDays([0, 6])}
                className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.1] text-slate-300 text-[11px]"
              >
                Weekends
              </button>
              <button
                type="button"
                onClick={() => setScheduleDays([])}
                className="px-2 py-1 rounded bg-white/[0.06] hover:bg-white/[0.1] text-slate-400 text-[11px]"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1.5">
            {DAY_OF_WEEK_LABELS.map((label, dayIdx) => {
              const selected = scheduleDays.includes(dayIdx);
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => toggleDay(dayIdx)}
                  className={`min-h-[38px] rounded-lg text-xs font-semibold border transition-colors ${
                    selected
                      ? 'bg-purple-600/25 border-purple-500/60 text-purple-200'
                      : 'bg-[#090D16] border-white/[0.08] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Time Range & Timezone */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="space-y-1">
            <label className="text-slate-400 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-purple-400" />
              <span>Start Time</span>
            </label>
            <input
              type="time"
              value={scheduleStartTime}
              onChange={(e) => setScheduleStartTime(e.target.value || '00:00')}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 font-mono-tabular"
            />
          </div>

          <div className="space-y-1">
            <label className="text-slate-400 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-blue-400" />
              <span>Stop Time</span>
            </label>
            <input
              type="time"
              value={scheduleEndTime}
              onChange={(e) => setScheduleEndTime(e.target.value || '06:00')}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 font-mono-tabular"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="text-slate-400 flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-slate-400" />
                <span>Timezone</span>
              </label>
              {scheduleTimezone !== browserTz && (
                <button
                  type="button"
                  onClick={() => setScheduleTimezone(browserTz)}
                  className="text-[11px] text-blue-400 hover:text-blue-300"
                >
                  Use {browserTz}
                </button>
              )}
            </div>
            <select
              value={scheduleTimezone}
              onChange={(e) => setScheduleTimezone(e.target.value)}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100"
            >
              {timezoneChoices.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
        </div>

        {isInvalidSameTime && scheduleEnabled && (
          <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
            Start time and stop time cannot be the same. Choose a distinct stop time.
          </div>
        )}

        {isOvernightWindow && (
          <div className="rounded-lg bg-blue-500/10 border border-blue-500/25 px-3 py-2 text-xs text-blue-200">
            Overnight window detected: starts at {scheduleStartTime} on each selected day and stops
            at {scheduleEndTime} the next morning ({scheduleTimezone}).
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span className="text-[11px] text-slate-400">
            {scheduleEnabled && scheduleDays.length > 0 && !isInvalidSameTime
              ? `Runs ${scheduleDays.map((d) => DAY_OF_WEEK_LABELS[d]).join(', ')} · ${scheduleStartTime}–${scheduleEndTime} (${scheduleTimezone})`
              : 'Schedule is currently disabled.'}
          </span>
          <button
            type="submit"
            disabled={savingSchedule || (scheduleEnabled && (scheduleDays.length === 0 || isInvalidSameTime))}
            className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {savingSchedule ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Save Schedule</span>
          </button>
        </div>
      </form>

      {/* Live Stealth 404 Preview */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Public Visitor View Preview (Stealth 404 Error)
          </div>
          <span className="text-[11px] text-slate-400">
            Visitors think the URL does not exist — no site branding shown
          </span>
        </div>
        <div className="rounded-xl bg-[#0B0B0C] border border-zinc-800 p-6 max-w-md mx-auto space-y-3">
          <div className="space-y-1">
            <div className="text-[11px] font-mono-tabular uppercase tracking-widest text-zinc-500">
              HTTP 404
            </div>
            <div className="text-lg font-semibold text-zinc-100">
              This page doesn&apos;t exist
            </div>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            The site or page you are looking for could not be found or is no longer available.
            Check that you entered the correct web address and try again.
          </p>
          <div className="pt-2 border-t border-zinc-800 flex items-center justify-between text-[11px] font-mono-tabular text-zinc-500">
            <span>404: NOT_FOUND</span>
            <span>ERR_RESOURCE_UNAVAILABLE</span>
          </div>
        </div>
      </section>
    </div>
  );
}
