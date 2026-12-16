import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  FileClock,
  HardDrive,
  Loader2,
  Lock,
  Search,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  downloadAdminExport,
  triggerAdminCleanup,
  type AdminAuditLogRecord,
  type AdminStorageDiagnostics,
} from '../../lib/adminApi';
import {
  AdminEmptyState,
  AdminSkeletonBlock,
  formatAdminBytes,
  formatAdminDate,
  type ConfirmDialogState,
} from './AdminShared';

export function AdminLogsPanel({
  logs,
  schemaMissing,
  dbError,
  loading,
}: {
  logs: AdminAuditLogRecord[];
  schemaMissing: boolean;
  dbError?: string | null;
  loading: boolean;
}) {
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('');

  const actionTypes = useMemo(
    () => Array.from(new Set(logs.map((l) => l.action_type))).sort(),
    [logs]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((l) => {
      if (actionFilter && l.action_type !== actionFilter) return false;
      if (!q) return true;
      return (
        l.summary.toLowerCase().includes(q) ||
        l.action_type.toLowerCase().includes(q) ||
        (l.target_id || '').toLowerCase().includes(q)
      );
    });
  }, [logs, search, actionFilter]);

  if (loading && logs.length === 0) {
    return <AdminSkeletonBlock rows={7} />;
  }

  return (
    <div className="space-y-4">
      {dbError ? (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 px-4 py-3 text-xs text-rose-200">
          Supabase admin error: {dbError}
        </div>
      ) : (
        schemaMissing && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-4 py-3 text-xs text-amber-200">
            Audit logs require running <code className="font-mono">supabase/admin_control_center.sql</code>.
          </div>
        )
      )}

      <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-3 sm:p-3.5 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-3">
        <div className="relative flex-1 min-w-0 sm:min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search activity summary, action type, or target..."
            className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500"
          />
        </div>

        <select
          aria-label="Filter logs by action"
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
          className="h-9 w-full sm:w-auto rounded-lg bg-[#090D16] border border-white/10 px-3 text-xs text-slate-200"
        >
          <option value="">All Action Types ({logs.length})</option>
          {actionTypes.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <AdminEmptyState
          title="No audit log entries"
          description="Admin logins, moderation actions, control changes, bans, and cleanups are recorded automatically."
        />
      ) : (
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] divide-y divide-white/[0.06]">
          {filtered.map((log) => (
            <div key={log.id} className="p-3 sm:p-4 space-y-1 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <FileClock className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
                  <span className="font-semibold text-slate-100 break-words">{log.summary}</span>
                </div>
                <span className="font-mono-tabular text-[11px] text-slate-500">
                  {formatAdminDate(log.created_at)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono-tabular text-slate-400 break-all">
                <span>Action: {log.action_type}</span>
                <span>Target: {log.target_type}{log.target_id ? ` (${log.target_id})` : ''}</span>
                <span>Admin: {log.admin_username}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AdminDataPanel({
  storageDiag,
  loading,
  onReload,
  onToast,
  onConfirm,
}: {
  storageDiag: AdminStorageDiagnostics | null;
  loading: boolean;
  onReload: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onConfirm: (dialog: ConfirmDialogState) => void;
}) {
  const [exporting, setExporting] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);

  async function handleExport(
    dataset: 'posts' | 'comments' | 'reports' | 'bans' | 'logs',
    format: 'json' | 'csv'
  ) {
    const key = `${dataset}:${format}`;
    setExporting(key);
    try {
      await downloadAdminExport(dataset, format);
      onToast('success', `Exported ${dataset}.${format} cleanly (secrets excluded).`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(null);
    }
  }

  async function runCleanupNow() {
    setCleaning(true);
    try {
      const res = await triggerAdminCleanup();
      const summary = res.result;
      onToast(
        'success',
        summary
          ? `Cleanup complete: ${summary.postsDeleted} expired post(s), ${summary.imagesDeleted} image(s) deleted (${summary.textPostsSkipped} permanent text posts preserved).`
          : 'Cleanup executed.'
      );
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Cleanup failed.');
    } finally {
      setCleaning(false);
    }
  }

  if (loading && !storageDiag) {
    return <AdminSkeletonBlock rows={6} />;
  }

  const datasets: Array<{ id: 'posts' | 'comments' | 'reports' | 'bans' | 'logs'; label: string }> = [
    { id: 'posts', label: 'Posts Dataset' },
    { id: 'comments', label: 'Comments & Replies' },
    { id: 'reports', label: 'Moderation Reports' },
    { id: 'bans', label: 'Visitor Bans & Kicks' },
    { id: 'logs', label: 'Admin Audit Logs' },
  ];

  return (
    <div className="space-y-5">
      {/* Supabase Storage & Expiration Cleanup */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
            <HardDrive className="w-4 h-4 text-purple-400" />
            <span>Supabase Media Storage & 30-Day Expiration Cleanup</span>
          </div>

          <button
            type="button"
            disabled={cleaning}
            onClick={() =>
              onConfirm({
                title: 'Run Expired Image Posts Cleanup Now?',
                description:
                  'Deletes expired image posts (30+ days old) along with their associated comments, reactions, reports, and Supabase Storage images. Text-only permanent posts are never touched.',
                confirmLabel: 'Run Cleanup Now',
                tone: 'primary',
                onConfirm: runCleanupNow,
              })
            }
            className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {cleaning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>Run Expired Image Cleanup</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="rounded-lg bg-[#090D16] border border-white/[0.06] p-3.5 space-y-1">
            <div className="text-slate-400">Storage Bucket</div>
            <div className="font-mono-tabular font-semibold text-slate-100">
              {storageDiag?.storage.bucketName || 'darkmonastalks-images'}
            </div>
            <div className="text-[11px] text-slate-400">
              {storageDiag?.storage.available ? 'Connected' : 'Service key required'}
            </div>
          </div>
          <div className="rounded-lg bg-[#090D16] border border-white/[0.06] p-3.5 space-y-1">
            <div className="text-slate-400">Stored Media Files</div>
            <div className="text-xl font-bold font-mono-tabular text-slate-100">
              {storageDiag?.storage.fileCount ?? 0}
            </div>
            <div className="text-[11px] text-slate-400">
              Total size: {formatAdminBytes(storageDiag?.storage.totalBytes || 0)}
            </div>
          </div>
          <div className="rounded-lg bg-[#090D16] border border-white/[0.06] p-3.5 space-y-1">
            <div className="text-slate-400">Last Cleanup Run</div>
            <div className="font-mono-tabular font-semibold text-slate-100">
              {storageDiag?.lastCleanup
                ? formatAdminDate(storageDiag.lastCleanup.ranAt)
                : 'Not run this session'}
            </div>
            <div className="text-[11px] text-slate-400">
              {storageDiag?.lastCleanup
                ? `${storageDiag.lastCleanup.postsDeleted} posts · ${storageDiag.lastCleanup.imagesDeleted} images purged`
                : 'Cron runs daily; manual trigger ready'}
            </div>
          </div>
        </div>
      </section>

      {/* Exports */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
          <Database className="w-4 h-4 text-blue-400" />
          <span>Safe Data Exports (JSON &amp; CSV)</span>
        </div>
        <p className="text-xs text-slate-400">
          All exports automatically exclude passwords, VAPID private keys, Supabase keys, and
          unmasked visitor IP addresses. CSV exports escape spreadsheet formulas cleanly.
        </p>

        <div className="divide-y divide-white/[0.06]">
          {datasets.map((d) => (
            <div key={d.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-200">{d.label}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(exporting)}
                  onClick={() => void handleExport(d.id, 'json')}
                  className="px-3 py-1.5 rounded-lg bg-[#090D16] border border-white/10 hover:border-blue-500 text-slate-200 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5 text-blue-400" />
                  <span>JSON</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(exporting)}
                  onClick={() => void handleExport(d.id, 'csv')}
                  className="px-3 py-1.5 rounded-lg bg-[#090D16] border border-white/10 hover:border-purple-500 text-slate-200 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5 text-purple-400" />
                  <span>CSV</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function AdminSettingsPanel({
  storageDiag,
}: {
  storageDiag: AdminStorageDiagnostics | null;
}) {
  const diag = storageDiag?.diagnostics;

  const missingList = diag?.missingTables?.length ? diag.missingTables.join(', ') : '';
  const checks = [
    {
      label: 'ADMIN_USERNAME & ADMIN_PASSWORD',
      ok: Boolean(diag?.adminEnvConfigured),
      detail: diag?.adminEnvConfigured
        ? `Active single admin user: ${diag.adminUsername}`
        : 'Add ADMIN_USERNAME and ADMIN_PASSWORD in Vercel Environment Variables.',
    },
    {
      label: 'SUPABASE_SERVICE_ROLE_KEY',
      ok: Boolean(diag?.supabaseServiceConfigured),
      detail: diag?.supabaseServiceConfigured
        ? `Connected to ${diag?.supabaseProjectHost || 'Supabase'} with server admin privileges.`
        : diag?.keyTypeWarning ||
          diag?.dbError ||
          'Missing or invalid SUPABASE_SERVICE_ROLE_KEY / VITE_SUPABASE_URL in Vercel Environment Variables.',
    },
    {
      label: 'Web Push VAPID Keys',
      ok: Boolean(diag?.vapidConfigured),
      detail: diag?.vapidConfigured
        ? 'VAPID public & private keys configured on server.'
        : 'Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.',
    },
    {
      label: 'Admin Control Center SQL Migration',
      ok: Boolean(diag?.schemaReady),
      detail: diag?.schemaReady
        ? 'All 11 control, moderation, view-tracking, ban, report, push, and audit tables verified.'
        : !diag?.supabaseServiceConfigured
          ? 'Fix SUPABASE_SERVICE_ROLE_KEY connection above first so the server can verify your tables.'
          : missingList
            ? `Missing / stale schema cache on ${diag?.supabaseProjectHost || 'Supabase'}: ${missingList}. Run updated supabase/admin_control_center.sql in SQL Editor.`
            : 'Run supabase/admin_control_center.sql in your Supabase SQL Editor.',
    },
  ];

  return (
    <div className="space-y-5">
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
          <Lock className="w-4 h-4 text-blue-400" />
          <span>Security & Environment Readiness</span>
        </div>

        <div className="space-y-2.5">
          {checks.map((c) => (
            <div
              key={c.label}
              className="rounded-lg bg-[#090D16] border border-white/[0.06] px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs"
            >
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-100">{c.label}</div>
                <div className="text-[11px] text-slate-400">{c.detail}</div>
              </div>
              {c.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-2 text-xs text-slate-300 leading-relaxed">
        <div className="font-semibold text-slate-100">Active Authentication Policy</div>
        <ul className="space-y-1 text-slate-400 list-disc pl-4">
          <li>
            Single environment-backed admin account (no public registration, no secondary admin
            accounts, no passwords stored in browser storage).
          </li>
          <li>
            Signed <code className="font-mono text-slate-200">HttpOnly</code> session cookie with{' '}
            {diag?.inactivityTimeoutMinutes ?? 30}-minute inactivity timeout and{' '}
            {diag?.maxSessionHours ?? 8}-hour maximum session lifetime.
          </li>
          <li>
            CSRF origin + custom header checks on all admin mutations and 5-attempt 15-minute
            login brute-force lockout.
          </li>
        </ul>
      </section>
    </div>
  );
}
