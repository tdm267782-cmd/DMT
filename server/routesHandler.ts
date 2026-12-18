import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ADMIN_INACTIVITY_MS,
  ADMIN_SESSION_MAX_MS,
  authenticateAdminRequest,
  checkAdminLoginLockout,
  clearAdminLoginFailures,
  clearAdminSessionCookie,
  emitAdminSessionCookie,
  getAdminEnvCredentials,
  getTrustedClientIp,
  hashClientIp,
  maskIpHint,
  parseDeviceBrowser,
  parseNamedCookie,
  recordAdminLoginFailure,
  signAdminSessionCookie,
  verifyAdminCsrf,
  verifyEnvAdminCredentials,
} from './adminAuth.ts';
import { getLastCleanupResult, runExpiredPostsCleanup } from './cleanup.ts';
import {
  computeAnalyticsFromCollections,
  createFirestoreReportRest,
  listAllRecentCommentsRest,
  listFirestorePostsRest,
  listFirestoreVisitorsRest,
  listPostCommentsRest,
} from './firestoreRest.ts';
import {
  deletePushSubscriptionByEndpoint,
  dispatchNewPostPush,
  dispatchPostInteractionPush,
  getPushDiagnostics,
  getVapidConfig,
  isPushStorageConfigured,
  isValidPushEndpointUrl,
  removeInvalidPushSubscriptions,
  sendAdminAnnouncementPush,
  sendAdminTestPush,
  upsertPushSubscription,
  validatePushSubscribeBody,
} from './push.ts';
import {
  checkCooldown,
  checkDuplicateSubmission,
  checkRateLimit,
  generateVoterId,
  getAdminFirestoreDb,
  hashIp,
  loadFirebaseConfig,
  recordCooldown,
  signVoterId,
  validateReactionTransition,
  validateUserContent,
  verifySignedVoterToken,
  VOTER_COOKIE_NAME,
} from './security.ts';
import {
  deleteSupabaseImages,
  ensureSupabaseBucket,
  getSupabaseUrl,
  isSupabaseStorageConfigured,
  isValidPublicSupabaseUrl,
  MAX_IMAGE_BYTES,
  prepareSupabaseImageUpload,
  relayUploadToSupabase,
} from './supabase.ts';
import {
  castPostPollVote,
  convertRecordsToCsv,
  createModerationReport,
  createVisitorBanOrKick,
  deduplicateVisitorsByPerson,
  getCommentModerationMap,
  getPostModerationMap,
  getPostPollsSummary,
  getPostViewCountsMap,
  getSiteControls,
  getSupabaseStorageUsage,
  isAnnouncementCurrentlyActive,
  isEffectiveMaintenanceActive,
  listAdminActivityLogs,
  listModerationReports,
  listVisitorBans,
  listVisitorSessions,
  logAdminAction,
  probeAdminSupabaseSchema,
  recordUniquePostView,
  recordVisitorHeartbeat,
  registerPostOwnershipAndExtras,
  resolveEditablePostIdsForIp,
  sanitizeControlsPatch,
  saveAuthorDeleteOverlay,
  saveAuthorEditOverlay,
  saveSiteControls,
  updateModerationReportStatus,
  updateOrRevokeVisitorBan,
  upsertCommentModeration,
  upsertPostModeration,
  type PostModerationAction,
  checkVisitorRestriction,
} from './supabaseAdmin.ts';
import { resolveTotalPostViews } from '../src/lib/viewsAndSchedule.ts';

export type ApiIncomingMessage = IncomingMessage & {
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
  ip?: string;
  secure?: boolean;
};

let bucketInitialized = false;
const VISITOR_TS_COOKIE = 'dm_vis_ts';
const COMMENT_PREVIEW_CACHE_TTL_MS = 30_000;
const commentPreviewCache = new Map<
  string,
  {
    fetchedAt: number;
    preview: { id: string; authorAlias: string; content: string; createdAt: string } | null;
  }
>();

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function sendDownload(
  res: ServerResponse,
  filename: string,
  contentType: string,
  content: string
): void {
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(content);
}

function appendCookie(res: ServerResponse, cookieStr: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieStr]);
  }
}

function setPublicHttpOnlyCookie(
  res: ServerResponse,
  req: ApiIncomingMessage,
  name: string,
  value: string,
  maxAgeSec: number
): void {
  const isSecure = Boolean(
    req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  );
  const isCrossSite = req.headers['sec-fetch-site'] === 'cross-site';
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    isSecure && isCrossSite ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
    if (isCrossSite) parts.push('Partitioned');
  }
  appendCookie(res, parts.join('; '));
}

async function readRawBody(req: ApiIncomingMessage, maxBytes: number): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
    return req.body;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: ApiIncomingMessage): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  try {
    const raw = await readRawBody(req, 96 * 1024);
    if (raw.length === 0) return {};
    return JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function resolveRouteAndQuery(req: ApiIncomingMessage): {
  route: string;
  searchParams: URLSearchParams;
} {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const qRoute = req.query?.__route;
  if (typeof qRoute === 'string' && qRoute.length > 0) {
    return {
      route: `/api/${qRoute.replace(/^\/+|\/+$/g, '')}`,
      searchParams: urlObj.searchParams,
    };
  }
  if (Array.isArray(qRoute) && qRoute.length > 0) {
    return {
      route: `/api/${qRoute.join('/').replace(/^\/+|\/+$/g, '')}`,
      searchParams: urlObj.searchParams,
    };
  }
  const paramRoute = urlObj.searchParams.get('__route');
  if (paramRoute) {
    return {
      route: `/api/${paramRoute.replace(/^\/+|\/+$/g, '')}`,
      searchParams: urlObj.searchParams,
    };
  }
  const normalized = urlObj.pathname.replace(/\/+$/, '');
  return { route: normalized || '/', searchParams: urlObj.searchParams };
}

function getVisitorIdFromReq(
  req: ApiIncomingMessage,
  body?: Record<string, unknown>,
  searchParams?: URLSearchParams
): string | null {
  const raw =
    (typeof body?.visitorId === 'string' ? body.visitorId : '') ||
    (searchParams?.get('visitorId') || '') ||
    String(req.headers['x-dm-visitor-id'] || '');
  const trimmed = raw.trim();
  return /^dm_vis_[a-zA-Z0-9_-]{8,80}$/.test(trimmed) ? trimmed : null;
}

function getSessionIssuedAtMs(req: ApiIncomingMessage): number | undefined {
  const raw = parseNamedCookie(req, VISITOR_TS_COOKIE);
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function mapControlsForPublic(controls: Awaited<ReturnType<typeof getSiteControls>>['controls']) {
  const effective = isEffectiveMaintenanceActive(controls);
  const announcementActive = !effective.active && isAnnouncementCurrentlyActive(controls);
  return {
    maintenanceMode: effective.active,
    maintenanceSource: effective.source,
    maintenanceMessage: effective.active ? '' : controls.maintenanceMessage,
    maintenanceEta: effective.active ? null : controls.maintenanceEta,
    maintenanceScheduleEnabled: controls.maintenanceScheduleEnabled,
    maintenanceScheduleDays: controls.maintenanceScheduleDays,
    maintenanceScheduleStartTime: controls.maintenanceScheduleStartTime,
    maintenanceScheduleEndTime: controls.maintenanceScheduleEndTime,
    maintenanceScheduleTimezone: controls.maintenanceScheduleTimezone,
    siteName: controls.siteName,
    siteSubtitle: controls.siteSubtitle,
    logoUrl: controls.logoUrl,
    communityDescription: controls.communityDescription,
    announcementEnabled: announcementActive,
    announcementBanner: announcementActive ? controls.announcementBanner : '',
    announcementStartAt: controls.announcementStartAt,
    announcementEndAt: controls.announcementEndAt,
    composerNoticeEnabled: !effective.active && controls.composerNoticeEnabled,
    composerNoticeText: !effective.active ? controls.composerNoticeText : '',
    enableTextPosts: controls.enableTextPosts,
    enableImagePosts: controls.enableImagePosts,
    enableComments: controls.enableComments,
    enableReplies: controls.enableReplies,
    enableLikes: controls.enableLikes,
    enableDislikes: controls.enableDislikes,
    enableViews: controls.enableViews,
    enableNotifications: controls.enableNotifications,
    enablePublicFeed: controls.enablePublicFeed,
    enableReporting: controls.enableReporting,
    enableNewVisitorInteractions: controls.enableNewVisitorInteractions,
    postingEnabled: controls.postingEnabled,
    maxPostLength: controls.maxPostLength,
    maxImagesPerPost: controls.maxImagesPerPost,
    postRetentionDays: controls.postRetentionDays,
    guidelines: controls.guidelines,
    updatedAt: controls.updatedAt,
  };
}

export async function handleApiRequest(
  req: ApiIncomingMessage,
  res: ServerResponse
): Promise<void> {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  const { route, searchParams } = resolveRouteAndQuery(req);
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    // -------------------------------------------------------------------------
    // Public Health & Centralized Public Site Controls / Moderation Overlays
    // -------------------------------------------------------------------------
    if (route === '/api/health' && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        storageConfigured: isSupabaseStorageConfigured(),
        maxImageBytes: MAX_IMAGE_BYTES,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (route === '/api/public/config' && method === 'GET') {
      const { controls } = await getSiteControls();
      const visitorId = getVisitorIdFromReq(req, undefined, searchParams);
      const ipHash = hashClientIp(getTrustedClientIp(req));
      const sessionIssuedAtMs = getSessionIssuedAtMs(req);
      const rawVoter = parseNamedCookie(req, VOTER_COOKIE_NAME);
      const voterId = verifySignedVoterToken(rawVoter);
      const callerVoterKey =
        ipHash !== 'unknown'
          ? `ip_${ipHash}`
          : visitorId || (voterId ? `voter_${voterId}` : null);

      const [postModMap, commentModMap, restriction, postsForOwnership, visitorSessionsForOwnership] =
        await Promise.all([
          getPostModerationMap(),
          getCommentModerationMap(),
          checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs }),
          ipHash !== 'unknown' ? listFirestorePostsRest() : Promise.resolve([]),
          ipHash !== 'unknown' ? listVisitorSessions(500) : Promise.resolve({ visitors: [] }),
        ]);

      const hiddenPostIds: string[] = [];
      const deletedPostIds: string[] = [];
      const pinnedPostIds: string[] = [];
      const featuredPostIds: string[] = [];
      const officialPostIds: string[] = [];
      const editedPosts: Record<string, { content: string; editedAt: string | null }> = {};
      const editedTopics: Record<string, string[]> = {};
      const postBoosts: Record<
        string,
        { likes: number; dislikes: number; views: number; viewsHidden: boolean }
      > = {};

      for (const row of postModMap.values()) {
        if (row.is_deleted) deletedPostIds.push(row.post_id);
        else if (row.is_hidden) hiddenPostIds.push(row.post_id);
        if (row.is_pinned && !row.is_deleted && !row.is_hidden) pinnedPostIds.push(row.post_id);
        if (row.is_featured && !row.is_deleted && !row.is_hidden) featuredPostIds.push(row.post_id);
        if (row.is_official && !row.is_deleted && !row.is_hidden) officialPostIds.push(row.post_id);
        if (row.edited_content !== null) {
          editedPosts[row.post_id] = { content: row.edited_content, editedAt: row.edited_at };
        }
        if (Array.isArray(row.edited_topics) && row.edited_topics.length > 0) {
          editedTopics[row.post_id] = row.edited_topics;
        }
        const fakeLikes = Math.max(0, Number(row.fake_likes_offset || 0));
        const fakeDislikes = Math.max(0, Number(row.fake_dislikes_offset || 0));
        const fakeViews = Math.max(0, Number(row.fake_views_offset || 0));
        const viewsHidden = Boolean(row.views_hidden);
        if (fakeLikes > 0 || fakeDislikes > 0 || fakeViews > 0 || viewsHidden) {
          postBoosts[row.post_id] = {
            likes: fakeLikes,
            dislikes: fakeDislikes,
            views: fakeViews,
            viewsHidden,
          };
        }
      }

      const hiddenCommentIds: string[] = [];
      const deletedCommentIds: string[] = [];
      for (const row of commentModMap.values()) {
        if (row.is_deleted) deletedCommentIds.push(row.comment_id);
        else if (row.is_hidden) hiddenCommentIds.push(row.comment_id);
      }

      const [postPolls, editablePostIds] = await Promise.all([
        getPostPollsSummary({ postModMap, callerVoterKey }),
        Promise.resolve(
          resolveEditablePostIdsForIp({
            ipHash,
            posts: postsForOwnership,
            postModMap,
            visitorSessions: visitorSessionsForOwnership.visitors,
          })
        ),
      ]);

      sendJson(res, 200, {
        ok: true,
        config: mapControlsForPublic(controls),
        editablePostIds,
        moderationOverlays: {
          hiddenPostIds,
          deletedPostIds,
          pinnedPostIds,
          featuredPostIds,
          officialPostIds,
          editedPosts,
          editedTopics,
          postBoosts,
          postPolls,
          hiddenCommentIds,
          deletedCommentIds,
        },
        restriction,
      });
      return;
    }

    // -------------------------------------------------------------------------
    // Anonymous Voter Token & Visitor Presence Heartbeat
    // -------------------------------------------------------------------------
    if (route === '/api/session/voter' && method === 'GET') {
      const rawCookie = parseNamedCookie(req, VOTER_COOKIE_NAME);
      let voterId = verifySignedVoterToken(rawCookie);
      if (!voterId) {
        voterId = generateVoterId();
        setPublicHttpOnlyCookie(res, req, VOTER_COOKIE_NAME, signVoterId(voterId), 30 * 24 * 60 * 60);
      }
      if (!getSessionIssuedAtMs(req)) {
        setPublicHttpOnlyCookie(res, req, VISITOR_TS_COOKIE, String(Date.now()), 30 * 24 * 60 * 60);
      }
      sendJson(res, 200, { voterId });
      return;
    }

    if (route === '/api/session/heartbeat' && method === 'POST') {
      const body = await readJsonBody(req);
      const visitorId = getVisitorIdFromReq(req, body);
      const authorKeyHash = typeof body.authorKeyHash === 'string' ? body.authorKeyHash.trim() : '';
      const maxSessionSec =
        typeof body.maxSessionSec === 'number' ? body.maxSessionSec : undefined;

      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const ipHint = maskIpHint(rawIp);
      const deviceBrowser = parseDeviceBrowser(String(req.headers['user-agent'] || ''));

      let sessionIssuedAtMs = getSessionIssuedAtMs(req);
      if (!sessionIssuedAtMs) {
        sessionIssuedAtMs = Date.now();
        setPublicHttpOnlyCookie(
          res,
          req,
          VISITOR_TS_COOKIE,
          String(sessionIssuedAtMs),
          30 * 24 * 60 * 60
        );
      }

      if (visitorId) {
        await recordVisitorHeartbeat({
          visitorId,
          authorKeyHash,
          ipHash,
          ipHint,
          deviceBrowser,
          maxSessionSec,
        });
      }

      const restriction = await checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs });
      sendJson(res, 200, { ok: true, restriction });
      return;
    }

    // -------------------------------------------------------------------------
    // Public Content Validation (Enforces Maintenance Mode, Controls & Bans)
    // -------------------------------------------------------------------------
    if (route === '/api/content/validate' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const legacyIpHash = hashIp(rawIp);
      const visitorId = getVisitorIdFromReq(req, body);
      const sessionIssuedAtMs = getSessionIssuedAtMs(req);

      const [{ controls }, restriction] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs }),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      if (restriction.restricted) {
        sendJson(res, 403, {
          code: 'RESTRICTED',
          kicked: Boolean(restriction.kicked),
          reason: restriction.reason,
          expiresAt: restriction.expiresAt ?? null,
          error: restriction.kicked
            ? `Session disconnected: ${restriction.reason}`
            : `Access restricted: ${restriction.reason}`,
        });
        return;
      }

      const kind = body.kind === 'comment' ? 'comment' : 'post';
      const isReply = Boolean(body.isReply);
      const isEdit = Boolean(body.isEdit);
      const imageUrls = Array.isArray(body.images) ? body.images : [];

      if (!controls.enableNewVisitorInteractions) {
        sendJson(res, 403, { error: 'New visitor submissions are temporarily disabled.' });
        return;
      }

      if (kind === 'post') {
        if (!controls.postingEnabled) {
          sendJson(res, 403, { error: 'Posting is temporarily paused by the administrator.' });
          return;
        }
        if (imageUrls.length > 0 && !controls.enableImagePosts) {
          sendJson(res, 403, { error: 'Image posts are currently disabled.' });
          return;
        }
        if (imageUrls.length === 0 && !controls.enableTextPosts) {
          sendJson(res, 403, { error: 'Text-only posts are currently disabled.' });
          return;
        }
      } else {
        if (!controls.enableComments) {
          sendJson(res, 403, { error: 'Comments are currently disabled by the administrator.' });
          return;
        }
        if (isReply && !controls.enableReplies) {
          sendJson(res, 403, { error: 'Replies are currently disabled by the administrator.' });
          return;
        }
      }

      const rawVoter = parseNamedCookie(req, VOTER_COOKIE_NAME);
      const voterId = verifySignedVoterToken(rawVoter);
      const sessionKey = voterId ? hashIp(voterId) : legacyIpHash;

      if (!isEdit) {
        const cooldownMs = kind === 'comment' ? 8_000 : 20_000;
        const cooldownCheck = checkCooldown(kind, sessionKey, cooldownMs);
        if (!cooldownCheck.allowed) {
          sendJson(res, 429, {
            error: `Please wait ${cooldownCheck.retryAfterSec}s before sending another ${kind}.`,
          });
          return;
        }

        const limitCheck = checkRateLimit(
          kind,
          legacyIpHash,
          kind === 'comment' ? 15 : 8,
          kind === 'comment' ? 10 * 60 * 1000 : 15 * 60 * 1000
        );
        if (!limitCheck.allowed) {
          sendJson(res, 429, {
            error: `Spam protection: too many ${kind}s recently. Please wait ${limitCheck.retryAfterSec}s.`,
          });
          return;
        }
      }

      const content = typeof body.content === 'string' ? body.content : '';
      const authorAlias = typeof body.authorAlias === 'string' ? body.authorAlias.trim() : '';
      if (authorAlias && (/(?:https?:\/\/|www\.)\S+/i.test(authorAlias) || /(.)\1{8,}/.test(authorAlias))) {
        sendJson(res, 400, { error: 'Display name cannot contain links or spam characters.' });
        return;
      }

      const maxLength =
        kind === 'comment'
          ? 1000
          : Math.min(controls.maxPostLength, typeof body.maxLength === 'number' ? body.maxLength : controls.maxPostLength);

      if (kind === 'post' && imageUrls.length > controls.maxImagesPerPost) {
        sendJson(res, 400, {
          error: `Maximum ${controls.maxImagesPerPost} image(s) allowed per post.`,
        });
        return;
      }

      if (kind === 'post' && imageUrls.length > 0) {
        for (const url of imageUrls) {
          if (typeof url !== 'string' || !isValidPublicSupabaseUrl(url)) {
            sendJson(res, 400, { error: 'Invalid or unverified image URL.' });
            return;
          }
        }
      }

      const result = validateUserContent(content, {
        maxLength,
        allowEmpty: kind === 'post' && imageUrls.length > 0,
        maxLinks: kind === 'comment' ? 3 : 6,
        maxNewlines: kind === 'comment' ? 6 : 20,
      });

      if (!result.ok) {
        sendJson(res, 400, { error: result.error || 'Validation failed.' });
        return;
      }

      if (!isEdit && result.sanitized) {
        const dupCheck = checkDuplicateSubmission(
          `${kind}:${sessionKey}`,
          result.sanitized,
          kind === 'comment' ? 3 : 6
        );
        if (!dupCheck.ok) {
          sendJson(res, 429, { error: dupCheck.error || 'Duplicate spam blocked.' });
          return;
        }
        recordCooldown(kind, sessionKey);
      }

      if (!isEdit && visitorId) {
        const authorKeyHash = typeof body.authorKeyHash === 'string' ? body.authorKeyHash.trim() : '';
        void recordVisitorHeartbeat({
          visitorId,
          authorKeyHash,
          ipHash,
          ipHint: maskIpHint(rawIp),
          deviceBrowser: parseDeviceBrowser(String(req.headers['user-agent'] || '')),
          incrementPost: kind === 'post',
          incrementComment: kind === 'comment',
        });
      }

      sendJson(res, 200, {
        ok: true,
        sanitized: result.sanitized,
        topics: result.topics,
      });
      return;
    }

    // -------------------------------------------------------------------------
    // Public Reaction Validation
    // -------------------------------------------------------------------------
    if (route === '/api/reactions/validate' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const legacyIpHash = hashIp(rawIp);
      const visitorId = getVisitorIdFromReq(req, body);
      const sessionIssuedAtMs = getSessionIssuedAtMs(req);

      const [{ controls }, restriction] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs }),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (restriction.restricted) {
        sendJson(res, 403, { error: restriction.reason || 'Access restricted.' });
        return;
      }
      if (!controls.enableNewVisitorInteractions) {
        sendJson(res, 403, { error: 'Reactions are temporarily paused for visitors.' });
        return;
      }

      const nextType = body.nextType;
      if (nextType === 'like' && !controls.enableLikes) {
        sendJson(res, 403, { error: 'Likes are currently disabled.' });
        return;
      }
      if (nextType === 'dislike' && !controls.enableDislikes) {
        sendJson(res, 403, { error: 'Dislikes are currently disabled.' });
        return;
      }

      const limitCheck = checkRateLimit('reaction', legacyIpHash, 60, 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Reaction rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const postId = typeof body.postId === 'string' ? body.postId : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }
      if (nextType !== 'like' && nextType !== 'dislike' && nextType !== 'none') {
        sendJson(res, 400, { error: 'Invalid reaction type.' });
        return;
      }

      const rawCookie = parseNamedCookie(req, VOTER_COOKIE_NAME);
      const clientVoterId =
        typeof body.voterId === 'string' && /^dm_v_[a-zA-Z0-9_-]{12,48}$/.test(body.voterId)
          ? body.voterId
          : null;
      let voterId = verifySignedVoterToken(rawCookie) || clientVoterId;
      if (!voterId) {
        voterId = generateVoterId();
      }
      if (!verifySignedVoterToken(rawCookie)) {
        setPublicHttpOnlyCookie(res, req, VOTER_COOKIE_NAME, signVoterId(voterId), 30 * 24 * 60 * 60);
      }

      const check = validateReactionTransition(legacyIpHash, voterId, postId, nextType);
      if (!check.ok) {
        sendJson(res, 409, { error: check.reason || 'Duplicate reaction blocked.' });
        return;
      }

      sendJson(res, 200, { ok: true, voterId });
      return;
    }

    // -------------------------------------------------------------------------
    // Public Image Upload Preparation & Relay
    // -------------------------------------------------------------------------
    if (route === '/api/uploads/prepare' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const visitorId = getVisitorIdFromReq(req, body);

      const [{ controls }, restriction] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs: getSessionIssuedAtMs(req) }),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (restriction.restricted) {
        sendJson(res, 403, { error: restriction.reason || 'Access restricted.' });
        return;
      }
      if (!controls.postingEnabled || !controls.enableImagePosts || controls.maxImagesPerPost === 0) {
        sendJson(res, 403, { error: 'Image uploads are currently disabled.' });
        return;
      }

      const limitCheck = checkRateLimit('upload', hashIp(rawIp), 15, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Upload rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      if (!isSupabaseStorageConfigured()) {
        sendJson(res, 503, {
          code: 'SUPABASE_NOT_CONFIGURED',
          error:
            'Supabase Storage is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your hosting environment variables.',
        });
        return;
      }

      if (!bucketInitialized) {
        bucketInitialized = true;
        await ensureSupabaseBucket();
      }

      const contentType = typeof body.contentType === 'string' ? body.contentType : '';
      const contentLength = Number(body.contentLength);

      try {
        const prepared = await prepareSupabaseImageUpload({ contentType, contentLength });
        sendJson(res, 200, prepared);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'UPLOAD_PREP_FAILED';
        if (msg === 'INVALID_SUPABASE_URL') {
          sendJson(res, 400, {
            error: 'Invalid VITE_SUPABASE_URL. Use your Supabase Project URL (https://your-project.supabase.co).',
          });
          return;
        }
        if (msg === 'INVALID_MIME_TYPE') {
          sendJson(res, 400, { error: 'Only WebP, JPEG, and PNG images are permitted.' });
          return;
        }
        if (msg === 'INVALID_FILE_SIZE') {
          sendJson(res, 400, { error: 'Compressed image must be 250 KB or smaller.' });
          return;
        }
        sendJson(res, 500, { error: 'Unable to prepare image upload.' });
      }
      return;
    }

    if (route === '/api/uploads/relay' && method === 'POST') {
      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const visitorId = getVisitorIdFromReq(req);

      const [{ controls }, restriction] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs: getSessionIssuedAtMs(req) }),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (restriction.restricted) {
        sendJson(res, 403, { error: restriction.reason || 'Access restricted.' });
        return;
      }
      if (!controls.postingEnabled || !controls.enableImagePosts) {
        sendJson(res, 403, { error: 'Image uploads are currently disabled.' });
        return;
      }

      const limitCheck = checkRateLimit('upload', hashIp(rawIp), 20, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Upload rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      if (!bucketInitialized) {
        bucketInitialized = true;
        await ensureSupabaseBucket();
      }

      const contentType = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const objectKey = String(req.headers['x-object-key'] || '').trim();
      const buffer = await readRawBody(req, MAX_IMAGE_BYTES + 2048);

      const result = await relayUploadToSupabase({ objectKey, contentType, buffer });
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error || 'Relay upload failed.' });
        return;
      }
      sendJson(res, 200, { ok: true, objectKey, publicUrl: result.publicUrl });
      return;
    }

    if (route === '/api/posts/delete-media' && method === 'POST') {
      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId : '';
      const authorSecret = typeof body.authorSecret === 'string' ? body.authorSecret : '';
      const imageKeys = Array.isArray(body.imageKeys) ? body.imageKeys : [];

      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId) || authorSecret.length < 16 || imageKeys.length === 0) {
        sendJson(res, 200, { ok: true, deleted: 0 });
        return;
      }

      const cfg = loadFirebaseConfig() as { projectId?: string; firestoreDatabaseId?: string; apiKey?: string } | null;
      if (!cfg?.projectId || !cfg?.apiKey) {
        sendJson(res, 200, { ok: true, deleted: 0 });
        return;
      }

      const dbId = cfg.firestoreDatabaseId || '(default)';
      const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(dbId)}/documents/posts/${encodeURIComponent(postId)}?key=${encodeURIComponent(cfg.apiKey)}`;
      const docRes = await fetch(docUrl);
      if (!docRes.ok) {
        sendJson(res, 200, { ok: true, deleted: 0 });
        return;
      }
      const docJson = (await docRes.json()) as {
        fields?: { authorKeyHash?: { stringValue?: string } };
      };
      const expectedHash = docJson.fields?.authorKeyHash?.stringValue || '';
      const providedHash = crypto.createHash('sha256').update(authorSecret).digest('hex');
      if (
        expectedHash.length !== 64 ||
        !crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(providedHash))
      ) {
        sendJson(res, 403, { error: 'Author ownership verification failed.' });
        return;
      }

      const delRes = await deleteSupabaseImages(imageKeys.map(String));
      sendJson(res, 200, { ok: true, deleted: delRes.deleted });
      return;
    }

    // -------------------------------------------------------------------------
    // Public Reports Submission (Stored in Supabase + Firestore; Manual Review Only)
    // -------------------------------------------------------------------------
    if (route === '/api/reports' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const visitorId = getVisitorIdFromReq(req, body);

      const [{ controls }, restriction] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs: getSessionIssuedAtMs(req) }),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (!controls.enableReporting) {
        sendJson(res, 403, { error: 'Reporting is currently disabled.' });
        return;
      }
      if (restriction.restricted) {
        sendJson(res, 403, { error: restriction.reason || 'Access restricted.' });
        return;
      }

      const limitCheck = checkRateLimit('report', hashIp(rawIp), 8, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, { error: `Too many reports sent. Try again in ${limitCheck.retryAfterSec}s.` });
        return;
      }

      const targetType = body.targetType === 'comment' ? 'comment' : 'post';
      const targetId = typeof body.targetId === 'string' ? body.targetId : '';
      const postId = typeof body.postId === 'string' ? body.postId : '';
      const reason = typeof body.reason === 'string' ? body.reason : 'other';
      const details = typeof body.details === 'string' ? body.details.trim().slice(0, 500) : '';
      const targetSnapshot = typeof body.targetSnapshot === 'string' ? body.targetSnapshot : '';
      const targetAuthorAlias = typeof body.targetAuthorAlias === 'string' ? body.targetAuthorAlias : 'Anonymous';

      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(targetId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid report target.' });
        return;
      }
      if (!['harassment', 'hate_speech', 'doxxing', 'spam', 'nsfw', 'other'].includes(reason)) {
        sendJson(res, 400, { error: 'Invalid report reason.' });
        return;
      }

      const reportId = `rep_${crypto.randomBytes(10).toString('hex')}`;
      const [supaSaved, fsSaved] = await Promise.all([
        createModerationReport({
          id: reportId,
          targetType,
          targetId,
          postId,
          reason,
          details,
          targetSnapshot,
          targetAuthorAlias,
          targetVisitorId: visitorId,
          targetIpHash: ipHash !== 'unknown' ? ipHash : null,
        }),
        createFirestoreReportRest({ reportId, targetType, targetId, postId, reason, details }),
      ]);

      if (!supaSaved.ok && !fsSaved) {
        sendJson(res, 500, { error: supaSaved.error || 'Unable to submit report right now.' });
        return;
      }

      sendJson(res, 200, { ok: true, id: reportId });
      return;
    }

    // -------------------------------------------------------------------------
    // Public Unique Post Views (1 Person = 1 View Only)
    // -------------------------------------------------------------------------
    if (route === '/api/posts/view' && method === 'POST') {
      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }

      const { controls } = await getSiteControls();
      if (isEffectiveMaintenanceActive(controls).active || !controls.enablePublicFeed) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const limitCheck = checkRateLimit('post-view', ipHash !== 'unknown' ? ipHash : hashIp(rawIp), 150, 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, { error: 'Too many view requests.' });
        return;
      }

      const visitorId = getVisitorIdFromReq(req, body);
      const rawVoter = parseNamedCookie(req, VOTER_COOKIE_NAME);
      const voterId = verifySignedVoterToken(rawVoter);
      // 1 person (by IP across phone/laptop) = 1 view only; fallback to visitor/voter cookie if IP unknown
      const viewerKey =
        ipHash !== 'unknown'
          ? `ip_${ipHash}`
          : visitorId
            ? visitorId
            : voterId
              ? `voter_${voterId}`
              : `ua_${hashClientIp(`${rawIp}|${String(req.headers['user-agent'] || '').slice(0, 80)}`)}`;

      const viewRes = await recordUniquePostView(postId, viewerKey);
      sendJson(res, 200, {
        ok: viewRes.ok,
        postId,
        recorded: viewRes.recorded,
        trackedViews: viewRes.trackedViews,
      });
      return;
    }

    if (route === '/api/posts/views' && method === 'POST') {
      const body = await readJsonBody(req);
      const rawIds = Array.isArray(body.postIds) ? body.postIds : [];
      const postIds = Array.from(
        new Set(
          rawIds.filter((id): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))
        )
      ).slice(0, 100);

      if (postIds.length === 0) {
        sendJson(res, 200, { ok: true, trackedCounts: {} });
        return;
      }

      const { controls } = await getSiteControls();
      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      const countsRes = await getPostViewCountsMap(postIds);
      const trackedCounts: Record<string, number> = {};
      for (const id of postIds) {
        trackedCounts[id] = countsRes.counts.get(id) || 0;
      }
      sendJson(res, 200, { ok: true, trackedCounts });
      return;
    }

    // -------------------------------------------------------------------------
    // Public Post Ownership Registration, Polls, Cross-Device Edit/Delete & Previews
    // -------------------------------------------------------------------------
    if (route === '/api/posts/register' && method === 'POST') {
      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }

      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const visitorId = getVisitorIdFromReq(req, body);

      const [{ controls }, restriction] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs: getSessionIssuedAtMs(req) }),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (restriction.restricted) {
        sendJson(res, 403, { error: restriction.reason || 'Access restricted.' });
        return;
      }

      const authorKeyHash = typeof body.authorKeyHash === 'string' ? body.authorKeyHash.trim() : null;
      const pollQuestion = typeof body.pollQuestion === 'string' ? body.pollQuestion.trim() : null;
      const pollOptions = Array.isArray(body.pollOptions)
        ? body.pollOptions.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 4)
        : null;

      await registerPostOwnershipAndExtras({
        postId,
        authorIpHash: ipHash,
        authorKeyHash,
        pollQuestion,
        pollOptions,
      });

      sendJson(res, 200, { ok: true, postId });
      return;
    }

    if (route === '/api/posts/poll/vote' && method === 'POST') {
      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
      const optionIndex = Number(body.optionIndex);
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId) || !Number.isInteger(optionIndex)) {
        sendJson(res, 400, { error: 'Invalid poll vote payload.' });
        return;
      }

      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const visitorId = getVisitorIdFromReq(req, body);

      const [{ controls }, restriction, postModMap] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs: getSessionIssuedAtMs(req) }),
        getPostModerationMap(),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (restriction.restricted) {
        sendJson(res, 403, { error: restriction.reason || 'Access restricted.' });
        return;
      }

      const limitCheck = checkRateLimit(
        'poll-vote',
        ipHash !== 'unknown' ? ipHash : hashIp(rawIp),
        60,
        5 * 60 * 1000
      );
      if (!limitCheck.allowed) {
        sendJson(res, 429, { error: `Too many poll votes. Try again in ${limitCheck.retryAfterSec}s.` });
        return;
      }

      const rawVoter = parseNamedCookie(req, VOTER_COOKIE_NAME);
      const voterId = verifySignedVoterToken(rawVoter);
      const voterKey =
        ipHash !== 'unknown'
          ? `ip_${ipHash}`
          : visitorId || (voterId ? `voter_${voterId}` : `ua_${hashIp(rawIp)}`);

      const voted = await castPostPollVote({
        postId,
        voterKey,
        optionIndex,
        postModMap,
      });

      if (!voted.ok || !voted.poll) {
        sendJson(res, 400, { error: voted.error || 'Unable to record vote.' });
        return;
      }

      sendJson(res, 200, { ok: true, postId, poll: voted.poll });
      return;
    }

    if (route === '/api/posts/author-edit' && method === 'POST') {
      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }

      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const visitorId = getVisitorIdFromReq(req, body);

      const [{ controls }, restriction] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs: getSessionIssuedAtMs(req) }),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (restriction.restricted) {
        sendJson(res, 403, { error: restriction.reason || 'Access restricted.' });
        return;
      }

      const limitCheck = checkRateLimit(
        'author-edit',
        ipHash !== 'unknown' ? ipHash : hashIp(rawIp),
        20,
        10 * 60 * 1000
      );
      if (!limitCheck.allowed) {
        sendJson(res, 429, { error: `Too many edit attempts. Try again in ${limitCheck.retryAfterSec}s.` });
        return;
      }

      const [postsRaw, postModMap, visitorSessionsRes] = await Promise.all([
        listFirestorePostsRest(),
        getPostModerationMap(),
        ipHash !== 'unknown' ? listVisitorSessions(500) : Promise.resolve({ visitors: [] }),
      ]);
      const targetPost = postsRaw.find((p) => p.id === postId);
      const mod = postModMap.get(postId);
      if (!targetPost || targetPost.status === 'removed' || mod?.is_deleted) {
        sendJson(res, 404, { error: 'Post not found.' });
        return;
      }

      const authorSecret = typeof body.authorSecret === 'string' ? body.authorSecret : '';
      let authorized = false;
      if (authorSecret.length >= 16 && targetPost.authorKeyHash.length === 64) {
        const providedHash = crypto.createHash('sha256').update(authorSecret).digest('hex');
        authorized = crypto.timingSafeEqual(
          Buffer.from(targetPost.authorKeyHash),
          Buffer.from(providedHash)
        );
      }

      if (!authorized && ipHash !== 'unknown') {
        const editableIds = resolveEditablePostIdsForIp({
          ipHash,
          posts: [targetPost],
          postModMap,
          visitorSessions: visitorSessionsRes.visitors,
        });
        authorized = editableIds.includes(postId);
      }

      if (!authorized) {
        sendJson(res, 403, { error: 'You can only edit posts created from this browser or network IP.' });
        return;
      }

      const rawContent = typeof body.content === 'string' ? body.content : '';
      const validation = validateUserContent(rawContent, {
        maxLength: controls.maxPostLength,
        allowEmpty: targetPost.images.length > 0,
        maxLinks: 6,
        maxNewlines: 20,
      });
      if (!validation.ok) {
        sendJson(res, 400, { error: validation.error || 'Invalid post content.' });
        return;
      }

      const saved = await saveAuthorEditOverlay({
        postId,
        editedContent: validation.sanitized,
        editedTopics: validation.topics,
      });
      if (!saved.ok) {
        sendJson(res, 500, { error: saved.error || 'Unable to save post edits.' });
        return;
      }

      try {
        const db = await getAdminFirestoreDb();
        if (db) {
          const { FieldValue } = await import('firebase-admin/firestore');
          await db.doc(`posts/${postId}`).update({
            content: validation.sanitized,
            topics: validation.topics,
            isEdited: true,
            editedAt: FieldValue.serverTimestamp(),
          });
        }
      } catch {
        // Supabase overlay persists edit reliably
      }

      sendJson(res, 200, {
        ok: true,
        postId,
        content: validation.sanitized,
        topics: validation.topics,
        editedAt: saved.editedAt,
      });
      return;
    }

    if (route === '/api/posts/author-delete' && method === 'POST') {
      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId.trim() : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }

      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const visitorId = getVisitorIdFromReq(req, body);

      const [{ controls }, restriction] = await Promise.all([
        getSiteControls(),
        checkVisitorRestriction({ visitorId, ipHash, sessionIssuedAtMs: getSessionIssuedAtMs(req) }),
      ]);

      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (restriction.restricted) {
        sendJson(res, 403, { error: restriction.reason || 'Access restricted.' });
        return;
      }

      const [postsRaw, postModMap, visitorSessionsRes] = await Promise.all([
        listFirestorePostsRest(),
        getPostModerationMap(),
        ipHash !== 'unknown' ? listVisitorSessions(500) : Promise.resolve({ visitors: [] }),
      ]);
      const targetPost = postsRaw.find((p) => p.id === postId);
      const mod = postModMap.get(postId);
      if (!targetPost || targetPost.status === 'removed' || mod?.is_deleted) {
        sendJson(res, 200, { ok: true, postId });
        return;
      }

      const authorSecret = typeof body.authorSecret === 'string' ? body.authorSecret : '';
      let authorized = false;
      if (authorSecret.length >= 16 && targetPost.authorKeyHash.length === 64) {
        const providedHash = crypto.createHash('sha256').update(authorSecret).digest('hex');
        authorized = crypto.timingSafeEqual(
          Buffer.from(targetPost.authorKeyHash),
          Buffer.from(providedHash)
        );
      }

      if (!authorized && ipHash !== 'unknown') {
        const editableIds = resolveEditablePostIdsForIp({
          ipHash,
          posts: [targetPost],
          postModMap,
          visitorSessions: visitorSessionsRes.visitors,
        });
        authorized = editableIds.includes(postId);
      }

      if (!authorized) {
        sendJson(res, 403, { error: 'You can only delete posts created from this browser or network IP.' });
        return;
      }

      await saveAuthorDeleteOverlay({
        postId,
        imageKeys: targetPost.imageKeys,
      });

      try {
        const db = await getAdminFirestoreDb();
        if (db) {
          await db.doc(`posts/${postId}`).delete();
        }
      } catch {
        // Supabase overlay hides/deletes post reliably
      }

      sendJson(res, 200, { ok: true, postId });
      return;
    }

    if (route === '/api/posts/comment-previews' && method === 'GET') {
      const { controls } = await getSiteControls();
      if (isEffectiveMaintenanceActive(controls).active || !controls.enablePublicFeed) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      const rawList = (searchParams.get('postIds') || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^[a-zA-Z0-9_-]{1,128}$/.test(s));
      const postIds = Array.from(new Set(rawList)).slice(0, 30);

      if (postIds.length === 0) {
        sendJson(res, 200, { ok: true, previews: {} });
        return;
      }

      const nowMs = Date.now();
      const previews: Record<
        string,
        { id: string; authorAlias: string; content: string; createdAt: string }
      > = {};
      const missingIds: string[] = [];

      for (const pid of postIds) {
        const cached = commentPreviewCache.get(pid);
        if (cached && nowMs - cached.fetchedAt < COMMENT_PREVIEW_CACHE_TTL_MS) {
          if (cached.preview) previews[pid] = cached.preview;
        } else {
          missingIds.push(pid);
        }
      }

      if (missingIds.length > 0) {
        const commentModMap = await getCommentModerationMap();
        const batches = missingIds.slice(0, 20);
        const fetched = await Promise.all(
          batches.map(async (pid) => ({
            postId: pid,
            comments: await listPostCommentsRest(pid),
          }))
        );

        for (const item of fetched) {
          const visible = item.comments.filter((c) => {
            const cm = commentModMap.get(c.id);
            return !c.isRemoved && !cm?.is_hidden && !cm?.is_deleted && c.content.trim().length > 0;
          });
          // Prefer top-level comments sorted newest first, fallback to any latest visible comment
          const topLevel = visible.filter((c) => !c.parentCommentId);
          const pool = topLevel.length > 0 ? topLevel : visible;
          pool.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          const picked = pool[0]
            ? {
                id: pool[0].id,
                authorAlias: pool[0].authorAlias || 'Anonymous',
                content: pool[0].content.slice(0, 180),
                createdAt: pool[0].createdAt,
              }
            : null;
          commentPreviewCache.set(item.postId, { fetchedAt: nowMs, preview: picked });
          if (picked) {
            previews[item.postId] = picked;
          }
        }
      }

      sendJson(res, 200, { ok: true, previews });
      return;
    }

    // -------------------------------------------------------------------------
    // Public Web Push Endpoints
    // -------------------------------------------------------------------------
    if (route === '/api/push/public-key' && method === 'GET') {
      const vapid = getVapidConfig();
      const { controls } = await getSiteControls();
      sendJson(res, 200, {
        ok: true,
        configured: vapid.configured && isPushStorageConfigured() && controls.enableNotifications,
        vapidConfigured: vapid.configured,
        storageReady: isPushStorageConfigured(),
        notificationsEnabled: controls.enableNotifications,
        publicKey: vapid.configured ? vapid.publicKey : null,
      });
      return;
    }

    if (route === '/api/push/subscribe' && method === 'POST') {
      const rawIp = getTrustedClientIp(req);
      const limitCheck = checkRateLimit('push-sub', hashIp(rawIp), 20, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Too many subscription updates. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const { controls } = await getSiteControls();
      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      if (!controls.enableNotifications) {
        sendJson(res, 403, { error: 'Notifications are disabled by site controls.' });
        return;
      }

      const vapid = getVapidConfig();
      if (!vapid.configured) {
        sendJson(res, 503, {
          code: 'VAPID_NOT_CONFIGURED',
          error: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured on the server.',
        });
        return;
      }

      const body = await readJsonBody(req);
      const validated = validatePushSubscribeBody(body);
      if (!validated.ok) {
        sendJson(res, 400, { error: validated.error });
        return;
      }

      const ua = String(req.headers['user-agent'] || '');
      const saved = await upsertPushSubscription(validated.data, ua);
      if (!saved.ok) {
        sendJson(res, saved.status, { code: saved.code, error: saved.error });
        return;
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    if (route === '/api/push/unsubscribe' && method === 'POST') {
      const rawIp = getTrustedClientIp(req);
      const limitCheck = checkRateLimit('push-unsub', hashIp(rawIp), 30, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const body = await readJsonBody(req);
      const endpoint = body.endpoint;
      if (!isValidPushEndpointUrl(endpoint)) {
        sendJson(res, 400, { error: 'Invalid push subscription endpoint.' });
        return;
      }

      const result = await deletePushSubscriptionByEndpoint(endpoint);
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (route === '/api/push/notify-new-post' && method === 'POST') {
      const rawIp = getTrustedClientIp(req);
      const limitCheck = checkRateLimit('push-new-post', hashIp(rawIp), 15, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Push rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const { controls } = await getSiteControls();
      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }

      const result = await dispatchNewPostPush(postId);
      sendJson(res, 200, result);
      return;
    }

    if (route === '/api/push/notify-interaction' && method === 'POST') {
      const rawIp = getTrustedClientIp(req);
      const legacyIpHash = hashIp(rawIp);
      const limitCheck = checkRateLimit('push-interaction', legacyIpHash, 40, 5 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Push rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const { controls } = await getSiteControls();
      if (isEffectiveMaintenanceActive(controls).active) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId : '';
      const kind = body.kind === 'like' || body.kind === 'comment' ? body.kind : null;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId) || !kind) {
        sendJson(res, 400, { error: 'Invalid interaction notification request.' });
        return;
      }

      const rawCookie = parseNamedCookie(req, VOTER_COOKIE_NAME);
      const voterId = verifySignedVoterToken(rawCookie);
      const actorKey = voterId ? hashIp(voterId) : legacyIpHash;

      const result = await dispatchPostInteractionPush({ postId, kind, actorKey });
      sendJson(res, 200, result);
      return;
    }

    // -------------------------------------------------------------------------
    // Scheduled Expiration Cleanup
    // -------------------------------------------------------------------------
    if (route === '/api/cron/cleanup' && (method === 'GET' || method === 'POST')) {
      const cronSecret = process.env.CRON_SECRET?.trim();
      const providedCron = req.headers['x-cron-secret'];
      const bearerCron = req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice('Bearer '.length).trim()
        : '';

      let authorized = Boolean(
        cronSecret &&
          ((typeof providedCron === 'string' && providedCron === cronSecret) || bearerCron === cronSecret)
      );

      if (!authorized) {
        const adminCheck = authenticateAdminRequest(req, res, { requireCsrf: false });
        authorized = adminCheck.authorized;
      }

      if (!authorized) {
        sendJson(res, 403, { error: 'Unauthorized cleanup trigger.' });
        return;
      }

      const result = await runExpiredPostsCleanup();
      sendJson(res, 200, result);
      return;
    }

    // =========================================================================
    // CENTRALIZED ADMIN CONTROL CENTER (/admin -> /api/admin/*)
    // Only uses ADMIN_USERNAME and ADMIN_PASSWORD + signed HttpOnly cookies
    // =========================================================================
    if (route === '/api/admin/session' && method === 'GET') {
      const envCreds = getAdminEnvCredentials();
      const auth = authenticateAdminRequest(req, res, { requireCsrf: false });
      if (!auth.authorized) {
        sendJson(res, 200, {
          ok: true,
          authenticated: false,
          configured: envCreds.configured,
          inactivityTimeoutMs: ADMIN_INACTIVITY_MS,
          sessionMaxMs: ADMIN_SESSION_MAX_MS,
        });
        return;
      }

      sendJson(res, 200, {
        ok: true,
        authenticated: true,
        configured: envCreds.configured,
        username: auth.username,
        expiresAt: auth.payload.exp,
        inactivityTimeoutMs: ADMIN_INACTIVITY_MS,
        sessionMaxMs: ADMIN_SESSION_MAX_MS,
      });
      return;
    }

    if (route === '/api/admin/login' && method === 'POST') {
      const csrf = verifyAdminCsrf(req);
      if (!csrf.ok) {
        sendJson(res, 403, { error: csrf.error || 'CSRF check failed.' });
        return;
      }

      const rawIp = getTrustedClientIp(req);
      const ipHash = hashClientIp(rawIp);
      const lockout = checkAdminLoginLockout(ipHash);
      if (!lockout.allowed) {
        sendJson(res, 429, {
          error: `Too many failed login attempts. Try again in ${Math.ceil(lockout.retryAfterSec / 60)}m (${lockout.retryAfterSec}s).`,
          retryAfterSec: lockout.retryAfterSec,
        });
        return;
      }

      const body = await readJsonBody(req);
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const verified = verifyEnvAdminCredentials(username, password);

      if (!verified.configured) {
        sendJson(res, 503, { error: verified.error });
        return;
      }

      if (!verified.ok || !verified.username) {
        const failInfo = recordAdminLoginFailure(ipHash);
        await logAdminAction({
          adminUsername: username.trim().slice(0, 36) || 'unknown',
          actionType: failInfo.locked ? 'admin_login_lockout' : 'admin_login_failed',
          targetType: 'auth',
          summary: failInfo.locked
            ? 'Admin login temporarily locked after repeated invalid attempts'
            : 'Invalid admin login attempt rejected',
          ipHash,
        });
        sendJson(res, failInfo.locked ? 429 : 401, {
          error: failInfo.locked
            ? `Too many failed login attempts. Locked for ${Math.ceil(failInfo.retryAfterSec / 60)} minutes.`
            : `${verified.error} (${failInfo.remainingAttempts} attempt${failInfo.remainingAttempts === 1 ? '' : 's'} remaining)`,
          remainingAttempts: failInfo.remainingAttempts,
        });
        return;
      }

      clearAdminLoginFailures(ipHash);
      const signed = signAdminSessionCookie({ username: verified.username });
      emitAdminSessionCookie(res, req, signed);

      await logAdminAction({
        adminUsername: verified.username,
        actionType: 'admin_login',
        targetType: 'auth',
        summary: 'Admin signed into Control Center',
        ipHash,
      });

      sendJson(res, 200, {
        ok: true,
        authenticated: true,
        username: verified.username,
        expiresAt: Date.now() + ADMIN_SESSION_MAX_MS,
        inactivityTimeoutMs: ADMIN_INACTIVITY_MS,
      });
      return;
    }

    if (route === '/api/admin/logout' && method === 'POST') {
      const csrf = verifyAdminCsrf(req);
      if (!csrf.ok) {
        sendJson(res, 403, { error: csrf.error || 'CSRF check failed.' });
        return;
      }
      const auth = authenticateAdminRequest(req, res, { requireCsrf: false });
      clearAdminSessionCookie(res, req);

      if (auth.authorized) {
        const ipHash = hashClientIp(getTrustedClientIp(req));
        await logAdminAction({
          adminUsername: auth.username,
          actionType: 'admin_logout',
          targetType: 'auth',
          summary: 'Admin signed out of Control Center',
          ipHash,
        });
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    // Require verified Admin session cookie + CSRF on EVERY remaining /api/admin/* route
    if (route.startsWith('/api/admin/')) {
      const auth = authenticateAdminRequest(req, res, { requireCsrf: true });
      if (!auth.authorized) {
        sendJson(res, auth.status, { error: auth.error });
        return;
      }

      const adminUser = auth.username;
      const adminIpHash = hashClientIp(getTrustedClientIp(req));

      // -----------------------------------------------------------------------
      // 1. Admin Overview
      // -----------------------------------------------------------------------
      if (route === '/api/admin/overview' && method === 'GET') {
        const [
          postsRaw,
          postModMap,
          commentModMap,
          reportsRes,
          bansRes,
          pushDiag,
          controlsRes,
          logsRes,
          visitorSessionsRes,
          firestoreVisitors,
          schemaProbe,
          viewCountsRes,
        ] = await Promise.all([
          listFirestorePostsRest(),
          getPostModerationMap(),
          getCommentModerationMap(),
          listModerationReports(300),
          listVisitorBans(300),
          getPushDiagnostics(),
          getSiteControls(),
          listAdminActivityLogs(25),
          listVisitorSessions(250),
          listFirestoreVisitorsRest(),
          probeAdminSupabaseSchema(),
          getPostViewCountsMap(),
        ]);

        const nowMs = Date.now();
        const mergedPosts = postsRaw.map((p) => {
          const mod = postModMap.get(p.id);
          const isExpired = Boolean(p.hasExpiry && p.expiresAt && new Date(p.expiresAt).getTime() <= nowMs);
          const fakeLikesOffset = Math.max(0, Number(mod?.fake_likes_offset || 0));
          const fakeDislikesOffset = Math.max(0, Number(mod?.fake_dislikes_offset || 0));
          const fakeViewsOffset = Math.max(0, Number(mod?.fake_views_offset || 0));
          const realViewsCount = resolveTotalPostViews(p, viewCountsRes.counts.get(p.id) || 0);
          const viewsCount = realViewsCount + fakeViewsOffset;
          const likesCount = p.likesCount + fakeLikesOffset;
          const dislikesCount = p.dislikesCount + fakeDislikesOffset;
          return {
            ...p,
            realLikesCount: p.likesCount,
            realDislikesCount: p.dislikesCount,
            realViewsCount,
            fakeLikesOffset,
            fakeDislikesOffset,
            fakeViewsOffset,
            viewsHidden: Boolean(mod?.views_hidden),
            likesCount,
            dislikesCount,
            viewsCount,
            engagementScore: likesCount * 2 + dislikesCount + p.commentsCount * 3,
            content: mod?.edited_content ?? p.content,
            isEdited: p.isEdited || mod?.edited_content !== null,
            isHidden: Boolean(mod?.is_hidden),
            isDeleted: Boolean(mod?.is_deleted) || p.status === 'removed',
            isPinned: Boolean(mod?.is_pinned ?? p.isPinned),
            isFeatured: Boolean(mod?.is_featured),
            isExpired,
          };
        });

        const activePosts = mergedPosts.filter((p) => !p.isDeleted && !p.isHidden && !p.isExpired);
        const totalTextPosts = activePosts.filter((p) => p.postType === 'text').length;
        const totalImagePosts = activePosts.filter((p) => p.postType !== 'text').length;
        const totalLikes = mergedPosts.filter((p) => !p.isDeleted).reduce((s, p) => s + p.likesCount, 0);
        const totalDislikes = mergedPosts.filter((p) => !p.isDeleted).reduce((s, p) => s + p.dislikesCount, 0);
        const totalViews = mergedPosts
          .filter((p) => !p.isDeleted)
          .reduce((s, p) => s + p.viewsCount, 0);

        const recentComments = await listAllRecentCommentsRest(postsRaw, 60);
        const visibleComments = recentComments.filter((c) => {
          const cm = commentModMap.get(c.id);
          return !c.isRemoved && !cm?.is_deleted;
        });
        const totalReplies = visibleComments.filter((c) => Boolean(c.parentCommentId)).length;
        const totalTopComments = visibleComments.filter((c) => !c.parentCommentId).length;
        const totalCommentsSum = Math.max(
          totalTopComments + totalReplies,
          mergedPosts.reduce((s, p) => s + p.commentsCount, 0)
        );

        const reports = reportsRes.reports;
        const pendingReports = reports.filter((r) => r.status === 'pending').length;
        const activeBans = bansRes.bans.filter((b) => b.is_active).length;

        const recentPosts = [...mergedPosts]
          .filter((p) => !p.isDeleted)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          .slice(0, 5);

        const popularPosts = [...activePosts]
          .sort(
            (a, b) =>
              b.likesCount * 2 +
              b.commentsCount * 3 +
              Math.round(b.viewsCount * 0.15) -
              (a.likesCount * 2 + a.commentsCount * 3 + Math.round(a.viewsCount * 0.15))
          )
          .slice(0, 5);

        const dedupedVisitors = deduplicateVisitorsByPerson({
          firestoreVisitors,
          supabaseVisitors: visitorSessionsRes.visitors,
          activeCutoffMs: nowMs - 3 * 60 * 1000,
        });

        const effectiveMaint = isEffectiveMaintenanceActive(controlsRes.controls, nowMs);

        sendJson(res, 200, {
          ok: true,
          schemaReady: schemaProbe.schemaReady,
          stats: {
            totalPosts: activePosts.length,
            totalPostsAllRecords: mergedPosts.length,
            totalTextPosts,
            totalImagePosts,
            totalComments: totalTopComments,
            totalReplies,
            totalCommentsAndReplies: totalCommentsSum,
            totalLikes,
            totalDislikes,
            totalViews,
            totalReports: reports.length,
            pendingReports,
            totalSubscribers: pushDiag.totalSubscribers,
            activeSubscribers: pushDiag.activeSubscribers,
            activeBans,
            activeVisitorsNow: dedupedVisitors.uniqueActiveCount,
            totalTrackedVisitors: dedupedVisitors.uniqueTotalCount,
          },
          siteStatus: {
            maintenanceMode: controlsRes.controls.maintenanceMode,
            effectiveMaintenanceMode: effectiveMaint.active,
            maintenanceSource: effectiveMaint.source,
            maintenanceScheduleEnabled: controlsRes.controls.maintenanceScheduleEnabled,
            enablePublicFeed: controlsRes.controls.enablePublicFeed,
            postingEnabled: controlsRes.controls.postingEnabled,
            enableViews: controlsRes.controls.enableViews,
            enableNotifications: controlsRes.controls.enableNotifications,
            announcementActive: isAnnouncementCurrentlyActive(controlsRes.controls),
            watchlistKeywords: controlsRes.controls.watchlistKeywords,
          },
          recentPosts,
          popularPosts,
          recentReports: reports.slice(0, 5),
          recentLogs: logsRes.logs.slice(0, 12),
          diagnostics: {
            supabaseServiceConfigured: schemaProbe.dbConfigured && schemaProbe.dbConnected,
            dbConfigured: schemaProbe.dbConfigured,
            dbConnected: schemaProbe.dbConnected,
            dbError: schemaProbe.dbError,
            keyTypeWarning: schemaProbe.keyTypeWarning,
            supabaseProjectHost: schemaProbe.supabaseProjectHost,
            missingTables: schemaProbe.missingTables,
            vapidConfigured: getVapidConfig().configured,
            adminEnvConfigured: getAdminEnvCredentials().configured,
            schemaReady: schemaProbe.schemaReady,
          },
        });
        return;
      }

      // -----------------------------------------------------------------------
      // 2. Posts Management
      // -----------------------------------------------------------------------
      if (route === '/api/admin/posts' && method === 'GET') {
        const [
          postsRaw,
          postModMap,
          reportsRes,
          visitorSessionsRes,
          bansRes,
          viewCountsRes,
          controlsRes,
        ] = await Promise.all([
          listFirestorePostsRest(),
          getPostModerationMap(),
          listModerationReports(400),
          listVisitorSessions(500),
          listVisitorBans(300),
          getPostViewCountsMap(),
          getSiteControls(),
        ]);

        const reportCountsByPost = new Map<string, number>();
        for (const r of reportsRes.reports) {
          reportCountsByPost.set(r.post_id, (reportCountsByPost.get(r.post_id) || 0) + 1);
        }

        const visitorByAuthorHash = new Map<
          string,
          {
            visitorId: string;
            ipHash: string | null;
            ipHint: string | null;
            deviceBrowser: string | null;
          }
        >();
        for (const sv of visitorSessionsRes.visitors) {
          const hash = (sv.author_key_hash || '').trim().toLowerCase();
          if (hash && !visitorByAuthorHash.has(hash)) {
            visitorByAuthorHash.set(hash, {
              visitorId: sv.visitor_id,
              ipHash: sv.ip_hash,
              ipHint: sv.ip_hint,
              deviceBrowser: sv.device_browser,
            });
          }
        }

        const activeBanByVisitor = new Map<string, (typeof bansRes.bans)[number]>();
        const activeBanByIp = new Map<string, (typeof bansRes.bans)[number]>();
        for (const b of bansRes.bans) {
          if (!b.is_active) continue;
          if (b.visitor_id && !activeBanByVisitor.has(b.visitor_id)) {
            activeBanByVisitor.set(b.visitor_id, b);
          }
          if (b.ip_hash && !activeBanByIp.has(b.ip_hash)) {
            activeBanByIp.set(b.ip_hash, b);
          }
        }

        const nowMs = Date.now();
        const posts = postsRaw.map((p) => {
          const mod = postModMap.get(p.id);
          const isExpired = Boolean(p.hasExpiry && p.expiresAt && new Date(p.expiresAt).getTime() <= nowMs);
          const vis = p.authorKeyHash
            ? visitorByAuthorHash.get(p.authorKeyHash.trim().toLowerCase())
            : undefined;
          const activeBan = vis
            ? activeBanByVisitor.get(vis.visitorId) ||
              (vis.ipHash ? activeBanByIp.get(vis.ipHash) : undefined) ||
              null
            : null;
          const realViewsCount = resolveTotalPostViews(p, viewCountsRes.counts.get(p.id) || 0);
          const fakeLikesOffset = Math.max(0, Number(mod?.fake_likes_offset || 0));
          const fakeDislikesOffset = Math.max(0, Number(mod?.fake_dislikes_offset || 0));
          const fakeViewsOffset = Math.max(0, Number(mod?.fake_views_offset || 0));
          const likesCount = p.likesCount + fakeLikesOffset;
          const dislikesCount = p.dislikesCount + fakeDislikesOffset;
          const viewsCount = realViewsCount + fakeViewsOffset;
          return {
            ...p,
            realLikesCount: p.likesCount,
            realDislikesCount: p.dislikesCount,
            realViewsCount,
            fakeLikesOffset,
            fakeDislikesOffset,
            fakeViewsOffset,
            viewsHidden: Boolean(mod?.views_hidden),
            isOfficial: Boolean(mod?.is_official),
            pollQuestion: mod?.poll_question || null,
            pollOptions: Array.isArray(mod?.poll_options) ? mod.poll_options : null,
            likesCount,
            dislikesCount,
            viewsCount,
            engagementScore: likesCount * 2 + dislikesCount + p.commentsCount * 3,
            authorVisitorId: vis?.visitorId || null,
            authorIpHash: vis?.ipHash || mod?.author_ip_hash || null,
            authorIpHint: vis?.ipHint || null,
            authorDeviceBrowser: vis?.deviceBrowser || null,
            authorActiveBan: activeBan
              ? {
                  id: activeBan.id,
                  banType: activeBan.ban_type,
                  banScope: activeBan.ban_scope,
                  reason: activeBan.reason,
                  expiresAt: activeBan.expires_at,
                }
              : null,
            originalContent: p.content,
            content: mod?.edited_content ?? p.content,
            topics: Array.isArray(mod?.edited_topics) && mod.edited_topics.length > 0 ? mod.edited_topics : p.topics,
            isEdited: p.isEdited || (mod?.edited_content !== null && mod?.edited_content !== undefined),
            editedAt: mod?.edited_at || p.editedAt,
            isHidden: Boolean(mod?.is_hidden),
            isDeleted: Boolean(mod?.is_deleted) || p.status === 'removed',
            isPinned: Boolean(mod?.is_pinned ?? p.isPinned),
            isFeatured: Boolean(mod?.is_featured),
            pinnedAt: mod?.pinned_at || p.pinnedAt,
            featuredAt: mod?.featured_at || null,
            moderationNote: mod?.moderation_note || '',
            reportCount: reportCountsByPost.get(p.id) || 0,
            isExpired,
          };
        });

        sendJson(res, 200, {
          ok: true,
          posts,
          watchlistKeywords: controlsRes.controls.watchlistKeywords,
        });
        return;
      }

      if (route === '/api/admin/posts/comments' && method === 'GET') {
        const postId = searchParams.get('postId') || '';
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
          sendJson(res, 400, { error: 'Invalid post ID.' });
          return;
        }
        const [commentsRaw, commentModMap] = await Promise.all([
          listPostCommentsRest(postId),
          getCommentModerationMap(),
        ]);
        const comments = commentsRaw.map((c) => {
          const mod = commentModMap.get(c.id);
          return {
            ...c,
            isHidden: Boolean(mod?.is_hidden),
            isDeleted: Boolean(mod?.is_deleted) || c.isRemoved,
            moderationNote: mod?.moderation_note || '',
          };
        });
        sendJson(res, 200, { ok: true, comments });
        return;
      }

      if (route === '/api/admin/posts/moderate' && method === 'POST') {
        const body = await readJsonBody(req);
        const action = body.action;
        const allowedActions: PostModerationAction[] = [
          'hide',
          'restore',
          'pin',
          'unpin',
          'feature',
          'unfeature',
          'edit',
          'delete',
          'hide_views',
          'reveal_views',
          'set_engagement',
          'mark_official',
          'unmark_official',
        ];
        if (typeof action !== 'string' || !allowedActions.includes(action as PostModerationAction)) {
          sendJson(res, 400, { error: 'Invalid moderation action.' });
          return;
        }

        const postIds: string[] = Array.isArray(body.postIds)
          ? body.postIds.filter((id): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))
          : typeof body.postId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(body.postId)
            ? [body.postId]
            : [];

        if (postIds.length === 0 || postIds.length > 50) {
          sendJson(res, 400, { error: 'Provide between 1 and 50 valid post IDs.' });
          return;
        }

        const editedContent = typeof body.editedContent === 'string' ? body.editedContent : undefined;
        const editedTopics = Array.isArray(body.editedTopics)
          ? body.editedTopics.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 5)
          : undefined;
        const moderationNote = typeof body.moderationNote === 'string' ? body.moderationNote : undefined;
        const fakeLikesOffset =
          body.fakeLikesOffset !== undefined ? Number(body.fakeLikesOffset) : undefined;
        const fakeDislikesOffset =
          body.fakeDislikesOffset !== undefined ? Number(body.fakeDislikesOffset) : undefined;
        const fakeViewsOffset =
          body.fakeViewsOffset !== undefined ? Number(body.fakeViewsOffset) : undefined;
        const viewsHidden =
          typeof body.viewsHidden === 'boolean' ? body.viewsHidden : undefined;

        const postsMap = new Map((await listFirestorePostsRest()).map((p) => [p.id, p]));
        let imagesDeleted = 0;

        for (const id of postIds) {
          const post = postsMap.get(id);
          const resMod = await upsertPostModeration({
            postId: id,
            action: action as PostModerationAction,
            editedContent,
            editedTopics,
            imageKeys: action === 'delete' && post ? post.imageKeys : undefined,
            moderationNote,
            fakeLikesOffset,
            fakeDislikesOffset,
            fakeViewsOffset,
            viewsHidden,
          });
          if (!resMod.ok) {
            sendJson(res, 500, { error: resMod.error || 'Failed to update moderation record.' });
            return;
          }
          imagesDeleted += resMod.imagesDeleted || 0;

          // Best-effort Firestore Admin sync if FIREBASE_SERVICE_ACCOUNT_JSON is available
          try {
            const db = await getAdminFirestoreDb();
            if (db) {
              const { FieldValue } = await import('firebase-admin/firestore');
              const ref = db.doc(`posts/${id}`);
              if (action === 'delete') {
                await ref.delete();
              } else if (action === 'pin' || action === 'unpin') {
                await ref.update({
                  isPinned: action === 'pin',
                  pinnedAt: action === 'pin' ? FieldValue.serverTimestamp() : null,
                });
              } else if (action === 'edit' && editedContent !== undefined) {
                await ref.update({
                  content: editedContent.trim().slice(0, 2000),
                  isEdited: true,
                  editedAt: FieldValue.serverTimestamp(),
                });
              }
            }
          } catch {
            // Supabase moderation overlay enforces on public feed regardless
          }
        }

        await logAdminAction({
          adminUsername: adminUser,
          actionType: `post_${action}`,
          targetType: 'post',
          targetId: postIds.length === 1 ? postIds[0] : `${postIds.length}_posts`,
          summary: `${action.toUpperCase()} applied to ${postIds.length} post(s)`,
          details: {
            count: postIds.length,
            imagesDeleted,
            ...(action === 'set_engagement'
              ? { fakeLikesOffset, fakeDislikesOffset, fakeViewsOffset, viewsHidden }
              : {}),
          },
          ipHash: adminIpHash,
        });

        sendJson(res, 200, { ok: true, updatedCount: postIds.length, imagesDeleted });
        return;
      }

      // -----------------------------------------------------------------------
      // 3. Comments & Replies Management
      // -----------------------------------------------------------------------
      if (route === '/api/admin/comments' && method === 'GET') {
        const [postsRaw, commentModMap, reportsRes] = await Promise.all([
          listFirestorePostsRest(),
          getCommentModerationMap(),
          listModerationReports(400),
        ]);

        const postsMap = new Map(postsRaw.map((p) => [p.id, p]));
        const reportCountsByComment = new Map<string, number>();
        for (const r of reportsRes.reports) {
          if (r.target_type === 'comment') {
            reportCountsByComment.set(r.target_id, (reportCountsByComment.get(r.target_id) || 0) + 1);
          }
        }

        const commentsRaw = await listAllRecentCommentsRest(postsRaw, 70);
        const comments = commentsRaw.map((c) => {
          const mod = commentModMap.get(c.id);
          const parentPost = postsMap.get(c.postId);
          return {
            ...c,
            isReply: Boolean(c.parentCommentId),
            isHidden: Boolean(mod?.is_hidden),
            isDeleted: Boolean(mod?.is_deleted) || c.isRemoved,
            moderationNote: mod?.moderation_note || '',
            reportCount: reportCountsByComment.get(c.id) || 0,
            parentPostAuthor: parentPost?.authorAlias || 'Anonymous',
            parentPostSnippet: parentPost?.content
              ? parentPost.content.slice(0, 120)
              : parentPost?.images.length
                ? '[Photo Post]'
                : '[Unavailable Post]',
          };
        });

        sendJson(res, 200, { ok: true, comments });
        return;
      }

      if (route === '/api/admin/comments/moderate' && method === 'POST') {
        const body = await readJsonBody(req);
        const action = body.action;
        if (action !== 'hide' && action !== 'restore' && action !== 'delete') {
          sendJson(res, 400, { error: 'Invalid comment moderation action.' });
          return;
        }
        const commentId = typeof body.commentId === 'string' ? body.commentId : '';
        const postId = typeof body.postId === 'string' ? body.postId : '';
        const parentCommentId = typeof body.parentCommentId === 'string' ? body.parentCommentId : '';

        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(commentId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
          sendJson(res, 400, { error: 'Valid commentId and postId are required.' });
          return;
        }

        const resMod = await upsertCommentModeration({
          commentId,
          postId,
          parentCommentId,
          action,
          moderationNote: typeof body.moderationNote === 'string' ? body.moderationNote : undefined,
        });

        if (!resMod.ok) {
          sendJson(res, 500, { error: resMod.error || 'Unable to moderate comment.' });
          return;
        }

        try {
          const db = await getAdminFirestoreDb();
          if (db) {
            const cRef = db.doc(`posts/${postId}/comments/${commentId}`);
            if (action === 'delete') {
              await cRef.update({ isRemoved: true, content: '[Removed by moderator]' });
            } else if (action === 'restore') {
              await cRef.update({ isRemoved: false });
            }
          }
        } catch {
          // Enforced by Supabase moderation overlay
        }

        await logAdminAction({
          adminUsername: adminUser,
          actionType: `comment_${action}`,
          targetType: 'comment',
          targetId: commentId,
          summary: `${action.toUpperCase()} comment on post ${postId}`,
          ipHash: adminIpHash,
        });

        sendJson(res, 200, { ok: true, moderation: resMod.row });
        return;
      }

      // -----------------------------------------------------------------------
      // 4. Anonymous Visitors Registry
      // -----------------------------------------------------------------------
      if (route === '/api/admin/visitors' && method === 'GET') {
        const [supaVisRes, fsVisitors, bansRes, postsRaw] = await Promise.all([
          listVisitorSessions(250),
          listFirestoreVisitorsRest(),
          listVisitorBans(300),
          listFirestorePostsRest(),
        ]);

        const postsCountByAuthorHash = new Map<string, number>();
        for (const p of postsRaw) {
          const h = (p.authorKeyHash || '').trim().toLowerCase();
          if (h && p.status !== 'removed') {
            postsCountByAuthorHash.set(h, (postsCountByAuthorHash.get(h) || 0) + 1);
          }
        }

        const activeBanByVisitor = new Map<string, (typeof bansRes.bans)[number]>();
        const activeBanByIp = new Map<string, (typeof bansRes.bans)[number]>();
        for (const b of bansRes.bans) {
          if (!b.is_active) continue;
          if (b.visitor_id && !activeBanByVisitor.has(b.visitor_id)) {
            activeBanByVisitor.set(b.visitor_id, b);
          }
          if (b.ip_hash && !activeBanByIp.has(b.ip_hash)) {
            activeBanByIp.set(b.ip_hash, b);
          }
        }

        const merged = new Map<
          string,
          {
            visitorId: string;
            authorKeyHash: string | null;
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
        >();

        const nowMs = Date.now();
        for (const sv of supaVisRes.visitors) {
          const ban =
            activeBanByVisitor.get(sv.visitor_id) ||
            (sv.ip_hash ? activeBanByIp.get(sv.ip_hash) : undefined) ||
            null;
          const hash = (sv.author_key_hash || '').trim().toLowerCase() || null;
          const firestorePostsCount = hash ? postsCountByAuthorHash.get(hash) || 0 : 0;
          merged.set(sv.visitor_id, {
            visitorId: sv.visitor_id,
            authorKeyHash: hash,
            ipHint: sv.ip_hint || 'masked',
            ipHash: sv.ip_hash,
            deviceBrowser: sv.device_browser || 'Browser',
            firstSeen: sv.first_seen,
            lastSeen: sv.last_seen,
            maxSessionSec: sv.max_session_sec || 0,
            postsCount: Math.max(sv.posts_count || 0, firestorePostsCount),
            commentsCount: sv.comments_count || 0,
            isOnline: nowMs - new Date(sv.last_seen).getTime() <= 3 * 60 * 1000,
            activeBan: ban
              ? {
                  id: ban.id,
                  banType: ban.ban_type,
                  banScope: ban.ban_scope,
                  reason: ban.reason,
                  expiresAt: ban.expires_at,
                }
              : null,
          });
        }

        for (const fv of fsVisitors) {
          if (!fv.visitorId || merged.has(fv.visitorId)) continue;
          const ban = activeBanByVisitor.get(fv.visitorId) || null;
          const lastIso = fv.lastSeen || new Date(0).toISOString();
          merged.set(fv.visitorId, {
            visitorId: fv.visitorId,
            authorKeyHash: null,
            ipHint: 'legacy-session',
            ipHash: null,
            deviceBrowser: 'Web Visitor',
            firstSeen: fv.firstSeen || lastIso,
            lastSeen: lastIso,
            maxSessionSec: fv.maxSessionSec || 0,
            postsCount: 0,
            commentsCount: 0,
            isOnline: nowMs - new Date(lastIso).getTime() <= 3 * 60 * 1000,
            activeBan: ban
              ? {
                  id: ban.id,
                  banType: ban.ban_type,
                  banScope: ban.ban_scope,
                  reason: ban.reason,
                  expiresAt: ban.expires_at,
                }
              : null,
          });
        }

        const dedupedVisitors = deduplicateVisitorsByPerson({
          firestoreVisitors: fsVisitors,
          supabaseVisitors: supaVisRes.visitors,
          activeCutoffMs: nowMs - 3 * 60 * 1000,
        });

        const visitors = Array.from(merged.values())
          .map((v) => {
            const pKey = dedupedVisitors.personKeyByVisitorId.get(v.visitorId) || `vis:${v.visitorId}`;
            return {
              ...v,
              personKey: pKey,
              linkedDeviceCount: dedupedVisitors.sessionsCountByPersonKey.get(pKey) || 1,
            };
          })
          .sort((a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime());

        sendJson(res, 200, {
          ok: true,
          schemaMissing: supaVisRes.schemaMissing,
          dbError: supaVisRes.dbError,
          uniquePeopleCount: dedupedVisitors.uniqueTotalCount,
          activePeopleCount: dedupedVisitors.uniqueActiveCount,
          visitors,
        });
        return;
      }

      // -----------------------------------------------------------------------
      // 5. Bans, Kicks & IP Restrictions
      // -----------------------------------------------------------------------
      if (route === '/api/admin/bans' && method === 'GET') {
        const resBans = await listVisitorBans(300);
        sendJson(res, 200, { ok: true, ...resBans });
        return;
      }

      if (route === '/api/admin/bans' && method === 'POST') {
        const body = await readJsonBody(req);
        const banScope = body.banScope;
        const banType = body.banType;
        if (
          !['kick', 'visitor', 'ip', 'both'].includes(String(banScope)) ||
          !['kick', 'temporary', 'permanent'].includes(String(banType))
        ) {
          sendJson(res, 400, { error: 'Invalid ban scope or type.' });
          return;
        }

        const visitorId = typeof body.visitorId === 'string' ? body.visitorId.trim() : null;
        const ipHash = typeof body.ipHash === 'string' ? body.ipHash.trim() : null;
        const ipHint = typeof body.ipHint === 'string' ? body.ipHint.trim() : null;
        const durationMinutes =
          typeof body.durationMinutes === 'number' ? body.durationMinutes : undefined;
        const reason =
          typeof body.reason === 'string' && body.reason.trim()
            ? body.reason.trim()
            : 'Community guideline violation';

        const created = await createVisitorBanOrKick({
          visitorId,
          ipHash,
          ipHint,
          banScope: banScope as 'kick' | 'visitor' | 'ip' | 'both',
          banType: banType as 'kick' | 'temporary' | 'permanent',
          durationMinutes,
          reason,
          adminUsername: adminUser,
        });

        if (!created.ok) {
          sendJson(res, 400, { error: created.error || 'Unable to create restriction.' });
          return;
        }

        await logAdminAction({
          adminUsername: adminUser,
          actionType: `ban_${banType}`,
          targetType: 'visitor',
          targetId: visitorId || ipHash || created.ban?.id || null,
          summary: `${String(banType).toUpperCase()} (${banScope}) applied: ${reason.slice(0, 120)}`,
          details: { banScope, banType, durationMinutes },
          ipHash: adminIpHash,
        });

        sendJson(res, 200, { ok: true, ban: created.ban });
        return;
      }

      if (route === '/api/admin/bans/manage' && method === 'POST') {
        const body = await readJsonBody(req);
        const banId = typeof body.banId === 'string' ? body.banId : '';
        const action = body.action;
        const minutesDelta = typeof body.minutesDelta === 'number' ? body.minutesDelta : 60;

        if (!banId || !['unban', 'extend', 'shorten'].includes(String(action))) {
          sendJson(res, 400, { error: 'Invalid ban management request.' });
          return;
        }

        const updated = await updateOrRevokeVisitorBan({
          banId,
          action: action as 'unban' | 'extend' | 'shorten',
          minutesDelta,
          adminUsername: adminUser,
        });

        if (!updated.ok) {
          sendJson(res, 400, { error: updated.error || 'Unable to update ban.' });
          return;
        }

        await logAdminAction({
          adminUsername: adminUser,
          actionType: `ban_${action}`,
          targetType: 'ban',
          targetId: banId,
          summary: `${String(action).toUpperCase()} restriction ${banId}`,
          ipHash: adminIpHash,
        });

        sendJson(res, 200, { ok: true, ban: updated.ban });
        return;
      }

      // -----------------------------------------------------------------------
      // 6. Reports Triage (Manual Only — No Auto-Punish)
      // -----------------------------------------------------------------------
      if (route === '/api/admin/reports' && method === 'GET') {
        const supaReports = await listModerationReports(300);
        const mergedMap = new Map<string, Record<string, unknown>>();

        for (const r of supaReports.reports) {
          mergedMap.set(r.id, {
            id: r.id,
            targetType: r.target_type,
            targetId: r.target_id,
            postId: r.post_id,
            reason: r.reason,
            details: r.details,
            targetSnapshot: r.target_snapshot,
            targetAuthorAlias: r.target_author_alias,
            targetVisitorId: r.target_visitor_id,
            targetIpHash: r.target_ip_hash,
            status: r.status,
            moderationNote: r.moderation_note,
            resolvedBy: r.resolved_by,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          });
        }

        // Best-effort merge of legacy Firestore reports if Admin IAM is configured
        try {
          const db = await getAdminFirestoreDb();
          if (db) {
            const snap = await db.collection('reports').orderBy('createdAt', 'desc').limit(100).get();
            for (const d of snap.docs) {
              if (mergedMap.has(d.id)) continue;
              const data = d.data();
              mergedMap.set(d.id, {
                id: d.id,
                targetType: data.targetType || 'post',
                targetId: data.targetId || '',
                postId: data.postId || '',
                reason: data.reason || 'other',
                details: data.details || '',
                targetSnapshot: '',
                targetAuthorAlias: 'Anonymous',
                targetVisitorId: null,
                targetIpHash: null,
                status: data.status || 'pending',
                moderationNote: '',
                resolvedBy: null,
                createdAt: data.createdAt?.toDate
                  ? data.createdAt.toDate().toISOString()
                  : new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              });
            }
          }
        } catch {
          // Supabase reports table handles reporting cleanly without Firebase Admin IAM
        }

        const reports = Array.from(mergedMap.values()).sort(
          (a, b) => new Date(String(b.createdAt)).getTime() - new Date(String(a.createdAt)).getTime()
        );

        sendJson(res, 200, {
          ok: true,
          schemaMissing: supaReports.schemaMissing,
          reports,
        });
        return;
      }

      if (route === '/api/admin/reports/status' && method === 'POST') {
        const body = await readJsonBody(req);
        const reportId = typeof body.reportId === 'string' ? body.reportId : '';
        const status = body.status;
        const moderationNote = typeof body.moderationNote === 'string' ? body.moderationNote : undefined;

        if (
          !/^[a-zA-Z0-9_-]{1,128}$/.test(reportId) ||
          !['pending', 'reviewed', 'dismissed', 'action_taken'].includes(String(status))
        ) {
          sendJson(res, 400, { error: 'Invalid report update.' });
          return;
        }

        const supaRes = await updateModerationReportStatus({
          reportId,
          status: status as 'pending' | 'reviewed' | 'dismissed' | 'action_taken',
          moderationNote,
          adminUsername: adminUser,
        });

        try {
          const db = await getAdminFirestoreDb();
          if (db) {
            await db.doc(`reports/${reportId}`).update({ status });
          }
        } catch {
          // ignore if report originated in Supabase only
        }

        if (!supaRes.ok) {
          sendJson(res, 500, { error: supaRes.error || 'Unable to update report.' });
          return;
        }

        await logAdminAction({
          adminUsername: adminUser,
          actionType: 'report_status',
          targetType: 'report',
          targetId: reportId,
          summary: `Report ${reportId} marked as ${status}`,
          ipHash: adminIpHash,
        });

        sendJson(res, 200, { ok: true });
        return;
      }

      // -----------------------------------------------------------------------
      // 7. Integrated Analytics (Reuses single shared analytics logic)
      // -----------------------------------------------------------------------
      if (route === '/api/admin/analytics' && method === 'GET') {
        const periodDays = Math.min(365, Math.max(1, Number(searchParams.get('days')) || 30));
        const [posts, firestoreVisitors, supabaseVisRes, viewCountsRes, postModMap] = await Promise.all([
          listFirestorePostsRest(),
          listFirestoreVisitorsRest(),
          listVisitorSessions(500),
          getPostViewCountsMap(),
          getPostModerationMap(),
        ]);

        const analytics = computeAnalyticsFromCollections({
          posts,
          firestoreVisitors,
          supabaseVisitors: supabaseVisRes.visitors,
          viewCountsMap: viewCountsRes.counts,
          postModMap,
          periodDays,
        });

        sendJson(res, 200, { ok: true, periodDays, analytics });
        return;
      }

      // -----------------------------------------------------------------------
      // 8. Push Notification Center & Diagnostics
      // -----------------------------------------------------------------------
      if (route === '/api/admin/push' && method === 'GET') {
        const diag = await getPushDiagnostics();
        sendJson(res, 200, { ok: true, ...diag });
        return;
      }

      if (route === '/api/admin/push/test' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await sendAdminTestPush({
          title: typeof body.title === 'string' ? body.title : undefined,
          body: typeof body.body === 'string' ? body.body : undefined,
          endpoint: typeof body.endpoint === 'string' ? body.endpoint : undefined,
        });

        await logAdminAction({
          adminUsername: adminUser,
          actionType: 'push_test',
          targetType: 'notifications',
          summary: `Sent admin test push (${result.sent}/${result.attempted} delivered)`,
          ipHash: adminIpHash,
        });

        sendJson(res, 200, result);
        return;
      }

      if (route === '/api/admin/push/announce' && method === 'POST') {
        const body = await readJsonBody(req);
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const messageBody = typeof body.body === 'string' ? body.body.trim() : '';
        const url = typeof body.url === 'string' ? body.url.trim() : '/';
        if (!title || !messageBody) {
          sendJson(res, 400, { error: 'Announcement push requires both a title and message.' });
          return;
        }

        const result = await sendAdminAnnouncementPush({ title, body: messageBody, url });
        await logAdminAction({
          adminUsername: adminUser,
          actionType: 'push_announcement',
          targetType: 'notifications',
          summary: `Broadcast announcement push "${title}" (${result.sent}/${result.attempted} delivered)`,
          ipHash: adminIpHash,
        });

        sendJson(res, 200, result);
        return;
      }

      if (route === '/api/admin/push/cleanup-invalid' && method === 'POST') {
        const result = await removeInvalidPushSubscriptions();
        if (!result.ok) {
          sendJson(res, 500, { error: result.error || 'Unable to clean invalid subscriptions.' });
          return;
        }
        await logAdminAction({
          adminUsername: adminUser,
          actionType: 'push_cleanup_invalid',
          targetType: 'notifications',
          summary: `Removed ${result.removed} expired/invalid push subscriptions`,
          ipHash: adminIpHash,
        });
        sendJson(res, 200, result);
        return;
      }

      // -----------------------------------------------------------------------
      // 9 & 10. Centralized Website Controls & Maintenance Mode
      // -----------------------------------------------------------------------
      if (route === '/api/admin/controls' && method === 'GET') {
        const resControls = await getSiteControls();
        sendJson(res, 200, { ok: true, ...resControls });
        return;
      }

      if (route === '/api/admin/controls' && method === 'POST') {
        const body = await readJsonBody(req);
        const current = await getSiteControls();
        const patched = sanitizeControlsPatch(body, current.controls);
        if (!patched.ok) {
          sendJson(res, 400, { error: patched.error });
          return;
        }

        const updatingSchedule =
          body.maintenanceScheduleEnabled !== undefined ||
          body.maintenanceScheduleDays !== undefined ||
          body.maintenanceScheduleStartTime !== undefined ||
          body.maintenanceScheduleEndTime !== undefined ||
          body.maintenanceScheduleTimezone !== undefined;
        const updatingViews = body.enableViews !== undefined;
        const updatingWatchlist = body.watchlistKeywords !== undefined;
        const updatingComposerNotice =
          body.composerNoticeEnabled !== undefined || body.composerNoticeText !== undefined;

        const saved = await saveSiteControls(patched.controls, {
          updatingSchedule,
          updatingViews,
          updatingWatchlist,
          updatingComposerNotice,
        });
        if (!saved.ok) {
          sendJson(res, 500, { error: saved.error || 'Unable to save controls.' });
          return;
        }

        // Best-effort sync of public fields to Firestore if Admin SDK credentials exist
        try {
          const db = await getAdminFirestoreDb();
          if (db) {
            const { FieldValue } = await import('firebase-admin/firestore');
            await db.doc('siteConfig/public').set({
              maintenanceMode: isEffectiveMaintenanceActive(patched.controls).active,
              maintenanceMessage: patched.controls.maintenanceMessage,
              siteName: patched.controls.siteName,
              siteSubtitle: patched.controls.siteSubtitle,
              logoUrl: patched.controls.logoUrl,
              communityDescription: patched.controls.communityDescription,
              announcementBanner: isAnnouncementCurrentlyActive(patched.controls)
                ? patched.controls.announcementBanner
                : '',
              postingEnabled: patched.controls.postingEnabled,
              maxPostLength: patched.controls.maxPostLength,
              maxImagesPerPost: patched.controls.maxImagesPerPost,
              postRetentionDays: patched.controls.postRetentionDays,
              guidelines: patched.controls.guidelines,
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        } catch {
          // Supabase is primary centralized store
        }

        await logAdminAction({
          adminUsername: adminUser,
          actionType:
            body.maintenanceMode !== undefined &&
            body.maintenanceMode !== current.controls.maintenanceMode
              ? patched.controls.maintenanceMode
                ? 'maintenance_enabled'
                : 'maintenance_disabled'
              : updatingSchedule
                ? 'maintenance_schedule_updated'
                : 'controls_updated',
          targetType: 'site_controls',
          summary: updatingSchedule
            ? `Updated maintenance schedule (enabled=${patched.controls.maintenanceScheduleEnabled}, ${patched.controls.maintenanceScheduleStartTime}-${patched.controls.maintenanceScheduleEndTime} ${patched.controls.maintenanceScheduleTimezone})`
            : `Updated centralized controls (maintenance=${patched.controls.maintenanceMode}, feed=${patched.controls.enablePublicFeed})`,
          ipHash: adminIpHash,
        });

        sendJson(res, 200, { ok: true, controls: patched.controls });
        return;
      }

      // -----------------------------------------------------------------------
      // 11. Admin Activity Logs
      // -----------------------------------------------------------------------
      if (route === '/api/admin/logs' && method === 'GET') {
        const logsRes = await listAdminActivityLogs(250);
        sendJson(res, 200, { ok: true, ...logsRes });
        return;
      }

      // -----------------------------------------------------------------------
      // 12 & 13. Data Management, Storage Diagnostics & Settings Readiness
      // -----------------------------------------------------------------------
      if (route === '/api/admin/storage' && method === 'GET') {
        const [storage, pushDiag, schemaProbe] = await Promise.all([
          getSupabaseStorageUsage(),
          getPushDiagnostics(),
          probeAdminSupabaseSchema(),
        ]);
        sendJson(res, 200, {
          ok: true,
          storage,
          lastCleanup: getLastCleanupResult(),
          diagnostics: {
            adminEnvConfigured: getAdminEnvCredentials().configured,
            adminUsername: adminUser,
            supabaseServiceConfigured: schemaProbe.dbConfigured && schemaProbe.dbConnected,
            dbConfigured: schemaProbe.dbConfigured,
            dbConnected: schemaProbe.dbConnected,
            dbError: schemaProbe.dbError,
            keyTypeWarning: schemaProbe.keyTypeWarning,
            supabaseProjectHost: schemaProbe.supabaseProjectHost,
            missingTables: schemaProbe.missingTables,
            vapidConfigured: pushDiag.vapidConfigured,
            schemaReady: schemaProbe.schemaReady,
            inactivityTimeoutMinutes: Math.round(ADMIN_INACTIVITY_MS / 60000),
            maxSessionHours: Math.round(ADMIN_SESSION_MAX_MS / 3600000),
          },
        });
        return;
      }

      if (route === '/api/admin/cleanup/run' && method === 'POST') {
        const result = await runExpiredPostsCleanup();
        await logAdminAction({
          adminUsername: adminUser,
          actionType: 'cleanup_run',
          targetType: 'storage',
          summary: `Triggered expired photo cleanup (${result.postsDeleted} posts, ${result.imagesDeleted} images removed)`,
          ipHash: adminIpHash,
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      if (route === '/api/admin/export' && method === 'GET') {
        const dataset = searchParams.get('dataset') || 'posts';
        const format = searchParams.get('format') === 'csv' ? 'csv' : 'json';

        let records: Array<Record<string, unknown>> = [];
        if (dataset === 'posts') {
          const [postsRaw, postModMap, viewCountsRes] = await Promise.all([
            listFirestorePostsRest(),
            getPostModerationMap(),
            getPostViewCountsMap(),
          ]);
          records = postsRaw.map((p) => {
            const mod = postModMap.get(p.id);
            const fakeLikes = Math.max(0, Number(mod?.fake_likes_offset || 0));
            const fakeDislikes = Math.max(0, Number(mod?.fake_dislikes_offset || 0));
            const fakeViews = Math.max(0, Number(mod?.fake_views_offset || 0));
            return {
              id: p.id,
              postType: p.postType,
              authorAlias: p.authorAlias,
              content: mod?.edited_content ?? p.content,
              viewsCount: resolveTotalPostViews(p, viewCountsRes.counts.get(p.id) || 0) + fakeViews,
              likesCount: p.likesCount + fakeLikes,
              dislikesCount: p.dislikesCount + fakeDislikes,
              fakeLikesOffset: fakeLikes,
              fakeDislikesOffset: fakeDislikes,
              fakeViewsOffset: fakeViews,
              viewsHidden: Boolean(mod?.views_hidden),
              commentsCount: p.commentsCount,
              isPinned: Boolean(mod?.is_pinned ?? p.isPinned),
              isFeatured: Boolean(mod?.is_featured),
              isHidden: Boolean(mod?.is_hidden),
              isDeleted: Boolean(mod?.is_deleted) || p.status === 'removed',
              createdAt: p.createdAt,
              expiresAt: p.expiresAt || 'permanent',
            };
          });
        } else if (dataset === 'comments') {
          const postsRaw = await listFirestorePostsRest();
          const [commentsRaw, commentModMap] = await Promise.all([
            listAllRecentCommentsRest(postsRaw, 80),
            getCommentModerationMap(),
          ]);
          records = commentsRaw.map((c) => {
            const mod = commentModMap.get(c.id);
            return {
              id: c.id,
              postId: c.postId,
              parentCommentId: c.parentCommentId,
              authorAlias: c.authorAlias,
              content: c.content,
              isHidden: Boolean(mod?.is_hidden),
              isDeleted: Boolean(mod?.is_deleted) || c.isRemoved,
              createdAt: c.createdAt,
            };
          });
        } else if (dataset === 'reports') {
          const reportsRes = await listModerationReports(500);
          records = reportsRes.reports.map((r) => ({
            id: r.id,
            targetType: r.target_type,
            targetId: r.target_id,
            postId: r.post_id,
            reason: r.reason,
            details: r.details,
            status: r.status,
            moderationNote: r.moderation_note,
            resolvedBy: r.resolved_by || '',
            createdAt: r.created_at,
          }));
        } else if (dataset === 'bans') {
          const bansRes = await listVisitorBans(500);
          records = bansRes.bans.map((b) => ({
            id: b.id,
            visitorId: b.visitor_id || '',
            ipHint: b.ip_hint || '',
            banScope: b.ban_scope,
            banType: b.ban_type,
            reason: b.reason,
            isActive: b.is_active,
            createdAt: b.created_at,
            expiresAt: b.expires_at || 'permanent',
            revokedAt: b.revoked_at || '',
          }));
        } else if (dataset === 'logs') {
          const logsRes = await listAdminActivityLogs(500);
          records = logsRes.logs.map((l) => ({
            id: l.id,
            adminUsername: l.admin_username,
            actionType: l.action_type,
            targetType: l.target_type,
            targetId: l.target_id || '',
            summary: l.summary,
            createdAt: l.created_at,
          }));
        } else {
          sendJson(res, 400, { error: 'Unsupported export dataset.' });
          return;
        }

        await logAdminAction({
          adminUsername: adminUser,
          actionType: 'data_export',
          targetType: dataset,
          summary: `Exported ${records.length} ${dataset} record(s) as ${format.toUpperCase()}`,
          ipHash: adminIpHash,
        });

        const stamp = new Date().toISOString().slice(0, 10);
        if (format === 'csv') {
          const csv = convertRecordsToCsv(records);
          sendDownload(
            res,
            `dark-monastalks-${dataset}-${stamp}.csv`,
            'text/csv; charset=utf-8',
            csv
          );
        } else {
          sendDownload(
            res,
            `dark-monastalks-${dataset}-${stamp}.json`,
            'application/json; charset=utf-8',
            JSON.stringify({ exportedAt: new Date().toISOString(), dataset, count: records.length, records }, null, 2)
          );
        }
        return;
      }
    }

    sendJson(res, 404, { error: `API route not found: ${route}` });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'INTERNAL_ERROR';
    if (message === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, { error: 'Upload payload exceeds allowed size limit.' });
      return;
    }
    sendJson(res, 500, { error: 'Internal server error handling request.' });
  }
}
