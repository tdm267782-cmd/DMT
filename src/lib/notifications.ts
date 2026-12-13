import { getAuthorKeyHash } from './identity';
import type { AppNotification, NotificationPreferences } from '../types';

const PREFS_STORAGE_KEY = 'dm_notif_prefs_v1';
const HISTORY_STORAGE_KEY = 'dm_notifications_v1';
const WELCOME_SEEN_KEY = 'dm_welcome_seen_v1';
const OWN_POST_STATS_KEY = 'dm_own_post_stats_v1';
const SHOWN_OS_TAGS_KEY = 'dm_shown_os_tags_v1';
const MAX_STORED_NOTIFICATIONS = 60;
const MAX_TRACKED_OWN_POSTS = 150;
const MAX_SHOWN_OS_TAGS = 120;
const SHOWN_TAG_TTL_MS = 24 * 60 * 60 * 1000;

export interface OwnPostStatSnapshot {
  likes: number;
  comments: number;
}

export interface WebPushStatus {
  supported: boolean;
  serverConfigured: boolean;
  vapidConfigured: boolean;
  storageReady: boolean;
  subscribed: boolean;
  endpoint: string | null;
  error?: string;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  enabled: false,
  newPosts: true,
  commentsOnMyPosts: true,
  likesOnMyPosts: true,
  milestones: true,
};

export function loadNotificationPreferences(): NotificationPreferences {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_NOTIFICATION_PREFS };
    const parsed = JSON.parse(raw) as Partial<NotificationPreferences>;
    return {
      enabled: Boolean(parsed.enabled),
      newPosts: parsed.newPosts === undefined ? true : Boolean(parsed.newPosts),
      commentsOnMyPosts:
        parsed.commentsOnMyPosts === undefined ? true : Boolean(parsed.commentsOnMyPosts),
      likesOnMyPosts:
        parsed.likesOnMyPosts === undefined ? true : Boolean(parsed.likesOnMyPosts),
      milestones: parsed.milestones === undefined ? true : Boolean(parsed.milestones),
    };
  } catch {
    return { ...DEFAULT_NOTIFICATION_PREFS };
  }
}

export function saveNotificationPreferences(prefs: NotificationPreferences): void {
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

export function loadNotificationHistory(): AppNotification[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is AppNotification =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.title === 'string' &&
          typeof item.body === 'string' &&
          typeof item.postId === 'string' &&
          typeof item.createdAt === 'number'
      )
      .slice(0, MAX_STORED_NOTIFICATIONS);
  } catch {
    return [];
  }
}

export function saveNotificationHistory(items: AppNotification[]): void {
  try {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_STORED_NOTIFICATIONS))
    );
  } catch {
    // ignore storage quota errors
  }
}

export function loadOwnPostStats(): Record<string, OwnPostStatSnapshot> {
  try {
    const raw = localStorage.getItem(OWN_POST_STATS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, OwnPostStatSnapshot> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (val && typeof val === 'object') {
        const record = val as { likes?: unknown; comments?: unknown };
        clean[key] = {
          likes: Math.max(0, Number(record.likes) || 0),
          comments: Math.max(0, Number(record.comments) || 0),
        };
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveOwnPostStats(stats: Record<string, OwnPostStatSnapshot>): void {
  try {
    const entries = Object.entries(stats);
    const trimmed =
      entries.length > MAX_TRACKED_OWN_POSTS
        ? Object.fromEntries(entries.slice(-MAX_TRACKED_OWN_POSTS))
        : stats;
    localStorage.setItem(OWN_POST_STATS_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

export function recordNewOwnPostBaseline(postId: string): void {
  if (!postId) return;
  const stats = loadOwnPostStats();
  if (!stats[postId]) {
    stats[postId] = { likes: 0, comments: 0 };
    saveOwnPostStats(stats);
  }
}

export function removeOwnPostBaseline(postId: string): void {
  if (!postId) return;
  const stats = loadOwnPostStats();
  if (postId in stats) {
    delete stats[postId];
    saveOwnPostStats(stats);
  }
}

export function hasSeenWelcome(): boolean {
  try {
    return localStorage.getItem(WELCOME_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function markWelcomeSeen(): void {
  try {
    localStorage.setItem(WELCOME_SEEN_KEY, '1');
  } catch {
    // ignore
  }
}

export function isIosNonStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  const navWithStandalone = navigator as Navigator & { standalone?: boolean };
  const standalone =
    Boolean(navWithStandalone.standalone) ||
    window.matchMedia?.('(display-mode: standalone)').matches === true;
  return !standalone;
}

export function isBrowserNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    if (reg.active) {
      return reg;
    }
    const readyReg = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4000)),
    ]);
    return readyReg?.active ? readyReg : reg;
  } catch {
    return null;
  }
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  if (Notification.permission === 'granted') {
    void registerNotificationServiceWorker();
    return 'granted';
  }
  if (Notification.permission === 'denied') {
    return 'denied';
  }

  try {
    const result = await new Promise<NotificationPermission>((resolve) => {
      try {
        const maybePromise = Notification.requestPermission((perm) => resolve(perm));
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(resolve, () => resolve(Notification.permission));
        }
      } catch {
        resolve(Notification.permission);
      }
    });

    if (result === 'granted') {
      await registerNotificationServiceWorker();
    }
    return result;
  } catch {
    return Notification.permission;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArrayEquals(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export async function fetchPushPublicConfig(): Promise<{
  configured: boolean;
  vapidConfigured: boolean;
  storageReady: boolean;
  publicKey: string | null;
}> {
  try {
    const res = await fetch('/api/push/public-key');
    if (!res.ok) {
      return { configured: false, vapidConfigured: false, storageReady: false, publicKey: null };
    }
    const data = (await res.json()) as {
      configured?: boolean;
      vapidConfigured?: boolean;
      storageReady?: boolean;
      publicKey?: string | null;
    };
    return {
      configured: Boolean(data.configured),
      vapidConfigured: Boolean(data.vapidConfigured),
      storageReady: Boolean(data.storageReady),
      publicKey: typeof data.publicKey === 'string' ? data.publicKey : null,
    };
  } catch {
    return { configured: false, vapidConfigured: false, storageReady: false, publicKey: null };
  }
}

export async function getCurrentPushStatus(): Promise<WebPushStatus> {
  const supported = isWebPushSupported();
  const cfg = await fetchPushPublicConfig();
  if (!supported) {
    return {
      supported: false,
      serverConfigured: cfg.configured,
      vapidConfigured: cfg.vapidConfigured,
      storageReady: cfg.storageReady,
      subscribed: false,
      endpoint: null,
    };
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    return {
      supported: true,
      serverConfigured: cfg.configured,
      vapidConfigured: cfg.vapidConfigured,
      storageReady: cfg.storageReady,
      subscribed: Boolean(sub),
      endpoint: sub?.endpoint || null,
    };
  } catch {
    return {
      supported: true,
      serverConfigured: cfg.configured,
      vapidConfigured: cfg.vapidConfigured,
      storageReady: cfg.storageReady,
      subscribed: false,
      endpoint: null,
    };
  }
}

export async function subscribeBrowserToWebPush(params: {
  prefs: NotificationPreferences;
  authorKeyHash?: string;
}): Promise<{ ok: boolean; endpoint?: string; error?: string; code?: string }> {
  if (!isWebPushSupported()) {
    return { ok: false, code: 'UNSUPPORTED', error: 'Web Push is not supported in this browser.' };
  }

  if (Notification.permission !== 'granted') {
    const perm = await requestBrowserNotificationPermission();
    if (perm !== 'granted') {
      return {
        ok: false,
        code: 'PERMISSION_DENIED',
        error: 'Allow notifications in your browser settings to receive alerts.',
      };
    }
  }

  const cfg = await fetchPushPublicConfig();
  if (!cfg.vapidConfigured || !cfg.publicKey) {
    return {
      ok: false,
      code: 'VAPID_NOT_CONFIGURED',
      error: 'VAPID keys are not configured on the server yet.',
    };
  }

  const reg = await registerNotificationServiceWorker();
  if (!reg || !('pushManager' in reg)) {
    return {
      ok: false,
      code: 'SW_UNAVAILABLE',
      error: 'Service Worker could not be activated on this browser.',
    };
  }

  try {
    const expectedKey = urlBase64ToUint8Array(cfg.publicKey);
    let sub = await reg.pushManager.getSubscription();

    // Rotate cleanly if existing subscription was created with a different VAPID key
    if (sub && sub.options?.applicationServerKey) {
      const existingKey = new Uint8Array(sub.options.applicationServerKey);
      if (!uint8ArrayEquals(existingKey, expectedKey)) {
        await sub.unsubscribe().catch(() => false);
        sub = null;
      }
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey.buffer as ArrayBuffer,
      });
    }

    const resolvedAuthorHash = params.authorKeyHash || (await getAuthorKeyHash().catch(() => ''));

    const res = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: sub.toJSON(),
        authorKeyHash: resolvedAuthorHash || undefined,
        prefs: {
          newPosts: params.prefs.newPosts,
          likesOnMyPosts: params.prefs.likesOnMyPosts,
          commentsOnMyPosts: params.prefs.commentsOnMyPosts,
        },
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      code?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        code: data.code || 'SUBSCRIBE_FAILED',
        error: data.error || 'Unable to store push subscription on server.',
      };
    }

    return { ok: true, endpoint: sub.endpoint };
  } catch (err) {
    return {
      ok: false,
      code: 'SUBSCRIBE_ERROR',
      error: err instanceof Error ? err.message : 'Unable to subscribe to push notifications.',
    };
  }
}

export async function syncWebPushPreferences(params: {
  prefs: NotificationPreferences;
  authorKeyHash?: string;
}): Promise<void> {
  if (!isWebPushSupported() || !params.prefs.enabled) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    const resolvedAuthorHash = params.authorKeyHash || (await getAuthorKeyHash().catch(() => ''));
    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: sub.toJSON(),
        authorKeyHash: resolvedAuthorHash || undefined,
        prefs: {
          newPosts: params.prefs.newPosts,
          likesOnMyPosts: params.prefs.likesOnMyPosts,
          commentsOnMyPosts: params.prefs.commentsOnMyPosts,
        },
      }),
    });
  } catch {
    // Non-critical background preference sync
  }
}

export async function unsubscribeBrowserFromWebPush(): Promise<void> {
  if (!isWebPushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => undefined);
    await sub.unsubscribe().catch(() => false);
  } catch {
    // Ignore local unsubscribe cleanup failures
  }
}

export async function triggerNewPostWebPush(postId: string): Promise<void> {
  if (!postId) return;
  try {
    await fetch('/api/push/notify-new-post', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId }),
    });
  } catch {
    // Never block post publishing if push dispatch is offline
  }
}

export async function triggerInteractionWebPush(params: {
  postId: string;
  kind: 'like' | 'comment';
}): Promise<void> {
  if (!params.postId) return;
  try {
    await fetch('/api/push/notify-interaction', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
  } catch {
    // Never block likes/comments if push dispatch fails
  }
}

function loadShownTagMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(SHOWN_OS_TAGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const cutoff = Date.now() - SHOWN_TAG_TTL_MS;
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && v >= cutoff) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function hasRecentlyShownNotificationTag(tag: string): boolean {
  if (!tag) return false;
  const map = loadShownTagMap();
  return Boolean(map[tag]);
}

export function markNotificationTagShown(tag: string): void {
  if (!tag) return;
  try {
    const map = loadShownTagMap();
    map[tag] = Date.now();
    const entries = Object.entries(map).sort((a, b) => a[1] - b[1]);
    const trimmed =
      entries.length > MAX_SHOWN_OS_TAGS
        ? Object.fromEntries(entries.slice(-MAX_SHOWN_OS_TAGS))
        : Object.fromEntries(entries);
    localStorage.setItem(SHOWN_OS_TAGS_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

export async function showBrowserNotification(params: {
  title: string;
  body: string;
  url: string;
  tag: string;
  postId?: string;
}): Promise<boolean> {
  if (!isBrowserNotificationSupported() || Notification.permission !== 'granted') {
    return false;
  }

  if (params.tag && hasRecentlyShownNotificationTag(params.tag)) {
    return true;
  }

  const icon = '/assets/aistudio/image_57aafede.png';
  const badge = '/assets/aistudio/favicon.png';

  try {
    const reg = await registerNotificationServiceWorker();
    if (reg && reg.active && 'showNotification' in reg) {
      if ('getNotifications' in reg) {
        const existing = await reg.getNotifications({ tag: params.tag }).catch(() => []);
        if (existing.length > 0) {
          markNotificationTagShown(params.tag);
          return true;
        }
      }

      markNotificationTagShown(params.tag);
      await reg.showNotification(params.title, {
        body: params.body,
        icon,
        badge,
        tag: params.tag,
        data: { url: params.url, postId: params.postId || '' },
      });
      return true;
    }
  } catch {
    // Fall back to window Notification constructor below on desktop browsers
  }

  try {
    markNotificationTagShown(params.tag);
    const notif = new Notification(params.title, {
      body: params.body,
      icon,
      tag: params.tag,
    });
    notif.onclick = () => {
      window.focus();
      if (params.url) {
        window.location.assign(params.url);
      }
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}

export async function closeBrowserNotificationsForPost(postId: string): Promise<void> {
  if (!postId || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg || !('getNotifications' in reg)) return;
    const active = await reg.getNotifications();
    for (const notif of active) {
      const dataPostId = (notif.data as { postId?: string } | undefined)?.postId;
      if (dataPostId === postId || (notif.tag && notif.tag.includes(postId))) {
        notif.close();
      }
    }
  } catch {
    // ignore
  }
}
