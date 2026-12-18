import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  Timestamp,
  where,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Ban,
  Bell,
  Bookmark,
  EyeOff,
  Flame,
  Heart,
  Home,
  Loader2,
  Megaphone,
  MessageSquare,
  Moon,
  PenSquare,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  TrendingUp,
  Users,
} from 'lucide-react';
import type {
  AppNotification,
  CommentPreview,
  FeedSort,
  FeedTab,
  ModerationOverlays,
  ModerationSettings,
  NotificationPreferences,
  Post,
  SiteConfig,
  VisitorRestrictionState,
} from '../types';
import {
  applyModerationOverlaysToPosts,
  DEFAULT_SITE_CONFIG,
  EMPTY_MODERATION_OVERLAYS,
  ensureVoterId,
  fetchCommentPreviews,
  fetchCommunityStats,
  fetchMyPosts,
  fetchPostsByIds,
  fetchPostsPage,
  fetchPublicRuntimeConfig,
  fetchServerHealth,
  fetchSinglePost,
  findUnavailablePostIds,
  heartbeatVisitorPresence,
  hydratePostsWithViews,
  loadSavedPostIds,
  toggleSavedPostId,
} from '../lib/api';
import { getAuthorKeyHash, getOrCreateVisitorId } from '../lib/identity';
import {
  closeBrowserNotificationsForPost,
  getBrowserNotificationPermission,
  getCurrentPushStatus,
  hasSeenWelcome,
  loadNotificationHistory,
  loadNotificationPreferences,
  loadOwnPostStats,
  markNotificationTagShown,
  markWelcomeSeen,
  registerNotificationServiceWorker,
  removeOwnPostBaseline,
  requestBrowserNotificationPermission,
  saveNotificationHistory,
  saveNotificationPreferences,
  saveOwnPostStats,
  showBrowserNotification,
  subscribeBrowserToWebPush,
  syncWebPushPreferences,
  unsubscribeBrowserFromWebPush,
  type WebPushStatus,
} from '../lib/notifications';
import { isSupabaseClientConfigured } from '../lib/supabaseClient';
import { db, testFirestoreConnection } from '../lib/firebase';
import { BrandLogo } from './BrandLogo';
import { PostComposer } from './PostComposer';
import { PostCard } from './PostCard';
import { CommunityPanels } from './CommunityPanels';
import { NotificationsPanel } from './NotificationsPanel';
import { WelcomeModal } from './WelcomeModal';
import { ReportModal } from './ReportModal';

const NOTIF_EPOCH_FLOOR = Timestamp.fromDate(new Date('2020-01-01T00:00:00Z'));

interface UnifiedFeedAppProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

const HOME_FILTERS: Array<{ id: FeedSort; label: string; icon: typeof Sparkles }> = [
  { id: 'relevant', label: 'Most Relevant', icon: TrendingUp },
  { id: 'newest', label: 'Newest', icon: Sparkles },
  { id: 'popular', label: 'Popular', icon: Flame },
  { id: 'most_liked', label: 'Most Liked', icon: Heart },
  { id: 'most_commented', label: 'Most Commented', icon: MessageSquare },
  { id: 'saved', label: 'Saved', icon: Bookmark },
];

export function UnifiedFeedApp({ theme, onToggleTheme }: UnifiedFeedAppProps) {
  const { postId } = useParams<{ postId?: string }>();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<FeedTab>('home');
  const [homeSort, setHomeSort] = useState<FeedSort>('relevant');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);

  const [posts, setPosts] = useState<Post[]>([]);
  const [lastDoc, setLastDoc] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingFeed, setLoadingFeed] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [myPosts, setMyPosts] = useState<Post[]>([]);
  const [loadingMyPosts, setLoadingMyPosts] = useState(false);
  const [authorKeyHash, setAuthorKeyHash] = useState('');
  const [editablePostIds, setEditablePostIds] = useState<string[]>([]);

  const [savedPostIds, setSavedPostIds] = useState<string[]>(() => loadSavedPostIds());
  const [savedPosts, setSavedPosts] = useState<Post[]>([]);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [commentPreviews, setCommentPreviews] = useState<Record<string, CommentPreview>>({});

  const [singlePost, setSinglePost] = useState<Post | null>(null);
  const [singleLoading, setSingleLoading] = useState(false);

  const [voterId, setVoterId] = useState('');
  const [storageConfigured, setStorageConfigured] = useState(() => isSupabaseClientConfigured());
  const [activePostsCount, setActivePostsCount] = useState(0);

  const [reportTarget, setReportTarget] = useState<{
    targetType: 'post' | 'comment';
    targetId: string;
    postId: string;
    targetSnapshot?: string;
    targetAuthorAlias?: string;
  } | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [siteConfig, setSiteConfig] = useState<SiteConfig>(DEFAULT_SITE_CONFIG);
  const [moderationOverlays, setModerationOverlays] = useState<ModerationOverlays>(
    EMPTY_MODERATION_OVERLAYS
  );
  const [restriction, setRestriction] = useState<VisitorRestrictionState>({ restricted: false });
  const [configLoaded, setConfigLoaded] = useState(false);

  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences>(() =>
    loadNotificationPreferences()
  );
  const [notifications, setNotifications] = useState<AppNotification[]>(() =>
    loadNotificationHistory()
  );
  const [permissionState, setPermissionState] = useState<NotificationPermission | 'unsupported'>(
    () => getBrowserNotificationPermission()
  );
  const [showWelcome, setShowWelcome] = useState<boolean>(() => !hasSeenWelcome());
  const [pushStatus, setPushStatus] = useState<WebPushStatus>({
    supported: false,
    serverConfigured: false,
    vapidConfigured: false,
    storageReady: false,
    subscribed: false,
    endpoint: null,
  });
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState<string | null>(null);

  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const notifPrefsRef = useRef(notifPrefs);
  const authorKeyHashRef = useRef(authorKeyHash);
  const autoPushSyncedRef = useRef(false);
  const sessionStartedAtRef = useRef(Date.now());

  useEffect(() => {
    notifPrefsRef.current = notifPrefs;
  }, [notifPrefs]);

  useEffect(() => {
    authorKeyHashRef.current = authorKeyHash;
  }, [authorKeyHash]);

  const unreadNotifCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const pushNotification = useCallback(
    (
      item: Omit<AppNotification, 'createdAt' | 'read'> & {
        browserTag?: string;
        showOsPopup?: boolean;
      }
    ) => {
      const { browserTag, showOsPopup = true, ...storedItem } = item;
      const alreadyRecorded = loadNotificationHistory().some((n) => n.id === storedItem.id);
      if (!alreadyRecorded) {
        setNotifications((prev) => {
          if (prev.some((n) => n.id === storedItem.id)) {
            return prev;
          }
          const nextItem: AppNotification = {
            ...storedItem,
            createdAt: Date.now(),
            read: false,
          };
          const updated = [nextItem, ...prev].slice(0, 60);
          saveNotificationHistory(updated);
          return updated;
        });
      }

      if (showOsPopup && !alreadyRecorded && notifPrefsRef.current.enabled) {
        void showBrowserNotification({
          title: storedItem.title,
          body: storedItem.body,
          url: `/post/${storedItem.postId}`,
          tag: browserTag || storedItem.id,
          postId: storedItem.postId,
        });
      }
    },
    []
  );

  const removeNotificationsForPost = useCallback((deletedPostId: string) => {
    if (!deletedPostId) return;
    removeOwnPostBaseline(deletedPostId);
    setNotifications((prev) => {
      if (!prev.some((n) => n.postId === deletedPostId)) return prev;
      const updated = prev.filter((n) => n.postId !== deletedPostId);
      saveNotificationHistory(updated);
      return updated;
    });
    void closeBrowserNotificationsForPost(deletedPostId);
  }, []);

  const pruneDeletedNotifications = useCallback(async () => {
    const current = loadNotificationHistory();
    if (current.length === 0) return;
    const unavailable = await findUnavailablePostIds(current.map((n) => n.postId));
    if (unavailable.size === 0) return;
    for (const badId of unavailable) {
      removeOwnPostBaseline(badId);
      void closeBrowserNotificationsForPost(badId);
    }
    setNotifications((prev) => {
      const filtered = prev.filter((n) => !unavailable.has(n.postId));
      if (filtered.length !== prev.length) {
        saveNotificationHistory(filtered);
      }
      return filtered;
    });
  }, []);

  const refreshStats = useCallback(async () => {
    const stats = await fetchCommunityStats();
    setActivePostsCount(stats.activePostsCount);
  }, []);

  const refreshRuntimeConfig = useCallback(async () => {
    try {
      const runtime = await fetchPublicRuntimeConfig();
      setSiteConfig(runtime.config);
      setModerationOverlays(runtime.moderationOverlays);
      setRestriction(runtime.restriction);
      setEditablePostIds(runtime.editablePostIds);
    } finally {
      setConfigLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refreshRuntimeConfig();
    void testFirestoreConnection();
    void ensureVoterId().then(setVoterId);
    void getAuthorKeyHash().then(setAuthorKeyHash);
    void fetchServerHealth().then((h) => {
      if (h.ok) setStorageConfigured(h.storageConfigured || isSupabaseClientConfigured());
    });
    void pruneDeletedNotifications();

    const visitorId = getOrCreateVisitorId();
    let activeMs = 0;
    let visibleSince = document.visibilityState === 'visible' ? Date.now() : 0;

    const getMaxSessionSec = () => {
      const now = Date.now();
      if (visibleSince > 0) {
        activeMs += now - visibleSince;
        visibleSince = now;
      }
      const sessionSec = Math.floor(activeMs / 1000);
      let storedMax = 0;
      try {
        storedMax = Math.max(0, Number(localStorage.getItem('dm_max_active_sec') || 0) || 0);
        const nextMax = Math.max(storedMax, sessionSec);
        if (nextMax > storedMax) {
          localStorage.setItem('dm_max_active_sec', String(nextMax));
        }
        return nextMax;
      } catch {
        return sessionSec;
      }
    };

    void heartbeatVisitorPresence(visitorId, getMaxSessionSec()).then((nextRestriction) => {
      setRestriction(nextRestriction);
      void refreshStats();
    });

    const heartbeatTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void heartbeatVisitorPresence(visitorId, getMaxSessionSec()).then((nextRestriction) => {
          setRestriction(nextRestriction);
          void refreshStats();
        });
        void refreshRuntimeConfig();
      }
    }, 30_000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        visibleSince = Date.now();
        setPermissionState(getBrowserNotificationPermission());
        void heartbeatVisitorPresence(visitorId, getMaxSessionSec()).then((nextRestriction) => {
          setRestriction(nextRestriction);
          void refreshStats();
        });
        void refreshRuntimeConfig();
      } else if (visibleSince > 0) {
        activeMs += Date.now() - visibleSince;
        visibleSince = 0;
        void heartbeatVisitorPresence(visitorId, getMaxSessionSec());
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const handleSwMessage = (event: MessageEvent) => {
      const msg = event.data as
        | {
            type?: string;
            tag?: string;
            notification?: Omit<AppNotification, 'createdAt' | 'read'> | null;
          }
        | undefined;
      if (!msg || msg.type !== 'DM_PUSH_RECEIVED') return;
      if (msg.tag) {
        markNotificationTagShown(msg.tag);
      }
      if (msg.notification && msg.notification.postId) {
        pushNotification({
          ...msg.notification,
          showOsPopup: false,
        });
      }
    };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    if (notifPrefsRef.current.enabled || getBrowserNotificationPermission() === 'granted') {
      void registerNotificationServiceWorker();
    }
    void getCurrentPushStatus().then(setPushStatus);

    return () => {
      window.clearInterval(heartbeatTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [refreshRuntimeConfig, refreshStats, pruneDeletedNotifications, pushNotification]);

  useEffect(() => {
    if (
      !configLoaded ||
      siteConfig.maintenanceMode ||
      !siteConfig.enableNotifications ||
      !authorKeyHash ||
      !notifPrefs.enabled ||
      permissionState !== 'granted' ||
      autoPushSyncedRef.current
    ) {
      return;
    }
    autoPushSyncedRef.current = true;
    void subscribeBrowserToWebPush({
      prefs: notifPrefsRef.current,
      authorKeyHash,
    }).then(() => {
      void getCurrentPushStatus().then(setPushStatus);
    });
  }, [
    configLoaded,
    siteConfig.maintenanceMode,
    siteConfig.enableNotifications,
    authorKeyHash,
    notifPrefs.enabled,
    permissionState,
  ]);

  // Real-time listener for newly uploaded posts and deleted posts
  useEffect(() => {
    if (!configLoaded || siteConfig.maintenanceMode) return;

    let initialized = false;
    const listenerStartedAt = Date.now();
    const seenPostIds = new Set<string>();

    const recentQ = query(
      collection(db, 'posts'),
      where('createdAt', '>=', NOTIF_EPOCH_FLOOR),
      orderBy('createdAt', 'desc'),
      limit(20)
    );

    const unsubscribe = onSnapshot(
      recentQ,
      (snap) => {
        if (!initialized) {
          for (const docSnap of snap.docs) {
            seenPostIds.add(docSnap.id);
          }
          if (!snap.metadata.fromCache) {
            initialized = true;
          }
          return;
        }

        const prefs = notifPrefsRef.current;
        const removedCandidates: string[] = [];

        for (const change of snap.docChanges()) {
          const docId = change.doc.id;
          const d = change.doc.data();

          if (change.type === 'removed') {
            removedCandidates.push(docId);
            continue;
          }

          if (d.status === 'removed') {
            removeNotificationsForPost(docId);
            continue;
          }

          if (change.type !== 'added') continue;
          if (seenPostIds.has(docId)) continue;
          seenPostIds.add(docId);

          // Never notify for historical posts (e.g. older posts entering limit(20) when a newer post is deleted)
          const createdAtMs =
            typeof d.createdAt?.toMillis === 'function' ? d.createdAt.toMillis() : 0;
          if (!createdAtMs || createdAtMs < listenerStartedAt - 60_000) {
            continue;
          }

          if (!prefs.enabled || !prefs.newPosts) continue;
          if (
            authorKeyHashRef.current &&
            typeof d.authorKeyHash === 'string' &&
            d.authorKeyHash === authorKeyHashRef.current
          ) {
            continue;
          }

          const alias = String(d.authorAlias || 'Anonymous');
          const rawText = String(d.content || '').trim();
          const hasImages = Array.isArray(d.images) && d.images.length > 0;
          const snippet = rawText
            ? rawText.slice(0, 110) + (rawText.length > 110 ? '...' : '')
            : hasImages
              ? 'Shared a new photo post.'
              : 'Published a new post.';

          pushNotification({
            id: `new_post_${docId}`,
            browserTag: `new_post_${docId}`,
            type: 'new_post',
            title: `New post by ${alias}`,
            body: snippet,
            postId: docId,
          });
        }

        for (const docSnap of snap.docs) {
          seenPostIds.add(docSnap.id);
        }

        if (removedCandidates.length > 0) {
          void findUnavailablePostIds(removedCandidates).then((missing) => {
            for (const missingId of missing) {
              removeNotificationsForPost(missingId);
            }
          });
        }
      },
      () => {
        // Keep feed working smoothly if background listener fails
      }
    );

    return () => unsubscribe();
  }, [configLoaded, siteConfig.maintenanceMode, pushNotification, removeNotificationsForPost]);

  // Real-time listener for live likes & comments on the user's own posts
  useEffect(() => {
    if (!configLoaded || siteConfig.maintenanceMode || !authorKeyHash) return;

    let initialized = false;
    const statsRecord = loadOwnPostStats();

    const ownQ = query(
      collection(db, 'posts'),
      where('authorKeyHash', '==', authorKeyHash),
      limit(100)
    );

    const processOwnPost = (docId: string, d: DocumentData, isInitialPass: boolean) => {
      if (d.status === 'removed') {
        removeNotificationsForPost(docId);
        delete statsRecord[docId];
        return;
      }

      const nextLikes = Math.max(0, Number(d.likesCount || 0));
      const nextComments = Math.max(0, Number(d.commentsCount || 0));

      // On initial pass, always sync baseline silently so opening the site never bursts old notifications
      if (isInitialPass) {
        statsRecord[docId] = { likes: nextLikes, comments: nextComments };
        return;
      }

      const prev = statsRecord[docId];
      if (!prev) {
        const createdAtMs =
          typeof d.createdAt?.toMillis === 'function' ? d.createdAt.toMillis() : 0;
        // If an older post appears in a live snapshot without a baseline, seed silently instead of assuming 0
        if (!createdAtMs || createdAtMs < sessionStartedAtRef.current - 60_000) {
          statsRecord[docId] = { likes: nextLikes, comments: nextComments };
          return;
        }
        statsRecord[docId] = { likes: 0, comments: 0 };
      }

      const baseline = statsRecord[docId];
      const prefs = notifPrefsRef.current;
      const rawText = String(d.content || '').trim();
      const postSnippet = rawText
        ? `"${rawText.slice(0, 75)}${rawText.length > 75 ? '...' : ''}"`
        : 'your photo post';

      const commentDelta = nextComments - baseline.comments;
      if (commentDelta > 0 && prefs.enabled && prefs.commentsOnMyPosts) {
        const tag = `comment_${docId}_${nextComments}`;
        pushNotification({
          id: tag,
          browserTag: tag,
          type: 'comment',
          title:
            commentDelta === 1
              ? 'New comment on your post'
              : `${commentDelta} new comments on your post`,
          body: `Someone commented on ${postSnippet}.`,
          postId: docId,
        });
      }

      const likeDelta = nextLikes - baseline.likes;
      if (likeDelta > 0 && prefs.enabled && prefs.likesOnMyPosts) {
        const tag = `like_${docId}_${nextLikes}`;
        pushNotification({
          id: tag,
          browserTag: tag,
          type: 'like',
          title:
            likeDelta === 1 ? 'Your post got a like' : `Your post got ${likeDelta} new likes`,
          body: `Someone liked ${postSnippet}.`,
          postId: docId,
        });
      }

      if (nextLikes >= 5 && baseline.likes < 5 && prefs.enabled && prefs.milestones) {
        pushNotification({
          id: `milestone_${docId}_5`,
          browserTag: `milestone_${docId}_5`,
          type: 'milestone',
          title: 'Post milestone reached',
          body: `${postSnippet} just reached 5 likes!`,
          postId: docId,
        });
      }

      statsRecord[docId] = { likes: nextLikes, comments: nextComments };
    };

    const unsubscribe = onSnapshot(
      ownQ,
      (snap) => {
        const activeIds = new Set(snap.docs.map((s) => s.id));

        if (!initialized) {
          for (const docSnap of snap.docs) {
            processOwnPost(docSnap.id, docSnap.data(), true);
          }
          if (snap.docs.length < 100 && !snap.metadata.fromCache) {
            for (const trackedId of Object.keys(statsRecord)) {
              if (!activeIds.has(trackedId)) {
                removeNotificationsForPost(trackedId);
                delete statsRecord[trackedId];
              }
            }
          }
          saveOwnPostStats(statsRecord);
          if (!snap.metadata.fromCache) {
            initialized = true;
          }
          return;
        }

        const removedCandidates: string[] = [];
        for (const change of snap.docChanges()) {
          if (change.type === 'removed') {
            if (snap.docs.length < 100) {
              removeNotificationsForPost(change.doc.id);
              delete statsRecord[change.doc.id];
            } else {
              removedCandidates.push(change.doc.id);
            }
            continue;
          }
          processOwnPost(change.doc.id, change.doc.data(), false);
        }

        if (removedCandidates.length > 0) {
          void findUnavailablePostIds(removedCandidates).then((missing) => {
            for (const missingId of missing) {
              removeNotificationsForPost(missingId);
              delete statsRecord[missingId];
            }
            saveOwnPostStats(statsRecord);
          });
        }

        saveOwnPostStats(statsRecord);
      },
      () => {
        // Silent background fallback
      }
    );

    return () => unsubscribe();
  }, [
    configLoaded,
    siteConfig.maintenanceMode,
    authorKeyHash,
    pushNotification,
    removeNotificationsForPost,
  ]);

  useEffect(() => {
    if (siteConfig.maintenanceMode) {
      document.title = '404 Not Found';
    } else if (siteConfig.siteName) {
      document.title = siteConfig.siteName;
    }
  }, [siteConfig.maintenanceMode, siteConfig.siteName]);

  const moderationSettings: ModerationSettings = useMemo(
    () => ({
      postingEnabled: siteConfig.postingEnabled,
      enableTextPosts: siteConfig.enableTextPosts,
      enableImagePosts: siteConfig.enableImagePosts,
      enableComments: siteConfig.enableComments,
      enableReplies: siteConfig.enableReplies,
      enableLikes: siteConfig.enableLikes,
      enableDislikes: siteConfig.enableDislikes,
      enableViews: siteConfig.enableViews,
      enableNotifications: siteConfig.enableNotifications,
      enablePublicFeed: siteConfig.enablePublicFeed,
      enableReporting: siteConfig.enableReporting,
      enableNewVisitorInteractions: siteConfig.enableNewVisitorInteractions,
      maxPostLength: siteConfig.maxPostLength,
      maxImagesPerPost: siteConfig.maxImagesPerPost,
      postRetentionDays: siteConfig.postRetentionDays,
      blockedKeywords: [],
    }),
    [siteConfig]
  );

  const loadFeed = useCallback(async (mode: FeedSort) => {
    if (mode === 'saved') return;
    setLoadingFeed(true);
    setFeedError(null);
    try {
      const res = await fetchPostsPage({ sort: mode, pageSize: 12 });
      const hydrated = await hydratePostsWithViews(res.posts);
      setPosts(hydrated);
      setLastDoc(res.lastDoc);
      setHasMore(res.hasMore);
    } catch {
      setFeedError('Unable to load the feed right now. Please refresh.');
    } finally {
      setLoadingFeed(false);
    }
  }, []);

  const loadMyPosts = useCallback(async (hash: string, ipEditableIds: string[]) => {
    if (!hash && ipEditableIds.length === 0) return;
    setLoadingMyPosts(true);
    try {
      const [localMine, ipMine] = await Promise.all([
        hash ? fetchMyPosts(hash) : Promise.resolve([]),
        ipEditableIds.length > 0 ? fetchPostsByIds(ipEditableIds) : Promise.resolve([]),
      ]);
      const mergedMap = new Map<string, Post>();
      for (const p of [...localMine, ...ipMine]) {
        if (!mergedMap.has(p.id)) mergedMap.set(p.id, p);
      }
      const mergedList = Array.from(mergedMap.values()).sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
      );
      const hydrated = await hydratePostsWithViews(mergedList);
      setMyPosts(hydrated);
    } catch {
      // keep existing local list if network momentarily fails
    } finally {
      setLoadingMyPosts(false);
    }
  }, []);

  const loadSavedPostsList = useCallback(async (ids: string[]) => {
    if (ids.length === 0) {
      setSavedPosts([]);
      return;
    }
    setLoadingSaved(true);
    try {
      const fetched = await fetchPostsByIds(ids);
      const hydrated = await hydratePostsWithViews(fetched);
      setSavedPosts(hydrated);
    } catch {
      // keep existing saved list
    } finally {
      setLoadingSaved(false);
    }
  }, []);

  useEffect(() => {
    if (postId || activeTab !== 'home') return;
    if (homeSort === 'saved') {
      void loadSavedPostsList(savedPostIds);
    } else {
      void loadFeed(homeSort);
    }
  }, [postId, activeTab, homeSort, loadFeed, loadSavedPostsList, savedPostIds]);

  useEffect(() => {
    if (!postId && activeTab === 'write' && (authorKeyHash || editablePostIds.length > 0)) {
      void loadMyPosts(authorKeyHash, editablePostIds);
    }
  }, [postId, activeTab, authorKeyHash, editablePostIds, loadMyPosts]);

  useEffect(() => {
    if (!postId && activeTab === 'community') {
      void refreshStats();
    }
  }, [postId, activeTab, refreshStats]);

  useEffect(() => {
    if (!postId) {
      setSinglePost(null);
      return;
    }
    let active = true;
    setSingleLoading(true);
    fetchSinglePost(postId)
      .then(async (found) => {
        if (!active) return;
        if (found) {
          const [hydrated] = await hydratePostsWithViews([found]);
          if (active) setSinglePost(hydrated || found);
        } else {
          setSinglePost(null);
          removeNotificationsForPost(postId);
        }
      })
      .catch(() => {
        if (active) setSinglePost(null);
      })
      .finally(() => {
        if (active) setSingleLoading(false);
      });
    return () => {
      active = false;
    };
  }, [postId, removeNotificationsForPost]);

  async function handleLoadMore() {
    if (!lastDoc || loadingMore || activeTab !== 'home') return;
    setLoadingMore(true);
    try {
      const fetchSort: FeedSort = homeSort === 'relevant' ? 'newest' : homeSort;
      const res = await fetchPostsPage({ sort: fetchSort, lastDoc, pageSize: 12 });
      const hydrated = await hydratePostsWithViews(res.posts);
      setPosts((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        return [...prev, ...hydrated.filter((p) => !seen.has(p.id))];
      });
      setLastDoc(res.lastDoc);
      setHasMore(res.hasMore);
    } finally {
      setLoadingMore(false);
    }
  }

  const editablePostIdSet = useMemo(() => new Set(editablePostIds), [editablePostIds]);
  const savedPostIdSet = useMemo(() => new Set(savedPostIds), [savedPostIds]);

  const displayedPosts = useMemo(() => {
    const sourcePosts = homeSort === 'saved' ? savedPosts : posts;
    const q = searchQuery.trim().toLowerCase();
    return applyModerationOverlaysToPosts(sourcePosts, moderationOverlays)
      .filter((p) => {
        if (selectedTopic && !p.topics.includes(selectedTopic)) {
          return false;
        }
        if (!q) return true;
        return (
          p.content.toLowerCase().includes(q) ||
          p.authorAlias.toLowerCase().includes(q) ||
          p.topics.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (homeSort === 'saved') {
          return b.createdAt.getTime() - a.createdAt.getTime();
        }
        const aPinned = Boolean(a.isPinned);
        const bPinned = Boolean(b.isPinned);
        if (aPinned !== bPinned) return aPinned ? -1 : 1;
        const aFeatured = Boolean(a.isFeatured);
        const bFeatured = Boolean(b.isFeatured);
        if (aFeatured !== bFeatured) return aFeatured ? -1 : 1;
        if (aPinned && bPinned) {
          const aT = a.pinnedAt?.getTime() || a.createdAt.getTime();
          const bT = b.pinnedAt?.getTime() || b.createdAt.getTime();
          return bT - aT;
        }
        return 0;
      });
  }, [homeSort, savedPosts, posts, moderationOverlays, searchQuery, selectedTopic]);

  const fetchedPreviewIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!configLoaded || siteConfig.maintenanceMode) return;
    const needIds = displayedPosts
      .filter((p) => p.commentsCount > 0 && !fetchedPreviewIdsRef.current.has(p.id))
      .map((p) => p.id)
      .slice(0, 20);
    if (needIds.length === 0) return;
    for (const id of needIds) fetchedPreviewIdsRef.current.add(id);
    void fetchCommentPreviews(needIds).then((previews) => {
      if (Object.keys(previews).length > 0) {
        setCommentPreviews((prev) => ({ ...prev, ...previews }));
      }
    });
  }, [displayedPosts, configLoaded, siteConfig.maintenanceMode]);

  const visibleMyPosts = useMemo(
    () => applyModerationOverlaysToPosts(myPosts, moderationOverlays),
    [myPosts, moderationOverlays]
  );

  const effectiveSinglePost = useMemo(() => {
    if (!singlePost) return null;
    const [filtered] = applyModerationOverlaysToPosts([singlePost], moderationOverlays);
    return filtered || null;
  }, [singlePost, moderationOverlays]);

  function handleToggleSavePost(targetPostId: string) {
    const res = toggleSavedPostId(targetPostId);
    setSavedPostIds(res.savedIds);
    if (!res.saved) {
      setSavedPosts((prev) => prev.filter((p) => p.id !== targetPostId));
    }
  }

  function handleLogoHomeRefresh() {
    setActiveTab('home');
    setHomeSort('relevant');
    setSearchQuery('');
    setSelectedTopic(null);
    if (postId) {
      navigate('/');
    } else {
      void loadFeed('relevant');
    }
    void refreshStats();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openHomeTab() {
    setActiveTab('home');
    setSelectedTopic(null);
    if (postId) navigate('/');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openWriteTab() {
    setActiveTab('write');
    setSelectedTopic(null);
    if (postId) {
      navigate('/');
      setTimeout(() => composerTextareaRef.current?.focus(), 150);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setTimeout(() => composerTextareaRef.current?.focus(), 100);
    }
  }

  function openCommunityTab() {
    setActiveTab('community');
    if (postId) navigate('/');
    void refreshStats();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openNotificationsTab() {
    setActiveTab('notifications');
    setPushMessage(null);
    const perm = getBrowserNotificationPermission();
    setPermissionState(perm);
    void getCurrentPushStatus().then(async (status) => {
      setPushStatus(status);
      if (notifPrefsRef.current.enabled && perm === 'granted' && !status.subscribed && status.serverConfigured) {
        await subscribeBrowserToWebPush({
          prefs: notifPrefsRef.current,
          authorKeyHash: authorKeyHashRef.current,
        });
        setPushStatus(await getCurrentPushStatus());
      }
    });
    void pruneDeletedNotifications();
    if (postId) navigate('/');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleToggleNotificationsMaster(nextEnabled: boolean) {
    if (pushBusy) return;
    setPushBusy(true);
    setPushMessage(null);
    try {
      if (nextEnabled) {
        const perm = await requestBrowserNotificationPermission();
        setPermissionState(perm);

        const nextPrefs = { ...notifPrefsRef.current, enabled: perm !== 'denied' };
        setNotifPrefs(nextPrefs);
        saveNotificationPreferences(nextPrefs);

        if (perm === 'denied') {
          setPushMessage(
            'Notifications are blocked in browser settings. Allow notifications in Chrome site permissions and try again.'
          );
          return;
        }

        if (perm === 'granted') {
          const res = await subscribeBrowserToWebPush({
            prefs: nextPrefs,
            authorKeyHash: authorKeyHashRef.current,
          });
          setPushStatus(await getCurrentPushStatus());
          if (!res.ok && res.code === 'PERMISSION_DENIED' && res.error) {
            setPushMessage(res.error);
          }
        }
      } else {
        const nextPrefs = { ...notifPrefsRef.current, enabled: false };
        setNotifPrefs(nextPrefs);
        saveNotificationPreferences(nextPrefs);
        await unsubscribeBrowserFromWebPush();
        setPushStatus(await getCurrentPushStatus());
      }
    } finally {
      setPushBusy(false);
    }
  }

  async function handleRequestNotificationPermission() {
    if (pushBusy) return;
    setPushBusy(true);
    setPushMessage(null);
    try {
      const perm = await requestBrowserNotificationPermission();
      setPermissionState(perm);
      if (perm === 'granted') {
        const nextPrefs = { ...notifPrefsRef.current, enabled: true };
        setNotifPrefs(nextPrefs);
        saveNotificationPreferences(nextPrefs);
        const res = await subscribeBrowserToWebPush({
          prefs: nextPrefs,
          authorKeyHash: authorKeyHashRef.current,
        });
        setPushStatus(await getCurrentPushStatus());
        if (!res.ok && res.code === 'PERMISSION_DENIED' && res.error) {
          setPushMessage(res.error);
        }
      } else if (perm === 'denied') {
        setPushMessage(
          'Browser permission was denied. Enable Notifications for this site in your browser settings.'
        );
      }
    } finally {
      setPushBusy(false);
    }
  }

  function handleUpdateNotifPrefs(patch: Partial<NotificationPreferences>) {
    setNotifPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveNotificationPreferences(next);
      void syncWebPushPreferences({
        prefs: next,
        authorKeyHash: authorKeyHashRef.current,
      });
      return next;
    });
  }

  function handleMarkNotificationRead(id: string) {
    setNotifications((prev) => {
      const updated = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      saveNotificationHistory(updated);
      return updated;
    });
  }

  function handleMarkAllNotificationsRead() {
    setNotifications((prev) => {
      const updated = prev.map((n) => ({ ...n, read: true }));
      saveNotificationHistory(updated);
      return updated;
    });
  }

  function handleClearNotifications() {
    setNotifications([]);
    saveNotificationHistory([]);
  }

  async function handleWelcomeContinue(enableNotifications: boolean) {
    const nextPrefs = { ...notifPrefsRef.current, enabled: enableNotifications };
    setNotifPrefs(nextPrefs);
    saveNotificationPreferences(nextPrefs);

    if (enableNotifications && siteConfig.enableNotifications) {
      const perm = await requestBrowserNotificationPermission();
      setPermissionState(perm);
      if (perm === 'granted') {
        await subscribeBrowserToWebPush({
          prefs: nextPrefs,
          authorKeyHash: authorKeyHashRef.current,
        });
        setPushStatus(await getCurrentPushStatus());
      }
    }

    markWelcomeSeen();
    setShowWelcome(false);
  }

  function handleTopicSelection(topic: string | null) {
    setSelectedTopic(topic);
    if (activeTab !== 'home') setActiveTab('home');
    if (postId) navigate('/');
  }

  function handlePostUpdated(updated: Post) {
    setPosts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    setMyPosts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    setSavedPosts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    if (singlePost?.id === updated.id) setSinglePost(updated);
  }

  function handlePostDeleted(deletedId: string) {
    setPosts((prev) => prev.filter((p) => p.id !== deletedId));
    setMyPosts((prev) => prev.filter((p) => p.id !== deletedId));
    setSavedPosts((prev) => prev.filter((p) => p.id !== deletedId));
    setEditablePostIds((prev) => prev.filter((id) => id !== deletedId));
    setActivePostsCount((c) => Math.max(0, c - 1));
    removeNotificationsForPost(deletedId);
    if (singlePost?.id === deletedId) {
      navigate('/');
    }
  }

  if (!configLoaded) {
    return (
      <div className="min-h-screen bg-[#F4F4F5] dark:bg-[#090909] flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-[#B91C1C]" />
      </div>
    );
  }

  if (siteConfig.maintenanceMode) {
    return (
      <main className="min-h-screen bg-zinc-50 dark:bg-[#0B0B0C] text-zinc-900 dark:text-zinc-100 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md space-y-4">
          <div className="space-y-1">
            <p className="text-xs font-mono-tabular uppercase tracking-widest text-zinc-400 dark:text-zinc-500">
              HTTP 404
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              This page doesn&apos;t exist
            </h1>
          </div>
          <p className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
            The site or page you are looking for could not be found or is no longer available.
            Check that you entered the correct web address and try again.
          </p>
          <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between text-xs font-mono-tabular text-zinc-400 dark:text-zinc-500">
            <span>404: NOT_FOUND</span>
            <span>ERR_RESOURCE_UNAVAILABLE</span>
          </div>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F4F5] dark:bg-[#090909] text-zinc-900 dark:text-[#F5F5F5] pb-20 lg:pb-10">
      {/* Mobile Top Bar (Compact 52px) */}
      <header className="lg:hidden sticky top-0 z-30 h-[52px] px-4 bg-white/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-zinc-200 dark:border-white/[0.08] flex items-center justify-between">
        <Link
          to="/"
          onClick={handleLogoHomeRefresh}
          className="flex items-center gap-2.5 min-w-0 cursor-pointer"
          aria-label="Return to Home and refresh feed"
        >
          <BrandLogo size="sm" logoUrl={siteConfig.logoUrl} alt={siteConfig.siteName} />
          <span className="font-display text-sm font-bold tracking-wider truncate">
            {siteConfig.siteName}
          </span>
        </Link>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={openNotificationsTab}
            aria-label="Notifications"
            className={`relative min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center transition-colors ${
              !postId && activeTab === 'notifications'
                ? 'bg-[#B91C1C] text-white'
                : 'text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]'
            }`}
          >
            <Bell className="w-4 h-4" />
            {unreadNotifCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#EF4444] text-white text-[10px] font-bold font-mono-tabular flex items-center justify-center leading-none">
                {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
            className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main Responsive 3-Column Unified Container */}
      <div className="max-w-[1320px] mx-auto px-3 sm:px-6 lg:px-8 pt-4 lg:pt-6 flex items-start gap-6 xl:gap-8">
        {/* Desktop Left Sidebar */}
        <aside className="hidden lg:flex flex-col justify-between w-64 shrink-0 sticky top-6 h-[calc(100vh-3rem)] rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-5">
          <div className="space-y-6">
            <Link
              to="/"
              onClick={handleLogoHomeRefresh}
              className="flex flex-col items-center text-center gap-3 group cursor-pointer"
              aria-label="Return to Home and refresh feed"
            >
              <BrandLogo
                size="lg"
                logoUrl={siteConfig.logoUrl}
                alt={siteConfig.siteName}
                className="group-hover:border-[#EF4444]/60 transition-colors"
              />
              <div>
                <div className="font-display text-base font-bold tracking-wider group-hover:text-[#B91C1C] dark:group-hover:text-[#EF4444] transition-colors">
                  {siteConfig.siteName}
                </div>
                {siteConfig.siteSubtitle && (
                  <div className="text-[11px] font-mono-tabular text-zinc-500 dark:text-[#A1A1AA]">
                    {siteConfig.siteSubtitle}
                  </div>
                )}
              </div>
            </Link>

            <div className="crimson-hairline" />

            <nav aria-label="Primary navigation" className="space-y-1">
              <button
                type="button"
                onClick={openHomeTab}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  !postId && activeTab === 'home'
                    ? 'bg-[#B91C1C] text-white'
                    : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#202020]'
                }`}
              >
                <Home className="w-4 h-4 shrink-0" />
                <span>Home</span>
              </button>

              <button
                type="button"
                onClick={openWriteTab}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  !postId && activeTab === 'write'
                    ? 'bg-[#B91C1C] text-white'
                    : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#202020]'
                }`}
              >
                <PenSquare
                  className={`w-4 h-4 shrink-0 ${
                    !postId && activeTab === 'write'
                      ? 'text-white'
                      : 'text-[#B91C1C] dark:text-[#EF4444]'
                  }`}
                />
                <span>Write a Post</span>
              </button>

              <button
                type="button"
                onClick={openCommunityTab}
                className={`xl:hidden w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  !postId && activeTab === 'community'
                    ? 'bg-[#B91C1C] text-white'
                    : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#202020]'
                }`}
              >
                <Users className="w-4 h-4 shrink-0" />
                <span>Community</span>
              </button>
            </nav>
          </div>

          <div className="pt-4 border-t border-zinc-200 dark:border-white/[0.06] space-y-1">
            <button
              type="button"
              onClick={onToggleTheme}
              className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-medium text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020] transition-colors"
            >
              <span>{theme === 'dark' ? 'Light Theme' : 'Dark Theme'}</span>
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={openNotificationsTab}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-medium transition-colors ${
                !postId && activeTab === 'notifications'
                  ? 'bg-[#B91C1C] text-white'
                  : 'text-zinc-600 dark:text-[#A1A1AA] hover:bg-zinc-100 dark:hover:bg-[#202020]'
              }`}
            >
              <span>Notifications</span>
              <span className="inline-flex items-center gap-2 shrink-0">
                {unreadNotifCount > 0 && (
                  <span
                    className={`min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold font-mono-tabular inline-flex items-center justify-center ${
                      !postId && activeTab === 'notifications'
                        ? 'bg-white text-[#B91C1C]'
                        : 'bg-[#B91C1C] text-white'
                    }`}
                  >
                    {unreadNotifCount > 99 ? '99+' : unreadNotifCount}
                  </span>
                )}
                <Bell className="w-4 h-4 shrink-0" />
              </span>
            </button>
          </div>
        </aside>

        {/* Center Unified Feed Column */}
        <main className="flex-1 min-w-0 max-w-[680px] mx-auto w-full space-y-4">
          {restriction.restricted && (
            <div
              role="alert"
              className="rounded-2xl bg-red-50 dark:bg-[#B91C1C]/15 border border-red-200 dark:border-[#EF4444]/40 px-4 py-3.5 flex items-start justify-between gap-3 text-xs"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <Ban className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold text-red-800 dark:text-red-200">
                    {restriction.kicked
                      ? 'Active session disconnected by moderator'
                      : restriction.banType === 'permanent'
                        ? 'Your anonymous access is permanently restricted'
                        : 'Your anonymous access is temporarily restricted'}
                  </div>
                  {restriction.reason && (
                    <p className="text-red-700 dark:text-red-300 leading-relaxed">
                      Reason: {restriction.reason}
                    </p>
                  )}
                  {restriction.expiresAt && !restriction.kicked && (
                    <p className="font-mono-tabular text-[11px] text-red-600 dark:text-red-400">
                      Restriction ends: {new Date(restriction.expiresAt).toLocaleString()}
                    </p>
                  )}
                </div>
              </div>
              {restriction.kicked && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="px-3 py-1.5 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white font-semibold inline-flex items-center gap-1.5 shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Reload
                </button>
              )}
            </div>
          )}

          {postId ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <Link
                  to="/"
                  onClick={openHomeTab}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] text-xs font-medium hover:border-[#B91C1C]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Back to Home Feed
                </Link>
              </div>

              {singleLoading ? (
                <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 flex flex-col items-center gap-3">
                  <Loader2 className="w-6 h-6 animate-spin text-[#B91C1C]" />
                  <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">Loading post...</p>
                </div>
              ) : !siteConfig.enablePublicFeed ? (
                <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 text-center space-y-2.5">
                  <EyeOff className="w-6 h-6 text-[#B91C1C] dark:text-[#EF4444] mx-auto" />
                  <h2 className="text-base font-semibold">Public feed temporarily hidden</h2>
                  <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                    The administrator has temporarily paused public feed viewing.
                  </p>
                </div>
              ) : effectiveSinglePost ? (
                <PostCard
                  post={effectiveSinglePost}
                  voterId={voterId}
                  isLocalAuthor={Boolean(
                    authorKeyHash && effectiveSinglePost.authorKeyHash === authorKeyHash
                  )}
                  canManage={Boolean(
                    (authorKeyHash && effectiveSinglePost.authorKeyHash === authorKeyHash) ||
                      editablePostIdSet.has(effectiveSinglePost.id)
                  )}
                  isSaved={savedPostIdSet.has(effectiveSinglePost.id)}
                  onToggleSave={handleToggleSavePost}
                  defaultExpandComments={true}
                  settings={moderationSettings}
                  moderationOverlays={moderationOverlays}
                  onTopicClick={handleTopicSelection}
                  onPostUpdated={handlePostUpdated}
                  onPostDeleted={handlePostDeleted}
                  onReportTarget={(target) => setReportTarget(target)}
                />
              ) : (
                <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 text-center space-y-3">
                  <h2 className="text-base font-semibold">Post unavailable</h2>
                  <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                    This post may have been deleted, hidden by moderation, or expired after 30 days.
                  </p>
                  <Link
                    to="/"
                    onClick={openHomeTab}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#B91C1C] text-white text-xs font-semibold"
                  >
                    Return to Home
                  </Link>
                </div>
              )}
            </div>
          ) : (
            <>
              {siteConfig.announcementEnabled && siteConfig.announcementBanner.trim() && (
                <div className="rounded-xl bg-white dark:bg-[#151515] border border-[#B91C1C]/35 px-4 py-3 flex items-start gap-2.5 text-xs text-zinc-800 dark:text-zinc-200">
                  <Megaphone className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444] shrink-0 mt-0.5" />
                  <p className="leading-relaxed">{siteConfig.announcementBanner}</p>
                </div>
              )}

              {/* Home Tab: Search Bar + Top Feed Filter Options */}
              {activeTab === 'home' && siteConfig.enablePublicFeed && (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search posts, names, or #topics..."
                      className="w-full min-h-[44px] rounded-xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] pl-10 pr-4 text-sm text-zinc-900 dark:text-[#F5F5F5] placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#B91C1C]"
                    />
                  </div>

                  <div
                    role="tablist"
                    aria-label="Filter home feed"
                    className="flex flex-wrap items-center gap-1.5 sm:gap-1 p-1.5 sm:p-1 rounded-xl bg-zinc-200/80 dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08]"
                  >
                    {HOME_FILTERS.map((filter) => {
                      const Icon = filter.icon;
                      const active = homeSort === filter.id;
                      return (
                        <button
                          key={filter.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setHomeSort(filter.id)}
                          className={`flex-auto sm:flex-initial justify-center min-h-[36px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-[#B91C1C] text-white shadow-sm'
                              : 'text-zinc-600 dark:text-[#A1A1AA] hover:text-zinc-900 dark:hover:text-white'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{filter.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Tab Views */}
              {activeTab === 'write' ? (
                <div className="space-y-6">
                  {siteConfig.composerNoticeEnabled !== false &&
                    (siteConfig.composerNoticeText || '').trim() && (
                      <div
                        role="note"
                        aria-label="Posting notice"
                        className="rounded-xl bg-white dark:bg-[#151515] border border-[#B91C1C]/35 dark:border-[#EF4444]/35 px-4 py-3 flex items-start gap-2.5 text-xs text-zinc-800 dark:text-zinc-200 shadow-sm"
                      >
                        <Megaphone className="w-4 h-4 text-[#B91C1C] dark:text-[#EF4444] shrink-0 mt-0.5" />
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#B91C1C] dark:text-[#EF4444]">
                            Posting Notice
                          </p>
                          <p className="leading-relaxed whitespace-pre-wrap break-words">
                            {(siteConfig.composerNoticeText || '').trim()}
                          </p>
                        </div>
                      </div>
                    )}

                  {restriction.restricted && !restriction.kicked ? (
                    <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-7 text-center space-y-2">
                      <Ban className="w-6 h-6 text-[#B91C1C] dark:text-[#EF4444] mx-auto" />
                      <h2 className="text-sm font-semibold">Posting restricted</h2>
                      <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                        {restriction.reason || 'Posting is disabled for your current session.'}
                      </p>
                    </div>
                  ) : (
                    <PostComposer
                      settings={moderationSettings}
                      storageConfigured={storageConfigured}
                      inputRef={composerTextareaRef}
                      onPostCreated={(created) => {
                        setPosts((prev) => [created, ...prev]);
                        setMyPosts((prev) => [created, ...prev]);
                        setActivePostsCount((c) => c + 1);
                      }}
                    />
                  )}

                  <section aria-label="Your published posts" className="space-y-3">
                    <div className="flex items-center justify-between px-1">
                      <h2 className="text-sm font-semibold tracking-wide text-zinc-900 dark:text-[#F5F5F5]">
                        Your Posts
                      </h2>
                      <span className="text-xs font-mono-tabular text-zinc-500 dark:text-[#A1A1AA]">
                        {visibleMyPosts.length} {visibleMyPosts.length === 1 ? 'post' : 'posts'}
                      </span>
                    </div>

                    {loadingMyPosts ? (
                      <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-6 flex items-center justify-center gap-2 text-xs text-zinc-500">
                        <Loader2 className="w-4 h-4 animate-spin text-[#B91C1C]" />
                        <span>Loading your posts...</span>
                      </div>
                    ) : visibleMyPosts.length === 0 ? (
                      <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-7 text-center space-y-1.5">
                        <p className="text-sm font-medium">You haven&apos;t published any posts yet.</p>
                        <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                          Posts you publish from this browser appear here so you can edit or delete them anytime.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {visibleMyPosts.map((post) => (
                          <PostCard
                            key={post.id}
                            post={post}
                            voterId={voterId}
                            isLocalAuthor={Boolean(
                              authorKeyHash && post.authorKeyHash === authorKeyHash
                            )}
                            canManage={true}
                            isSaved={savedPostIdSet.has(post.id)}
                            onToggleSave={handleToggleSavePost}
                            settings={moderationSettings}
                            moderationOverlays={moderationOverlays}
                            onTopicClick={handleTopicSelection}
                            onPostUpdated={handlePostUpdated}
                            onPostDeleted={handlePostDeleted}
                            onReportTarget={(target) => setReportTarget(target)}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              ) : activeTab === 'notifications' ? (
                <NotificationsPanel
                  prefs={notifPrefs}
                  permissionState={permissionState}
                  pushStatus={pushStatus}
                  pushBusy={pushBusy}
                  pushMessage={pushMessage}
                  notificationsDisabledByAdmin={!siteConfig.enableNotifications}
                  notifications={notifications}
                  onToggleMaster={handleToggleNotificationsMaster}
                  onUpdatePrefs={handleUpdateNotifPrefs}
                  onRequestPermission={handleRequestNotificationPermission}
                  onMarkRead={handleMarkNotificationRead}
                  onMarkAllRead={handleMarkAllNotificationsRead}
                  onClearAll={handleClearNotifications}
                />
              ) : activeTab === 'community' ? (
                <div className="space-y-4">
                  <CommunityPanels
                    activePostsCount={activePostsCount}
                    posts={displayedPosts}
                    selectedTopic={selectedTopic}
                    retentionDays={siteConfig.postRetentionDays}
                    communityDescription={siteConfig.communityDescription}
                    guidelines={siteConfig.guidelines}
                    onSelectTopic={handleTopicSelection}
                  />
                </div>
              ) : !siteConfig.enablePublicFeed ? (
                <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 text-center space-y-2.5">
                  <EyeOff className="w-6 h-6 text-[#B91C1C] dark:text-[#EF4444] mx-auto" />
                  <h2 className="text-base font-semibold">Public feed temporarily hidden</h2>
                  <p className="text-xs text-zinc-500 dark:text-[#A1A1AA] max-w-sm mx-auto leading-relaxed">
                    The administrator has temporarily paused public feed browsing. Check back shortly.
                  </p>
                </div>
              ) : (
                <>
                  {selectedTopic && (
                    <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-[#B91C1C]/10 border border-[#B91C1C]/30 text-xs">
                      <span>
                        Filtering feed by <strong className="text-[#EF4444]">#{selectedTopic}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedTopic(null)}
                        className="font-semibold text-[#B91C1C] dark:text-[#EF4444] hover:underline"
                      >
                        Clear filter
                      </button>
                    </div>
                  )}

                  {feedError && (
                    <div className="rounded-xl bg-red-50 dark:bg-[#B91C1C]/15 border border-red-200 dark:border-[#EF4444]/30 p-3.5 text-xs text-red-700 dark:text-red-300">
                      {feedError}
                    </div>
                  )}

                  {/* Home Feed Stream */}
                  {(homeSort === 'saved' ? loadingSaved : loadingFeed) ? (
                    <div className="space-y-4" aria-label="Loading feed">
                      {[0, 1, 2].map((i) => (
                        <div
                          key={i}
                          className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-5 space-y-3"
                        >
                          <div className="h-4 w-40 rounded bg-zinc-200 dark:bg-[#202020] animate-pulse" />
                          <div className="h-4 w-full rounded bg-zinc-200 dark:bg-[#202020] animate-pulse" />
                          <div className="h-4 w-4/5 rounded bg-zinc-200 dark:bg-[#202020] animate-pulse" />
                          <div className="h-8 w-52 rounded bg-zinc-200 dark:bg-[#202020] animate-pulse pt-2" />
                        </div>
                      ))}
                    </div>
                  ) : displayedPosts.length === 0 ? (
                    <div className="rounded-2xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] p-8 text-center space-y-3">
                      <p className="text-sm font-medium">
                        {homeSort === 'saved'
                          ? 'No saved posts yet.'
                          : 'No posts match your view yet.'}
                      </p>
                      <p className="text-xs text-zinc-500 dark:text-[#A1A1AA]">
                        {homeSort === 'saved'
                          ? 'Tap the bookmark icon on any post to save it here on this device.'
                          : searchQuery || selectedTopic
                            ? 'Try clearing your search or topic filter.'
                            : 'Switch to Write a Post to publish the first post.'}
                      </p>
                      {homeSort !== 'saved' && !searchQuery && !selectedTopic && siteConfig.postingEnabled && (
                        <button
                          type="button"
                          onClick={openWriteTab}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold"
                        >
                          <PenSquare className="w-3.5 h-3.5" />
                          Write a Post
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {displayedPosts.map((post) => (
                        <PostCard
                          key={post.id}
                          post={post}
                          voterId={voterId}
                          isLocalAuthor={Boolean(
                            authorKeyHash && post.authorKeyHash === authorKeyHash
                          )}
                          canManage={Boolean(
                            (authorKeyHash && post.authorKeyHash === authorKeyHash) ||
                              editablePostIdSet.has(post.id)
                          )}
                          isSaved={savedPostIdSet.has(post.id)}
                          onToggleSave={handleToggleSavePost}
                          commentPreview={commentPreviews[post.id] || null}
                          settings={moderationSettings}
                          moderationOverlays={moderationOverlays}
                          onTopicClick={handleTopicSelection}
                          onPostUpdated={handlePostUpdated}
                          onPostDeleted={handlePostDeleted}
                          onReportTarget={(target) => setReportTarget(target)}
                        />
                      ))}

                      {homeSort !== 'saved' && hasMore && !searchQuery && !selectedTopic && (
                        <div className="flex justify-center pt-2">
                          <button
                            type="button"
                            onClick={handleLoadMore}
                            disabled={loadingMore}
                            className="min-h-[44px] px-6 rounded-xl bg-white dark:bg-[#151515] border border-zinc-200 dark:border-white/[0.08] hover:border-[#B91C1C] text-xs font-semibold inline-flex items-center gap-2 transition-colors"
                          >
                            {loadingMore && <Loader2 className="w-4 h-4 animate-spin text-[#EF4444]" />}
                            <span>{loadingMore ? 'Loading more...' : 'Load Older Posts'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </main>

        {/* Desktop Right Sidebar */}
        <aside className="hidden xl:block w-80 shrink-0 sticky top-6">
          <CommunityPanels
            activePostsCount={activePostsCount}
            posts={displayedPosts}
            selectedTopic={selectedTopic}
            retentionDays={siteConfig.postRetentionDays}
            communityDescription={siteConfig.communityDescription}
            guidelines={siteConfig.guidelines}
            onSelectTopic={handleTopicSelection}
          />
        </aside>
      </div>

      {/* Mobile Bottom Navigation (Home, Write a Post, Community) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-[56px] bg-white/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-t border-zinc-200 dark:border-white/[0.08] grid grid-cols-3 items-center"
      >
        <button
          type="button"
          onClick={openHomeTab}
          className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
            !postId && activeTab === 'home'
              ? 'text-[#B91C1C] dark:text-[#EF4444]'
              : 'text-zinc-500 dark:text-[#A1A1AA]'
          }`}
        >
          <Home className="w-5 h-5" />
          <span>Home</span>
        </button>

        <button
          type="button"
          onClick={openWriteTab}
          className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
            !postId && activeTab === 'write'
              ? 'text-[#B91C1C] dark:text-[#EF4444]'
              : 'text-zinc-500 dark:text-[#A1A1AA]'
          }`}
        >
          <PenSquare
            className={`w-5 h-5 ${
              !postId && activeTab === 'write'
                ? 'text-[#B91C1C] dark:text-[#EF4444]'
                : 'text-[#B91C1C] dark:text-[#EF4444]'
            }`}
          />
          <span className="whitespace-nowrap">Write a Post</span>
        </button>

        <button
          type="button"
          onClick={openCommunityTab}
          className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
            !postId && activeTab === 'community'
              ? 'text-[#B91C1C] dark:text-[#EF4444]'
              : 'text-zinc-500 dark:text-[#A1A1AA]'
          }`}
        >
          <Users className="w-5 h-5" />
          <span>Community</span>
        </button>
      </nav>

      {/* Report Modal */}
      <ReportModal target={reportTarget} onClose={() => setReportTarget(null)} />

      {/* First-Time Visitor Welcome Modal */}
      {showWelcome && (
        <WelcomeModal
          siteName={siteConfig.siteName}
          logoUrl={siteConfig.logoUrl}
          onContinue={handleWelcomeContinue}
        />
      )}
    </div>
  );
}
