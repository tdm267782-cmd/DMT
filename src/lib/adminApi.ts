import type { AdminReportItem, SiteConfig } from '../types';

const ADMIN_CSRF_HEADER = 'X-Requested-With';
const ADMIN_CSRF_VALUE = 'DarkMonastalks-Admin';

async function adminFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };

  if (method !== 'GET' && method !== 'HEAD') {
    headers[ADMIN_CSRF_HEADER] = ADMIN_CSRF_VALUE;
    if (init.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers,
  });

  const text = await res.text().catch(() => '');
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    const err = new Error(
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed (${res.status})`
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return data as T;
}

export interface AdminSessionInfo {
  authenticated: boolean;
  configured: boolean;
  username?: string;
  expiresAt?: number;
  inactivityTimeoutMs: number;
  sessionMaxMs: number;
}

export interface AdminOverviewData {
  schemaReady: boolean;
  stats: {
    totalPosts: number;
    totalPostsAllRecords: number;
    totalTextPosts: number;
    totalImagePosts: number;
    totalComments: number;
    totalReplies: number;
    totalCommentsAndReplies: number;
    totalLikes: number;
    totalDislikes: number;
    totalViews: number;
    totalReports: number;
    pendingReports: number;
    totalSubscribers: number;
    activeSubscribers: number;
    activeBans: number;
    activeVisitorsNow: number;
    totalTrackedVisitors: number;
  };
  siteStatus: {
    maintenanceMode: boolean;
    effectiveMaintenanceMode?: boolean;
    maintenanceSource?: 'manual' | 'scheduled' | 'none';
    maintenanceScheduleEnabled?: boolean;
    enablePublicFeed: boolean;
    postingEnabled: boolean;
    enableViews?: boolean;
    enableNotifications: boolean;
    announcementActive: boolean;
    watchlistKeywords?: string[];
  };
  recentPosts: AdminPostRecord[];
  popularPosts: AdminPostRecord[];
  recentReports: Array<{
    id: string;
    target_type: string;
    target_id: string;
    post_id: string;
    reason: string;
    status: string;
    created_at: string;
  }>;
  recentLogs: AdminAuditLogRecord[];
  diagnostics: {
    supabaseServiceConfigured: boolean;
    dbConfigured?: boolean;
    dbConnected?: boolean;
    dbError?: string | null;
    keyTypeWarning?: string | null;
    supabaseProjectHost?: string | null;
    missingTables?: string[];
    vapidConfigured: boolean;
    adminEnvConfigured: boolean;
    schemaReady: boolean;
  };
}

export interface AdminPostRecord {
  id: string;
  postType: 'text' | 'photo' | 'text_photo';
  hasExpiry: boolean;
  authorAlias: string;
  authorKeyHash: string;
  authorVisitorId?: string | null;
  authorIpHash?: string | null;
  authorIpHint?: string | null;
  authorDeviceBrowser?: string | null;
  authorActiveBan?: {
    id: string;
    banType: string;
    banScope: string;
    reason: string;
    expiresAt: string | null;
  } | null;
  content: string;
  originalContent?: string;
  images: string[];
  imageKeys: string[];
  topics: string[];
  likesCount: number;
  dislikesCount: number;
  commentsCount: number;
  viewsCount?: number;
  realLikesCount?: number;
  realDislikesCount?: number;
  realViewsCount?: number;
  fakeLikesOffset?: number;
  fakeDislikesOffset?: number;
  fakeViewsOffset?: number;
  viewsHidden?: boolean;
  isOfficial?: boolean;
  pollQuestion?: string | null;
  pollOptions?: string[] | null;
  engagementScore: number;
  status: 'active' | 'removed';
  createdAt: string;
  expiresAt: string | null;
  isEdited: boolean;
  editedAt: string | null;
  isPinned: boolean;
  pinnedAt: string | null;
  isFeatured: boolean;
  featuredAt?: string | null;
  isHidden: boolean;
  isDeleted: boolean;
  isExpired: boolean;
  moderationNote?: string;
  reportCount: number;
}

export interface AdminCommentRecord {
  id: string;
  postId: string;
  parentCommentId: string;
  authorAlias: string;
  content: string;
  isRemoved: boolean;
  isReply?: boolean;
  isHidden: boolean;
  isDeleted: boolean;
  moderationNote: string;
  reportCount?: number;
  parentPostAuthor?: string;
  parentPostSnippet?: string;
  createdAt: string;
  expiresAt: string | null;
}

export interface AdminVisitorRecord {
  visitorId: string;
  personKey?: string;
  linkedDeviceCount?: number;
  authorKeyHash?: string | null;
  ipHint: string;
  ipHash: string | null;
  deviceBrowser: string;
  firstSeen: string;
  lastSeen: string;
  maxSessionSec: number;
  postsCount: number;
  commentsCount: number;
  isOnline: boolean;
  activeBan: {
    id: string;
    banType: string;
    banScope: string;
    reason: string;
    expiresAt: string | null;
  } | null;
}

export interface AdminBanRecord {
  id: string;
  visitor_id: string | null;
  ip_hash: string | null;
  ip_hint: string | null;
  ban_scope: 'kick' | 'visitor' | 'ip' | 'both';
  ban_type: 'kick' | 'temporary' | 'permanent';
  reason: string;
  is_active: boolean;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  created_by: string;
}

export interface AdminAnalyticsResponse {
  periodDays: number;
  analytics: {
    activeUsersCount: number;
    totalUsersCount: number;
    postsLastHour: number;
    postsLastWeek: number;
    postsLastMonth: number;
    postsInRange: number;
    likesLastWeek: number;
    likesLastMonth: number;
    likesInRange: number;
    commentsInRange: number;
    totalViews: number;
    viewsInRange: number;
    maxUserActiveSec: number;
    avgUserActiveSec: number;
    peakActiveHour: number | null;
    peakActiveHourCount: number;
    hourlyActivity: number[];
    dailySeries: Array<{ date: string; posts: number; likes: number; comments: number }>;
    totalPostsAllTime: number;
    fetchedAt: string;
  };
}

export interface AdminPushDiagnostics {
  vapidConfigured: boolean;
  vapidSubject: string;
  storageReady: boolean;
  schemaReady: boolean;
  dbError?: string | null;
  totalSubscribers: number;
  activeSubscribers: number;
  invalidSubscribers: number;
  totalDispatches: number;
  failedDeliveries: number;
  subscribers: Array<{
    id: string;
    endpointHash: string;
    deviceBrowser: string;
    notifyNewPosts: boolean;
    notifyLikes: boolean;
    notifyComments: boolean;
    isActive: boolean;
    failCount: number;
    lastHttpStatus: number | null;
    lastError: string | null;
    lastSeenAt: string;
    createdAt: string;
  }>;
  recentLogs: Array<{
    id: string;
    event_type: string;
    post_id: string | null;
    title: string;
    subscriber_count: number;
    sent_count: number;
    failed_count: number;
    invalid_removed: number;
    status_summary: string;
    error_summary: string | null;
    created_at: string;
  }>;
}

export interface AdminAuditLogRecord {
  id: string;
  admin_username: string;
  action_type: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  details: Record<string, unknown>;
  ip_hash: string | null;
  created_at: string;
}

export interface AdminStorageDiagnostics {
  storage: {
    available: boolean;
    bucketName: string;
    fileCount: number;
    totalBytes: number;
  };
  lastCleanup: {
    ranAt: string;
    mode: string;
    postsDeleted: number;
    textPostsSkipped: number;
    commentsDeleted: number;
    reactionsDeleted: number;
    reportsDeleted: number;
    imagesDeleted: number;
    message?: string;
  } | null;
  diagnostics: {
    adminEnvConfigured: boolean;
    adminUsername: string;
    supabaseServiceConfigured: boolean;
    dbConfigured?: boolean;
    dbConnected?: boolean;
    dbError?: string | null;
    keyTypeWarning?: string | null;
    supabaseProjectHost?: string | null;
    missingTables?: string[];
    vapidConfigured: boolean;
    schemaReady: boolean;
    inactivityTimeoutMinutes: number;
    maxSessionHours: number;
  };
}

export async function getAdminSession(): Promise<AdminSessionInfo> {
  return adminFetch<AdminSessionInfo>('/api/admin/session');
}

export async function loginAdmin(username: string, password: string): Promise<AdminSessionInfo> {
  return adminFetch<AdminSessionInfo>('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export async function logoutAdmin(): Promise<void> {
  await adminFetch<{ ok: boolean }>('/api/admin/logout', { method: 'POST' });
}

export async function fetchAdminOverview(): Promise<AdminOverviewData> {
  return adminFetch<AdminOverviewData>('/api/admin/overview');
}

export async function fetchAdminPosts(): Promise<{
  posts: AdminPostRecord[];
  watchlistKeywords?: string[];
}> {
  return adminFetch<{ posts: AdminPostRecord[]; watchlistKeywords?: string[] }>('/api/admin/posts');
}

export async function fetchAdminPostComments(
  postId: string
): Promise<{ comments: AdminCommentRecord[] }> {
  return adminFetch<{ comments: AdminCommentRecord[] }>(
    `/api/admin/posts/comments?postId=${encodeURIComponent(postId)}`
  );
}

export async function moderateAdminPosts(params: {
  postId?: string;
  postIds?: string[];
  action:
    | 'hide'
    | 'restore'
    | 'pin'
    | 'unpin'
    | 'feature'
    | 'unfeature'
    | 'edit'
    | 'delete'
    | 'hide_views'
    | 'reveal_views'
    | 'set_engagement'
    | 'mark_official'
    | 'unmark_official';
  editedContent?: string;
  moderationNote?: string;
  fakeLikesOffset?: number;
  fakeDislikesOffset?: number;
  fakeViewsOffset?: number;
  viewsHidden?: boolean;
}): Promise<{ ok: boolean; updatedCount: number; imagesDeleted: number }> {
  return adminFetch('/api/admin/posts/moderate', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function fetchAdminComments(): Promise<{ comments: AdminCommentRecord[] }> {
  return adminFetch<{ comments: AdminCommentRecord[] }>('/api/admin/comments');
}

export async function moderateAdminComment(params: {
  commentId: string;
  postId: string;
  parentCommentId?: string;
  action: 'hide' | 'restore' | 'delete';
  moderationNote?: string;
}): Promise<{ ok: boolean }> {
  return adminFetch('/api/admin/comments/moderate', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function fetchAdminVisitors(): Promise<{
  visitors: AdminVisitorRecord[];
  uniquePeopleCount?: number;
  activePeopleCount?: number;
  schemaMissing: boolean;
  dbConfigured?: boolean;
  dbError?: string;
}> {
  return adminFetch('/api/admin/visitors');
}

export async function fetchAdminBans(): Promise<{
  bans: AdminBanRecord[];
  schemaMissing: boolean;
  dbConfigured?: boolean;
  dbError?: string;
}> {
  return adminFetch('/api/admin/bans');
}

export async function createAdminBan(params: {
  visitorId?: string | null;
  ipHash?: string | null;
  ipHint?: string | null;
  banScope: 'kick' | 'visitor' | 'ip' | 'both';
  banType: 'kick' | 'temporary' | 'permanent';
  durationMinutes?: number;
  reason: string;
}): Promise<{ ok: boolean; ban: AdminBanRecord }> {
  return adminFetch('/api/admin/bans', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function manageAdminBan(params: {
  banId: string;
  action: 'unban' | 'extend' | 'shorten';
  minutesDelta?: number;
}): Promise<{ ok: boolean; ban: AdminBanRecord }> {
  return adminFetch('/api/admin/bans/manage', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function fetchAdminReportsList(): Promise<{
  reports: AdminReportItem[];
  schemaMissing: boolean;
}> {
  return adminFetch('/api/admin/reports');
}

export async function updateAdminReport(params: {
  reportId: string;
  status: 'pending' | 'reviewed' | 'dismissed' | 'action_taken';
  moderationNote?: string;
}): Promise<{ ok: boolean }> {
  return adminFetch('/api/admin/reports/status', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function fetchAdminAnalytics(days: number): Promise<AdminAnalyticsResponse> {
  return adminFetch(`/api/admin/analytics?days=${days}`);
}

export async function fetchAdminPushDiagnostics(): Promise<AdminPushDiagnostics> {
  return adminFetch('/api/admin/push');
}

export async function sendAdminTestNotification(params?: {
  title?: string;
  body?: string;
}): Promise<{
  ok: boolean;
  attempted: number;
  sent: number;
  failed: number;
  invalidFound: number;
  error?: string;
}> {
  return adminFetch('/api/admin/push/test', {
    method: 'POST',
    body: JSON.stringify(params || {}),
  });
}

export async function sendAdminAnnouncementNotification(params: {
  title: string;
  body: string;
  url?: string;
}): Promise<{
  ok: boolean;
  attempted: number;
  sent: number;
  failed: number;
  invalidFound: number;
  error?: string;
}> {
  return adminFetch('/api/admin/push/announce', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function cleanupInvalidSubscribers(): Promise<{
  ok: boolean;
  removed: number;
}> {
  return adminFetch('/api/admin/push/cleanup-invalid', {
    method: 'POST',
  });
}

export async function fetchAdminControls(): Promise<{
  controls: Omit<SiteConfig, 'updatedAt'> & { updatedAt: string | null };
  schemaReady: boolean;
  dbConfigured: boolean;
  dbError?: string;
}> {
  return adminFetch('/api/admin/controls');
}

export async function saveAdminControls(
  patch: Partial<Omit<SiteConfig, 'updatedAt'>>
): Promise<{
  ok: boolean;
  controls: Omit<SiteConfig, 'updatedAt'> & { updatedAt: string | null };
}> {
  return adminFetch('/api/admin/controls', {
    method: 'POST',
    body: JSON.stringify(patch),
  });
}

export async function fetchAdminLogs(): Promise<{
  logs: AdminAuditLogRecord[];
  schemaMissing: boolean;
  dbConfigured?: boolean;
  dbError?: string;
}> {
  return adminFetch('/api/admin/logs');
}

export async function fetchAdminStorage(): Promise<AdminStorageDiagnostics> {
  return adminFetch('/api/admin/storage');
}

export async function triggerAdminCleanup(): Promise<{
  ok: boolean;
  result: AdminStorageDiagnostics['lastCleanup'];
}> {
  return adminFetch('/api/admin/cleanup/run', { method: 'POST' });
}

export async function downloadAdminExport(
  dataset: 'posts' | 'comments' | 'reports' | 'bans' | 'logs',
  format: 'json' | 'csv'
): Promise<void> {
  const res = await fetch(`/api/admin/export?dataset=${dataset}&format=${format}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(`Export failed (${res.status})`);
  }
  const blob = await res.blob();
  const stamp = new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dark-monastalks-${dataset}-${stamp}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
