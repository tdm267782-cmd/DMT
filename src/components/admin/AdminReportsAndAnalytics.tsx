import { useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Flag,
  Heart,
  Info,
  MessageSquare,
  Search,
  Timer,
  Users,
  XCircle,
} from 'lucide-react';
import {
  updateAdminReport,
  type AdminAnalyticsResponse,
} from '../../lib/adminApi';
import type { AdminReportItem } from '../../types';
import {
  AdminEmptyState,
  AdminSkeletonBlock,
  formatAdminDate,
  formatAdminDuration,
} from './AdminShared';
import type { AdminSectionId } from './AdminOverview';

type ReportStatusFilter = 'all' | 'pending' | 'reviewed' | 'dismissed' | 'action_taken';

export function AdminReportsManager({
  reports,
  loading,
  onReload,
  onToast,
  onJumpSection,
}: {
  reports: AdminReportItem[];
  loading: boolean;
  onReload: () => Promise<void> | void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onJumpSection: (section: AdminSectionId) => void;
}) {
  const [filter, setFilter] = useState<ReportStatusFilter>('pending');
  const [search, setSearch] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reports.filter((r) => {
      if (filter !== 'all' && r.status !== filter) return false;
      if (!q) return true;
      return (
        r.reason.toLowerCase().includes(q) ||
        r.details.toLowerCase().includes(q) ||
        (r.targetSnapshot || '').toLowerCase().includes(q) ||
        r.targetId.toLowerCase().includes(q) ||
        r.postId.toLowerCase().includes(q)
      );
    });
  }, [reports, filter, search]);

  async function handleStatusChange(
    report: AdminReportItem,
    status: 'pending' | 'reviewed' | 'dismissed' | 'action_taken'
  ) {
    setBusyId(report.id);
    try {
      await updateAdminReport({
        reportId: report.id,
        status,
        moderationNote: notes[report.id] ?? report.moderationNote ?? '',
      });
      onToast('success', `Report marked ${status.replace('_', ' ')}.`);
      await onReload();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Unable to update report.');
    } finally {
      setBusyId(null);
    }
  }

  if (loading && reports.length === 0) {
    return <AdminSkeletonBlock rows={6} />;
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-blue-500/10 border border-blue-500/25 px-4 py-3 flex items-start gap-2.5 text-xs text-blue-200">
        <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
        <span>
          Reports are queued for manual human review only — no post, comment, or visitor is
          automatically punished from report counts. Review the snapshot and take explicit action if
          needed.
        </span>
      </div>

      <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-3 sm:p-3.5 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-between gap-2.5 sm:gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['pending', 'reviewed', 'dismissed', 'action_taken', 'all'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold capitalize ${
                filter === tab
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#090D16] border border-white/10 text-slate-300 hover:text-white'
              }`}
            >
              {tab.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative min-w-0 sm:min-w-[220px] flex-1 sm:max-w-xs">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search reported content or ID..."
            className="w-full h-9 rounded-lg bg-[#090D16] border border-white/10 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <AdminEmptyState
          title="No reports in this queue"
          description="Incoming visitor abuse reports appear here for manual moderation triage."
        />
      ) : (
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] divide-y divide-white/[0.06]">
          {filtered.map((r) => (
            <div key={r.id} className="p-3 sm:p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-3">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Flag className="w-3.5 h-3.5 text-rose-400" />
                    <span className="font-semibold text-slate-100 capitalize">
                      {r.targetType} · {r.reason.replace('_', ' ')}
                    </span>
                    <span
                      className={`text-[10px] font-semibold uppercase ${
                        r.status === 'pending'
                          ? 'text-amber-400'
                          : r.status === 'action_taken'
                            ? 'text-emerald-400'
                            : 'text-slate-400'
                      }`}
                    >
                      {r.status.replace('_', ' ')}
                    </span>
                    <span className="font-mono-tabular text-[11px] text-slate-500">
                      {formatAdminDate(r.createdAt)}
                    </span>
                  </div>

                  {r.targetSnapshot && (
                    <div className="rounded-lg bg-[#090D16] border border-white/[0.06] px-3 py-2 text-xs text-slate-300 break-words">
                      <span className="text-slate-500">
                        {r.targetAuthorAlias || 'Anonymous'}:{' '}
                      </span>
                      {r.targetSnapshot}
                    </div>
                  )}

                  {r.details && (
                    <p className="text-xs text-slate-400 break-words">Reporter note: {r.details}</p>
                  )}

                  <div className="text-[11px] font-mono-tabular text-slate-500 break-all">
                    Post ID: {r.postId} · Target ID: {r.targetId}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onJumpSection(r.targetType === 'comment' ? 'comments' : 'posts')}
                  className="self-start px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-blue-300 whitespace-nowrap"
                >
                  Open {r.targetType === 'comment' ? 'Comments' : 'Posts'}
                </button>
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
                <input
                  type="text"
                  value={notes[r.id] ?? r.moderationNote ?? ''}
                  onChange={(e) => setNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                  placeholder="Optional moderator note..."
                  className="flex-1 min-w-0 sm:min-w-[200px] h-9 sm:h-8 rounded-lg bg-[#090D16] border border-white/10 px-3 text-xs text-slate-200 placeholder:text-slate-500"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => void handleStatusChange(r, 'reviewed')}
                    className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 text-xs font-medium inline-flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Reviewed</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => void handleStatusChange(r, 'action_taken')}
                    className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-medium"
                  >
                    Action Taken
                  </button>
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => void handleStatusChange(r, 'dismissed')}
                    className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-xs font-medium inline-flex items-center gap-1"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Dismiss</span>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function formatHourWindow(hour: number | null): string {
  if (hour === null || hour < 0 || hour > 23) return 'No data yet';
  const formatHour = (h: number) => {
    const normalized = ((h % 24) + 24) % 24;
    const period = normalized >= 12 ? 'PM' : 'AM';
    const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
    return `${hour12}:00 ${period}`;
  };
  return `${formatHour(hour)} – ${formatHour(hour + 1)}`;
}

export function AdminAnalyticsPanel({
  data,
  days,
  loading,
  onChangeDays,
}: {
  data: AdminAnalyticsResponse | null;
  days: number;
  loading: boolean;
  onChangeDays: (days: number) => void;
}) {
  if (loading && !data) {
    return <AdminSkeletonBlock rows={7} />;
  }

  if (!data) {
    return (
      <AdminEmptyState
        title="Analytics unavailable"
        description="Unable to load community analytics from Firestore/Supabase right now."
      />
    );
  }

  const a = data.analytics;
  const maxHour = Math.max(1, ...a.hourlyActivity);
  const maxDaily = Math.max(
    1,
    ...a.dailySeries.map((d) => Math.max(d.posts, d.likes, d.comments))
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#0F172A] border border-white/[0.08] px-4 py-3">
        <div className="text-xs text-slate-400">
          Integrated live metrics from existing platform visitors, posts, likes, and comments.
        </div>
        <div className="flex items-center gap-1.5">
          {[7, 14, 30, 90].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => onChangeDays(d)}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono-tabular font-semibold ${
                days === d
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#090D16] border border-white/10 text-slate-300 hover:text-white'
              }`}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      {/* Visitor & Active Time KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active Users Now</span>
            <Users className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-slate-100">
            {a.activeUsersCount}
          </div>
          <div className="text-[11px] text-slate-400">Unique people active (last 3 min)</div>
        </div>

        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Total Unique Users</span>
            <Users className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-slate-100">
            {a.totalUsersCount}
          </div>
          <div className="text-[11px] text-slate-400">Deduplicated by IP across devices</div>
        </div>

        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Max Active Session</span>
            <Timer className="w-4 h-4 text-purple-400" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-slate-100">
            {formatAdminDuration(a.maxUserActiveSec)}
          </div>
          <div className="text-[11px] text-slate-400">
            Avg session: {formatAdminDuration(a.avgUserActiveSec)}
          </div>
        </div>

        <div className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Peak Active Hour</span>
            <Activity className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-base font-bold font-mono-tabular text-slate-100 pt-1">
            {formatHourWindow(a.peakActiveHour)}
          </div>
          <div className="text-[11px] text-slate-400">
            {a.peakActiveHourCount} events in peak hour
          </div>
        </div>
      </div>

      {/* Posts, Views & Likes Windows */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {[
          { label: 'Total Views', value: a.totalViews ?? 0, icon: Eye, color: 'text-blue-400' },
          { label: `Views (${days}d)`, value: a.viewsInRange ?? 0, icon: Eye, color: 'text-purple-400' },
          { label: 'Posts (1h)', value: a.postsLastHour, icon: Clock, color: 'text-blue-400' },
          { label: 'Posts (7d)', value: a.postsLastWeek, icon: FileText, color: 'text-blue-400' },
          { label: 'Posts (30d)', value: a.postsLastMonth, icon: FileText, color: 'text-purple-400' },
          { label: `Posts (${days}d)`, value: a.postsInRange, icon: BarChart3, color: 'text-slate-200' },
          { label: 'Likes (7d)', value: a.likesLastWeek, icon: Heart, color: 'text-rose-400' },
          { label: 'Likes (30d)', value: a.likesLastMonth, icon: Heart, color: 'text-purple-400' },
          { label: `Comments (${days}d)`, value: a.commentsInRange, icon: MessageSquare, color: 'text-emerald-400' },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-3.5 space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>{item.label}</span>
                <Icon className={`w-3.5 h-3.5 ${item.color}`} />
              </div>
              <div className="text-xl font-bold font-mono-tabular text-slate-100">
                {item.value}
              </div>
            </div>
          );
        })}
      </div>

      {/* Daily Trend Chart */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Daily Activity Trend ({days} Days)
          </h3>
          <div className="flex items-center gap-3 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-blue-500 inline-block" /> Posts
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-purple-500 inline-block" /> Likes
            </span>
          </div>
        </div>

        <div className="h-36 flex items-end gap-[2px] sm:gap-1 pt-2">
          {a.dailySeries.slice(-30).map((day) => {
            const postPct = Math.max(day.posts > 0 ? 6 : 2, Math.round((day.posts / maxDaily) * 100));
            const likePct = Math.max(day.likes > 0 ? 6 : 2, Math.round((day.likes / maxDaily) * 100));
            return (
              <div
                key={day.date}
                title={`${day.date}: ${day.posts} posts, ${day.likes} likes, ${day.comments} comments`}
                className="flex-1 h-full flex items-end justify-center gap-0.5"
              >
                <div
                  className="flex-1 bg-blue-500/80 rounded-t"
                  style={{ height: `${postPct}%` }}
                />
                <div
                  className="flex-1 bg-purple-500/75 rounded-t"
                  style={{ height: `${likePct}%` }}
                />
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono-tabular text-slate-500">
          <span>{a.dailySeries[Math.max(0, a.dailySeries.length - 30)]?.date}</span>
          <span>Likes last 30d: {a.likesLastMonth}</span>
          <span>{a.dailySeries[a.dailySeries.length - 1]?.date}</span>
        </div>
      </section>

      {/* 24-Hour Distribution */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold uppercase tracking-wider text-slate-300">
            24-Hour Activity Distribution
          </span>
          <span className="font-mono-tabular text-[11px] text-slate-400">
            All-time posts: {a.totalPostsAllTime}
          </span>
        </div>

        <div className="h-28 flex items-end gap-[2px] sm:gap-1">
          {a.hourlyActivity.map((count, hour) => {
            const pct = Math.max(4, Math.round((count / maxHour) * 100));
            const isPeak = a.peakActiveHour === hour && count > 0;
            return (
              <div
                key={hour}
                title={`${formatHourWindow(hour)}: ${count} events`}
                className="flex-1 h-full flex items-end"
              >
                <div
                  className={`w-full rounded-t ${
                    isPeak
                      ? 'bg-purple-500'
                      : count > 0
                        ? 'bg-blue-500/70'
                        : 'bg-slate-800'
                  }`}
                  style={{ height: `${count > 0 ? pct : 4}%` }}
                />
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between text-[10px] font-mono-tabular text-slate-500">
          <span>12 AM</span>
          <span>6 AM</span>
          <span>12 PM</span>
          <span>6 PM</span>
          <span>11 PM</span>
        </div>
      </section>
    </div>
  );
}
