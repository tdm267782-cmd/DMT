import { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Check,
  Clock,
  Copy,
  FileText,
  Globe,
  Info,
  Loader2,
  Minus,
  Plus,
  Search,
  ShieldCheck,
  UserX,
  Zap,
} from 'lucide-react';
import {
  createAdminBan,
  manageAdminBan,
  type AdminBanRecord,
  type AdminVisitorRecord,
} from '../../lib/adminApi';
import {
  AdminEmptyState,
  AdminSkeletonBlock,
  formatAdminDate,
  formatAdminDuration,
  type ConfirmDialogState,
} from './AdminShared';

export interface QuickBanDraft {
  visitorId: string;
  ipHash: string;
  ipHint: string;
  banType: 'kick' | 'temporary' | 'permanent';
  banScope: 'kick' | 'visitor' | 'ip' | 'both';
  durationPreset: '60' | '360' | '1440' | '4320' | '10080' | '43200' | 'custom';
  customHours: string;
  reason: string;
}

const DURATION_PRESETS: Array<{ value: QuickBanDraft['durationPreset']; label: string }> = [
  { value: '60', label: '1 hour' },
  { value: '360', label: '6 hours' },
  { value: '1440', label: '24 hours' },
  { value: '4320', label: '3 days' },
  { value: '10080', label: '7 days' },
  { value: '43200', label: '30 days' },
  { value: 'custom', label: 'Custom (hours)' },
];

export function AdminQuickBanModal({
  draft,
  onChange,
  onClose,
  onSuccess,
  onToast,
  onConfirm,
}: {
  draft: QuickBanDraft | null;
  onChange: (next: QuickBanDraft | null) => void;
  onClose: () => void;
  onSuccess: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const [submitting, setSubmitting] = useState(false);

  if (!draft) return null;

  async function submitModeration() {
    if (!draft) return;
    const durationMinutes =
      draft.banType === 'temporary'
        ? draft.durationPreset === 'custom'
          ? Math.max(5, Math.round((Number(draft.customHours) || 1) * 60))
          : Number(draft.durationPreset)
        : undefined;

    const execute = async () => {
      setSubmitting(true);
      try {
        await createAdminBan({
          visitorId: draft.visitorId || null,
          ipHash: draft.ipHash || null,
          ipHint: draft.ipHint || null,
          banScope: draft.banType === 'kick' ? 'kick' : draft.banScope,
          banType: draft.banType,
          durationMinutes,
          reason: draft.reason.trim() || 'Moderator action',
        });
        onToast(
          'success',
          draft.banType === 'kick'
            ? 'Visitor session revoked (kicked).'
            : `${draft.banType === 'permanent' ? 'Permanent' : 'Temporary'} ban applied.`
        );
        onChange(null);
        await onSuccess();
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : 'Unable to apply restriction.');
      } finally {
        setSubmitting(false);
      }
    };

    if (draft.banType === 'permanent' || draft.banScope === 'ip' || draft.banScope === 'both') {
      onConfirm({
        title: `Confirm ${draft.banType} (${draft.banScope.toUpperCase()}) restriction?`,
        description: `This will block ${
          draft.banScope === 'ip'
            ? `network fingerprint ${draft.ipHint || 'IP'}`
            : `visitor ${draft.visitorId}`
        } from posting, commenting, and reacting across Dark Monastalks.`,
        confirmLabel: 'Apply Restriction',
        tone: 'danger',
        onConfirm: execute,
      });
    } else {
      await execute();
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-[#0F172A] border border-white/10 shadow-2xl p-5 space-y-4">
        <div className="flex items-start gap-2 text-sm font-semibold text-slate-100">
          <UserX className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span className="capitalize break-all">
            {draft.banType} Action · {draft.visitorId}
          </span>
        </div>

        <div className="space-y-3 text-xs">
          <div className="space-y-1">
            <label className="text-slate-400 block">Action Type</label>
            <select
              value={draft.banType}
              onChange={(e) => {
                const nextType = e.target.value as QuickBanDraft['banType'];
                onChange({
                  ...draft,
                  banType: nextType,
                  banScope: nextType === 'kick' ? 'kick' : draft.banScope === 'kick' ? 'visitor' : draft.banScope,
                  reason:
                    nextType === 'kick'
                      ? 'Session disconnected by moderator'
                      : draft.reason === 'Session disconnected by moderator'
                        ? 'Community guidelines violation'
                        : draft.reason,
                });
              }}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-200"
            >
              <option value="kick">Kick Active Session</option>
              <option value="temporary">Temporary Ban</option>
              <option value="permanent">Permanent Ban</option>
            </select>
          </div>

          {draft.banType !== 'kick' && (
            <div className="space-y-1">
              <label className="text-slate-400 block">Restriction Scope</label>
              <select
                value={draft.banScope}
                onChange={(e) =>
                  onChange({ ...draft, banScope: e.target.value as QuickBanDraft['banScope'] })
                }
                className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-200"
              >
                <option value="visitor">Anonymous Visitor Token Only</option>
                {draft.ipHash && <option value="ip">IP Fingerprint Only ({draft.ipHint})</option>}
                {draft.ipHash && <option value="both">Both Visitor Token & IP Fingerprint</option>}
              </select>
            </div>
          )}

          {draft.banType === 'temporary' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-slate-400 block">Duration</label>
                <select
                  value={draft.durationPreset}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      durationPreset: e.target.value as QuickBanDraft['durationPreset'],
                    })
                  }
                  className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-200"
                >
                  {DURATION_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              {draft.durationPreset === 'custom' && (
                <div className="space-y-1">
                  <label className="text-slate-400 block">Custom Hours</label>
                  <input
                    type="number"
                    min={1}
                    max={8760}
                    value={draft.customHours}
                    onChange={(e) => onChange({ ...draft, customHours: e.target.value })}
                    className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-200"
                  />
                </div>
              )}
            </div>
          )}

          <div className="space-y-1">
            <label className="text-slate-400 block">Moderation Reason</label>
            <input
              type="text"
              value={draft.reason}
              onChange={(e) => onChange({ ...draft, reason: e.target.value })}
              maxLength={240}
              className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/[0.06]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void submitModeration()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-50"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Confirm</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function AdminVisitorsManager({
  visitors,
  uniquePeopleCount,
  activePeopleCount,
  schemaMissing,
  dbError,
  loading,
  initialSearch,
  onClearInitialSearch,
  onViewUserPosts,
  onReload,
  onToast,
  onConfirm,
}: {
  visitors: AdminVisitorRecord[];
  uniquePeopleCount?: number;
  activePeopleCount?: number;
  schemaMissing: boolean;
  dbError?: string | null;
  loading: boolean;
  initialSearch?: string;
  onClearInitialSearch?: () => void;
  onViewUserPosts?: (userQuery: string) => void;
  onReload: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const [search, setSearch] = useState(initialSearch || '');
  const [onlyOnline, setOnlyOnline] = useState(false);
  const [draft, setDraft] = useState<QuickBanDraft | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (initialSearch !== undefined) {
      setSearch(initialSearch);
    }
  }, [initialSearch]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return visitors.filter((v) => {
      if (onlyOnline && !v.isOnline) return false;
      if (!q) return true;
      return (
        v.visitorId.toLowerCase().includes(q) ||
        (v.authorKeyHash || '').toLowerCase().includes(q) ||
        v.ipHint.toLowerCase().includes(q) ||
        v.deviceBrowser.toLowerCase().includes(q)
      );
    });
  }, [visitors, search, onlyOnline]);

  function openBanModal(
    v: AdminVisitorRecord,
    banType: 'kick' | 'temporary' | 'permanent',
    banScope: 'kick' | 'visitor' | 'ip' | 'both'
  ) {
    setDraft({
      visitorId: v.visitorId,
      ipHash: v.ipHash || '',
      ipHint: v.ipHint || '',
      banType,
      banScope,
      durationPreset: '1440',
      customHours: '12',
      reason:
        banType === 'kick'
          ? 'Session disconnected by moderator'
          : 'Community guidelines violation',
    });
  }

  function handleCopyVisitorId(id: string) {
    void navigator.clipboard?.writeText(id).then(() => {
      setCopiedId(id);
      onToast('info', `Copied User ID ${id}`);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    });
  }

  if (loading && visitors.length === 0) {
    return <AdminSkeletonBlock rows={7} />;
  }

  const computedUniquePeople =
    typeof uniquePeopleCount === 'number'
      ? uniquePeopleCount
      : new Set(visitors.map((v) => v.personKey || (v.ipHash ? `ip:${v.ipHash}` : `vis:${v.visitorId}`))).size;
  const computedActivePeople =
    typeof activePeopleCount === 'number'
      ? activePeopleCount
      : new Set(
          visitors
            .filter((v) => v.isOnline)
            .map((v) => v.personKey || (v.ipHash ? `ip:${v.ipHash}` : `vis:${v.visitorId}`))
        ).size;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2.5">
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">Unique Users (by IP)</div>
          <div className="text-lg sm:text-xl font-bold font-mono-tabular text-slate-100">
            {computedUniquePeople}
          </div>
        </div>
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">Active Now (by IP)</div>
          <div className="text-lg sm:text-xl font-bold font-mono-tabular text-emerald-400">
            {computedActivePeople}
          </div>
        </div>
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">Device Sessions</div>
          <div className="text-lg sm:text-xl font-bold font-mono-tabular text-blue-300">
            {visitors.length}
          </div>
        </div>
      </div>

      <div className="rounded-xl bg-blue-500/10 border border-blue-500/25 px-4 py-3 flex items-start gap-2.5 text-xs text-blue-200">
        <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
        <span>
          Visitors on the same IP (e.g. phone + laptop on the same network) are grouped as 1 unique
          user and share cross-device post edit/delete ownership. Individual device sessions remain
          listed below for granular moderation.
        </span>
      </div>

      {dbError ? (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 px-4 py-3 text-xs text-rose-200">
          Supabase connection error: {dbError}
        </div>
      ) : (
        schemaMissing && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-4 py-3 text-xs text-amber-200">
            Visitor presence table is not initialized yet. Run{' '}
            <code className="font-mono">supabase/admin_control_center.sql</code> in Supabase SQL Editor.
          </div>
        )
      )}

      <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              if (!e.target.value && onClearInitialSearch) onClearInitialSearch();
            }}
            placeholder="Search visitor ID (dm_vis_...), author key, IP hint, or browser..."
            className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={onlyOnline}
            onChange={(e) => setOnlyOnline(e.target.checked)}
            className="accent-blue-500"
          />
          <span>Online now only</span>
        </label>
      </div>

      {filtered.length === 0 ? (
        <AdminEmptyState
          title="No visitor records found"
          description="Anonymous visitor telemetry populates automatically as visitors browse and interact."
        />
      ) : (
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] divide-y divide-white/[0.06]">
          {filtered.map((v) => (
            <div key={v.visitorId} className="p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono-tabular font-semibold text-slate-100 break-all">
                    {v.visitorId}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyVisitorId(v.visitorId)}
                    className="p-1 rounded bg-white/[0.05] hover:bg-white/[0.1] text-slate-400 hover:text-white shrink-0"
                    title="Copy exact User ID"
                    aria-label={`Copy User ID ${v.visitorId}`}
                  >
                    {copiedId === v.visitorId ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                  {v.isOnline && (
                    <span className="text-[10px] font-semibold uppercase text-emerald-400">
                      Online
                    </span>
                  )}
                  {(v.linkedDeviceCount ?? 1) > 1 && (
                    <span className="text-[10px] font-semibold uppercase text-blue-300 bg-blue-500/15 px-1.5 py-0.5 rounded font-mono-tabular">
                      {v.linkedDeviceCount} devices on IP
                    </span>
                  )}
                  {v.activeBan && (
                    <span className="text-[10px] font-semibold uppercase text-rose-400">
                      {v.activeBan.banType} ({v.activeBan.banScope})
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono-tabular text-slate-400">
                  <span>IP Hint: {v.ipHint || 'unavailable'}</span>
                  <span>Device: {v.deviceBrowser || 'Unknown'}</span>
                  <span>Session Max: {formatAdminDuration(v.maxSessionSec)}</span>
                  <span>
                    Activity: {v.postsCount} posts · {v.commentsCount} cmts
                  </span>
                  <span>Last Seen: {formatAdminDate(v.lastSeen)}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 w-full lg:w-auto pt-2 lg:pt-0 border-t border-white/[0.06] lg:border-0 shrink-0">
                {onViewUserPosts && (
                  <button
                    type="button"
                    onClick={() => onViewUserPosts(v.visitorId)}
                    className="px-2.5 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 text-xs font-medium inline-flex items-center gap-1"
                    title="View all posts by this visitor"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Posts</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openBanModal(v, 'kick', 'kick')}
                  className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs font-medium inline-flex items-center gap-1"
                  title="Revoke active session immediately"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>Kick</span>
                </button>
                <button
                  type="button"
                  onClick={() => openBanModal(v, 'temporary', 'visitor')}
                  className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-200 text-xs font-medium inline-flex items-center gap-1"
                >
                  <Clock className="w-3.5 h-3.5 text-blue-400" />
                  <span>Temp Ban</span>
                </button>
                <button
                  type="button"
                  onClick={() => openBanModal(v, 'permanent', 'visitor')}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs font-medium inline-flex items-center gap-1"
                >
                  <Ban className="w-3.5 h-3.5" />
                  <span>Perm Ban</span>
                </button>
                {v.ipHash && (
                  <button
                    type="button"
                    onClick={() => openBanModal(v, 'temporary', 'ip')}
                    className="px-2.5 py-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 text-xs font-medium inline-flex items-center gap-1"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>IP Ban</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <AdminQuickBanModal
        draft={draft}
        onChange={setDraft}
        onClose={() => setDraft(null)}
        onSuccess={onReload}
        onToast={onToast}
        onConfirm={onConfirm}
      />
    </div>
  );
}

export function AdminBansManager({
  bans,
  schemaMissing,
  dbError,
  loading,
  onReload,
  onToast,
  onConfirm,
}: {
  bans: AdminBanRecord[];
  schemaMissing: boolean;
  dbError?: string | null;
  loading: boolean;
  onReload: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const [filter, setFilter] = useState<'active' | 'expired' | 'all'>('active');
  const [visitorIdInput, setVisitorIdInput] = useState('');
  const [banType, setBanType] = useState<'kick' | 'temporary' | 'permanent'>('temporary');
  const [durationPreset, setDurationPreset] = useState<QuickBanDraft['durationPreset']>('1440');
  const [customHours, setCustomHours] = useState('12');
  const [reason, setReason] = useState('');
  const [creating, setCreating] = useState(false);

  const filtered = useMemo(() => {
    const now = Date.now();
    return bans.filter((b) => {
      const isExpiredTime = b.expires_at ? new Date(b.expires_at).getTime() <= now : false;
      const effectiveActive = b.is_active && !isExpiredTime && !b.revoked_at;
      if (filter === 'active') return effectiveActive;
      if (filter === 'expired') return !effectiveActive;
      return true;
    });
  }, [bans, filter]);

  async function handleCreateManualBan(e: React.FormEvent) {
    e.preventDefault();
    if (!visitorIdInput.trim()) {
      onToast('error', 'Enter a Visitor ID (or launch an action from User Management).');
      return;
    }
    const durationMinutes =
      banType === 'temporary'
        ? durationPreset === 'custom'
          ? Math.max(5, Math.round((Number(customHours) || 1) * 60))
          : Number(durationPreset)
        : undefined;

    setCreating(true);
    try {
      await createAdminBan({
        visitorId: visitorIdInput.trim(),
        banScope: banType === 'kick' ? 'kick' : 'visitor',
        banType,
        durationMinutes,
        reason: reason.trim() || 'Manual moderation action',
      });
      onToast('success', 'Ban / restriction recorded.');
      setVisitorIdInput('');
      setReason('');
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to create ban.');
    } finally {
      setCreating(false);
    }
  }

  async function handleManageBan(
    banId: string,
    action: 'unban' | 'extend' | 'shorten',
    minutesDelta?: number
  ) {
    try {
      await manageAdminBan({ banId, action, minutesDelta });
      onToast('success', `Restriction ${action} updated.`);
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Ban update failed.');
    }
  }

  if (loading && bans.length === 0) {
    return <AdminSkeletonBlock rows={6} />;
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-200">
        <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <span>
          <strong>IP Ban Limitations Notice:</strong> Shared campus Wi-Fi, NAT gateways, and mobile
          carrier networks assign the same public IP to multiple visitors, while dynamic home/mobile
          IPs rotate periodically. Use IP bans conservatively alongside visitor-token bans.
        </span>
      </div>

      {dbError ? (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 px-4 py-3 text-xs text-rose-200">
          Supabase connection error: {dbError}
        </div>
      ) : (
        schemaMissing && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-4 py-3 text-xs text-amber-200">
            Visitor bans table requires running <code className="font-mono">supabase/admin_control_center.sql</code>.
          </div>
        )
      )}

      {/* Manual Ban Creator */}
      <form
        onSubmit={handleCreateManualBan}
        className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3"
      >
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Issue New Restriction
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <input
            type="text"
            value={visitorIdInput}
            onChange={(e) => setVisitorIdInput(e.target.value)}
            placeholder="Visitor ID (dm_vis_...)"
            className="h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 placeholder:text-slate-500"
          />
          <select
            aria-label="Ban type"
            value={banType}
            onChange={(e) => setBanType(e.target.value as 'kick' | 'temporary' | 'permanent')}
            className="h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-200"
          >
            <option value="kick">Kick Active Session</option>
            <option value="temporary">Temporary Ban</option>
            <option value="permanent">Permanent Ban</option>
          </select>
          {banType === 'temporary' ? (
            <div className="flex gap-2">
              <select
                aria-label="Ban duration"
                value={durationPreset}
                onChange={(e) =>
                  setDurationPreset(e.target.value as QuickBanDraft['durationPreset'])
                }
                className="flex-1 h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-200"
              >
                {DURATION_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              {durationPreset === 'custom' && (
                <input
                  type="number"
                  min={1}
                  max={8760}
                  value={customHours}
                  onChange={(e) => setCustomHours(e.target.value)}
                  placeholder="Hrs"
                  className="w-20 h-9 rounded-lg bg-[#090D16] border border-white/10 px-2 text-slate-200"
                />
              )}
            </div>
          ) : (
            <div className="h-9 rounded-lg bg-[#090D16] border border-white/[0.06] px-3 flex items-center text-slate-400">
              {banType === 'kick' ? 'Immediate session revoke' : 'No automatic expiry'}
            </div>
          )}
          <div className="flex gap-2">
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason..."
              className="flex-1 min-w-0 h-9 rounded-lg bg-[#090D16] border border-white/10 px-3 text-slate-100 placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={creating}
              className="px-3.5 h-9 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold whitespace-nowrap disabled:opacity-50"
            >
              Apply
            </button>
          </div>
        </div>
      </form>

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {(['active', 'expired', 'all'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setFilter(tab)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize ${
              filter === tab
                ? 'bg-blue-600 text-white'
                : 'bg-[#0F172A] border border-white/[0.08] text-slate-300 hover:text-white'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <AdminEmptyState
          title="No bans in this view"
          description="Active, expired, and revoked restrictions appear here with full audit timestamps."
        />
      ) : (
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] divide-y divide-white/[0.06]">
          {filtered.map((ban) => {
            const expiredByTime = ban.expires_at
              ? new Date(ban.expires_at).getTime() <= Date.now()
              : false;
            const active = ban.is_active && !ban.revoked_at && !expiredByTime;
            return (
              <div key={ban.id} className="p-3 sm:p-4 flex flex-col md:flex-row md:items-start justify-between gap-3">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-100 capitalize">
                      {ban.ban_type} ({ban.ban_scope})
                    </span>
                    <span
                      className={`text-[10px] font-semibold uppercase ${
                        active ? 'text-rose-400' : 'text-slate-400'
                      }`}
                    >
                      {active ? 'Active' : ban.revoked_at ? 'Revoked' : 'Expired'}
                    </span>
                    {ban.visitor_id && (
                      <span className="font-mono-tabular text-[11px] text-slate-300 break-all">
                        {ban.visitor_id}
                      </span>
                    )}
                    {ban.ip_hint && (
                      <span className="font-mono-tabular text-[11px] text-purple-300">
                        IP: {ban.ip_hint}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-300 break-words">{ban.reason}</p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono-tabular text-slate-400">
                    <span>Created: {formatAdminDate(ban.created_at)}</span>
                    <span>
                      Expires: {ban.expires_at ? formatAdminDate(ban.expires_at) : 'Permanent'}
                    </span>
                  </div>
                </div>

                {active && (
                  <div className="flex flex-wrap items-center gap-1.5 w-full md:w-auto pt-2 md:pt-0 border-t border-white/[0.06] md:border-0 shrink-0">
                    {ban.ban_type === 'temporary' && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleManageBan(ban.id, 'extend', 1440)}
                          className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 inline-flex items-center gap-1"
                        >
                          <Plus className="w-3 h-3 text-blue-400" />
                          <span>+24h</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleManageBan(ban.id, 'shorten', 60)}
                          className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-200 inline-flex items-center gap-1"
                        >
                          <Minus className="w-3 h-3 text-amber-400" />
                          <span>-1h</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        onConfirm({
                          title: 'Revoke restriction (Unban)?',
                          description:
                            'Immediately lift this restriction so the visitor can participate normally again.',
                          confirmLabel: 'Unban Visitor',
                          tone: 'primary',
                          onConfirm: () => handleManageBan(ban.id, 'unban'),
                        })
                      }
                      className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Unban</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
