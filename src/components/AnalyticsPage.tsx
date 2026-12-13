import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  BarChart3,
  Clock,
  FileText,
  Flame,
  Heart,
  Loader2,
  Moon,
  RefreshCw,
  Sun,
  Timer,
  Users,
} from 'lucide-react';
import {
  DEFAULT_SITE_CONFIG,
  fetchSecretAnalytics,
  fetchSiteConfig,
  type SecretAnalyticsData,
} from '../lib/api';
import type { SiteConfig } from '../types';
import { BrandLogo } from './BrandLogo';

interface AnalyticsPageProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

function formatDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) {
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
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

export function AnalyticsPage({ theme, onToggleTheme }: AnalyticsPageProps) {
  const [siteConfig, setSiteConfig] = useState<SiteConfig>(DEFAULT_SITE_CONFIG);
  const [analytics, setAnalytics] = useState<SecretAnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    setError(null);
    try {
      const [cfg, data] = await Promise.all([
        fetchSiteConfig().catch(() => DEFAULT_SITE_CONFIG),
        fetchSecretAnalytics(),
      ]);
      setSiteConfig(cfg);
      setAnalytics(data);
    } catch {
      setError('Unable to load analytics right now. Please try refreshing.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    document.title = 'Analytics · DARK MONASTALKS';
    void loadAnalytics();

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAnalytics();
      }
    }, 30_000);

    return () => window.clearInterval(timer);
  }, [loadAnalytics]);

  const maxHourBucket = analytics
    ? Math.max(1, ...analytics.hourlyActivity)
    : 1;

  return (
    <div className="min-h-screen bg-[#F4F4F5] dark:bg-[#090909] text-zinc-900 dark:text-[#F5F5F5]">
      <div className="max-w-4xl mx-auto px-4 py-6 sm:py-8 space-y-6">
        {/* Header */}
        <header className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] overflow-hidden">
          <div className="crimson-hairline" />
          <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <BrandLogo size="sm" logoUrl={siteConfig.logoUrl} alt={siteConfig.siteName} />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="font-display text-sm sm:text-base font-bold tracking-wider truncate">
                    {siteConfig.siteName}
                  </h1>
                  <span className="px-2 py-0.5 rounded-md bg-[#B91C1C]/15 text-[#B91C1C] dark:text-[#EF4444] text-[10px] font-semibold uppercase tracking-wider shrink-0">
                    Analytics
                  </span>
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                  Private live community &amp; engagement metrics
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void loadAnalytics(true)}
                disabled={refreshing}
                className="min-h-[38px] px-3 rounded-xl bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444] ${
                    refreshing ? 'animate-spin' : ''
                  }`}
                />
                <span>Refresh</span>
              </button>

              <button
                type="button"
                onClick={onToggleTheme}
                aria-label="Toggle theme"
                className="w-9 h-9 rounded-xl bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] flex items-center justify-center text-zinc-600 dark:text-[#A1A1AA]"
              >
                {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              <Link
                to="/"
                className="min-h-[38px] px-3 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Feed</span>
              </Link>
            </div>
          </div>
        </header>

        {loading ? (
          <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-12 flex flex-col items-center gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-[#B91C1C]" />
            <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">Loading analytics...</p>
          </div>
        ) : error ? (
          <div className="rounded-2xl bg-red-50 dark:bg-[#B91C1C]/15 border border-red-200 dark:border-[#EF4444]/30 p-5 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        ) : analytics ? (
          <>
            {/* Users & Active Time Row */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-[#A1A1AA]">
                  <span>Active Users Now</span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    Live
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono-tabular">
                  {analytics.activeUsersCount}
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                  Visitors active in the last 3 min
                </div>
              </div>

              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-[#A1A1AA]">
                  <span>Total Users</span>
                  <Users className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444]" />
                </div>
                <div className="text-3xl font-bold font-mono-tabular">
                  {analytics.totalUsersCount}
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                  Unique visitors all time
                </div>
              </div>

              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-[#A1A1AA]">
                  <span>User&apos;s Max Active Time</span>
                  <Timer className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444]" />
                </div>
                <div className="text-3xl font-bold font-mono-tabular">
                  {formatDuration(analytics.maxUserActiveSec)}
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                  Avg session: {formatDuration(analytics.avgUserActiveSec)}
                </div>
              </div>

              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-[#A1A1AA]">
                  <span>Peak Active Time</span>
                  <Activity className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444]" />
                </div>
                <div className="text-lg sm:text-xl font-bold font-mono-tabular pt-1">
                  {formatHourWindow(analytics.peakActiveHour)}
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                  Busiest hour (local timezone)
                </div>
              </div>
            </section>

            {/* Posts Activity Row */}
            <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#A1A1AA]">
                  <FileText className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444]" />
                  <span>Posts Published</span>
                </div>
                <span className="text-xs font-mono-tabular text-zinc-500 dark:text-[#A1A1AA]">
                  All time: {analytics.totalPostsAllTime}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-4 space-y-1">
                  <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-[#A1A1AA]">
                    <span>Last Hour</span>
                    <Clock className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
                  </div>
                  <div className="text-2xl font-bold font-mono-tabular">
                    {analytics.postsLastHour}
                  </div>
                </div>

                <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-4 space-y-1">
                  <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-[#A1A1AA]">
                    <span>Last Week (7d)</span>
                    <Flame className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
                  </div>
                  <div className="text-2xl font-bold font-mono-tabular">
                    {analytics.postsLastWeek}
                  </div>
                </div>

                <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-4 space-y-1">
                  <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-[#A1A1AA]">
                    <span>Last Month (30d)</span>
                    <BarChart3 className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
                  </div>
                  <div className="text-2xl font-bold font-mono-tabular">
                    {analytics.postsLastMonth}
                  </div>
                </div>
              </div>
            </section>

            {/* Likes Activity Row */}
            <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 sm:p-5 space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#A1A1AA]">
                <Heart className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444]" />
                <span>Likes Engagement</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-4 space-y-1">
                  <div className="text-xs text-zinc-500 dark:text-[#A1A1AA]">Likes Last Week (7d)</div>
                  <div className="text-2xl font-bold font-mono-tabular text-[#B91C1C] dark:text-[#EF4444]">
                    {analytics.likesLastWeek}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                    Total likes on posts from the past 7 days
                  </div>
                </div>

                <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] p-4 space-y-1">
                  <div className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                    Likes Last Month (30d)
                  </div>
                  <div className="text-2xl font-bold font-mono-tabular text-[#B91C1C] dark:text-[#EF4444]">
                    {analytics.likesLastMonth}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                    Total likes on posts from the past 30 days
                  </div>
                </div>
              </div>
            </section>

            {/* 24-Hour Activity Distribution */}
            <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-[#A1A1AA]">
                  <BarChart3 className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444]" />
                  <span>24-Hour Activity Distribution (Last 30 Days)</span>
                </div>
                <span className="text-[11px] font-mono-tabular text-zinc-400">
                  Updated {analytics.fetchedAt.toLocaleTimeString()}
                </span>
              </div>

              <div className="h-32 flex items-end gap-1 pt-2">
                {analytics.hourlyActivity.map((count, hour) => {
                  const pct = Math.max(4, Math.round((count / maxHourBucket) * 100));
                  const isPeak = analytics.peakActiveHour === hour && count > 0;
                  return (
                    <div
                      key={hour}
                      className="flex-1 h-full flex flex-col items-center justify-end gap-1 group"
                      title={`${formatHourWindow(hour)}: ${count} events`}
                    >
                      <div className="w-full flex-1 flex items-end">
                        <div
                          className={`w-full rounded-t transition-all ${
                            isPeak
                              ? 'bg-[#EF4444]'
                              : count > 0
                                ? 'bg-[#B91C1C]/70 group-hover:bg-[#EF4444]'
                                : 'bg-zinc-200 dark:bg-[#242424]'
                          }`}
                          style={{ height: `${count > 0 ? pct : 4}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between text-[10px] font-mono-tabular text-zinc-400 dark:text-zinc-500">
                <span>12 AM</span>
                <span>6 AM</span>
                <span>12 PM</span>
                <span>6 PM</span>
                <span>11 PM</span>
              </div>
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}
