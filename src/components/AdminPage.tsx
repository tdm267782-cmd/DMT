import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  Ban,
  BarChart3,
  Bell,
  Database,
  ExternalLink,
  FileClock,
  FileText,
  Flag,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import {
  fetchAdminAnalytics,
  fetchAdminBans,
  fetchAdminComments,
  fetchAdminControls,
  fetchAdminLogs,
  fetchAdminOverview,
  fetchAdminPosts,
  fetchAdminPushDiagnostics,
  fetchAdminReportsList,
  fetchAdminStorage,
  fetchAdminVisitors,
  getAdminSession,
  loginAdmin,
  logoutAdmin,
  type AdminAnalyticsResponse,
  type AdminAuditLogRecord,
  type AdminBanRecord,
  type AdminCommentRecord,
  type AdminOverviewData,
  type AdminPostRecord,
  type AdminPushDiagnostics,
  type AdminSessionInfo,
  type AdminStorageDiagnostics,
  type AdminVisitorRecord,
} from '../lib/adminApi';
import type { AdminReportItem, SiteConfig } from '../types';
import { BrandLogo } from './BrandLogo';
import { AdminOverview, type AdminSectionId } from './admin/AdminOverview';
import { AdminPostsManager } from './admin/AdminPostsManager';
import { AdminCommentsManager } from './admin/AdminCommentsManager';
import { AdminBansManager, AdminVisitorsManager } from './admin/AdminVisitorsAndBans';
import { AdminAnalyticsPanel, AdminReportsManager } from './admin/AdminReportsAndAnalytics';
import {
  AdminMaintenancePanel,
  AdminNotificationsCenter,
  AdminWebsiteControls,
} from './admin/AdminNotificationsAndControls';
import {
  AdminDataPanel,
  AdminLogsPanel,
  AdminSettingsPanel,
} from './admin/AdminSystemPanels';
import {
  AdminConfirmModal,
  AdminToastStack,
  type AdminToast,
  type ConfirmDialogState,
} from './admin/AdminShared';

interface AdminPageProps {
  theme?: 'dark' | 'light';
  onToggleTheme?: () => void;
}

const NAV_ITEMS: Array<{
  id: AdminSectionId;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'posts', label: 'Posts', icon: FileText },
  { id: 'comments', label: 'Comments & Replies', icon: MessageSquare },
  { id: 'visitors', label: 'User Management', icon: Users },
  { id: 'bans', label: 'Bans & Restrictions', icon: Ban },
  { id: 'reports', label: 'Reports', icon: Flag },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'controls', label: 'Website Controls', icon: SlidersHorizontal },
  { id: 'maintenance', label: 'Maintenance Mode', icon: Wrench },
  { id: 'logs', label: 'Activity Logs', icon: FileClock },
  { id: 'data', label: 'Data Management', icon: Database },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function AdminPage(_props: AdminPageProps) {
  const [session, setSession] = useState<AdminSessionInfo | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [section, setSection] = useState<AdminSectionId>('overview');
  const [postsSearchQuery, setPostsSearchQuery] = useState('');
  const [visitorsSearchQuery, setVisitorsSearchQuery] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingSection, setLoadingSection] = useState(false);

  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [posts, setPosts] = useState<AdminPostRecord[]>([]);
  const [watchlistKeywords, setWatchlistKeywords] = useState<string[]>([]);
  const [comments, setComments] = useState<AdminCommentRecord[]>([]);
  const [visitors, setVisitors] = useState<AdminVisitorRecord[]>([]);
  const [visitorSummary, setVisitorSummary] = useState<{
    uniquePeopleCount: number;
    activePeopleCount: number;
  } | null>(null);
  const [visitorsSchemaMissing, setVisitorsSchemaMissing] = useState(false);
  const [visitorsDbError, setVisitorsDbError] = useState<string | null>(null);
  const [bans, setBans] = useState<AdminBanRecord[]>([]);
  const [bansSchemaMissing, setBansSchemaMissing] = useState(false);
  const [bansDbError, setBansDbError] = useState<string | null>(null);
  const [reports, setReports] = useState<AdminReportItem[]>([]);
  const [analytics, setAnalytics] = useState<AdminAnalyticsResponse | null>(null);
  const [analyticsDays, setAnalyticsDays] = useState(30);
  const [pushDiag, setPushDiag] = useState<AdminPushDiagnostics | null>(null);
  const [controls, setControls] = useState<
    (Omit<SiteConfig, 'updatedAt'> & { updatedAt: string | null }) | null
  >(null);
  const [controlsSchemaReady, setControlsSchemaReady] = useState(true);
  const [controlsDbError, setControlsDbError] = useState<string | null>(null);
  const [logs, setLogs] = useState<AdminAuditLogRecord[]>([]);
  const [logsSchemaMissing, setLogsSchemaMissing] = useState(false);
  const [logsDbError, setLogsDbError] = useState<string | null>(null);
  const [storageDiag, setStorageDiag] = useState<AdminStorageDiagnostics | null>(null);

  const [toasts, setToasts] = useState<AdminToast[]>([]);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const lastActivityRef = useRef(Date.now());

  const addToast = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const handleAuthExpired = useCallback(() => {
    setSession((prev) =>
      prev ? { ...prev, authenticated: false } : { authenticated: false, configured: true, inactivityTimeoutMs: 1800000, sessionMaxMs: 28800000 }
    );
    setPassword('');
    setLoginError('Your admin session expired. Sign in again to continue.');
  }, []);

  const loadSectionData = useCallback(
    async (target: AdminSectionId, daysOverride?: number) => {
      setLoadingSection(true);
      try {
        switch (target) {
          case 'overview': {
            const data = await fetchAdminOverview();
            setOverview(data);
            break;
          }
          case 'posts': {
            const res = await fetchAdminPosts();
            setPosts(res.posts);
            setWatchlistKeywords(res.watchlistKeywords || []);
            break;
          }
          case 'comments': {
            const res = await fetchAdminComments();
            setComments(res.comments);
            break;
          }
          case 'visitors': {
            const res = await fetchAdminVisitors();
            setVisitors(res.visitors);
            setVisitorSummary({
              uniquePeopleCount: res.uniquePeopleCount ?? res.visitors.length,
              activePeopleCount:
                res.activePeopleCount ?? res.visitors.filter((v) => v.isOnline).length,
            });
            setVisitorsSchemaMissing(res.schemaMissing);
            setVisitorsDbError(res.dbError || null);
            break;
          }
          case 'bans': {
            const res = await fetchAdminBans();
            setBans(res.bans);
            setBansSchemaMissing(res.schemaMissing);
            setBansDbError(res.dbError || null);
            break;
          }
          case 'reports': {
            const res = await fetchAdminReportsList();
            setReports(res.reports);
            break;
          }
          case 'analytics': {
            const d = daysOverride ?? analyticsDays;
            const res = await fetchAdminAnalytics(d);
            setAnalytics(res);
            break;
          }
          case 'notifications': {
            const res = await fetchAdminPushDiagnostics();
            setPushDiag(res);
            break;
          }
          case 'controls':
          case 'maintenance': {
            const res = await fetchAdminControls();
            setControls(res.controls);
            setControlsSchemaReady(res.schemaReady);
            setControlsDbError(res.dbError || (!res.dbConfigured ? 'SUPABASE_SERVICE_ROLE_KEY is missing on the server.' : null));
            break;
          }
          case 'logs': {
            const res = await fetchAdminLogs();
            setLogs(res.logs);
            setLogsSchemaMissing(res.schemaMissing);
            setLogsDbError(res.dbError || null);
            break;
          }
          case 'data':
          case 'settings': {
            const res = await fetchAdminStorage();
            setStorageDiag(res);
            break;
          }
        }
      } catch (err) {
        const status = (err as Error & { status?: number })?.status;
        if (status === 401) {
          handleAuthExpired();
        } else {
          addToast('error', err instanceof Error ? err.message : 'Unable to load admin data.');
        }
      } finally {
        setLoadingSection(false);
        setRefreshing(false);
      }
    },
    [analyticsDays, addToast, handleAuthExpired]
  );

  useEffect(() => {
    document.title = 'Admin Control Center · DARK MONASTALKS';
    let active = true;
    getAdminSession()
      .then((info) => {
        if (!active) return;
        setSession(info);
        if (info.authenticated) {
          void loadSectionData('overview');
        }
      })
      .catch((err) => {
        if (active) {
          setSession({
            authenticated: false,
            configured: true,
            inactivityTimeoutMs: 30 * 60 * 1000,
            sessionMaxMs: 8 * 60 * 60 * 1000,
          });
          setLoginError(
            err instanceof Error
              ? `Admin API unreachable: ${err.message}`
              : 'Unable to reach admin session endpoint.'
          );
        }
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
    };
  }, [loadSectionData]);

  // Sliding client-side inactivity timer aligned with server cookie expiration
  useEffect(() => {
    if (!session?.authenticated) return;
    lastActivityRef.current = Date.now();
    const bump = () => {
      lastActivityRef.current = Date.now();
    };
    window.addEventListener('pointerdown', bump);
    window.addEventListener('keydown', bump);

    const timer = window.setInterval(() => {
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs >= session.inactivityTimeoutMs) {
        void logoutAdmin().catch(() => {});
        handleAuthExpired();
      }
    }, 30_000);

    return () => {
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
      window.clearInterval(timer);
    };
  }, [session?.authenticated, session?.inactivityTimeoutMs, handleAuthExpired]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setLoginError(null);
    try {
      const info = await loginAdmin(username, password);
      setSession(info);
      setPassword('');
      setUsername('');
      await loadSectionData('overview');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleLogout() {
    try {
      await logoutAdmin();
    } catch {
      // always clear UI session view
    }
    setSession((prev) =>
      prev
        ? { ...prev, authenticated: false }
        : {
            authenticated: false,
            configured: true,
            inactivityTimeoutMs: 30 * 60 * 1000,
            sessionMaxMs: 8 * 60 * 60 * 1000,
          }
    );
    setPassword('');
    setLoginError(null);
  }

  function handleSelectSection(next: AdminSectionId) {
    setSection(next);
    setMobileMenuOpen(false);
    lastActivityRef.current = Date.now();
    void loadSectionData(next);
  }

  async function handleConfirmExecute() {
    if (!confirmDialog || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmDialog.onConfirm();
      setConfirmDialog(null);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setConfirmBusy(false);
    }
  }

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-[#090D16] text-slate-100 flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-blue-500" />
      </div>
    );
  }

  if (!session?.authenticated) {
    return (
      <div className="min-h-screen bg-[#090D16] text-slate-100 flex flex-col items-center justify-center px-4 py-8">
        <div className="w-full max-w-md rounded-2xl bg-[#0F172A] border border-white/10 shadow-2xl overflow-hidden">
          <div className="h-1 bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500" />
          <div className="p-6 sm:p-8 space-y-6">
            <div className="flex flex-col items-center text-center gap-3">
              <BrandLogo size="md" alt="Dark Monastalks Admin" />
              <div className="space-y-1">
                <h1 className="text-base font-bold tracking-wider text-slate-100">
                  ADMIN CONTROL CENTER
                </h1>
                <p className="text-xs text-slate-400">
                  Private Dark Monastalks administration console
                </p>
              </div>
            </div>

            {!session?.configured && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3.5 text-xs text-amber-200 leading-relaxed">
                Admin credentials are not configured on the server yet. Set{' '}
                <code className="font-mono text-amber-100">ADMIN_USERNAME</code> and{' '}
                <code className="font-mono text-amber-100">ADMIN_PASSWORD</code> in your Vercel
                Environment Variables and redeploy.
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="admin-username" className="block text-xs font-medium text-slate-300">
                  Admin Username
                </label>
                <input
                  id="admin-username"
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={loginBusy || !session?.configured}
                  className="w-full h-11 rounded-xl bg-[#090D16] border border-white/10 px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="admin-password" className="block text-xs font-medium text-slate-300">
                  Admin Password
                </label>
                <input
                  id="admin-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={loginBusy || !session?.configured}
                  className="w-full h-11 rounded-xl bg-[#090D16] border border-white/10 px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>

              {loginError && (
                <div
                  role="alert"
                  className="rounded-xl bg-rose-500/15 border border-rose-500/35 px-3.5 py-2.5 text-xs text-rose-200"
                >
                  {loginError}
                </div>
              )}

              <button
                type="submit"
                disabled={loginBusy || !session?.configured || !username.trim() || !password}
                className="w-full h-11 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all disabled:opacity-50"
              >
                {loginBusy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Signing in...</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4" />
                    <span>Sign In Securely</span>
                  </>
                )}
              </button>
            </form>

            <div className="pt-2 border-t border-white/[0.08] flex items-center justify-between text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-blue-400" />
                HttpOnly signed cookie
              </span>
              <Link to="/" className="text-blue-400 hover:text-blue-300">
                Return to public site
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const activeNav = NAV_ITEMS.find((n) => n.id === section) || NAV_ITEMS[0];

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full justify-between p-4 gap-4">
      <div className="space-y-4">
        <div className="flex items-center gap-2.5 px-2">
          <BrandLogo size="sm" alt="Dark Monastalks" />
          <div className="min-w-0">
            <div className="text-xs font-bold tracking-wider text-slate-100 truncate">
              DARK MONASTALKS
            </div>
            <div className="text-[10px] font-mono-tabular text-blue-400">
              CONTROL CENTER
            </div>
          </div>
        </div>

        <nav aria-label="Admin sections" className="space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectSection(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                  active
                    ? 'bg-gradient-to-r from-blue-600/90 to-purple-600/80 text-white'
                    : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="pt-3 border-t border-white/[0.08] space-y-1.5">
        <div className="px-2.5 py-1.5 text-[11px] text-slate-400 flex items-center justify-between">
          <span>Signed in</span>
          <span className="font-mono-tabular text-slate-200 font-semibold">
            {session.username || 'admin'}
          </span>
        </div>
        <Link
          to="/"
          className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs text-slate-300 hover:bg-white/[0.05]"
        >
          <span>View Public Site</span>
          <ExternalLink className="w-3.5 h-3.5 text-blue-400" />
        </Link>
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs text-rose-300 hover:bg-rose-500/10"
        >
          <span>Log Out</span>
          <LogOut className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100 flex overflow-x-hidden">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-[260px] shrink-0 border-r border-white/[0.08] bg-[#0B1120] sticky top-0 h-screen overflow-y-auto">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            onClick={() => setMobileMenuOpen(false)}
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
          />
          <aside className="relative w-72 max-w-[85vw] h-full bg-[#0B1120] border-r border-white/10 overflow-y-auto z-10">
            <div className="flex justify-end p-2">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-2 rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Workspace Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 px-3 sm:px-6 bg-[#090D16]/90 backdrop-blur-md border-b border-white/[0.08] flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open admin menu"
              className="lg:hidden p-2 rounded-lg bg-[#0F172A] border border-white/10 text-slate-200"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-xs text-slate-400 flex items-center gap-1.5 min-w-0">
              <Activity className="w-3.5 h-3.5 text-blue-400 shrink-0 hidden sm:inline" />
              <span className="hidden sm:inline">Control Center</span>
              <span className="hidden sm:inline text-slate-600">/</span>
              <h1 className="text-sm font-semibold text-slate-100 truncate">{activeNav.label}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={refreshing || loadingSection}
              onClick={() => {
                setRefreshing(true);
                void loadSectionData(section);
              }}
              className="h-9 px-3 rounded-lg bg-[#0F172A] border border-white/10 hover:border-blue-500/50 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-blue-400 ${
                  refreshing || loadingSection ? 'animate-spin' : ''
                }`}
              />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={() => void handleLogout()}
              className="h-9 px-3 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-semibold text-rose-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </header>

        {/* Mobile Quick Horizontal Section Switcher */}
        <div className="lg:hidden px-3 py-2 border-b border-white/[0.06] bg-[#0B1120] flex items-center gap-1.5 overflow-x-auto">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectSection(item.id)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium whitespace-nowrap shrink-0 ${
                section === item.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#0F172A] text-slate-300'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <main className="flex-1 p-3 sm:p-6 max-w-6xl w-full mx-auto">
          {section === 'overview' && (
            <AdminOverview
              data={overview}
              loading={loadingSection}
              onNavigate={handleSelectSection}
            />
          )}

          {section === 'posts' && (
            <AdminPostsManager
              posts={posts}
              watchlistKeywords={watchlistKeywords}
              loading={loadingSection}
              initialSearch={postsSearchQuery}
              onClearInitialSearch={() => setPostsSearchQuery('')}
              onJumpToUser={(query) => {
                setVisitorsSearchQuery(query);
                handleSelectSection('visitors');
              }}
              onReload={() => loadSectionData('posts')}
              onToast={addToast}
              onConfirm={(d) => setConfirmDialog(d)}
            />
          )}

          {section === 'comments' && (
            <AdminCommentsManager
              comments={comments}
              loading={loadingSection}
              onReload={() => loadSectionData('comments')}
              onToast={addToast}
              onConfirm={(d) => setConfirmDialog(d)}
            />
          )}

          {section === 'visitors' && (
            <AdminVisitorsManager
              visitors={visitors}
              uniquePeopleCount={visitorSummary?.uniquePeopleCount}
              activePeopleCount={visitorSummary?.activePeopleCount}
              schemaMissing={visitorsSchemaMissing}
              dbError={visitorsDbError}
              loading={loadingSection}
              initialSearch={visitorsSearchQuery}
              onClearInitialSearch={() => setVisitorsSearchQuery('')}
              onViewUserPosts={(query) => {
                setPostsSearchQuery(query);
                handleSelectSection('posts');
              }}
              onReload={() => loadSectionData('visitors')}
              onToast={addToast}
              onConfirm={(d) => setConfirmDialog(d)}
            />
          )}

          {section === 'bans' && (
            <AdminBansManager
              bans={bans}
              schemaMissing={bansSchemaMissing}
              dbError={bansDbError}
              loading={loadingSection}
              onReload={() => loadSectionData('bans')}
              onToast={addToast}
              onConfirm={(d) => setConfirmDialog(d)}
            />
          )}

          {section === 'reports' && (
            <AdminReportsManager
              reports={reports}
              loading={loadingSection}
              onReload={() => loadSectionData('reports')}
              onToast={addToast}
              onJumpSection={handleSelectSection}
            />
          )}

          {section === 'analytics' && (
            <AdminAnalyticsPanel
              data={analytics}
              days={analyticsDays}
              loading={loadingSection}
              onChangeDays={(d) => {
                setAnalyticsDays(d);
                void loadSectionData('analytics', d);
              }}
            />
          )}

          {section === 'notifications' && (
            <AdminNotificationsCenter
              diagnostics={pushDiag}
              loading={loadingSection}
              onReload={() => loadSectionData('notifications')}
              onToast={addToast}
              onConfirm={(d) => setConfirmDialog(d)}
            />
          )}

          {section === 'controls' && (
            <AdminWebsiteControls
              controls={controls}
              schemaReady={controlsSchemaReady}
              dbError={controlsDbError}
              loading={loadingSection}
              onSaved={() => loadSectionData('controls')}
              onToast={addToast}
            />
          )}

          {section === 'maintenance' && (
            <AdminMaintenancePanel
              controls={controls}
              loading={loadingSection}
              onSaved={() => loadSectionData('maintenance')}
              onToast={addToast}
              onConfirm={(d) => setConfirmDialog(d)}
            />
          )}

          {section === 'logs' && (
            <AdminLogsPanel
              logs={logs}
              schemaMissing={logsSchemaMissing}
              dbError={logsDbError}
              loading={loadingSection}
            />
          )}

          {section === 'data' && (
            <AdminDataPanel
              storageDiag={storageDiag}
              loading={loadingSection}
              onReload={() => loadSectionData('data')}
              onToast={addToast}
              onConfirm={(d) => setConfirmDialog(d)}
            />
          )}

          {section === 'settings' && <AdminSettingsPanel storageDiag={storageDiag} />}
        </main>
      </div>

      <AdminConfirmModal
        dialog={confirmDialog}
        busy={confirmBusy}
        onCancel={() => !confirmBusy && setConfirmDialog(null)}
        onConfirm={() => void handleConfirmExecute()}
      />

      <AdminToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
