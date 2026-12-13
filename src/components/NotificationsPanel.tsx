import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  BellOff,
  BellRing,
  CheckCheck,
  FileText,
  Heart,
  Loader2,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import type { AppNotification, NotificationPreferences } from '../types';
import { formatRelativeTime } from '../lib/identity';
import { isIosNonStandalone, type WebPushStatus } from '../lib/notifications';

interface NotificationsPanelProps {
  prefs: NotificationPreferences;
  permissionState: NotificationPermission | 'unsupported';
  pushStatus: WebPushStatus;
  pushBusy: boolean;
  pushMessage: string | null;
  notifications: AppNotification[];
  onToggleMaster: (nextEnabled: boolean) => void;
  onUpdatePrefs: (patch: Partial<NotificationPreferences>) => void;
  onRequestPermission: () => Promise<void> | void;
  onSendTestNotification: () => Promise<{ ok: boolean; message: string }>;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onClearAll: () => void;
}

const TYPE_ITEMS: Array<{
  key: keyof Omit<NotificationPreferences, 'enabled'>;
  label: string;
  description: string;
  icon: typeof FileText;
}> = [
  {
    key: 'newPosts',
    label: 'New posts uploaded',
    description: 'Get pushed whenever someone publishes a new post.',
    icon: FileText,
  },
  {
    key: 'commentsOnMyPosts',
    label: 'Comments & replies on your posts',
    description: 'Notify when someone comments or replies on your posts.',
    icon: MessageSquare,
  },
  {
    key: 'likesOnMyPosts',
    label: 'Likes on your posts',
    description: 'Notify when your post receives a new heart like.',
    icon: Heart,
  },
  {
    key: 'milestones',
    label: 'Post milestones & trending',
    description: 'Notify when your posts gain momentum (5+ likes).',
    icon: TrendingUp,
  },
];

function getNotificationIcon(type: AppNotification['type']) {
  switch (type) {
    case 'comment':
      return MessageSquare;
    case 'like':
      return Heart;
    case 'milestone':
      return TrendingUp;
    default:
      return FileText;
  }
}

export function NotificationsPanel({
  prefs,
  permissionState,
  pushStatus,
  pushBusy,
  pushMessage,
  notifications,
  onToggleMaster,
  onUpdatePrefs,
  onRequestPermission,
  onSendTestNotification,
  onMarkRead,
  onMarkAllRead,
  onClearAll,
}: NotificationsPanelProps) {
  const [manageOpen, setManageOpen] = useState(false);
  const [testFeedback, setTestFeedback] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const unreadCount = notifications.filter((n) => !n.read).length;
  const iosNeedsHomeScreen = isIosNonStandalone();

  const permissionNotice = iosNeedsHomeScreen
    ? 'On iPhone/iPad Safari, tap Share → Add to Home Screen and open the app from your Home Screen to enable background Web Push notifications.'
    : permissionState === 'unsupported'
      ? 'Browser push alerts are unavailable in this browser; in-app notifications still appear below.'
      : permissionState === 'denied'
        ? 'Browser notifications are blocked. On Chrome/Android, tap the lock or settings icon in your address bar → Permissions → Notifications → Allow, then tap Check Again.'
        : prefs.enabled && pushStatus.subscribed && permissionState === 'granted'
          ? 'Web Push notifications are active — you will receive alerts even when this website is closed.'
          : prefs.enabled && permissionState === 'granted' && !pushStatus.vapidConfigured
            ? 'In-app and open-tab alerts are active. Add VAPID keys on the server to enable closed-browser background Web Push.'
            : prefs.enabled && permissionState === 'granted' && !pushStatus.storageReady
              ? 'In-app alerts are active. Add SUPABASE_SERVICE_ROLE_KEY and run supabase/push_subscriptions.sql for closed-browser Web Push.'
              : prefs.enabled && permissionState === 'default'
                ? 'Tap "Enable Notifications" or "Allow Browser Permission" to subscribe to Chrome & phone push alerts.'
                : 'Click Enable Notifications to receive real-time alerts for new posts, even when the site is closed.';

  async function handleTestClick() {
    if (testing) return;
    setTesting(true);
    setTestFeedback(null);
    try {
      const res = await onSendTestNotification();
      setTestFeedback(res.message);
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Top Notification Settings Card */}
      <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] overflow-hidden">
        <div className="crimson-hairline" />
        <div className="p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-[#B91C1C]/10 dark:bg-[#B91C1C]/20 text-[#B91C1C] dark:text-[#EF4444] flex items-center justify-center shrink-0">
                {prefs.enabled ? <Bell className="w-5 h-5" /> : <BellOff className="w-5 h-5" />}
              </div>
              <div className="min-w-0">
                <h1 className="text-base font-semibold text-zinc-900 dark:text-[#F5F5F5]">
                  Notification Settings
                </h1>
                <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                  {prefs.enabled
                    ? pushStatus.subscribed
                      ? 'Web Push Active (Works When Closed)'
                      : 'Notifications Enabled'
                    : 'Notifications Disabled'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setManageOpen((v) => !v)}
                className="min-h-[40px] px-3 py-2 rounded-xl bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
                <span>{manageOpen ? 'Done' : 'Manage'}</span>
              </button>

              <button
                type="button"
                disabled={pushBusy}
                onClick={() => onToggleMaster(!prefs.enabled)}
                className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50 ${
                  prefs.enabled
                    ? 'bg-zinc-200 dark:bg-[#242424] hover:bg-zinc-300 dark:hover:bg-[#2E2E2E] text-zinc-800 dark:text-zinc-100'
                    : 'bg-[#B91C1C] hover:bg-[#991B1B] text-white'
                }`}
              >
                {pushBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : prefs.enabled ? (
                  <BellOff className="w-3.5 h-3.5" />
                ) : (
                  <Bell className="w-3.5 h-3.5" />
                )}
                <span>{prefs.enabled ? 'Disable Notifications' : 'Enable Notifications'}</span>
              </button>
            </div>
          </div>

          <p className="text-xs text-zinc-500 dark:text-[#A1A1AA] leading-relaxed">
            {permissionNotice}
          </p>

          {pushMessage && (
            <p className="text-xs text-[#B91C1C] dark:text-[#EF4444] leading-relaxed">
              {pushMessage}
            </p>
          )}

          {/* Device / Browser Permission Action Bar */}
          {!iosNeedsHomeScreen && (
            <div className="flex flex-wrap items-center gap-2">
              {permissionState === 'default' && (
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={() => void onRequestPermission()}
                  className="min-h-[38px] px-3.5 py-2 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  <BellRing className="w-3.5 h-3.5" />
                  <span>Allow Browser / Phone Permission</span>
                </button>
              )}

              {prefs.enabled &&
                permissionState === 'granted' &&
                !pushStatus.subscribed &&
                pushStatus.serverConfigured && (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={() => void onToggleMaster(true)}
                    className="min-h-[38px] px-3.5 py-2 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    <BellRing className="w-3.5 h-3.5" />
                    <span>Connect Background Web Push</span>
                  </button>
                )}

              {permissionState === 'denied' && (
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={() => void onRequestPermission()}
                  className="min-h-[38px] px-3.5 py-2 rounded-xl bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#EF4444]" />
                  <span>Check Permission Again</span>
                </button>
              )}

              {permissionState === 'granted' && prefs.enabled && (
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleTestClick}
                  className="min-h-[38px] px-3.5 py-2 rounded-xl bg-zinc-100 dark:bg-[#202020] hover:bg-zinc-200 dark:hover:bg-[#2A2A2A] text-xs font-medium text-zinc-700 dark:text-zinc-200 inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  <BellRing className="w-3.5 h-3.5 text-[#B91C1C] dark:text-[#EF4444]" />
                  <span>{testing ? 'Sending...' : 'Send Test Notification'}</span>
                </button>
              )}
            </div>
          )}

          {permissionState === 'denied' && !iosNeedsHomeScreen && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 px-3.5 py-2.5 flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-300">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Also make sure browser notifications are allowed in your phone Settings → Apps →
                Chrome → Notifications.
              </span>
            </div>
          )}

          {testFeedback && (
            <p className="text-xs text-zinc-600 dark:text-zinc-300">{testFeedback}</p>
          )}

          {manageOpen && (
            <div className="pt-3 border-t border-zinc-200 dark:border-white/[0.08] space-y-2.5">
              <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Choose what notifies you
              </div>
              <div className="space-y-2">
                {TYPE_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const checked = prefs[item.key];
                  return (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-3 rounded-xl bg-zinc-50 dark:bg-[#202020] px-3.5 py-2.5"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Icon className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444] shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-zinc-900 dark:text-[#F5F5F5]">
                            {item.label}
                          </div>
                          <div className="text-[11px] text-zinc-500 dark:text-[#A1A1AA]">
                            {item.description}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={checked}
                        aria-label={item.label}
                        disabled={!prefs.enabled}
                        onClick={() => onUpdatePrefs({ [item.key]: !checked })}
                        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-45 ${
                          checked && prefs.enabled
                            ? 'bg-[#B91C1C]'
                            : 'bg-zinc-300 dark:bg-zinc-700'
                        }`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                            checked && prefs.enabled ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Received Notifications List */}
      <section className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-[#F5F5F5]">
              Received Notifications
            </h2>
            {unreadCount > 0 && (
              <span className="text-xs font-mono-tabular text-[#B91C1C] dark:text-[#EF4444] font-semibold">
                ({unreadCount} new)
              </span>
            )}
          </div>

          {notifications.length > 0 && (
            <div className="flex items-center gap-2">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={onMarkAllRead}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020] inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>Mark read</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClearAll}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-500 hover:text-[#EF4444] hover:bg-zinc-100 dark:hover:bg-[#202020] inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            </div>
          )}
        </div>

        {notifications.length === 0 ? (
          <div className="py-8 text-center space-y-1.5">
            <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
              No notifications received yet.
            </p>
            <p className="text-xs text-zinc-500 dark:text-[#A1A1AA] max-w-sm mx-auto leading-relaxed">
              {prefs.enabled
                ? 'When new posts are uploaded or someone likes or comments on your posts, alerts will appear here and as push notifications.'
                : 'Click Enable Notifications above to receive push alerts for new posts, comments, and likes.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-200/80 dark:divide-white/[0.06]">
            {notifications.map((item) => {
              const Icon = getNotificationIcon(item.type);
              return (
                <Link
                  key={item.id}
                  to={`/post/${item.postId}`}
                  onClick={() => onMarkRead(item.id)}
                  className={`flex items-start gap-3 py-3 px-2 rounded-xl transition-colors hover:bg-zinc-50 dark:hover:bg-[#202020] ${
                    !item.read ? 'bg-[#B91C1C]/[0.04] dark:bg-[#B91C1C]/[0.08]' : ''
                  }`}
                >
                  <div className="w-8 h-8 rounded-lg bg-zinc-100 dark:bg-[#202020] text-[#B91C1C] dark:text-[#EF4444] flex items-center justify-center shrink-0 mt-0.5">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs font-semibold truncate ${
                          !item.read
                            ? 'text-zinc-900 dark:text-white'
                            : 'text-zinc-700 dark:text-zinc-300'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span className="text-[11px] font-mono-tabular text-zinc-400 dark:text-zinc-500 whitespace-nowrap shrink-0">
                        {formatRelativeTime(new Date(item.createdAt))}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-600 dark:text-[#A1A1AA] line-clamp-2 break-words">
                      {item.body}
                    </p>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
