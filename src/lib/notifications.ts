import type { AppNotification, NotificationPreferences } from '../types';

const PREFS_STORAGE_KEY = 'dm_notif_prefs_v1';
const HISTORY_STORAGE_KEY = 'dm_notifications_v1';
const WELCOME_SEEN_KEY = 'dm_welcome_seen_v1';
const MAX_STORED_NOTIFICATIONS = 60;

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

export function isBrowserNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

let swRegisterPromise: Promise<ServiceWorkerRegistration | null> | null = null;

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  if (!swRegisterPromise) {
    swRegisterPromise = navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch(() => null);
  }
  return swRegisterPromise;
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  if (Notification.permission === 'granted') {
    await registerNotificationServiceWorker();
    return 'granted';
  }
  if (Notification.permission === 'denied') {
    return 'denied';
  }
  try {
    const result = await Notification.requestPermission();
    if (result === 'granted') {
      await registerNotificationServiceWorker();
    }
    return result;
  } catch {
    return Notification.permission;
  }
}

export async function showBrowserNotification(params: {
  title: string;
  body: string;
  url: string;
  tag: string;
}): Promise<void> {
  if (!isBrowserNotificationSupported() || Notification.permission !== 'granted') {
    return;
  }

  const icon = '/assets/aistudio/logo.webp';
  const badge = '/assets/aistudio/favicon.png';

  try {
    const reg = await registerNotificationServiceWorker();
    if (reg && 'showNotification' in reg) {
      await reg.showNotification(params.title, {
        body: params.body,
        icon,
        badge,
        tag: params.tag,
        data: { url: params.url },
      });
      return;
    }
  } catch {
    // Fall back to window Notification constructor below on desktop browsers
  }

  try {
    const notif = new Notification(params.title, {
      body: params.body,
      icon,
      tag: params.tag,
    });
    notif.onclick = () => {
      window.focus();
      window.location.assign(params.url);
      notif.close();
    };
  } catch {
    // Browser blocked window Notification constructor
  }
}
