import { useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Loader2,
  Megaphone,
  Save,
  Send,
  ShieldAlert,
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
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (controls) {
      setDraft(controls);
      setGuidelinesText(controls.guidelines.join('\n'));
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
  const [enabled, setEnabled] = useState(Boolean(controls?.maintenanceMode));
  const [message, setMessage] = useState(controls?.maintenanceMessage || '');
  const [eta, setEta] = useState(isoToLocalInput(controls?.maintenanceEta));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (controls) {
      setEnabled(controls.maintenanceMode);
      setMessage(controls.maintenanceMessage);
      setEta(isoToLocalInput(controls.maintenanceEta));
    }
  }, [controls]);

  if (loading && !controls) {
    return <AdminSkeletonBlock rows={4} />;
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
        nextEnabled ? 'Maintenance mode enabled for public visitors.' : 'Site restored online.'
      );
      await onSaved();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to save maintenance state.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Wrench className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Maintenance Mode Control</h3>
              <p className="text-xs text-slate-400">
                Blocks public feed & write APIs cleanly while keeping{' '}
                <code className="font-mono text-slate-200">/admin</code> unlocked.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => {
              const target = !enabled;
              onConfirm({
                title: target ? 'Enable Maintenance Mode?' : 'Disable Maintenance Mode?',
                description: target
                  ? 'All public visitors will immediately see the maintenance screen and all public writes will be blocked.'
                  : 'Public visitors will immediately regain access to the feed and posting.',
                confirmLabel: target ? 'Enable Maintenance' : 'Go Live Now',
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
            {enabled ? 'Restore Site Online' : 'Enable Maintenance Mode'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="sm:col-span-2 space-y-1">
            <label className="text-slate-400 block">Maintenance Message</label>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={3}
              maxLength={400}
              className="w-full rounded-lg bg-[#090D16] border border-white/10 px-3 py-2 text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label className="text-slate-400 block">Optional Estimated Return (ETA)</label>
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
              Save Message & ETA
            </button>
          </div>
        </div>
      </section>

      {/* Live Preview */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-5 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Public Maintenance Screen Preview
        </div>
        <div className="rounded-xl bg-[#090D16] border border-white/[0.08] p-6 max-w-md mx-auto text-center space-y-3">
          <div className="text-sm font-bold tracking-wider text-slate-100">
            {controls?.siteName || 'DARK MONASTALKS'}
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase text-rose-400">
            <ShieldAlert className="w-4 h-4" />
            <span>Under Maintenance</span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">
            {message || 'Dark Monastalks is temporarily down for scheduled maintenance.'}
          </p>
          {eta.trim() && (
            <p className="text-[11px] font-mono-tabular text-slate-400">
              Estimated return: {new Date(eta).toLocaleString()}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
