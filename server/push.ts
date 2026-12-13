import crypto from 'node:crypto';
import net from 'node:net';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as webpushModule from 'web-push';
import { parseDeviceBrowser } from './adminAuth.ts';
import { fetchSingleFirestorePostRest } from './firestoreRest.ts';
import { getSupabaseUrl } from './supabase.ts';
import { getSiteControls, isMissingRelationError } from './supabaseAdmin.ts';

const DEFAULT_VAPID_SUBJECT = 'mailto:admin@monastalks.app';
const memoryDispatches = new Map<string, number>();

setInterval(() => {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const [k, ts] of memoryDispatches.entries()) {
    if (ts < cutoff) memoryDispatches.delete(k);
  }
}, 30 * 60 * 1000).unref();

function resolveWebPushClient() {
  const mod = webpushModule as unknown as {
    setVapidDetails?: typeof webpushModule.setVapidDetails;
    sendNotification?: typeof webpushModule.sendNotification;
    default?: {
      setVapidDetails?: typeof webpushModule.setVapidDetails;
      sendNotification?: typeof webpushModule.sendNotification;
    };
  };
  const setVapidDetails = mod.setVapidDetails || mod.default?.setVapidDetails;
  const sendNotification = mod.sendNotification || mod.default?.sendNotification;
  if (!setVapidDetails || !sendNotification) {
    throw new Error('web-push runtime exports unavailable.');
  }
  return { setVapidDetails, sendNotification };
}

function stripQuotes(val: string): string {
  return val.trim().replace(/^["']+|["']+$/g, '').trim();
}

export function getVapidConfig(): {
  configured: boolean;
  publicKey: string;
  privateKey: string;
  subject: string;
} {
  const publicKey = stripQuotes(process.env.VAPID_PUBLIC_KEY || '');
  const privateKey = stripQuotes(process.env.VAPID_PRIVATE_KEY || '');
  const rawSubject = stripQuotes(process.env.VAPID_SUBJECT || '');
  const subject =
    rawSubject && (rawSubject.startsWith('mailto:') || rawSubject.startsWith('https://'))
      ? rawSubject
      : DEFAULT_VAPID_SUBJECT;

  const configured =
    /^[A-Za-z0-9_-]{40,140}={0,2}$/.test(publicKey) &&
    /^[A-Za-z0-9_-]{20,100}={0,2}$/.test(privateKey);

  return { configured, publicKey, privateKey, subject };
}

function getPushSupabaseAdmin(): SupabaseClient | null {
  const supabaseUrl = getSupabaseUrl();
  const serviceKey = stripQuotes(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  if (!supabaseUrl || !serviceKey) return null;
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function isPushStorageConfigured(): boolean {
  return Boolean(getSupabaseUrl() && stripQuotes(process.env.SUPABASE_SERVICE_ROLE_KEY || ''));
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }

  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const parts = lower.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ipType === 6) {
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
    return false;
  }

  return !lower.includes('.');
}

export function isValidPushEndpointUrl(rawEndpoint: unknown): rawEndpoint is string {
  if (typeof rawEndpoint !== 'string') return false;
  const trimmed = rawEndpoint.trim();
  if (trimmed.length < 16 || trimmed.length > 1024) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateOrBlockedHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function hashEndpoint(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex');
}

export interface ValidatedPushSubscribeBody {
  endpoint: string;
  endpointHash: string;
  p256dh: string;
  auth: string;
  authorKeyHash: string | null;
  notifyNewPosts: boolean;
  notifyLikes: boolean;
  notifyComments: boolean;
}

export function validatePushSubscribeBody(
  body: Record<string, unknown>
): { ok: true; data: ValidatedPushSubscribeBody } | { ok: false; error: string } {
  const sub =
    body.subscription && typeof body.subscription === 'object'
      ? (body.subscription as Record<string, unknown>)
      : null;

  if (!sub || !isValidPushEndpointUrl(sub.endpoint)) {
    return { ok: false, error: 'Invalid browser push subscription endpoint.' };
  }

  const keys =
    sub.keys && typeof sub.keys === 'object' ? (sub.keys as Record<string, unknown>) : null;
  const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys?.auth === 'string' ? keys.auth.trim() : '';

  if (!/^[A-Za-z0-9_-]{20,200}={0,2}$/.test(p256dh)) {
    return { ok: false, error: 'Invalid push encryption key (p256dh).' };
  }
  if (!/^[A-Za-z0-9_-]{10,100}={0,2}$/.test(auth)) {
    return { ok: false, error: 'Invalid push authentication secret.' };
  }

  const rawAuthorHash = typeof body.authorKeyHash === 'string' ? body.authorKeyHash.trim() : '';
  const authorKeyHash = /^[a-f0-9]{64}$/i.test(rawAuthorHash)
    ? rawAuthorHash.toLowerCase()
    : null;

  const prefs =
    body.prefs && typeof body.prefs === 'object'
      ? (body.prefs as Record<string, unknown>)
      : {};

  return {
    ok: true,
    data: {
      endpoint: sub.endpoint.trim(),
      endpointHash: hashEndpoint(sub.endpoint.trim()),
      p256dh,
      auth,
      authorKeyHash,
      notifyNewPosts: prefs.newPosts === undefined ? true : Boolean(prefs.newPosts),
      notifyLikes: prefs.likesOnMyPosts === undefined ? true : Boolean(prefs.likesOnMyPosts),
      notifyComments:
        prefs.commentsOnMyPosts === undefined ? true : Boolean(prefs.commentsOnMyPosts),
    },
  };
}

function isMissingTableError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = String(error.message || '').toLowerCase();
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

async function recordPushDeliveryLog(
  admin: SupabaseClient | null,
  entry: {
    eventType: string;
    postId?: string | null;
    title: string;
    subscriberCount: number;
    sentCount: number;
    failedCount: number;
    invalidRemoved: number;
    statusSummary: string;
    errorSummary?: string | null;
  }
): Promise<void> {
  if (!admin) return;
  try {
    await admin.from('push_delivery_logs').insert({
      event_type: entry.eventType.slice(0, 48),
      post_id: entry.postId ? entry.postId.slice(0, 128) : null,
      title: entry.title.slice(0, 180),
      subscriber_count: entry.subscriberCount,
      sent_count: entry.sentCount,
      failed_count: entry.failedCount,
      invalid_removed: entry.invalidRemoved,
      status_summary: entry.statusSummary.slice(0, 120),
      error_summary: entry.errorSummary ? entry.errorSummary.slice(0, 400) : null,
    });
  } catch {
    // Non-blocking if push_delivery_logs migration not run yet
  }
}

export async function upsertPushSubscription(
  data: ValidatedPushSubscribeBody,
  userAgent: string
): Promise<{ ok: boolean; status: number; error?: string; code?: string }> {
  const admin = getPushSupabaseAdmin();
  if (!admin) {
    return {
      ok: false,
      status: 503,
      code: 'SUPABASE_ADMIN_UNCONFIGURED',
      error: 'SUPABASE_SERVICE_ROLE_KEY is required on the server to store push subscriptions securely.',
    };
  }

  const nowIso = new Date().toISOString();
  const baseRow = {
    endpoint: data.endpoint,
    endpoint_hash: data.endpointHash,
    p256dh: data.p256dh,
    auth: data.auth,
    notify_new_posts: data.notifyNewPosts,
    notify_likes: data.notifyLikes,
    notify_comments: data.notifyComments,
    author_key_hash: data.authorKeyHash,
    user_agent: userAgent.slice(0, 220),
    updated_at: nowIso,
  };

  // Include extended diagnostic columns when admin_control_center.sql has been applied
  const { error } = await admin.from('push_subscriptions').upsert(
    {
      ...baseRow,
      is_active: true,
      fail_count: 0,
      last_error: null,
      last_http_status: null,
      device_browser: parseDeviceBrowser(userAgent),
      last_seen_at: nowIso,
      unsubscribed_at: null,
    },
    { onConflict: 'endpoint' }
  );

  if (error) {
    // Fallback if extended columns haven't been migrated yet
    if (error.code === '42703' || String(error.message || '').includes('column')) {
      const retry = await admin.from('push_subscriptions').upsert(baseRow, { onConflict: 'endpoint' });
      if (!retry.error) return { ok: true, status: 200 };
    }
    if (isMissingTableError(error)) {
      return {
        ok: false,
        status: 503,
        code: 'PUSH_TABLE_MISSING',
        error: 'Run supabase/push_subscriptions.sql in your Supabase SQL Editor to enable Web Push.',
      };
    }
    return { ok: false, status: 500, error: 'Unable to save push subscription.' };
  }

  return { ok: true, status: 200 };
}

export async function deletePushSubscriptionByEndpoint(
  endpoint: string
): Promise<{ ok: boolean; status: number; error?: string }> {
  const admin = getPushSupabaseAdmin();
  if (!admin) {
    return { ok: false, status: 503, error: 'SUPABASE_SERVICE_ROLE_KEY is not configured.' };
  }
  const endpointHash = hashEndpoint(endpoint);
  const { error } = await admin
    .from('push_subscriptions')
    .delete()
    .eq('endpoint_hash', endpointHash);

  if (error && !isMissingTableError(error)) {
    return { ok: false, status: 500, error: 'Unable to remove push subscription.' };
  }
  return { ok: true, status: 200 };
}

async function claimDispatchIdempotency(
  admin: SupabaseClient,
  eventKey: string
): Promise<{ claimed: boolean; missingTable?: boolean }> {
  if (memoryDispatches.has(eventKey)) {
    return { claimed: false };
  }
  memoryDispatches.set(eventKey, Date.now());

  const { error } = await admin.from('push_dispatches').insert({ event_key: eventKey });
  if (error) {
    if (error.code === '23505') {
      return { claimed: false };
    }
    if (isMissingTableError(error)) {
      return { claimed: true, missingTable: true };
    }
  }
  return { claimed: true };
}

interface PushSubRow {
  id: string;
  endpoint: string;
  endpoint_hash: string;
  p256dh: string;
  auth: string;
  author_key_hash: string | null;
  fail_count?: number;
  is_active?: boolean;
}

async function sendToSubscriptions(
  admin: SupabaseClient,
  rows: PushSubRow[],
  payload: {
    id: string;
    type: 'new_post' | 'comment' | 'like' | 'test' | 'announcement';
    title: string;
    body: string;
    url: string;
    postId: string;
    tag: string;
  }
): Promise<{
  sent: number;
  removed: number;
  failed: number;
  lastError: string | null;
}> {
  const vapid = getVapidConfig();
  if (!vapid.configured || rows.length === 0) {
    return { sent: 0, removed: 0, failed: 0, lastError: vapid.configured ? null : 'VAPID keys missing' };
  }

  const webpush = resolveWebPushClient();
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const bodyJson = JSON.stringify({ ...payload, sentAt: String(Date.now()) });

  const invalidIds: string[] = [];
  const successIds: string[] = [];
  const errors: string[] = [];
  let sent = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i += 25) {
    const chunk = rows.slice(i, i + 25);
    await Promise.all(
      chunk.map(async (row) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: row.endpoint,
              keys: { p256dh: row.p256dh, auth: row.auth },
            },
            bodyJson,
            { TTL: 3600, urgency: 'high' }
          );
          sent += 1;
          successIds.push(row.id);
        } catch (err) {
          const statusCode =
            typeof err === 'object' && err !== null && 'statusCode' in err
              ? Number((err as { statusCode?: unknown }).statusCode)
              : 0;
          const errMsg = err instanceof Error ? err.message : String(err);

          if (statusCode === 404 || statusCode === 410) {
            invalidIds.push(row.id);
            errors.push(`HTTP ${statusCode} (expired endpoint)`);
            await admin
              .from('push_subscriptions')
              .update({
                is_active: false,
                last_http_status: statusCode,
                last_error: 'Push endpoint expired or unsubscribed (404/410)',
                fail_count: (row.fail_count || 0) + 1,
                unsubscribed_at: new Date().toISOString(),
              })
              .eq('id', row.id)
              .then(() => undefined, () => undefined);
          } else {
            failed += 1;
            const summary = statusCode ? `HTTP ${statusCode}: ${errMsg}` : errMsg;
            errors.push(summary);
            await admin
              .from('push_subscriptions')
              .update({
                last_http_status: statusCode || null,
                last_error: summary.slice(0, 240),
                fail_count: (row.fail_count || 0) + 1,
              })
              .eq('id', row.id)
              .then(() => undefined, () => undefined);
          }
        }
      })
    );
  }

  if (successIds.length > 0) {
    await admin
      .from('push_subscriptions')
      .update({
        is_active: true,
        last_http_status: 201,
        last_error: null,
        fail_count: 0,
        last_seen_at: new Date().toISOString(),
      })
      .in('id', successIds)
      .then(() => undefined, () => undefined);
  }

  return {
    sent,
    removed: invalidIds.length,
    failed,
    lastError: errors.length > 0 ? Array.from(new Set(errors)).slice(0, 3).join('; ') : null,
  };
}

export async function dispatchNewPostPush(postId: string): Promise<{
  ok: boolean;
  sent: number;
  deduplicated?: boolean;
  skippedReason?: string;
}> {
  const { controls } = await getSiteControls();
  if (controls.maintenanceMode || !controls.enableNotifications) {
    return { ok: true, sent: 0, skippedReason: 'NOTIFICATIONS_DISABLED' };
  }

  const vapid = getVapidConfig();
  const admin = getPushSupabaseAdmin();
  if (!vapid.configured || !admin) {
    return { ok: true, sent: 0, skippedReason: 'PUSH_NOT_CONFIGURED' };
  }

  // Retry 3 times in case Firestore client write hasn't propagated to REST endpoint yet
  const post = await fetchSingleFirestorePostRest(postId, { retries: 3, retryDelayMs: 350 });
  if (!post || post.status !== 'active') {
    await recordPushDeliveryLog(admin, {
      eventType: 'new_post',
      postId,
      title: `New post ${postId}`,
      subscriberCount: 0,
      sentCount: 0,
      failedCount: 0,
      invalidRemoved: 0,
      statusSummary: 'skipped_post_not_found',
      errorSummary: 'Firestore REST lookup could not find active post after retries.',
    });
    return { ok: false, sent: 0, skippedReason: 'POST_NOT_FOUND' };
  }

  const claim = await claimDispatchIdempotency(admin, `new_post:${postId}`);
  if (!claim.claimed) {
    return { ok: true, sent: 0, deduplicated: true };
  }
  if (claim.missingTable) {
    return { ok: false, sent: 0, skippedReason: 'PUSH_TABLE_MISSING' };
  }

  let query = admin
    .from('push_subscriptions')
    .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash, fail_count, is_active')
    .eq('notify_new_posts', true)
    .limit(500);

  let { data: rows, error } = await query;
  if (error && (error.code === '42703' || String(error.message || '').includes('column'))) {
    const fallback = await admin
      .from('push_subscriptions')
      .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash')
      .eq('notify_new_posts', true)
      .limit(500);
    rows = fallback.data as typeof rows;
    error = fallback.error;
  }

  if (error || !rows || rows.length === 0) {
    await recordPushDeliveryLog(admin, {
      eventType: 'new_post',
      postId,
      title: `New post by ${post.authorAlias}`,
      subscriberCount: 0,
      sentCount: 0,
      failedCount: 0,
      invalidRemoved: 0,
      statusSummary: 'no_subscribers',
    });
    return { ok: true, sent: 0 };
  }

  const targets = (rows as PushSubRow[]).filter(
    (r) =>
      r.is_active !== false &&
      (!post.authorKeyHash || r.author_key_hash !== post.authorKeyHash)
  );

  const snippet = post.content.trim()
    ? post.content.trim().slice(0, 110) + (post.content.trim().length > 110 ? '...' : '')
    : post.images.length > 0
      ? 'Shared a new photo post.'
      : 'Published a new post.';

  const result = await sendToSubscriptions(admin, targets, {
    id: `new_post_${postId}`,
    type: 'new_post',
    title: `New post by ${post.authorAlias}`,
    body: snippet,
    url: `/post/${postId}`,
    postId,
    tag: `new_post_${postId}`,
  });

  await recordPushDeliveryLog(admin, {
    eventType: 'new_post',
    postId,
    title: `New post by ${post.authorAlias}`,
    subscriberCount: targets.length,
    sentCount: result.sent,
    failedCount: result.failed,
    invalidRemoved: result.removed,
    statusSummary: result.sent > 0 ? 'delivered' : targets.length === 0 ? 'no_other_subscribers' : 'failed',
    errorSummary: result.lastError,
  });

  return { ok: true, sent: result.sent };
}

export async function dispatchPostInteractionPush(params: {
  postId: string;
  kind: 'like' | 'comment';
  actorKey: string;
}): Promise<{ ok: boolean; sent: number; deduplicated?: boolean }> {
  const { controls } = await getSiteControls();
  if (controls.maintenanceMode || !controls.enableNotifications) {
    return { ok: true, sent: 0 };
  }

  const vapid = getVapidConfig();
  const admin = getPushSupabaseAdmin();
  if (!vapid.configured || !admin) {
    return { ok: true, sent: 0 };
  }

  const post = await fetchSingleFirestorePostRest(params.postId, { retries: 2, retryDelayMs: 300 });
  if (!post || post.status !== 'active' || !post.authorKeyHash) {
    return { ok: true, sent: 0 };
  }

  if (params.kind === 'like' && post.likesCount <= 0) {
    return { ok: true, sent: 0 };
  }
  if (params.kind === 'comment' && post.commentsCount <= 0) {
    return { ok: true, sent: 0 };
  }

  const eventKey =
    params.kind === 'like'
      ? `like:${params.postId}:${params.actorKey}`
      : `comment:${params.postId}:${post.commentsCount}`;

  const claim = await claimDispatchIdempotency(admin, eventKey);
  if (!claim.claimed || claim.missingTable) {
    return { ok: true, sent: 0, deduplicated: !claim.claimed };
  }

  const col = params.kind === 'like' ? 'notify_likes' : 'notify_comments';
  let { data: rows, error } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash, fail_count, is_active')
    .eq('author_key_hash', post.authorKeyHash)
    .eq(col, true)
    .limit(20);

  if (error && (error.code === '42703' || String(error.message || '').includes('column'))) {
    const fallback = await admin
      .from('push_subscriptions')
      .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash')
      .eq('author_key_hash', post.authorKeyHash)
      .eq(col, true)
      .limit(20);
    rows = fallback.data as typeof rows;
    error = fallback.error;
  }

  if (error || !rows || rows.length === 0) {
    return { ok: true, sent: 0 };
  }

  const targets = (rows as PushSubRow[]).filter((r) => r.is_active !== false);
  const snippet = post.content.trim()
    ? `"${post.content.trim().slice(0, 75)}${post.content.trim().length > 75 ? '...' : ''}"`
    : 'your photo post';

  const countValue = params.kind === 'like' ? post.likesCount : post.commentsCount;
  const deterministicTag = `${params.kind}_${params.postId}_${countValue}`;
  const title = params.kind === 'like' ? 'Your post got a like' : 'New comment on your post';

  const result = await sendToSubscriptions(admin, targets, {
    id: deterministicTag,
    type: params.kind,
    title,
    body:
      params.kind === 'like'
        ? `Someone liked ${snippet}.`
        : `Someone commented on ${snippet}.`,
    url: `/post/${params.postId}`,
    postId: params.postId,
    tag: deterministicTag,
  });

  await recordPushDeliveryLog(admin, {
    eventType: params.kind,
    postId: params.postId,
    title,
    subscriberCount: targets.length,
    sentCount: result.sent,
    failedCount: result.failed,
    invalidRemoved: result.removed,
    statusSummary: result.sent > 0 ? 'delivered' : targets.length === 0 ? 'no_author_sub' : 'failed',
    errorSummary: result.lastError,
  });

  return { ok: true, sent: result.sent };
}

// ---------------------------------------------------------------------------
// Admin Notification Center: Diagnostics, Test Push & Custom Announcements
// ---------------------------------------------------------------------------
export async function sendAdminTestPush(params: {
  endpoint?: string;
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
  const vapid = getVapidConfig();
  const admin = getPushSupabaseAdmin();
  if (!vapid.configured) {
    return {
      ok: false,
      attempted: 0,
      sent: 0,
      failed: 0,
      invalidFound: 0,
      error: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured on the server.',
    };
  }
  if (!admin) {
    return {
      ok: false,
      attempted: 0,
      sent: 0,
      failed: 0,
      invalidFound: 0,
      error: 'SUPABASE_SERVICE_ROLE_KEY is missing on the server.',
    };
  }

  let rows: PushSubRow[] = [];
  if (params.endpoint && isValidPushEndpointUrl(params.endpoint)) {
    const { data } = await admin
      .from('push_subscriptions')
      .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash, fail_count, is_active')
      .eq('endpoint_hash', hashEndpoint(params.endpoint))
      .limit(1);
    rows = (data || []) as PushSubRow[];
  } else {
    const { data, error } = await admin
      .from('push_subscriptions')
      .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash, fail_count, is_active')
      .limit(100);
    if (error && (error.code === '42703' || String(error.message || '').includes('column'))) {
      const fb = await admin
        .from('push_subscriptions')
        .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash')
        .limit(100);
      rows = (fb.data || []) as PushSubRow[];
    } else {
      rows = ((data || []) as PushSubRow[]).filter((r) => r.is_active !== false);
    }
  }

  if (rows.length === 0) {
    await recordPushDeliveryLog(admin, {
      eventType: 'admin_test',
      title: 'Admin Test Notification',
      subscriberCount: 0,
      sentCount: 0,
      failedCount: 0,
      invalidRemoved: 0,
      statusSummary: 'no_active_subscribers',
    });
    return {
      ok: false,
      attempted: 0,
      sent: 0,
      failed: 0,
      invalidFound: 0,
      error: 'No active push subscribers registered yet. Enable notifications on at least one device first.',
    };
  }

  const title = (params.title || 'Dark Monastalks Push Check').trim().slice(0, 120);
  const body = (
    params.body || 'Admin diagnostic push verified. Background notifications are working.'
  )
    .trim()
    .slice(0, 220);

  const tag = `admin_test_${Date.now()}`;
  const res = await sendToSubscriptions(admin, rows, {
    id: tag,
    type: 'test',
    title,
    body,
    url: '/',
    postId: '',
    tag,
  });

  await recordPushDeliveryLog(admin, {
    eventType: 'admin_test',
    title,
    subscriberCount: rows.length,
    sentCount: res.sent,
    failedCount: res.failed,
    invalidRemoved: res.removed,
    statusSummary: res.sent > 0 ? 'delivered' : 'failed',
    errorSummary: res.lastError,
  });

  return {
    ok: res.sent > 0,
    attempted: rows.length,
    sent: res.sent,
    failed: res.failed,
    invalidFound: res.removed,
    error: res.lastError || undefined,
  };
}

export async function sendAdminAnnouncementPush(params: {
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
  const { controls } = await getSiteControls();
  if (!controls.enableNotifications) {
    return {
      ok: false,
      attempted: 0,
      sent: 0,
      failed: 0,
      invalidFound: 0,
      error: 'Notifications are currently turned off in Website Controls.',
    };
  }

  const vapid = getVapidConfig();
  const admin = getPushSupabaseAdmin();
  if (!vapid.configured || !admin) {
    return {
      ok: false,
      attempted: 0,
      sent: 0,
      failed: 0,
      invalidFound: 0,
      error: 'Push server configuration is incomplete (VAPID or Supabase service role key).',
    };
  }

  const { data, error } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash, fail_count, is_active')
    .limit(500);

  if (error) {
    return { ok: false, attempted: 0, sent: 0, failed: 0, invalidFound: 0, error: error.message };
  }

  const targets = ((data || []) as PushSubRow[]).filter((r) => r.is_active !== false);
  if (targets.length === 0) {
    return {
      ok: false,
      attempted: 0,
      sent: 0,
      failed: 0,
      invalidFound: 0,
      error: 'No active push subscribers available.',
    };
  }

  const cleanTitle = params.title.trim().slice(0, 120) || 'Dark Monastalks Announcement';
  const cleanBody = params.body.trim().slice(0, 240);
  const cleanUrl = params.url && params.url.startsWith('/') ? params.url : '/';
  const tag = `admin_announce_${Date.now()}`;

  const res = await sendToSubscriptions(admin, targets, {
    id: tag,
    type: 'announcement',
    title: cleanTitle,
    body: cleanBody,
    url: cleanUrl,
    postId: '',
    tag,
  });

  await recordPushDeliveryLog(admin, {
    eventType: 'admin_announcement',
    title: cleanTitle,
    subscriberCount: targets.length,
    sentCount: res.sent,
    failedCount: res.failed,
    invalidRemoved: res.removed,
    statusSummary: res.sent > 0 ? 'delivered' : 'failed',
    errorSummary: res.lastError,
  });

  return {
    ok: res.sent > 0,
    attempted: targets.length,
    sent: res.sent,
    failed: res.failed,
    invalidFound: res.removed,
    error: res.lastError || undefined,
  };
}

export async function getPushDiagnostics() {
  const vapid = getVapidConfig();
  const admin = getPushSupabaseAdmin();
  const storageReady = isPushStorageConfigured();

  if (!admin) {
    return {
      vapidConfigured: vapid.configured,
      vapidSubject: vapid.subject,
      storageReady: false,
      schemaReady: false,
      totalSubscribers: 0,
      activeSubscribers: 0,
      invalidSubscribers: 0,
      totalDispatches: 0,
      failedDeliveries: 0,
      subscribers: [] as Array<Record<string, unknown>>,
      recentLogs: [] as Array<Record<string, unknown>>,
    };
  }

  const { data: subsRaw, error: subsErr } = await admin
    .from('push_subscriptions')
    .select(
      'id, endpoint_hash, notify_new_posts, notify_likes, notify_comments, device_browser, is_active, fail_count, last_http_status, last_error, last_seen_at, created_at, updated_at'
    )
    .order('updated_at', { ascending: false })
    .limit(200);

  let subs = subsRaw || [];
  let extendedColsMissing = false;
  if (subsErr && (subsErr.code === '42703' || String(subsErr.message || '').includes('column'))) {
    extendedColsMissing = true;
    const fb = await admin
      .from('push_subscriptions')
      .select(
        'id, endpoint_hash, notify_new_posts, notify_likes, notify_comments, user_agent, created_at, updated_at'
      )
      .order('updated_at', { ascending: false })
      .limit(200);
    subs = (fb.data || []).map((r) => ({
      ...r,
      device_browser: parseDeviceBrowser(String(r.user_agent || '')),
      is_active: true,
      fail_count: 0,
      last_http_status: null,
      last_error: null,
      last_seen_at: r.updated_at,
    }));
  }

  const { data: logsRaw, error: logsErr } = await admin
    .from('push_delivery_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(50);

  const schemaReady =
    !isMissingTableError(subsErr) &&
    !extendedColsMissing &&
    !isMissingRelationError(logsErr) &&
    !subsErr &&
    !logsErr;

  const dbError =
    (subsErr && !isMissingTableError(subsErr) && !extendedColsMissing ? subsErr.message : null) ||
    (logsErr && !isMissingRelationError(logsErr) ? logsErr.message : null) ||
    null;

  const activeSubscribers = subs.filter((s) => s.is_active !== false).length;
  const invalidSubscribers = subs.filter((s) => s.is_active === false).length;
  const logs = logsRaw || [];
  const failedDeliveries = logs.reduce((acc, l) => acc + Number(l.failed_count || 0), 0);

  return {
    vapidConfigured: vapid.configured,
    vapidSubject: vapid.subject,
    storageReady,
    schemaReady,
    dbError,
    totalSubscribers: subs.length,
    activeSubscribers,
    invalidSubscribers,
    totalDispatches: logs.length,
    failedDeliveries,
    subscribers: subs.map((s) => ({
      id: s.id,
      endpointHash: String(s.endpoint_hash || '').slice(0, 12),
      deviceBrowser: s.device_browser || 'Browser',
      notifyNewPosts: Boolean(s.notify_new_posts),
      notifyLikes: Boolean(s.notify_likes),
      notifyComments: Boolean(s.notify_comments),
      isActive: s.is_active !== false,
      failCount: Number(s.fail_count || 0),
      lastHttpStatus: s.last_http_status ?? null,
      lastError: s.last_error ?? null,
      lastSeenAt: s.last_seen_at || s.updated_at,
      createdAt: s.created_at,
    })),
    recentLogs: logs,
  };
}

export async function removeInvalidPushSubscriptions(): Promise<{
  ok: boolean;
  removed: number;
  error?: string;
}> {
  const admin = getPushSupabaseAdmin();
  if (!admin) return { ok: false, removed: 0, error: 'Supabase admin client unavailable.' };

  const { data, error } = await admin
    .from('push_subscriptions')
    .delete()
    .or('is_active.eq.false,fail_count.gte.3')
    .select('id');

  if (error) {
    return { ok: false, removed: 0, error: error.message };
  }
  return { ok: true, removed: data?.length || 0 };
}
