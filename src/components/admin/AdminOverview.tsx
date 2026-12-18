import {
  Activity,
  Ban,
  Bell,
  CheckCircle2,
  Eye,
  FileText,
  Flag,
  Heart,
  Image as ImageIcon,
  MessageSquare,
  ShieldAlert,
  ThumbsDown,
  Users,
  Wrench,
} from 'lucide-react';
import type { AdminOverviewData } from '../../lib/adminApi';
import { formatCompactViews } from '../../lib/viewsAndSchedule';
import { AdminEmptyState, AdminSkeletonBlock, formatAdminDate } from './AdminShared';

export type AdminSectionId =
  | 'overview'
  | 'posts'
  | 'comments'
  | 'visitors'
  | 'bans'
  | 'reports'
  | 'analytics'
  | 'notifications'
  | 'controls'
  | 'maintenance'
  | 'logs'
  | 'data'
  | 'settings';

export function AdminOverview({
  data,
  loading,
  onNavigate,
}: {
  data: AdminOverviewData | null;
  loading: boolean;
  onNavigate: (section: AdminSectionId) => void;
}) {
  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-[#0F172A] border border-white/[0.08] animate-pulse" />
          ))}
        </div>
        <AdminSkeletonBlock rows={6} />
      </div>
    );
  }

  if (!data) {
    return (
      <AdminEmptyState
        title="Overview unavailable"
        description="Unable to load platform overview metrics right now."
      />
    );
  }

  const { stats, siteStatus, diagnostics } = data;

  const kpiCards = [
    { label: 'Total Posts', value: stats.totalPosts, sub: `${stats.totalTextPosts} text · ${stats.totalImagePosts} image`, icon: FileText, accent: 'text-blue-400', target: 'posts' as const },
    { label: 'Text Posts', value: stats.totalTextPosts, sub: 'Permanent records', icon: FileText, accent: 'text-slate-300', target: 'posts' as const },
    { label: 'Image Posts', value: stats.totalImagePosts, sub: '30-day retention rule', icon: ImageIcon, accent: 'text-purple-400', target: 'posts' as const },
    { label: 'Post Views', value: stats.totalViews ?? 0, sub: 'Unique per post', icon: Eye, accent: 'text-blue-400', target: 'posts' as const },
    { label: 'Comments & Replies', value: stats.totalCommentsAndReplies, sub: `${stats.totalComments} comments · ${stats.totalReplies} replies`, icon: MessageSquare, accent: 'text-blue-400', target: 'comments' as const },
    { label: 'Total Likes', value: stats.totalLikes, sub: 'Across visible posts', icon: Heart, accent: 'text-emerald-400', target: 'analytics' as const },
    { label: 'Total Dislikes', value: stats.totalDislikes, sub: 'Across visible posts', icon: ThumbsDown, accent: 'text-amber-400', target: 'posts' as const },
    { label: 'Reports', value: stats.totalReports, sub: `${stats.pendingReports} pending triage`, icon: Flag, accent: stats.pendingReports > 0 ? 'text-rose-400' : 'text-slate-300', target: 'reports' as const },
    { label: 'Push Subscribers', value: stats.activeSubscribers, sub: `${stats.totalSubscribers} total saved`, icon: Bell, accent: 'text-purple-400', target: 'notifications' as const },
    { label: 'Active Bans', value: stats.activeBans, sub: 'Enforced server-side', icon: Ban, accent: stats.activeBans > 0 ? 'text-rose-400' : 'text-slate-300', target: 'bans' as const },
    { label: 'Unique Visitors', value: stats.totalTrackedVisitors, sub: `${stats.activeVisitorsNow} active now · by IP`, icon: Users, accent: 'text-blue-400', target: 'visitors' as const },
  ];

  const hasConnectionIssue =
    diagnostics.dbConfigured === false ||
    Boolean(diagnostics.keyTypeWarning) ||
    Boolean(diagnostics.dbError) ||
    !diagnostics.supabaseServiceConfigured;

  const missingTablesText =
    diagnostics.missingTables && diagnostics.missingTables.length > 0
      ? diagnostics.missingTables.join(', ')
      : '';

  const effectiveMaint = siteStatus.effectiveMaintenanceMode ?? siteStatus.maintenanceMode;
  const statusItems = [
    {
      label: 'Site Availability',
      value: effectiveMaint
        ? siteStatus.maintenanceSource === 'scheduled'
          ? 'Scheduled 404'
          : 'Stealth 404 On'
        : 'Live & Online',
      ok: !effectiveMaint,
    },
    {
      label: 'Public Feed',
      value: siteStatus.enablePublicFeed ? 'Visible' : 'Hidden',
      ok: siteStatus.enablePublicFeed,
    },
    {
      label: 'New Posting',
      value: siteStatus.postingEnabled ? 'Enabled' : 'Paused',
      ok: siteStatus.postingEnabled,
    },
    {
      label: 'Web Push',
      value: siteStatus.enableNotifications ? 'Enabled' : 'Paused',
      ok: siteStatus.enableNotifications,
    },
    {
      label: 'Supabase Admin',
      value: hasConnectionIssue
        ? diagnostics.dbConfigured === false
          ? 'Key Missing'
          : 'Auth / Key Error'
        : diagnostics.schemaReady
          ? 'Ready'
          : 'Migration Required',
      ok: !hasConnectionIssue && diagnostics.schemaReady,
    },
    {
      label: 'VAPID Keys',
      value: diagnostics.vapidConfigured ? 'Configured' : 'Missing',
      ok: diagnostics.vapidConfigured,
    },
  ];

  return (
    <div className="space-y-6">
      {hasConnectionIssue ? (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-200">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-rose-100">
                Supabase server admin connection failed
                {diagnostics.supabaseProjectHost
                  ? ` (${diagnostics.supabaseProjectHost})`
                  : ''}
              </div>
              <div>
                {diagnostics.keyTypeWarning ||
                  diagnostics.dbError ||
                  'Set SUPABASE_SERVICE_ROLE_KEY and VITE_SUPABASE_URL in Vercel Environment Variables and redeploy.'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 font-semibold whitespace-nowrap"
          >
            Inspect Settings
          </button>
        </div>
      ) : (
        !data.schemaReady && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <span>
                  Connected to{' '}
                  <code className="font-mono text-amber-100">
                    {diagnostics.supabaseProjectHost || 'Supabase'}
                  </code>
                  , but required Admin tables/columns were not found. Run the updated{' '}
                  <code className="font-mono text-amber-100">supabase/admin_control_center.sql</code>{' '}
                  in Supabase SQL Editor (including{' '}
                  <code className="font-mono text-amber-100">NOTIFY pgrst, &apos;reload schema&apos;;</code>
                  ).
                </span>
                {missingTablesText && (
                  <div className="text-[11px] font-mono text-amber-300">
                    Missing / stale cache: {missingTablesText}
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-semibold whitespace-nowrap"
            >
              View Setup Checklist
            </button>
          </div>
        )
      )}

      {/* Website Status Strip */}
      <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-white/[0.06]">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
            <Activity className="w-4 h-4 text-blue-400" />
            <span>Website Status & Readiness</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('maintenance')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>Maintenance Controls</span>
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {statusItems.map((item) => (
            <div key={item.label} className="space-y-0.5">
              <div className="text-[11px] text-slate-400">{item.label}</div>
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <CheckCircle2
                  className={`w-3.5 h-3.5 shrink-0 ${item.ok ? 'text-emerald-400' : 'text-amber-400'}`}
                />
                <span className={item.ok ? 'text-slate-100' : 'text-amber-300'}>{item.value}</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Primary KPI Grid */}
      <section className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5 sm:gap-3">
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              type="button"
              onClick={() => onNavigate(card.target)}
              className="text-left rounded-xl bg-[#0F172A] border border-white/[0.08] hover:border-blue-500/45 p-3 sm:p-4 space-y-1.5 sm:space-y-2 transition-colors"
            >
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <span className="truncate">{card.label}</span>
                <Icon className={`w-4 h-4 shrink-0 ${card.accent}`} />
              </div>
              <div className="text-xl sm:text-2xl font-bold font-mono-tabular text-slate-100">
                {card.value}
              </div>
              <div className="text-[11px] text-slate-400 truncate">{card.sub}</div>
            </button>
          );
        })}
      </section>

      {/* Recent & Popular Posts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.06]">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Recent Posts
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('posts')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300"
            >
              Manage all
            </button>
          </div>
          {data.recentPosts.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">No posts recorded yet.</div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {data.recentPosts.map((post) => (
                <div key={post.id} className="px-4 py-3 flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-slate-200 truncate">
                        {post.authorAlias}
                      </span>
                      <span className="text-slate-500 font-mono-tabular whitespace-nowrap">
                        {formatAdminDate(post.createdAt)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 line-clamp-1">
                      {post.content || `[${post.images.length} photo(s)]`}
                    </p>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-slate-400 shrink-0 whitespace-nowrap">
                    {formatCompactViews(post.viewsCount ?? 0)}V · {post.likesCount}L · {post.commentsCount}C
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.06]">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Most Popular Posts
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('posts')}
              className="text-xs font-medium text-purple-400 hover:text-purple-300"
            >
              Open posts
            </button>
          </div>
          {data.popularPosts.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">No active popular posts yet.</div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {data.popularPosts.map((post) => (
                <div key={post.id} className="px-4 py-3 flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-slate-200 truncate">
                        {post.authorAlias}
                      </span>
                      <span className="text-[10px] font-mono-tabular uppercase text-purple-400">
                        score {post.engagementScore}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 line-clamp-1">
                      {post.content || `[${post.images.length} photo(s)]`}
                    </p>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-slate-400 shrink-0 whitespace-nowrap">
                    {formatCompactViews(post.viewsCount ?? 0)} views · {post.likesCount} likes · {post.commentsCount} cmts
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Recent Reports & Recent Moderation Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.06]">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Recent Reports
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300"
            >
              Review queue
            </button>
          </div>
          {data.recentReports.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">No reports submitted yet.</div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {data.recentReports.slice(0, 6).map((r) => (
                <div key={r.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-200 capitalize">
                      {r.target_type} · {r.reason.replace('_', ' ')}
                    </span>
                    <div className="text-[11px] font-mono-tabular text-slate-500 truncate">
                      {r.target_id} · {formatAdminDate(r.created_at)}
                    </div>
                  </div>
                  <span
                    className={`text-[11px] font-semibold uppercase shrink-0 ${
                      r.status === 'pending'
                        ? 'text-amber-400'
                        : r.status === 'action_taken'
                          ? 'text-emerald-400'
                          : 'text-slate-400'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl bg-[#0F172A] border border-white/[0.08] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.06]">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Recent Admin Activity
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('logs')}
              className="text-xs font-medium text-purple-400 hover:text-purple-300"
            >
              All logs
            </button>
          </div>
          {data.recentLogs.length === 0 ? (
            <div className="p-6 text-xs text-slate-400">No admin audit logs recorded yet.</div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {data.recentLogs.slice(0, 6).map((log) => (
                <div key={log.id} className="px-4 py-2.5 flex items-start justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="text-slate-200 truncate">{log.summary}</div>
                    <div className="text-[11px] font-mono-tabular text-slate-500">
                      {log.action_type} · {formatAdminDate(log.created_at)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
