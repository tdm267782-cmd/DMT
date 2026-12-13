import crypto from 'node:crypto';
import net from 'node:net';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as webpush from 'web-push';
import { loadFirebaseConfig } from './security.ts';
import { getSupabaseUrl } from './supabase.ts';

const DEFAULT_VAPID_SUBJECT = 'mailto:admin@monastalks.app';
const memoryDispatches = new Map<string, number>();

setInterval(() => {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const [k, ts] of memoryDispatches.entries()) {
    if (ts < cutoff) memoryDispatches.delete(k);
  }
}, 30 * 60 * 1000).unref();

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
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    String(error.message || '').includes('push_subscriptions') ||
    String(error.message || '').includes('push_dispatches')
  );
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

  const { error } = await admin.from('push_subscriptions').upsert(
    {
      endpoint: data.endpoint,
      endpoint_hash: data.endpointHash,
      p256dh: data.p256dh,
      auth: data.auth,
      notify_new_posts: data.notifyNewPosts,
      notify_likes: data.notifyLikes,
      notify_comments: data.notifyComments,
      author_key_hash: data.authorKeyHash,
      user_agent: userAgent.slice(0, 220),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'endpoint' }
  );

  if (error) {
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

interface FirestorePostSnapshot {
  exists: boolean;
  status: string;
  authorAlias: string;
  authorKeyHash: string;
  content: string;
  hasImages: boolean;
  likesCount: number;
  commentsCount: number;
}

async function fetchFirestorePostSnapshot(postId: string): Promise<FirestorePostSnapshot | null> {
  const cfg = loadFirebaseConfig() as {
    projectId?: string;
    firestoreDatabaseId?: string;
    apiKey?: string;
  } | null;
  if (!cfg?.projectId || !cfg?.apiKey) return null;

  const dbId = cfg.firestoreDatabaseId || '(default)';
  const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(dbId)}/documents/posts/${encodeURIComponent(postId)}?key=${encodeURIComponent(cfg.apiKey)}`;

  try {
    const res = await fetch(docUrl);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      fields?: {
        status?: { stringValue?: string };
        authorAlias?: { stringValue?: string };
        authorKeyHash?: { stringValue?: string };
        content?: { stringValue?: string };
        images?: { arrayValue?: { values?: unknown[] } };
        likesCount?: { integerValue?: string };
        commentsCount?: { integerValue?: string };
      };
    };
    const f = json.fields || {};
    return {
      exists: true,
      status: f.status?.stringValue || 'active',
      authorAlias: f.authorAlias?.stringValue || 'Anonymous',
      authorKeyHash: f.authorKeyHash?.stringValue || '',
      content: f.content?.stringValue || '',
      hasImages: Array.isArray(f.images?.arrayValue?.values) && f.images.arrayValue.values.length > 0,
      likesCount: Number(f.likesCount?.integerValue || 0),
      commentsCount: Number(f.commentsCount?.integerValue || 0),
    };
  } catch {
    return null;
  }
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
}

async function sendToSubscriptions(
  admin: SupabaseClient,
  rows: PushSubRow[],
  payload: {
    id: string;
    type: 'new_post' | 'comment' | 'like' | 'test';
    title: string;
    body: string;
    url: string;
    postId: string;
    tag: string;
  }
): Promise<{ sent: number; removed: number; failed: number }> {
  const vapid = getVapidConfig();
  if (!vapid.configured || rows.length === 0) {
    return { sent: 0, removed: 0, failed: 0 };
  }

  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const bodyJson = JSON.stringify(payload);
  const expiredIds: string[] = [];
  let sent = 0;
  let failed = 0;

  // Send in chunks of 25 to avoid socket exhaustion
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
            { TTL: 86400, urgency: 'high' }
          );
          sent += 1;
        } catch (err) {
          const statusCode =
            typeof err === 'object' && err !== null && 'statusCode' in err
              ? Number((err as { statusCode?: unknown }).statusCode)
              : 0;
          if (statusCode === 404 || statusCode === 410) {
            expiredIds.push(row.id);
          } else {
            failed += 1;
          }
        }
      })
    );
  }

  if (expiredIds.length > 0) {
    await admin.from('push_subscriptions').delete().in('id', expiredIds);
  }

  return { sent, removed: expiredIds.length, failed };
}

export async function dispatchNewPostPush(postId: string): Promise<{
  ok: boolean;
  sent: number;
  deduplicated?: boolean;
  skippedReason?: string;
}> {
  const vapid = getVapidConfig();
  const admin = getPushSupabaseAdmin();
  if (!vapid.configured || !admin) {
    return { ok: true, sent: 0, skippedReason: 'PUSH_NOT_CONFIGURED' };
  }

  const post = await fetchFirestorePostSnapshot(postId);
  if (!post || !post.exists || post.status !== 'active') {
    return { ok: false, sent: 0, skippedReason: 'POST_NOT_FOUND' };
  }

  const claim = await claimDispatchIdempotency(admin, `new_post:${postId}`);
  if (!claim.claimed) {
    return { ok: true, sent: 0, deduplicated: true };
  }
  if (claim.missingTable) {
    return { ok: false, sent: 0, skippedReason: 'PUSH_TABLE_MISSING' };
  }

  const { data: rows, error } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash')
    .eq('notify_new_posts', true)
    .limit(500);

  if (error || !rows || rows.length === 0) {
    return { ok: true, sent: 0 };
  }

  const targets = (rows as PushSubRow[]).filter(
    (r) => !post.authorKeyHash || r.author_key_hash !== post.authorKeyHash
  );

  const snippet = post.content.trim()
    ? post.content.trim().slice(0, 110) + (post.content.trim().length > 110 ? '...' : '')
    : post.hasImages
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

  return { ok: true, sent: result.sent };
}

export async function dispatchPostInteractionPush(params: {
  postId: string;
  kind: 'like' | 'comment';
  actorKey: string;
}): Promise<{ ok: boolean; sent: number; deduplicated?: boolean }> {
  const vapid = getVapidConfig();
  const admin = getPushSupabaseAdmin();
  if (!vapid.configured || !admin) {
    return { ok: true, sent: 0 };
  }

  const post = await fetchFirestorePostSnapshot(params.postId);
  if (!post || !post.exists || post.status !== 'active' || !post.authorKeyHash) {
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
  const { data: rows, error } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash')
    .eq('author_key_hash', post.authorKeyHash)
    .eq(col, true)
    .limit(20);

  if (error || !rows || rows.length === 0) {
    return { ok: true, sent: 0 };
  }

  const snippet = post.content.trim()
    ? `"${post.content.trim().slice(0, 75)}${post.content.trim().length > 75 ? '...' : ''}"`
    : 'your photo post';

  const result = await sendToSubscriptions(admin, rows as PushSubRow[], {
    id: `${params.kind}_${params.postId}_${Date.now()}`,
    type: params.kind,
    title: params.kind === 'like' ? 'Your post got a like' : 'New comment on your post',
    body:
      params.kind === 'like'
        ? `Someone liked ${snippet}.`
        : `Someone commented on ${snippet}.`,
    url: `/post/${params.postId}`,
    postId: params.postId,
    tag: `${params.kind}_${params.postId}`,
  });

  return { ok: true, sent: result.sent };
}

export async function dispatchTestPushToEndpoint(endpoint: string): Promise<{
  ok: boolean;
  status: number;
  error?: string;
}> {
  const vapid = getVapidConfig();
  const admin = getPushSupabaseAdmin();
  if (!vapid.configured) {
    return {
      ok: false,
      status: 503,
      error: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured on the server.',
    };
  }
  if (!admin) {
    return {
      ok: false,
      status: 503,
      error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the server.',
    };
  }

  const endpointHash = hashEndpoint(endpoint);
  const { data: rows, error } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, endpoint_hash, p256dh, auth, author_key_hash')
    .eq('endpoint_hash', endpointHash)
    .limit(1);

  if (error || !rows || rows.length === 0) {
    return {
      ok: false,
      status: 404,
      error: 'This browser is not subscribed yet. Click Enable Notifications first.',
    };
  }

  const res = await sendToSubscriptions(admin, rows as PushSubRow[], {
    id: `test_${Date.now()}`,
    type: 'test',
    title: 'DARK MONASTALKS',
    body: 'True Web Push notifications are active on this device!',
    url: '/',
    postId: '',
    tag: `dm_test_${Date.now()}`,
  });

  if (res.sent === 0) {
    return {
      ok: false,
      status: 502,
      error: 'Push service rejected or expired the subscription. Re-enable notifications.',
    };
  }

  return { ok: true, status: 200 };
}
