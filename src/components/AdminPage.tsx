import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  FileText,
  Flag,
  ImagePlus,
  Loader2,
  Lock,
  LogOut,
  Moon,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  Shield,
  Sliders,
  Sun,
  Trash2,
} from 'lucide-react';
import type { AdminReportItem, Post, SiteConfig } from '../types';
import {
  claimAdminCredentialsOnServer,
  DEFAULT_SITE_CONFIG,
  deleteAdminPost,
  fetchAdminAuthStatus,
  fetchAdminReports,
  fetchAllPostsForAdmin,
  fetchSiteConfig,
  getReadableErrorMessage,
  loginAdminOnServer,
  saveAdminSiteConfig,
  toggleAdminPinPost,
  updateAdminReportStatus,
} from '../lib/api';
import { formatRelativeTime } from '../lib/identity';
import { compressImageToWebP, uploadPendingImageToSupabase } from '../lib/imageProcessor';
import { BrandLogo } from './BrandLogo';

interface AdminPageProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

type AdminSectionTab = 'site' | 'posts' | 'rules' | 'reports';

export function AdminPage({ theme, onToggleTheme }: AdminPageProps) {
  // Admin Bearer session kept strictly in React memory (never localStorage/sessionStorage)
  const [token, setToken] = useState<string>('');
  const [adminUser, setAdminUser] = useState<string>('');

  const [authStatus, setAuthStatus] = useState<{
    configured: boolean;
    mode: 'env' | 'claimed' | 'unclaimed';
  } | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(true);

  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminSectionTab>('site');
  const [configDraft, setConfigDraft] = useState<SiteConfig>(DEFAULT_SITE_CONFIG);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [uploadingLogo, setUploadingLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const [posts, setPosts] = useState<Post[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);
  const [postSearch, setPostSearch] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyPostId, setBusyPostId] = useState<string | null>(null);

  const [reports, setReports] = useState<AdminReportItem[]>([]);
  const [loadingReports, setLoadingReports] = useState(false);
  const [reportsServerUnavailable, setReportsServerUnavailable] = useState(false);

  const [newGuideline, setNewGuideline] = useState('');

  useEffect(() => {
    document.title = 'Admin Console · DARK MONASTALKS';
    fetchAdminAuthStatus()
      .then((status) => setAuthStatus(status))
      .catch(() => setAuthStatus({ configured: true, mode: 'env' }))
      .finally(() => setCheckingStatus(false));
  }, []);

  const loadDashboardData = useCallback(async (activeToken: string) => {
    setLoadingConfig(true);
    setLoadingPosts(true);
    setLoadingReports(true);
    try {
      const [cfg, allPosts, repData] = await Promise.all([
        fetchSiteConfig(),
        fetchAllPostsForAdmin().catch(() => [] as Post[]),
        fetchAdminReports(activeToken).catch(() => ({
          reports: [] as AdminReportItem[],
          serverFirestoreUnavailable: true,
        })),
      ]);
      setConfigDraft(cfg);
      setPosts(allPosts);
      setReports(repData.reports);
      setReportsServerUnavailable(repData.serverFirestoreUnavailable);
    } finally {
      setLoadingConfig(false);
      setLoadingPosts(false);
      setLoadingReports(false);
    }
  }, []);

  async function handleClaimSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (authSubmitting) return;
    setAuthError(null);

    if (passwordInput !== confirmPasswordInput) {
      setAuthError('Passwords do not match.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const res = await claimAdminCredentialsOnServer({
        username: usernameInput.trim(),
        password: passwordInput,
      });
      setToken(res.token);
      setAdminUser(res.username);
      setPasswordInput('');
      setConfirmPasswordInput('');
      setAuthStatus({ configured: true, mode: 'claimed' });
      void loadDashboardData(res.token);
    } catch (err) {
      setAuthError(getReadableErrorMessage(err, 'Unable to create admin credentials.'));
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (authSubmitting) return;
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await loginAdminOnServer({
        username: usernameInput.trim(),
        password: passwordInput,
      });
      setToken(res.token);
      setAdminUser(res.username);
      setPasswordInput('');
      void loadDashboardData(res.token);
    } catch (err) {
      setAuthError(getReadableErrorMessage(err, 'Sign in failed.'));
    } finally {
      setAuthSubmitting(false);
    }
  }

  function handleLogout() {
    setToken('');
    setAdminUser('');
    setPasswordInput('');
    setSaveBanner(null);
    setActionError(null);
  }

  async function handleSaveConfig(nextOverride?: SiteConfig) {
    if (!token || savingConfig) return;
    const target = nextOverride || configDraft;
    setSavingConfig(true);
    setSaveBanner(null);
    setActionError(null);
    try {
      const saved = await saveAdminSiteConfig(token, {
        maintenanceMode: target.maintenanceMode,
        maintenanceMessage: target.maintenanceMessage,
        siteName: target.siteName,
        siteSubtitle: target.siteSubtitle,
        logoUrl: target.logoUrl,
        communityDescription: target.communityDescription,
        announcementBanner: target.announcementBanner,
        postingEnabled: target.postingEnabled,
        maxPostLength: target.maxPostLength,
        maxImagesPerPost: target.maxImagesPerPost,
        postRetentionDays: target.postRetentionDays,
        guidelines: target.guidelines,
      });
      setConfigDraft(saved);
      setSaveBanner('Site configuration saved live.');
    } catch (err) {
      setActionError(getReadableErrorMessage(err, 'Unable to save site settings.'));
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleLogoFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadingLogo(true);
    setActionError(null);
    setSaveBanner(null);
    try {
      const compressed = await compressImageToWebP(file);
      const uploaded = await uploadPendingImageToSupabase(compressed);
      URL.revokeObjectURL(compressed.previewUrl);
      setConfigDraft((prev) => ({ ...prev, logoUrl: uploaded.publicUrl }));
      setSaveBanner('Logo uploaded. Click Save Site Settings to apply it across the website.');
    } catch (err) {
      setActionError(getReadableErrorMessage(err, 'Unable to upload custom logo image.'));
    } finally {
      setUploadingLogo(false);
    }
  }

  async function handleTogglePin(post: Post) {
    if (!token || busyPostId) return;
    setBusyPostId(post.id);
    setActionError(null);
    setSaveBanner(null);
    const nextPinned = !post.isPinned;
    try {
      await toggleAdminPinPost(token, post.id, nextPinned);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id
            ? { ...p, isPinned: nextPinned, pinnedAt: nextPinned ? new Date() : null }
            : p
        )
      );
      setSaveBanner(nextPinned ? 'Post pinned to top of feed.' : 'Post unpinned.');
    } catch (err) {
      setActionError(getReadableErrorMessage(err, 'Failed to update pin status.'));
    } finally {
      setBusyPostId(null);
    }
  }

  async function handleDeletePost(post: Post) {
    if (!token || busyPostId) return;
    setBusyPostId(post.id);
    setActionError(null);
    setSaveBanner(null);
    try {
      await deleteAdminPost(token, post);
      setPosts((prev) => prev.filter((p) => p.id !== post.id));
      setConfirmDeleteId(null);
      setSaveBanner('Post permanently deleted.');
    } catch (err) {
      setActionError(getReadableErrorMessage(err, 'Failed to delete post.'));
    } finally {
      setBusyPostId(null);
    }
  }

  async function handleRefreshPosts() {
    setLoadingPosts(true);
    setActionError(null);
    try {
      const allPosts = await fetchAllPostsForAdmin();
      setPosts(allPosts);
    } catch (err) {
      setActionError(getReadableErrorMessage(err, 'Unable to refresh posts.'));
    } finally {
      setLoadingPosts(false);
    }
  }

  async function handleUpdateReportStatus(
    reportId: string,
    status: 'reviewed' | 'dismissed' | 'action_taken'
  ) {
    if (!token) return;
    setActionError(null);
    try {
      await updateAdminReportStatus(token, reportId, status);
      setReports((prev) => prev.map((r) => (r.id === reportId ? { ...r, status } : r)));
    } catch (err) {
      setActionError(getReadableErrorMessage(err, 'Unable to update report status.'));
    }
  }

  function handleAddGuideline() {
    const clean = newGuideline.trim().slice(0, 200);
    if (!clean || configDraft.guidelines.length >= 10) return;
    setConfigDraft((prev) => ({
      ...prev,
      guidelines: [...prev.guidelines, clean],
    }));
    setNewGuideline('');
  }

  const filteredPosts = useMemo(() => {
    const q = postSearch.trim().toLowerCase();
    const list = q
      ? posts.filter(
          (p) =>
            p.content.toLowerCase().includes(q) ||
            p.authorAlias.toLowerCase().includes(q) ||
            p.id.toLowerCase().includes(q) ||
            p.topics.some((t) => t.toLowerCase().includes(q))
        )
      : posts;
    return [...list].sort((a, b) => {
      const aPin = Boolean(a.isPinned);
      const bPin = Boolean(b.isPinned);
      if (aPin !== bPin) return aPin ? -1 : 1;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });
  }, [posts, postSearch]);

  // -------------------------------------------------------------------------
  // Unauthenticated View (/adminlogin Login or First-Run Setup)
  // -------------------------------------------------------------------------
  if (!token) {
    return (
      <div className="min-h-screen bg-[#F4F4F5] dark:bg-[#090909] text-zinc-900 dark:text-[#F5F5F5] flex flex-col justify-center items-center px-4 py-10">
        <div className="w-full max-w-md space-y-4">
          <div className="flex items-center justify-between">
            <Link
              to="/"
              className="inline-flex items-center gap-2 text-xs font-medium text-zinc-600 dark:text-[#A1A1AA] hover:text-zinc-900 dark:hover:text-white"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Site</span>
            </Link>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="p-2 rounded-xl text-zinc-500 dark:text-[#A1A1AA] hover:bg-zinc-200/70 dark:hover:bg-[#151515]"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] shadow-xl overflow-hidden">
            <div className="crimson-hairline" />
            <div className="p-6 sm:p-7 space-y-6">
              <div className="flex flex-col items-center text-center gap-3">
                <BrandLogo size="md" />
                <div>
                  <h1 className="font-display text-lg font-bold tracking-wider">
                    ADMIN ACCESS
                  </h1>
                  <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                    {authStatus?.mode === 'unclaimed'
                      ? 'Initialize administrator credentials for Dark Monastalks'
                      : 'Sign in with your administrator username and password'}
                  </p>
                </div>
              </div>

              {checkingStatus ? (
                <div className="py-8 flex justify-center">
                  <Loader2 className="w-6 h-6 animate-spin text-[#B91C1C]" />
                </div>
              ) : authStatus?.mode === 'unclaimed' ? (
                <form onSubmit={handleClaimSubmit} className="space-y-4">
                  <div className="rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.06] p-3 text-xs text-zinc-600 dark:text-[#A1A1AA] leading-relaxed">
                    First-time setup: enter the administrator username and password you want to
                    claim. Once saved, they are hashed on the server and locked.
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="admin-claim-user" className="block text-xs font-semibold">
                      Admin Username
                    </label>
                    <input
                      id="admin-claim-user"
                      type="text"
                      value={usernameInput}
                      onChange={(e) => setUsernameInput(e.target.value)}
                      autoComplete="username"
                      required
                      minLength={3}
                      maxLength={36}
                      placeholder="Enter admin username"
                      className="w-full h-11 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 text-sm focus:outline-none focus:border-[#B91C1C]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="admin-claim-pass" className="block text-xs font-semibold">
                      Admin Password
                    </label>
                    <div className="relative">
                      <input
                        id="admin-claim-pass"
                        type={showPassword ? 'text' : 'password'}
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        autoComplete="new-password"
                        required
                        minLength={8}
                        maxLength={128}
                        placeholder="Minimum 8 characters"
                        className="w-full h-11 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] pl-3.5 pr-10 text-sm focus:outline-none focus:border-[#B91C1C]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-white"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="admin-claim-confirm" className="block text-xs font-semibold">
                      Confirm Password
                    </label>
                    <input
                      id="admin-claim-confirm"
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPasswordInput}
                      onChange={(e) => setConfirmPasswordInput(e.target.value)}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      maxLength={128}
                      placeholder="Re-enter password"
                      className="w-full h-11 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 text-sm focus:outline-none focus:border-[#B91C1C]"
                    />
                  </div>

                  {authError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-red-50 dark:bg-[#B91C1C]/15 border border-red-200 dark:border-[#EF4444]/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
                    >
                      {authError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="w-full h-11 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                  >
                    {authSubmitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Shield className="w-4 h-4" />
                    )}
                    <span>{authSubmitting ? 'Initializing...' : 'Claim Admin Access'}</span>
                  </button>
                </form>
              ) : (
                <form onSubmit={handleLoginSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="admin-user" className="block text-xs font-semibold">
                      Username
                    </label>
                    <input
                      id="admin-user"
                      type="text"
                      value={usernameInput}
                      onChange={(e) => setUsernameInput(e.target.value)}
                      autoComplete="username"
                      required
                      placeholder="Enter admin username"
                      className="w-full h-11 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 text-sm focus:outline-none focus:border-[#B91C1C]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="admin-pass" className="block text-xs font-semibold">
                      Password
                    </label>
                    <div className="relative">
                      <input
                        id="admin-pass"
                        type={showPassword ? 'text' : 'password'}
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        autoComplete="current-password"
                        required
                        placeholder="Enter password"
                        className="w-full h-11 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] pl-3.5 pr-10 text-sm focus:outline-none focus:border-[#B91C1C]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-white"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {authError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-red-50 dark:bg-[#B91C1C]/15 border border-red-200 dark:border-[#EF4444]/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
                    >
                      {authError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="w-full h-11 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                  >
                    {authSubmitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Lock className="w-4 h-4" />
                    )}
                    <span>{authSubmitting ? 'Signing In...' : 'Sign In'}</span>
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Authenticated Admin Console
  // -------------------------------------------------------------------------
  return (
    <div className="min-h-screen bg-[#F4F4F5] dark:bg-[#090909] text-zinc-900 dark:text-[#F5F5F5] pb-14">
      <header className="sticky top-0 z-30 bg-white/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-zinc-200 dark:border-white/[0.08]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo size="sm" logoUrl={configDraft.logoUrl} alt={configDraft.siteName} />
            <div className="min-w-0">
              <div className="font-display text-sm font-bold tracking-wider truncate">
                {configDraft.siteName}
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA] truncate">
                Admin Console · {adminUser}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              to="/"
              className="px-3 py-1.5 rounded-xl bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">View Live Site</span>
            </Link>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="p-2 rounded-xl text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-white/[0.08] hover:border-[#B91C1C] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 space-y-5">
        {configDraft.maintenanceMode && (
          <div className="rounded-xl bg-[#B91C1C]/15 border border-[#EF4444]/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#B91C1C] dark:text-[#EF4444]">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                Maintenance Mode is ON. All public pages currently show only the maintenance screen.
              </span>
            </div>
            <button
              type="button"
              disabled={savingConfig}
              onClick={() => {
                const updated = { ...configDraft, maintenanceMode: false };
                setConfigDraft(updated);
                void handleSaveConfig(updated);
              }}
              className="px-3 py-1.5 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white font-semibold"
            >
              Turn Off Maintenance
            </button>
          </div>
        )}

        {saveBanner && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{saveBanner}</span>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="rounded-xl bg-red-50 dark:bg-[#B91C1C]/15 border border-red-200 dark:border-[#EF4444]/30 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            {actionError}
          </div>
        )}

        {/* Section Tabs */}
        <div
          role="tablist"
          aria-label="Admin sections"
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-xl bg-zinc-200/80 dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08]"
        >
          {(
            [
              { id: 'site', label: 'Site & Maintenance', icon: Settings },
              { id: 'posts', label: `Posts (${posts.length})`, icon: FileText },
              { id: 'rules', label: 'Rules & Guidelines', icon: Sliders },
              { id: 'reports', label: `Reports (${reports.length})`, icon: Flag },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setActiveTab(tab.id);
                  setSaveBanner(null);
                  setActionError(null);
                }}
                className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors ${
                  active
                    ? 'bg-[#B91C1C] text-white shadow-sm'
                    : 'text-zinc-600 dark:text-[#A1A1AA] hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {loadingConfig && activeTab === 'site' ? (
          <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-10 flex justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-[#B91C1C]" />
          </div>
        ) : null}

        {/* TAB 1: SITE & MAINTENANCE */}
        {activeTab === 'site' && !loadingConfig && (
          <div className="space-y-5">
            {/* Maintenance Mode Card */}
            <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold">Maintenance Mode</h2>
                  <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                    Lock the entire public site and display only the maintenance notice.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={configDraft.maintenanceMode}
                  onClick={() =>
                    setConfigDraft((prev) => ({
                      ...prev,
                      maintenanceMode: !prev.maintenanceMode,
                    }))
                  }
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    configDraft.maintenanceMode ? 'bg-[#B91C1C]' : 'bg-zinc-300 dark:bg-zinc-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow transition ${
                      configDraft.maintenanceMode ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="maintenance-msg" className="block text-xs font-semibold">
                  Maintenance Notice Message
                </label>
                <textarea
                  id="maintenance-msg"
                  rows={2}
                  maxLength={500}
                  value={configDraft.maintenanceMessage}
                  onChange={(e) =>
                    setConfigDraft((prev) => ({ ...prev, maintenanceMessage: e.target.value }))
                  }
                  className="w-full rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#B91C1C]"
                />
              </div>
            </section>

            {/* Branding, Logo & Description Card */}
            <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-5 space-y-4">
              <h2 className="text-sm font-semibold">Website Branding & Logo</h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="site-name" className="block text-xs font-semibold">
                    Website Name
                  </label>
                  <input
                    id="site-name"
                    type="text"
                    maxLength={64}
                    value={configDraft.siteName}
                    onChange={(e) =>
                      setConfigDraft((prev) => ({ ...prev, siteName: e.target.value }))
                    }
                    className="w-full h-10 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 text-sm focus:outline-none focus:border-[#B91C1C]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="site-subtitle" className="block text-xs font-semibold">
                    Subtitle
                  </label>
                  <input
                    id="site-subtitle"
                    type="text"
                    maxLength={48}
                    value={configDraft.siteSubtitle}
                    onChange={(e) =>
                      setConfigDraft((prev) => ({ ...prev, siteSubtitle: e.target.value }))
                    }
                    placeholder="SINCE 2026"
                    className="w-full h-10 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 text-sm focus:outline-none focus:border-[#B91C1C]"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <span className="block text-xs font-semibold">Website Logo</span>
                <div className="flex flex-wrap items-center gap-4">
                  <BrandLogo size="md" logoUrl={configDraft.logoUrl} alt={configDraft.siteName} />
                  <div className="flex-1 min-w-[220px] space-y-2">
                    <input
                      type="url"
                      maxLength={512}
                      value={configDraft.logoUrl}
                      onChange={(e) =>
                        setConfigDraft((prev) => ({ ...prev, logoUrl: e.target.value }))
                      }
                      placeholder="/assets/aistudio/image_57aafede.png or https://..."
                      className="w-full h-10 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 text-xs focus:outline-none focus:border-[#B91C1C]"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={logoInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={handleLogoFileChange}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => logoInputRef.current?.click()}
                        disabled={uploadingLogo}
                        className="px-3 py-1.5 rounded-lg bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] text-xs font-medium inline-flex items-center gap-1.5"
                      >
                        {uploadingLogo ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#EF4444]" />
                        ) : (
                          <ImagePlus className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
                        )}
                        <span>{uploadingLogo ? 'Uploading...' : 'Upload Logo Image'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfigDraft((prev) => ({
                            ...prev,
                            logoUrl: DEFAULT_SITE_CONFIG.logoUrl,
                          }))
                        }
                        className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020] inline-flex items-center gap-1.5"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset Official Logo</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="community-desc" className="block text-xs font-semibold">
                  Community Description
                </label>
                <textarea
                  id="community-desc"
                  rows={2}
                  maxLength={400}
                  value={configDraft.communityDescription}
                  onChange={(e) =>
                    setConfigDraft((prev) => ({ ...prev, communityDescription: e.target.value }))
                  }
                  placeholder="Describe what Dark Monastalks is about..."
                  className="w-full rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#B91C1C]"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="announcement-banner" className="block text-xs font-semibold">
                  Top Announcement Banner (optional — leave blank to hide)
                </label>
                <input
                  id="announcement-banner"
                  type="text"
                  maxLength={240}
                  value={configDraft.announcementBanner}
                  onChange={(e) =>
                    setConfigDraft((prev) => ({ ...prev, announcementBanner: e.target.value }))
                  }
                  placeholder="e.g., Campus confessions week is live..."
                  className="w-full h-10 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3.5 text-sm focus:outline-none focus:border-[#B91C1C]"
                />
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => void handleSaveConfig()}
                  className="px-5 py-2.5 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50"
                >
                  {savingConfig ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  <span>{savingConfig ? 'Saving...' : 'Save Site Settings'}</span>
                </button>
              </div>
            </section>
          </div>
        )}

        {/* TAB 2: POSTS & PINNING */}
        {activeTab === 'posts' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={postSearch}
                  onChange={(e) => setPostSearch(e.target.value)}
                  placeholder="Filter posts by text, author, or ID..."
                  className="w-full h-10 rounded-xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] pl-10 pr-4 text-sm focus:outline-none focus:border-[#B91C1C]"
                />
              </div>
              <button
                type="button"
                onClick={handleRefreshPosts}
                disabled={loadingPosts}
                className="h-10 px-3.5 rounded-xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] hover:border-[#B91C1C] text-xs font-medium inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingPosts ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {loadingPosts ? (
              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 flex justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-[#B91C1C]" />
              </div>
            ) : filteredPosts.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 text-center text-xs text-zinc-500 dark:text-[#A1A1AA]">
                No posts match your search.
              </div>
            ) : (
              <div className="space-y-3">
                {filteredPosts.map((post) => {
                  const busy = busyPostId === post.id;
                  const confirming = confirmDeleteId === post.id;
                  return (
                    <div
                      key={post.id}
                      className={`rounded-2xl bg-white dark:bg-[#151515] border p-4 space-y-3 ${
                        post.isPinned
                          ? 'border-[#B91C1C]/45'
                          : 'border-zinc-200 dark:border-white/[0.08]'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-[#A1A1AA]">
                            {post.isPinned && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#B91C1C] dark:text-[#EF4444]">
                                <Pin className="w-3 h-3" />
                                Pinned
                              </span>
                            )}
                            <span className="font-semibold text-zinc-900 dark:text-[#F5F5F5]">
                              {post.authorAlias}
                            </span>
                            <span>·</span>
                            <span>{formatRelativeTime(post.createdAt)}</span>
                            <span>·</span>
                            <span className="font-mono-tabular">
                              👍 {post.likesCount} · 🖕 {post.dislikesCount} · 💬 {post.commentsCount}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono-tabular text-zinc-400">
                            ID: {post.id}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleTogglePin(post)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                              post.isPinned
                                ? 'bg-[#B91C1C]/15 text-[#B91C1C] dark:text-[#EF4444]'
                                : 'bg-zinc-100 dark:bg-[#202020] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-[#2A2A2A]'
                            }`}
                          >
                            {post.isPinned ? (
                              <>
                                <PinOff className="w-3.5 h-3.5" />
                                <span>Unpin</span>
                              </>
                            ) : (
                              <>
                                <Pin className="w-3.5 h-3.5" />
                                <span>Pin</span>
                              </>
                            )}
                          </button>

                          {!confirming ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(post.id)}
                              className="px-3 py-1.5 rounded-lg bg-zinc-100 dark:bg-[#202020] hover:bg-[#B91C1C] hover:text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2.5 py-1.5 rounded-lg text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-[#202020]"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDeletePost(post)}
                                className="px-3 py-1.5 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold inline-flex items-center gap-1"
                              >
                                {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                                <span>Confirm</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {post.content && (
                        <p className="text-sm text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap line-clamp-3">
                          {post.content}
                        </p>
                      )}

                      {post.images.length > 0 && (
                        <div className="flex items-center gap-2 overflow-x-auto pt-1">
                          {post.images.map((url, idx) => (
                            <img
                              key={`${post.id}-thumb-${idx}`}
                              src={url}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-16 h-16 rounded-lg object-cover border border-zinc-200 dark:border-white/10 shrink-0"
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB 3: RULES & GUIDELINES */}
        {activeTab === 'rules' && (
          <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">Allow New Posts</h2>
                <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                  Pause new submissions while keeping the feed readable.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={configDraft.postingEnabled}
                onClick={() =>
                  setConfigDraft((prev) => ({
                    ...prev,
                    postingEnabled: !prev.postingEnabled,
                  }))
                }
                className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                  configDraft.postingEnabled ? 'bg-[#B91C1C]' : 'bg-zinc-300 dark:bg-zinc-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow transition ${
                    configDraft.postingEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="max-len" className="block text-xs font-semibold">
                  Max Post Length (200–2000)
                </label>
                <input
                  id="max-len"
                  type="number"
                  min={200}
                  max={2000}
                  value={configDraft.maxPostLength}
                  onChange={(e) =>
                    setConfigDraft((prev) => ({
                      ...prev,
                      maxPostLength: Number(e.target.value) || 2000,
                    }))
                  }
                  className="w-full h-10 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="max-imgs" className="block text-xs font-semibold">
                  Max Images per Post (0–3)
                </label>
                <input
                  id="max-imgs"
                  type="number"
                  min={0}
                  max={3}
                  value={configDraft.maxImagesPerPost}
                  onChange={(e) =>
                    setConfigDraft((prev) => ({
                      ...prev,
                      maxImagesPerPost: Math.min(3, Math.max(0, Number(e.target.value) || 0)),
                    }))
                  }
                  className="w-full h-10 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="retention-days" className="block text-xs font-semibold">
                  Photo Expiry Days (1–30)
                </label>
                <input
                  id="retention-days"
                  type="number"
                  min={1}
                  max={30}
                  value={configDraft.postRetentionDays}
                  onChange={(e) =>
                    setConfigDraft((prev) => ({
                      ...prev,
                      postRetentionDays: Number(e.target.value) || 30,
                    }))
                  }
                  className="w-full h-10 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 text-sm"
                />
              </div>
            </div>

            <div className="space-y-3">
              <div className="text-xs font-semibold">Community Guidelines ({configDraft.guidelines.length}/10)</div>
              <div className="space-y-2">
                {configDraft.guidelines.map((line, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <span className="text-xs font-mono-tabular text-zinc-400 w-5">
                      {index + 1}.
                    </span>
                    <input
                      type="text"
                      maxLength={200}
                      value={line}
                      onChange={(e) =>
                        setConfigDraft((prev) => {
                          const next = [...prev.guidelines];
                          next[index] = e.target.value;
                          return { ...prev, guidelines: next };
                        })
                      }
                      className="flex-1 h-9 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setConfigDraft((prev) => ({
                          ...prev,
                          guidelines: prev.guidelines.filter((_, i) => i !== index),
                        }))
                      }
                      aria-label="Remove guideline"
                      className="p-2 rounded-lg text-zinc-400 hover:text-[#EF4444] hover:bg-zinc-100 dark:hover:bg-[#202020]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {configDraft.guidelines.length < 10 && (
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    maxLength={200}
                    value={newGuideline}
                    onChange={(e) => setNewGuideline(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddGuideline();
                      }
                    }}
                    placeholder="Add a new community guideline..."
                    className="flex-1 h-9 rounded-xl bg-zinc-50 dark:bg-[#202020] border border-zinc-200 dark:border-white/[0.08] px-3 text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleAddGuideline}
                    className="h-9 px-3 rounded-xl bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] text-xs font-medium inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>
              )}
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void handleSaveConfig()}
                className="px-5 py-2.5 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50"
              >
                {savingConfig ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                <span>{savingConfig ? 'Saving...' : 'Save Rules & Guidelines'}</span>
              </button>
            </div>
          </section>
        )}

        {/* TAB 4: REPORTS QUEUE */}
        {activeTab === 'reports' && (
          <section className="space-y-3">
            {loadingReports ? (
              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 flex justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-[#B91C1C]" />
              </div>
            ) : reportsServerUnavailable ? (
              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-6 space-y-2 text-xs text-zinc-600 dark:text-[#A1A1AA] leading-relaxed">
                <div className="font-semibold text-sm text-zinc-900 dark:text-[#F5F5F5]">
                  Server Firebase Admin Credentials Needed for Reports Queue
                </div>
                <p>
                  To read and manage submitted abuse reports on Vercel, add your Firebase Service
                  Account JSON as the <code className="font-mono">FIREBASE_SERVICE_ACCOUNT_JSON</code>{' '}
                  environment variable in Vercel and redeploy. Site Maintenance, Branding, Rules,
                  Pinning, and Post Deletion continue working normally.
                </p>
              </div>
            ) : reports.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 text-center text-xs text-zinc-500 dark:text-[#A1A1AA]">
                No abuse reports have been submitted yet.
              </div>
            ) : (
              reports.map((r) => (
                <div
                  key={r.id}
                  className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold uppercase text-[#B91C1C] dark:text-[#EF4444]">
                        {r.reason.replace('_', ' ')}
                      </span>
                      <span className="text-zinc-400">·</span>
                      <span className="text-zinc-500 dark:text-[#A1A1AA]">
                        {r.targetType} ({r.status})
                      </span>
                    </div>
                    <Link
                      to={`/post/${r.postId}`}
                      className="text-xs font-medium text-[#B91C1C] dark:text-[#EF4444] hover:underline"
                    >
                      Inspect Post
                    </Link>
                  </div>
                  {r.details && (
                    <p className="text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed">
                      {r.details}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {(['reviewed', 'action_taken', 'dismissed'] as const).map((statusVal) => (
                      <button
                        key={statusVal}
                        type="button"
                        onClick={() => void handleUpdateReportStatus(r.id, statusVal)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                          r.status === statusVal
                            ? 'bg-[#B91C1C] text-white'
                            : 'bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A]'
                        }`}
                      >
                        {statusVal.replace('_', ' ')}
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
          </section>
        )}
      </main>
    </div>
  );
}
