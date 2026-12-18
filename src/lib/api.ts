import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  getAuthorKeyHash,
  getOrCreateAuthorSecret,
  getOrCreateVisitorId,
} from './identity';
import { recordNewOwnPostBaseline, removeOwnPostBaseline } from './notifications';
import {
  computeLegacyBaselineViews,
  isValidIanaTimeZone,
  isValidScheduleTime,
  normalizeScheduleDays,
  resolveTotalPostViews,
} from './viewsAndSchedule';
import type {
  CommentItem,
  CommentPreview,
  FeedSort,
  ModerationOverlays,
  ModerationSettings,
  Post,
  PostPoll,
  PostType,
  ReactionType,
  ReportReason,
  SiteConfig,
  VisitorRestrictionState,
} from '../types';

const EPOCH_FLOOR = Timestamp.fromDate(new Date('2020-01-01T00:00:00Z'));

export const EMPTY_MODERATION_OVERLAYS: ModerationOverlays = {
  hiddenPostIds: [],
  deletedPostIds: [],
  pinnedPostIds: [],
  featuredPostIds: [],
  officialPostIds: [],
  editedPosts: {},
  editedTopics: {},
  postBoosts: {},
  postPolls: {},
  hiddenCommentIds: [],
  deletedCommentIds: [],
};

export const DEFAULT_MODERATION_SETTINGS: ModerationSettings = {
  postingEnabled: true,
  enableTextPosts: true,
  enableImagePosts: true,
  enableComments: true,
  enableReplies: true,
  enableLikes: true,
  enableDislikes: true,
  enableViews: true,
  enableNotifications: true,
  enablePublicFeed: true,
  enableReporting: true,
  enableNewVisitorInteractions: true,
  maxPostLength: 2000,
  maxImagesPerPost: 3,
  postRetentionDays: 30,
  blockedKeywords: [],
};

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  maintenanceMode: false,
  maintenanceSource: 'none',
  maintenanceMessage:
    'Dark Monastalks is temporarily down for scheduled maintenance. Check back shortly.',
  maintenanceEta: null,
  maintenanceScheduleEnabled: false,
  maintenanceScheduleDays: [0, 1, 2, 3, 4, 5, 6],
  maintenanceScheduleStartTime: '00:00',
  maintenanceScheduleEndTime: '06:00',
  maintenanceScheduleTimezone: 'UTC',
  siteName: 'DARK MONASTALKS',
  siteSubtitle: 'SINCE 2026',
  logoUrl: '/assets/aistudio/logo.webp',
  communityDescription:
    'An anonymous confession and campus discussion wall. Speak freely without an account.',
  announcementEnabled: false,
  announcementBanner: '',
  announcementStartAt: null,
  announcementEndAt: null,
  composerNoticeEnabled: true,
  composerNoticeText:
    'Speak freely, stay respectful, and never share private details, phone numbers, or personal addresses.',
  enableTextPosts: true,
  enableImagePosts: true,
  enableComments: true,
  enableReplies: true,
  enableLikes: true,
  enableDislikes: true,
  enableViews: true,
  enableNotifications: true,
  enablePublicFeed: true,
  enableReporting: true,
  enableNewVisitorInteractions: true,
  postingEnabled: true,
  maxPostLength: 2000,
  maxImagesPerPost: 3,
  postRetentionDays: 30,
  guidelines: [
    'No harassment, threats, hate speech, or targeted bullying.',
    'Never share private personal details, addresses, or phone numbers.',
    'Text-only posts stay permanently; photo posts purge after 30 days.',
    'Rate limits and server logs protect against spam and abuse.',
  ],
  updatedAt: null,
};

function inferPostType(d: DocumentData, images: string[], content: string): PostType {
  if (d.postType === 'text' || d.postType === 'photo' || d.postType === 'text_photo') {
    return d.postType;
  }
  if (images.length === 0) return 'text';
  return content.trim().length > 0 ? 'text_photo' : 'photo';
}

function mapPostData(id: string, d: DocumentData): Post {
  const images = Array.isArray(d.images) ? d.images.map(String) : [];
  const content = String(d.content || '');
  const postType = inferPostType(d, images, content);
  const hasExpiry =
    typeof d.hasExpiry === 'boolean' ? d.hasExpiry : postType !== 'text';
  const expiresAt =
    hasExpiry && d.expiresAt instanceof Timestamp ? d.expiresAt.toDate() : null;

  return {
    id,
    postType,
    hasExpiry,
    authorAlias: String(d.authorAlias || 'Anonymous'),
    authorKeyHash: typeof d.authorKeyHash === 'string' ? d.authorKeyHash : undefined,
    isEdited: Boolean(d.isEdited),
    editedAt: d.editedAt instanceof Timestamp ? d.editedAt.toDate() : null,
    isPinned: Boolean(d.isPinned),
    pinnedAt: d.pinnedAt instanceof Timestamp ? d.pinnedAt.toDate() : null,
    content,
    images,
    imageKeys: Array.isArray(d.imageKeys) ? d.imageKeys.map(String) : [],
    topics: Array.isArray(d.topics) ? d.topics.map(String) : [],
    likesCount: Number(d.likesCount || 0),
    dislikesCount: Number(d.dislikesCount || 0),
    commentsCount: Number(d.commentsCount || 0),
    viewsCount: undefined,
    engagementScore: Number(d.engagementScore || 0),
    status: d.status === 'removed' ? 'removed' : 'active',
    createdAt: d.createdAt instanceof Timestamp ? d.createdAt.toDate() : new Date(),
    expiresAt,
  };
}

function isPostVisibleInFeed(post: Post, nowMs: number): boolean {
  if (post.status !== 'active') return false;
  if (!post.hasExpiry) return true; // Text-only posts remain permanently
  if (!post.expiresAt) return false;
  return post.expiresAt.getTime() > nowMs; // Immediately hide expired photo posts
}

function mapCommentDoc(snap: QueryDocumentSnapshot<DocumentData>): CommentItem {
  const d = snap.data();
  return {
    id: snap.id,
    postId: String(d.postId || ''),
    parentCommentId: String(d.parentCommentId || ''),
    authorAlias: String(d.authorAlias || 'Silent Mind #000'),
    content: String(d.content || ''),
    isRemoved: Boolean(d.isRemoved),
    createdAt: d.createdAt instanceof Timestamp ? d.createdAt.toDate() : new Date(),
    expiresAt: d.expiresAt instanceof Timestamp ? d.expiresAt.toDate() : null,
  };
}

// ---------------------------------------------------------------------------
// Backend Session & Validation Helpers
// ---------------------------------------------------------------------------
async function parseJsonSafely<T>(res: Response): Promise<T | null> {
  try {
    const text = await res.text();
    if (!text) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function getReadableErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const raw = err.message || fallback;
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed.error) return parsed.error;
  } catch {
    // not JSON
  }
  return raw;
}

export async function fetchServerHealth(): Promise<{
  ok: boolean;
  storageConfigured: boolean;
  maxImageBytes: number;
}> {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) {
      return { ok: false, storageConfigured: false, maxImageBytes: 250 * 1024 };
    }
    const data = await parseJsonSafely<{
      ok: boolean;
      storageConfigured: boolean;
      maxImageBytes: number;
    }>(res);
    return data || { ok: false, storageConfigured: false, maxImageBytes: 250 * 1024 };
  } catch {
    return { ok: false, storageConfigured: false, maxImageBytes: 250 * 1024 };
  }
}

export async function ensureVoterId(): Promise<string> {
  try {
    const res = await fetch('/api/session/voter', { credentials: 'include' });
    if (res.ok) {
      const data = await parseJsonSafely<{ voterId?: string }>(res);
      if (data?.voterId) return data.voterId;
    }
  } catch {
    // Fallback below if network momentarily interrupted
  }
  const key = 'dm_voter_fallback';
  let local = localStorage.getItem(key);
  if (!local) {
    local = `dm_v_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    localStorage.setItem(key, local);
  }
  return local;
}

export async function validateContentOnServer(params: {
  kind: 'post' | 'comment';
  content: string;
  authorAlias?: string;
  images?: string[];
  maxLength?: number;
  isEdit?: boolean;
  isReply?: boolean;
}): Promise<{ sanitized: string; topics: string[] }> {
  const visitorId = getOrCreateVisitorId();
  const authorKeyHash = await getAuthorKeyHash().catch(() => '');
  const res = await fetch('/api/content/validate', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...params, visitorId, authorKeyHash }),
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    sanitized?: string;
    topics?: string[];
    error?: string;
  }>(res);
  if (!res.ok || !data?.ok) {
    throw new Error(
      data?.error || `Server validation failed (${res.status}). Ensure API routes are deployed.`
    );
  }
  return {
    sanitized: data.sanitized || '',
    topics: Array.isArray(data.topics) ? data.topics : [],
  };
}

// ---------------------------------------------------------------------------
// Unified Feed Queries (Most Relevant, Newest, Popular, Most Liked, Most Commented)
// ---------------------------------------------------------------------------
function computeRelevanceScore(post: Post, nowMs: number): number {
  const ageHours = Math.max(0, (nowMs - post.createdAt.getTime()) / (1000 * 60 * 60));
  const engagement =
    post.likesCount * 2.5 + post.commentsCount * 3.5 + post.dislikesCount * 0.4;
  const freshnessBoost = ageHours < 6 ? 2.5 : ageHours < 24 ? 1.0 : 0;
  return (engagement + 1.5 + freshnessBoost) / Math.pow(ageHours + 2, 1.25);
}

export async function fetchPostsPage(params: {
  sort: FeedSort;
  lastDoc?: QueryDocumentSnapshot<DocumentData> | null;
  pageSize?: number;
}): Promise<{
  posts: Post[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}> {
  const pageSize = params.pageSize || 12;
  const colRef = collection(db, 'posts');

  try {
    if (params.sort === 'relevant' && !params.lastDoc) {
      const recentQ = query(
        colRef,
        where('createdAt', '>=', EPOCH_FLOOR),
        orderBy('createdAt', 'desc'),
        limit(24)
      );
      const engagedQ = query(
        colRef,
        where('engagementScore', '>=', 0),
        orderBy('engagementScore', 'desc'),
        limit(24)
      );

      const [recentSnap, engagedSnap] = await Promise.all([
        getDocs(recentQ),
        getDocs(engagedQ),
      ]);

      const nowMs = Date.now();
      const merged = new Map<string, Post>();
      for (const docSnap of [...recentSnap.docs, ...engagedSnap.docs]) {
        if (!merged.has(docSnap.id)) {
          const mapped = mapPostData(docSnap.id, docSnap.data());
          if (isPostVisibleInFeed(mapped, nowMs)) {
            merged.set(docSnap.id, mapped);
          }
        }
      }

      const posts = Array.from(merged.values()).sort(
        (a, b) => computeRelevanceScore(b, nowMs) - computeRelevanceScore(a, nowMs)
      );

      return {
        posts,
        lastDoc:
          recentSnap.docs.length > 0 ? recentSnap.docs[recentSnap.docs.length - 1] : null,
        hasMore: recentSnap.docs.length === 24,
      };
    }

    const baseQuery =
      params.sort === 'popular'
        ? query(
            colRef,
            where('engagementScore', '>=', 0),
            orderBy('engagementScore', 'desc'),
            ...(params.lastDoc ? [startAfter(params.lastDoc)] : []),
            limit(pageSize)
          )
        : params.sort === 'most_liked'
          ? query(
              colRef,
              where('likesCount', '>=', 0),
              orderBy('likesCount', 'desc'),
              ...(params.lastDoc ? [startAfter(params.lastDoc)] : []),
              limit(pageSize)
            )
          : params.sort === 'most_commented'
            ? query(
                colRef,
                where('commentsCount', '>=', 0),
                orderBy('commentsCount', 'desc'),
                ...(params.lastDoc ? [startAfter(params.lastDoc)] : []),
                limit(pageSize)
              )
            : query(
                colRef,
                where('createdAt', '>=', EPOCH_FLOOR),
                orderBy('createdAt', 'desc'),
                ...(params.lastDoc ? [startAfter(params.lastDoc)] : []),
                limit(pageSize)
              );

    const snap = await getDocs(baseQuery);
    const nowMs = Date.now();
    const posts = snap.docs
      .map((s) => mapPostData(s.id, s.data()))
      .filter((p) => isPostVisibleInFeed(p, nowMs));

    return {
      posts,
      lastDoc: snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null,
      hasMore: snap.docs.length === pageSize,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'posts');
  }
}

export async function fetchSinglePost(postId: string): Promise<Post | null> {
  const path = `posts/${postId}`;
  try {
    const snap = await getDoc(doc(db, 'posts', postId));
    if (!snap.exists()) return null;
    const post = mapPostData(snap.id, snap.data());
    if (!isPostVisibleInFeed(post, Date.now())) {
      return null;
    }
    return post;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fetchMyPosts(authorKeyHash: string): Promise<Post[]> {
  if (!authorKeyHash) return [];
  try {
    const q = query(
      collection(db, 'posts'),
      where('authorKeyHash', '==', authorKeyHash),
      limit(50)
    );
    const snap = await getDocs(q);
    const nowMs = Date.now();
    return snap.docs
      .map((s) => mapPostData(s.id, s.data()))
      .filter((p) => isPostVisibleInFeed(p, nowMs))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'posts');
  }
}

export async function createPost(params: {
  authorAlias: string;
  content: string;
  images: string[];
  imageKeys: string[];
  topics: string[];
  retentionDays?: number;
}): Promise<Post> {
  const postRef = doc(collection(db, 'posts'));
  const hasImages = params.images.length > 0;
  const hasText = params.content.trim().length > 0;
  const postType: PostType = !hasImages ? 'text' : hasText ? 'text_photo' : 'photo';
  const hasExpiry = hasImages;
  const authorKeyHash = await getAuthorKeyHash();
  const cleanAlias = params.authorAlias.trim().slice(0, 48) || 'Anonymous';

  const retentionMs = Math.min(30, Math.max(1, params.retentionDays || 30)) * 24 * 60 * 60 * 1000;
  const expiresDate = hasExpiry ? new Date(Date.now() + retentionMs) : null;

  try {
    await setDoc(postRef, {
      postType,
      hasExpiry,
      authorAlias: cleanAlias,
      authorKeyHash,
      isEdited: false,
      editedAt: null,
      isPinned: false,
      pinnedAt: null,
      content: params.content,
      images: params.images,
      imageKeys: params.imageKeys,
      topics: params.topics,
      likesCount: 0,
      dislikesCount: 0,
      commentsCount: 0,
      engagementScore: 0,
      status: 'active',
      createdAt: serverTimestamp(),
      expiresAt: expiresDate ? Timestamp.fromDate(expiresDate) : null,
    });

    recordNewOwnPostBaseline(postRef.id);

    return {
      id: postRef.id,
      postType,
      hasExpiry,
      authorAlias: cleanAlias,
      authorKeyHash,
      isEdited: false,
      editedAt: null,
      isPinned: false,
      pinnedAt: null,
      content: params.content,
      images: params.images,
      imageKeys: params.imageKeys,
      topics: params.topics,
      likesCount: 0,
      dislikesCount: 0,
      commentsCount: 0,
      engagementScore: 0,
      status: 'active',
      createdAt: new Date(),
      expiresAt: expiresDate,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `posts/${postRef.id}`);
  }
}

export async function editOwnPost(params: {
  post: Post;
  nextContent: string;
  nextTopics: string[];
}): Promise<Post> {
  const authorSecret = getOrCreateAuthorSecret();
  const hasImages = params.post.images.length > 0;
  const hasText = params.nextContent.trim().length > 0;
  const nextPostType: PostType = !hasImages ? 'text' : hasText ? 'text_photo' : 'photo';

  const postRef = doc(db, 'posts', params.post.id);
  const proofRef = doc(db, 'posts', params.post.id, 'ownership', 'proof');

  try {
    const batch = writeBatch(db);
    batch.set(proofRef, {
      secret: authorSecret,
      ts: serverTimestamp(),
    });
    batch.update(postRef, {
      content: params.nextContent,
      topics: params.nextTopics,
      postType: nextPostType,
      isEdited: true,
      editedAt: serverTimestamp(),
    });
    await batch.commit();

    return {
      ...params.post,
      content: params.nextContent,
      topics: params.nextTopics,
      postType: nextPostType,
      isEdited: true,
      editedAt: new Date(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `posts/${params.post.id}`);
  }
}

export async function deleteOwnPost(post: Post): Promise<void> {
  const authorSecret = getOrCreateAuthorSecret();

  if (post.imageKeys.length > 0) {
    try {
      await fetch('/api/posts/delete-media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          postId: post.id,
          authorSecret,
          imageKeys: post.imageKeys,
        }),
      });
    } catch {
      // Best-effort storage cleanup; still delete the Firestore post record
    }
  }

  const postRef = doc(db, 'posts', post.id);
  const proofRef = doc(db, 'posts', post.id, 'ownership', 'proof');

  try {
    const batch = writeBatch(db);
    batch.set(proofRef, {
      secret: authorSecret,
      ts: serverTimestamp(),
    });
    batch.delete(postRef);
    await batch.commit();
    removeOwnPostBaseline(post.id);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `posts/${post.id}`);
  }
}

export async function findUnavailablePostIds(postIds: string[]): Promise<Set<string>> {
  const uniqueIds = Array.from(new Set(postIds.filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id))));
  const unavailable = new Set<string>();
  if (uniqueIds.length === 0) return unavailable;

  const nowMs = Date.now();
  await Promise.all(
    uniqueIds.map(async (id) => {
      try {
        const snap = await getDoc(doc(db, 'posts', id));
        if (!snap.exists()) {
          unavailable.add(id);
          return;
        }
        const post = mapPostData(snap.id, snap.data());
        if (!isPostVisibleInFeed(post, nowMs)) {
          unavailable.add(id);
        }
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code)
            : '';
        if (code.includes('permission-denied') || code.includes('not-found')) {
          unavailable.add(id);
        }
      }
    })
  );

  return unavailable;
}

// ---------------------------------------------------------------------------
// Reactions (Server-Validated + Atomic Firestore Batch)
// ---------------------------------------------------------------------------
export async function fetchUserReaction(
  postId: string,
  voterId: string
): Promise<ReactionType | null> {
  const path = `posts/${postId}/reactions/${voterId}`;
  try {
    const snap = await getDoc(doc(db, 'posts', postId, 'reactions', voterId));
    if (!snap.exists()) return null;
    const t = snap.data()?.type;
    return t === 'like' || t === 'dislike' ? t : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function togglePostReaction(params: {
  postId: string;
  voterId: string;
  currentReaction: ReactionType | null;
  clickedReaction: ReactionType;
}): Promise<{
  nextReaction: ReactionType | null;
  likesDelta: number;
  dislikesDelta: number;
}> {
  const nextReaction: ReactionType | null =
    params.currentReaction === params.clickedReaction ? null : params.clickedReaction;

  const visitorId = getOrCreateVisitorId();
  const valRes = await fetch('/api/reactions/validate', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      postId: params.postId,
      voterId: params.voterId,
      visitorId,
      nextType: nextReaction ?? 'none',
    }),
  });

  const valData = await parseJsonSafely<{ ok?: boolean; voterId?: string; error?: string }>(valRes);
  if (!valRes.ok || !valData?.ok) {
    throw new Error(
      valData?.error || `Reaction validation failed (${valRes.status}). Ensure API routes are deployed.`
    );
  }

  const effectiveVoterId = valData.voterId || params.voterId;
  const likesDelta =
    (nextReaction === 'like' ? 1 : 0) - (params.currentReaction === 'like' ? 1 : 0);
  const dislikesDelta =
    (nextReaction === 'dislike' ? 1 : 0) - (params.currentReaction === 'dislike' ? 1 : 0);
  const scoreDelta = likesDelta * 2 + dislikesDelta;

  const postRef = doc(db, 'posts', params.postId);
  const reactionRef = doc(db, 'posts', params.postId, 'reactions', effectiveVoterId);

  try {
    const batch = writeBatch(db);
    if (nextReaction === null) {
      batch.delete(reactionRef);
    } else {
      batch.set(reactionRef, {
        type: nextReaction,
        updatedAt: serverTimestamp(),
      });
    }
    batch.update(postRef, {
      likesCount: increment(likesDelta),
      dislikesCount: increment(dislikesDelta),
      engagementScore: increment(scoreDelta),
    });
    await batch.commit();
    return { nextReaction, likesDelta, dislikesDelta };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `posts/${params.postId}/reactions`);
  }
}

// ---------------------------------------------------------------------------
// Comments & Threaded Replies
// ---------------------------------------------------------------------------
export async function fetchPostComments(postId: string): Promise<CommentItem[]> {
  const path = `posts/${postId}/comments`;
  try {
    const q = query(
      collection(db, 'posts', postId, 'comments'),
      where('createdAt', '>=', EPOCH_FLOOR),
      orderBy('createdAt', 'asc'),
      limit(150)
    );
    const snap = await getDocs(q);
    return snap.docs.map(mapCommentDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createComment(params: {
  postId: string;
  parentCommentId: string;
  authorAlias: string;
  content: string;
  postExpiresAt: Date | null;
}): Promise<CommentItem> {
  const commentRef = doc(collection(db, 'posts', params.postId, 'comments'));
  const postRef = doc(db, 'posts', params.postId);

  try {
    const batch = writeBatch(db);
    batch.set(commentRef, {
      postId: params.postId,
      parentCommentId: params.parentCommentId,
      authorAlias: params.authorAlias,
      content: params.content,
      isRemoved: false,
      createdAt: serverTimestamp(),
      expiresAt: params.postExpiresAt ? Timestamp.fromDate(params.postExpiresAt) : null,
    });
    batch.update(postRef, {
      commentsCount: increment(1),
      engagementScore: increment(3),
    });
    await batch.commit();

    return {
      id: commentRef.id,
      postId: params.postId,
      parentCommentId: params.parentCommentId,
      authorAlias: params.authorAlias,
      content: params.content,
      isRemoved: false,
      createdAt: new Date(),
      expiresAt: params.postExpiresAt,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `posts/${params.postId}/comments/${commentRef.id}`);
  }
}

// ---------------------------------------------------------------------------
// Abuse Reporting
// ---------------------------------------------------------------------------
export async function submitReport(params: {
  targetType: 'post' | 'comment';
  targetId: string;
  postId: string;
  reason: ReportReason;
  details: string;
  targetSnapshot?: string;
  targetAuthorAlias?: string;
}): Promise<void> {
  const visitorId = getOrCreateVisitorId();
  const res = await fetch('/api/reports', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...params, visitorId }),
  });
  const data = await parseJsonSafely<{ ok?: boolean; error?: string }>(res);
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'Unable to submit report right now.');
  }
}

// ---------------------------------------------------------------------------
// Community Statistics & Live Visitor Presence
// ---------------------------------------------------------------------------
export async function heartbeatVisitorPresence(
  visitorId: string,
  maxSessionSec?: number
): Promise<VisitorRestrictionState> {
  if (!visitorId) return { restricted: false };
  const safeMaxSec =
    typeof maxSessionSec === 'number' && Number.isFinite(maxSessionSec)
      ? Math.min(86400, Math.max(0, Math.floor(maxSessionSec)))
      : undefined;

  let restriction: VisitorRestrictionState = { restricted: false };
  try {
    const authorKeyHash = await getAuthorKeyHash().catch(() => '');
    const res = await fetch('/api/session/heartbeat', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId, authorKeyHash, maxSessionSec: safeMaxSec }),
    });
    const data = await parseJsonSafely<{ restriction?: VisitorRestrictionState }>(res);
    if (data?.restriction) {
      restriction = data.restriction;
    }
  } catch {
    // non-blocking
  }

  const ref = doc(db, 'visitors', visitorId);
  try {
    await updateDoc(
      ref,
      safeMaxSec !== undefined
        ? { lastSeen: serverTimestamp(), maxSessionSec: safeMaxSec }
        : { lastSeen: serverTimestamp() }
    );
  } catch {
    try {
      await setDoc(ref, {
        visitorId,
        firstSeen: serverTimestamp(),
        lastSeen: serverTimestamp(),
        ...(safeMaxSec !== undefined ? { maxSessionSec: safeMaxSec } : {}),
      });
    } catch {
      try {
        await updateDoc(ref, { lastSeen: serverTimestamp() });
      } catch {
        try {
          await setDoc(ref, {
            visitorId,
            firstSeen: serverTimestamp(),
            lastSeen: serverTimestamp(),
          });
        } catch {
          // Non-critical background presence update
        }
      }
    }
  }

  return restriction;
}

export async function fetchCommunityStats(): Promise<{
  activePostsCount: number;
}> {
  try {
    const postsQuery = query(collection(db, 'posts'), where('createdAt', '>=', EPOCH_FLOOR));
    const postsSnap = await getCountFromServer(postsQuery);
    return {
      activePostsCount: postsSnap.data().count,
    };
  } catch {
    return { activePostsCount: 0 };
  }
}

// ---------------------------------------------------------------------------
// Public Site Configuration & Centralized Moderation Overlays
// ---------------------------------------------------------------------------
function mapSiteConfigData(d: Record<string, unknown> | undefined): SiteConfig {
  if (!d) return { ...DEFAULT_SITE_CONFIG };
  return {
    maintenanceMode: Boolean(d.maintenanceMode),
    maintenanceSource:
      d.maintenanceSource === 'manual' || d.maintenanceSource === 'scheduled'
        ? d.maintenanceSource
        : Boolean(d.maintenanceMode)
          ? 'manual'
          : 'none',
    maintenanceMessage:
      typeof d.maintenanceMessage === 'string' && d.maintenanceMessage.trim()
        ? d.maintenanceMessage.trim()
        : DEFAULT_SITE_CONFIG.maintenanceMessage,
    maintenanceEta: typeof d.maintenanceEta === 'string' ? d.maintenanceEta : null,
    maintenanceScheduleEnabled: Boolean(d.maintenanceScheduleEnabled),
    maintenanceScheduleDays:
      d.maintenanceScheduleDays !== undefined
        ? normalizeScheduleDays(d.maintenanceScheduleDays)
        : DEFAULT_SITE_CONFIG.maintenanceScheduleDays,
    maintenanceScheduleStartTime: isValidScheduleTime(d.maintenanceScheduleStartTime)
      ? d.maintenanceScheduleStartTime.trim()
      : DEFAULT_SITE_CONFIG.maintenanceScheduleStartTime,
    maintenanceScheduleEndTime: isValidScheduleTime(d.maintenanceScheduleEndTime)
      ? d.maintenanceScheduleEndTime.trim()
      : DEFAULT_SITE_CONFIG.maintenanceScheduleEndTime,
    maintenanceScheduleTimezone: isValidIanaTimeZone(d.maintenanceScheduleTimezone)
      ? d.maintenanceScheduleTimezone.trim()
      : DEFAULT_SITE_CONFIG.maintenanceScheduleTimezone,
    siteName:
      typeof d.siteName === 'string' && d.siteName.trim()
        ? d.siteName.trim()
        : DEFAULT_SITE_CONFIG.siteName,
    siteSubtitle:
      typeof d.siteSubtitle === 'string'
        ? d.siteSubtitle.trim()
        : DEFAULT_SITE_CONFIG.siteSubtitle,
    logoUrl:
      typeof d.logoUrl === 'string' && (d.logoUrl.startsWith('/') || d.logoUrl.startsWith('https://'))
        ? d.logoUrl
        : DEFAULT_SITE_CONFIG.logoUrl,
    communityDescription:
      typeof d.communityDescription === 'string'
        ? d.communityDescription
        : DEFAULT_SITE_CONFIG.communityDescription,
    announcementEnabled:
      d.announcementEnabled === undefined
        ? typeof d.announcementBanner === 'string' && d.announcementBanner.trim().length > 0
        : Boolean(d.announcementEnabled),
    announcementBanner: typeof d.announcementBanner === 'string' ? d.announcementBanner : '',
    announcementStartAt:
      typeof d.announcementStartAt === 'string' ? d.announcementStartAt : null,
    announcementEndAt: typeof d.announcementEndAt === 'string' ? d.announcementEndAt : null,
    composerNoticeEnabled:
      d.composerNoticeEnabled === undefined ? true : Boolean(d.composerNoticeEnabled),
    composerNoticeText:
      typeof d.composerNoticeText === 'string'
        ? d.composerNoticeText
        : DEFAULT_SITE_CONFIG.composerNoticeText,
    enableTextPosts: d.enableTextPosts === undefined ? true : Boolean(d.enableTextPosts),
    enableImagePosts: d.enableImagePosts === undefined ? true : Boolean(d.enableImagePosts),
    enableComments: d.enableComments === undefined ? true : Boolean(d.enableComments),
    enableReplies: d.enableReplies === undefined ? true : Boolean(d.enableReplies),
    enableLikes: d.enableLikes === undefined ? true : Boolean(d.enableLikes),
    enableDislikes: d.enableDislikes === undefined ? true : Boolean(d.enableDislikes),
    enableViews: d.enableViews === undefined ? true : Boolean(d.enableViews),
    enableNotifications:
      d.enableNotifications === undefined ? true : Boolean(d.enableNotifications),
    enablePublicFeed: d.enablePublicFeed === undefined ? true : Boolean(d.enablePublicFeed),
    enableReporting: d.enableReporting === undefined ? true : Boolean(d.enableReporting),
    enableNewVisitorInteractions:
      d.enableNewVisitorInteractions === undefined
        ? true
        : Boolean(d.enableNewVisitorInteractions),
    postingEnabled: d.postingEnabled === undefined ? true : Boolean(d.postingEnabled),
    maxPostLength: Number(d.maxPostLength) || DEFAULT_SITE_CONFIG.maxPostLength,
    maxImagesPerPost:
      d.maxImagesPerPost === undefined
        ? DEFAULT_SITE_CONFIG.maxImagesPerPost
        : Number(d.maxImagesPerPost),
    postRetentionDays: Number(d.postRetentionDays) || DEFAULT_SITE_CONFIG.postRetentionDays,
    guidelines:
      Array.isArray(d.guidelines) && d.guidelines.length > 0
        ? d.guidelines.map(String)
        : DEFAULT_SITE_CONFIG.guidelines,
    updatedAt:
      d.updatedAt instanceof Timestamp
        ? d.updatedAt.toDate()
        : typeof d.updatedAt === 'string'
          ? new Date(d.updatedAt)
          : null,
  };
}

export async function fetchPublicRuntimeConfig(): Promise<{
  config: SiteConfig;
  moderationOverlays: ModerationOverlays;
  restriction: VisitorRestrictionState;
  editablePostIds: string[];
}> {
  try {
    const visitorId = getOrCreateVisitorId();
    const res = await fetch(
      `/api/public/config?visitorId=${encodeURIComponent(visitorId)}`,
      { credentials: 'include' }
    );
    if (res.ok) {
      const data = await parseJsonSafely<{
        ok?: boolean;
        config?: Record<string, unknown>;
        editablePostIds?: string[];
        moderationOverlays?: ModerationOverlays;
        restriction?: VisitorRestrictionState;
      }>(res);
      if (data?.ok && data.config) {
        return {
          config: mapSiteConfigData(data.config),
          moderationOverlays: data.moderationOverlays || { ...EMPTY_MODERATION_OVERLAYS },
          restriction: data.restriction || { restricted: false },
          editablePostIds: Array.isArray(data.editablePostIds) ? data.editablePostIds : [],
        };
      }
    }
  } catch {
    // Fall back below if network fails
  }

  return {
    config: await fetchSiteConfig(),
    moderationOverlays: { ...EMPTY_MODERATION_OVERLAYS },
    restriction: { restricted: false },
    editablePostIds: [],
  };
}

export async function fetchSiteConfig(): Promise<SiteConfig> {
  try {
    const snap = await getDoc(doc(db, 'siteConfig', 'public'));
    if (!snap.exists()) return { ...DEFAULT_SITE_CONFIG };
    return mapSiteConfigData(snap.data());
  } catch {
    return { ...DEFAULT_SITE_CONFIG };
  }
}

export function applyModerationOverlaysToPosts(
  posts: Post[],
  overlays: ModerationOverlays
): Post[] {
  const hiddenSet = new Set(overlays.hiddenPostIds);
  const deletedSet = new Set(overlays.deletedPostIds);
  const pinnedSet = new Set(overlays.pinnedPostIds);
  const featuredSet = new Set(overlays.featuredPostIds);
  const officialSet = new Set(overlays.officialPostIds || []);
  const editedTopicsMap = overlays.editedTopics || {};
  const boosts = overlays.postBoosts || {};
  const polls = overlays.postPolls || {};

  return posts
    .filter((p) => !hiddenSet.has(p.id) && !deletedSet.has(p.id))
    .map((p) => {
      const edited = overlays.editedPosts[p.id];
      const boost = boosts[p.id];
      const overlayTopics = editedTopicsMap[p.id];
      const poll = polls[p.id] ?? p.poll ?? null;
      return {
        ...p,
        isPinned: pinnedSet.has(p.id) || Boolean(p.isPinned),
        isFeatured: featuredSet.has(p.id),
        isOfficial: officialSet.has(p.id) || Boolean(p.isOfficial),
        poll,
        fakeLikesOffset: Math.max(0, Number(boost?.likes || 0)),
        fakeDislikesOffset: Math.max(0, Number(boost?.dislikes || 0)),
        fakeViewsOffset: Math.max(0, Number(boost?.views || 0)),
        viewsHidden: Boolean(boost?.viewsHidden),
        content: edited ? edited.content : p.content,
        topics: Array.isArray(overlayTopics) && overlayTopics.length > 0 ? overlayTopics : p.topics,
        isEdited: edited ? true : p.isEdited,
        editedAt: edited?.editedAt ? new Date(edited.editedAt) : p.editedAt,
      };
    });
}

export function applyModerationOverlaysToComments(
  comments: CommentItem[],
  overlays: ModerationOverlays
): CommentItem[] {
  const hiddenSet = new Set(overlays.hiddenCommentIds);
  const deletedSet = new Set(overlays.deletedCommentIds);

  return comments
    .filter((c) => !hiddenSet.has(c.id))
    .map((c) =>
      deletedSet.has(c.id)
        ? { ...c, isRemoved: true, content: '[Removed by moderator]' }
        : c
    );
}

// ---------------------------------------------------------------------------
// Unique Post Views (1 Person = 1 View Only + Legacy Baseline Support)
// ---------------------------------------------------------------------------
const VIEWED_POSTS_STORAGE_KEY = 'dm_viewed_posts_v1';
const viewedPostsSessionCache = new Set<string>();

function loadLocalViewedSet(): Set<string> {
  const set = new Set<string>(viewedPostsSessionCache);
  try {
    const raw = localStorage.getItem(VIEWED_POSTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const id of parsed) {
          if (typeof id === 'string' && id) set.add(id);
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return set;
}

function saveLocalViewedPost(postId: string): void {
  viewedPostsSessionCache.add(postId);
  try {
    const existing = loadLocalViewedSet();
    existing.add(postId);
    const trimmed = Array.from(existing).slice(-500);
    localStorage.setItem(VIEWED_POSTS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

export function hasVisitorViewedPostLocally(postId: string): boolean {
  return loadLocalViewedSet().has(postId);
}

export async function fetchPostTrackedViewCounts(
  postIds: string[]
): Promise<Record<string, number>> {
  const uniqueIds = Array.from(
    new Set(postIds.filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)))
  ).slice(0, 100);
  if (uniqueIds.length === 0) return {};

  try {
    const res = await fetch('/api/posts/views', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postIds: uniqueIds }),
    });
    if (!res.ok) return {};
    const data = await parseJsonSafely<{ ok?: boolean; trackedCounts?: Record<string, number> }>(res);
    return data?.ok && data.trackedCounts ? data.trackedCounts : {};
  } catch {
    return {};
  }
}

export async function hydratePostsWithViews(posts: Post[]): Promise<Post[]> {
  if (posts.length === 0) return posts;
  const trackedCounts = await fetchPostTrackedViewCounts(posts.map((p) => p.id));
  return posts.map((post) => {
    const tracked = Number(trackedCounts[post.id] || 0);
    const total = resolveTotalPostViews(post, tracked);
    return {
      ...post,
      viewsCount: Math.max(post.viewsCount ?? computeLegacyBaselineViews(post), total),
    };
  });
}

export async function recordPostViewOnServer(
  postId: string
): Promise<{ recorded: boolean; trackedViews: number } | null> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) return null;
  if (hasVisitorViewedPostLocally(postId)) return null;

  saveLocalViewedPost(postId);
  try {
    const visitorId = getOrCreateVisitorId();
    const res = await fetch('/api/posts/view', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId, visitorId }),
    });
    if (!res.ok) return null;
    const data = await parseJsonSafely<{
      ok?: boolean;
      recorded?: boolean;
      trackedViews?: number;
    }>(res);
    if (!data?.ok) return null;
    return {
      recorded: Boolean(data.recorded),
      trackedViews: Math.max(0, Number(data.trackedViews) || 0),
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Cross-Device Ownership Registration, Polls, Saved Bookmarks & Comment Previews
// ---------------------------------------------------------------------------
export async function registerPostExtras(params: {
  postId: string;
  pollQuestion?: string | null;
  pollOptions?: string[] | null;
}): Promise<void> {
  try {
    const visitorId = getOrCreateVisitorId();
    const authorKeyHash = await getAuthorKeyHash().catch(() => '');
    await fetch('/api/posts/register', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postId: params.postId,
        visitorId,
        authorKeyHash,
        pollQuestion: params.pollQuestion || null,
        pollOptions: params.pollOptions || null,
      }),
    });
  } catch {
    // non-fatal
  }
}

export async function voteOnPostPoll(params: {
  postId: string;
  optionIndex: number;
}): Promise<PostPoll> {
  const visitorId = getOrCreateVisitorId();
  const res = await fetch('/api/posts/poll/vote', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      postId: params.postId,
      optionIndex: params.optionIndex,
      visitorId,
    }),
  });
  const data = await parseJsonSafely<{ ok?: boolean; poll?: PostPoll; error?: string }>(res);
  if (!res.ok || !data?.ok || !data.poll) {
    throw new Error(data?.error || 'Unable to record your vote.');
  }
  return data.poll;
}

export async function authorEditPostCrossDevice(params: {
  post: Post;
  nextContent: string;
}): Promise<Post> {
  const visitorId = getOrCreateVisitorId();
  const authorSecret = getOrCreateAuthorSecret();
  const res = await fetch('/api/posts/author-edit', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      postId: params.post.id,
      content: params.nextContent,
      authorSecret,
      visitorId,
    }),
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    content?: string;
    topics?: string[];
    editedAt?: string;
    error?: string;
  }>(res);
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'Unable to save edits.');
  }
  const hasImages = params.post.images.length > 0;
  const nextContent = data.content ?? params.nextContent;
  return {
    ...params.post,
    content: nextContent,
    topics: Array.isArray(data.topics) ? data.topics : params.post.topics,
    postType: !hasImages ? 'text' : nextContent.trim().length > 0 ? 'text_photo' : 'photo',
    isEdited: true,
    editedAt: data.editedAt ? new Date(data.editedAt) : new Date(),
  };
}

export async function authorDeletePostCrossDevice(postId: string): Promise<void> {
  const visitorId = getOrCreateVisitorId();
  const authorSecret = getOrCreateAuthorSecret();
  const res = await fetch('/api/posts/author-delete', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      postId,
      authorSecret,
      visitorId,
    }),
  });
  const data = await parseJsonSafely<{ ok?: boolean; error?: string }>(res);
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'Unable to delete post.');
  }
  removeOwnPostBaseline(postId);
}

export async function fetchCommentPreviews(
  postIds: string[]
): Promise<Record<string, CommentPreview>> {
  const uniqueIds = Array.from(
    new Set(postIds.filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)))
  ).slice(0, 30);
  if (uniqueIds.length === 0) return {};
  try {
    const res = await fetch(
      `/api/posts/comment-previews?postIds=${encodeURIComponent(uniqueIds.join(','))}`,
      { credentials: 'include' }
    );
    if (!res.ok) return {};
    const data = await parseJsonSafely<{
      ok?: boolean;
      previews?: Record<string, CommentPreview>;
    }>(res);
    return data?.ok && data.previews ? data.previews : {};
  } catch {
    return {};
  }
}

export async function fetchPostsByIds(postIds: string[]): Promise<Post[]> {
  const uniqueIds = Array.from(
    new Set(postIds.filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)))
  ).slice(0, 40);
  if (uniqueIds.length === 0) return [];
  const results = await Promise.all(
    uniqueIds.map(async (id) => {
      try {
        return await fetchSinglePost(id);
      } catch {
        return null;
      }
    })
  );
  return results
    .filter((p): p is Post => p !== null)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

const SAVED_POSTS_STORAGE_KEY = 'dm_saved_posts_v1';

export function loadSavedPostIds(): string[] {
  try {
    const raw = localStorage.getItem(SAVED_POSTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id));
  } catch {
    return [];
  }
}

export function toggleSavedPostId(postId: string): { savedIds: string[]; saved: boolean } {
  const current = loadSavedPostIds();
  const exists = current.includes(postId);
  const next = exists
    ? current.filter((id) => id !== postId)
    : [postId, ...current.filter((id) => id !== postId)].slice(0, 150);
  try {
    localStorage.setItem(SAVED_POSTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota
  }
  return { savedIds: next, saved: !exists };
}

