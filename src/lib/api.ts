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
  type WriteBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { getAuthorKeyHash, getOrCreateAuthorSecret } from './identity';
import { recordNewOwnPostBaseline, removeOwnPostBaseline } from './notifications';
import type {
  AdminReportItem,
  CommentItem,
  FeedSort,
  ModerationSettings,
  Post,
  PostType,
  ReactionType,
  ReportReason,
  SiteConfig,
} from '../types';

const EPOCH_FLOOR = Timestamp.fromDate(new Date('2020-01-01T00:00:00Z'));

export const DEFAULT_MODERATION_SETTINGS: ModerationSettings = {
  postingEnabled: true,
  maxPostLength: 2000,
  maxImagesPerPost: 3,
  postRetentionDays: 30,
  blockedKeywords: [],
};

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  maintenanceMode: false,
  maintenanceMessage:
    'Dark Monastalks is temporarily down for scheduled maintenance. Check back shortly.',
  siteName: 'DARK MONASTALKS',
  siteSubtitle: 'SINCE 2026',
  logoUrl: '/assets/aistudio/logo.webp',
  communityDescription:
    'An anonymous confession and campus discussion wall. Speak freely without an account.',
  announcementBanner: '',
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
}): Promise<{ sanitized: string; topics: string[] }> {
  const res = await fetch('/api/content/validate', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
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

  const valRes = await fetch('/api/reactions/validate', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      postId: params.postId,
      voterId: params.voterId,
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
}): Promise<void> {
  const reportRef = doc(collection(db, 'reports'));
  try {
    await setDoc(reportRef, {
      targetType: params.targetType,
      targetId: params.targetId,
      postId: params.postId,
      reason: params.reason,
      details: params.details.trim().slice(0, 500),
      status: 'pending',
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `reports/${reportRef.id}`);
  }
}

// ---------------------------------------------------------------------------
// Community Statistics & Live Visitor Presence
// ---------------------------------------------------------------------------
const ACTIVE_WINDOW_MS = 3 * 60 * 1000;

export async function heartbeatVisitorPresence(
  visitorId: string,
  maxSessionSec?: number
): Promise<void> {
  if (!visitorId) return;
  const safeMaxSec =
    typeof maxSessionSec === 'number' && Number.isFinite(maxSessionSec)
      ? Math.min(86400, Math.max(0, Math.floor(maxSessionSec)))
      : undefined;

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
      // Fallback if Firestore rules haven't been updated yet for maxSessionSec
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

export interface SecretAnalyticsData {
  activeUsersCount: number;
  totalUsersCount: number;
  postsLastHour: number;
  postsLastWeek: number;
  postsLastMonth: number;
  likesLastWeek: number;
  likesLastMonth: number;
  maxUserActiveSec: number;
  avgUserActiveSec: number;
  peakActiveHour: number | null;
  peakActiveHourCount: number;
  hourlyActivity: number[];
  totalPostsAllTime: number;
  fetchedAt: Date;
}

export async function fetchSecretAnalytics(): Promise<SecretAnalyticsData> {
  const nowMs = Date.now();
  const activeCutoff = Timestamp.fromDate(new Date(nowMs - ACTIVE_WINDOW_MS));
  const hourCutoffMs = nowMs - 60 * 60 * 1000;
  const weekCutoffMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  const monthCutoffMs = nowMs - 30 * 24 * 60 * 60 * 1000;
  const monthCutoff = Timestamp.fromDate(new Date(monthCutoffMs));

  const [
    activeUsersSnap,
    totalUsersSnap,
    totalPostsSnap,
    monthPostsCountSnap,
    monthPostsSnap,
    monthVisitorsSnap,
  ] = await Promise.all([
    getCountFromServer(query(collection(db, 'visitors'), where('lastSeen', '>=', activeCutoff))),
    getCountFromServer(query(collection(db, 'visitors'), where('lastSeen', '>=', EPOCH_FLOOR))),
    getCountFromServer(query(collection(db, 'posts'), where('createdAt', '>=', EPOCH_FLOOR))),
    getCountFromServer(query(collection(db, 'posts'), where('createdAt', '>=', monthCutoff))),
    getDocs(
      query(
        collection(db, 'posts'),
        where('createdAt', '>=', monthCutoff),
        orderBy('createdAt', 'desc'),
        limit(1000)
      )
    ),
    getDocs(
      query(
        collection(db, 'visitors'),
        where('lastSeen', '>=', monthCutoff),
        orderBy('lastSeen', 'desc'),
        limit(500)
      )
    ),
  ]);

  let postsLastHour = 0;
  let postsLastWeek = 0;
  let postsLastMonthScanned = 0;
  let likesLastWeek = 0;
  let likesLastMonth = 0;
  const hourlyActivity = new Array<number>(24).fill(0);

  for (const docSnap of monthPostsSnap.docs) {
    const d = docSnap.data();
    if (d.status === 'removed') continue;
    const createdAt = d.createdAt instanceof Timestamp ? d.createdAt.toDate() : null;
    if (!createdAt) continue;
    const ts = createdAt.getTime();
    const likes = Math.max(0, Number(d.likesCount || 0));

    if (ts >= monthCutoffMs) {
      postsLastMonthScanned += 1;
      likesLastMonth += likes;
      hourlyActivity[createdAt.getHours()] += 1;
    }
    if (ts >= weekCutoffMs) {
      postsLastWeek += 1;
      likesLastWeek += likes;
    }
    if (ts >= hourCutoffMs) {
      postsLastHour += 1;
    }
  }

  const trackedDurations: number[] = [];
  const fallbackDurations: number[] = [];

  for (const docSnap of monthVisitorsSnap.docs) {
    const d = docSnap.data();
    const lastSeen = d.lastSeen instanceof Timestamp ? d.lastSeen.toDate() : null;
    const firstSeen = d.firstSeen instanceof Timestamp ? d.firstSeen.toDate() : null;
    if (lastSeen) {
      hourlyActivity[lastSeen.getHours()] += 1;
    }
    if (typeof d.maxSessionSec === 'number' && Number.isFinite(d.maxSessionSec) && d.maxSessionSec >= 0) {
      trackedDurations.push(Math.min(86400, Math.floor(d.maxSessionSec)));
    } else if (lastSeen && firstSeen) {
      const spanSec = Math.floor((lastSeen.getTime() - firstSeen.getTime()) / 1000);
      if (spanSec > 0 && spanSec <= 4 * 3600) {
        fallbackDurations.push(spanSec);
      }
    }
  }

  const durations = trackedDurations.length > 0 ? trackedDurations : fallbackDurations;
  const maxUserActiveSec = durations.length > 0 ? Math.max(...durations) : 0;
  const avgUserActiveSec =
    durations.length > 0
      ? Math.round(durations.reduce((acc, n) => acc + n, 0) / durations.length)
      : 0;

  let peakActiveHour: number | null = null;
  let peakActiveHourCount = 0;
  for (let h = 0; h < 24; h++) {
    if (hourlyActivity[h] > peakActiveHourCount) {
      peakActiveHourCount = hourlyActivity[h];
      peakActiveHour = h;
    }
  }

  const activeUsersCount = activeUsersSnap.data().count;
  const totalUsersCount = Math.max(activeUsersCount, totalUsersSnap.data().count);
  const postsLastMonth = Math.max(postsLastMonthScanned, monthPostsCountSnap.data().count);

  return {
    activeUsersCount,
    totalUsersCount,
    postsLastHour,
    postsLastWeek,
    postsLastMonth,
    likesLastWeek,
    likesLastMonth,
    maxUserActiveSec,
    avgUserActiveSec,
    peakActiveHour,
    peakActiveHourCount,
    hourlyActivity,
    totalPostsAllTime: totalPostsSnap.data().count,
    fetchedAt: new Date(),
  };
}

// ---------------------------------------------------------------------------
// Public Site Configuration & Admin Console Controls (/adminlogin)
// ---------------------------------------------------------------------------
function mapSiteConfigData(d: DocumentData | undefined): SiteConfig {
  if (!d) return { ...DEFAULT_SITE_CONFIG };
  return {
    maintenanceMode: Boolean(d.maintenanceMode),
    maintenanceMessage:
      typeof d.maintenanceMessage === 'string' && d.maintenanceMessage.trim()
        ? d.maintenanceMessage.trim()
        : DEFAULT_SITE_CONFIG.maintenanceMessage,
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
    announcementBanner:
      typeof d.announcementBanner === 'string' ? d.announcementBanner : '',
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
    updatedAt: d.updatedAt instanceof Timestamp ? d.updatedAt.toDate() : null,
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

export async function fetchAllPostsForAdmin(): Promise<Post[]> {
  try {
    const q = query(
      collection(db, 'posts'),
      where('createdAt', '>=', EPOCH_FLOOR),
      orderBy('createdAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    const nowMs = Date.now();
    return snap.docs
      .map((s) => mapPostData(s.id, s.data()))
      .filter((p) => isPostVisibleInFeed(p, nowMs));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'posts');
  }
}

async function commitWithAdminProof(
  mutationSecret: string,
  mutationHash: string,
  applyBatch: (batch: WriteBatch) => void
): Promise<void> {
  const proofRef = doc(db, 'siteConfig', 'adminProof');
  const runBatch = async () => {
    const batch = writeBatch(db);
    batch.set(proofRef, { secret: mutationSecret, ts: serverTimestamp() });
    applyBatch(batch);
    await batch.commit();
  };

  try {
    await runBatch();
  } catch {
    // On first-ever admin write without server Admin credentials, initialize siteConfig/adminLock
    try {
      await setDoc(doc(db, 'siteConfig', 'adminLock'), {
        tokenHash: mutationHash,
        ts: serverTimestamp(),
      });
    } catch {
      // Lock already exists with a different hash or write was denied
    }
    await runBatch();
  }
}

export async function fetchAdminAuthStatus(): Promise<{
  configured: boolean;
  mode: 'env' | 'claimed' | 'unclaimed';
}> {
  const res = await fetch('/api/admin/auth-status');
  const data = await parseJsonSafely<{
    configured?: boolean;
    mode?: 'env' | 'claimed' | 'unclaimed';
  }>(res);
  if (!res.ok || !data) {
    throw new Error('Unable to check admin status.');
  }
  return {
    configured: Boolean(data.configured),
    mode: data.mode || 'unclaimed',
  };
}

export async function claimAdminCredentialsOnServer(params: {
  username: string;
  password: string;
}): Promise<{ token: string; username: string; mutationSecret: string; mutationHash: string }> {
  const res = await fetch('/api/admin/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    token?: string;
    username?: string;
    mutationSecret?: string;
    mutationHash?: string;
    error?: string;
  }>(res);
  if (!res.ok || !data?.ok || !data.token) {
    throw new Error(data?.error || 'Failed to initialize admin account.');
  }
  return {
    token: data.token,
    username: data.username || params.username,
    mutationSecret: data.mutationSecret || '',
    mutationHash: data.mutationHash || '',
  };
}

export async function loginAdminOnServer(params: {
  username: string;
  password: string;
}): Promise<{ token: string; username: string; mutationSecret: string; mutationHash: string }> {
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    token?: string;
    username?: string;
    mutationSecret?: string;
    mutationHash?: string;
    error?: string;
  }>(res);
  if (!res.ok || !data?.ok || !data.token) {
    throw new Error(data?.error || 'Invalid admin username or password.');
  }
  return {
    token: data.token,
    username: data.username || params.username,
    mutationSecret: data.mutationSecret || '',
    mutationHash: data.mutationHash || '',
  };
}

export async function verifyAdminTokenOnServer(
  token: string
): Promise<{ ok: boolean; username?: string; mutationSecret?: string; mutationHash?: string }> {
  const res = await fetch('/api/admin/verify', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    username?: string;
    mutationSecret?: string;
    mutationHash?: string;
  }>(res);
  if (!res.ok || !data?.ok) {
    return { ok: false };
  }
  return {
    ok: true,
    username: data.username,
    mutationSecret: data.mutationSecret,
    mutationHash: data.mutationHash,
  };
}

export async function saveAdminSiteConfig(
  token: string,
  config: Omit<SiteConfig, 'updatedAt'>
): Promise<SiteConfig> {
  const res = await fetch('/api/admin/site-config', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(config),
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    appliedOnServer?: boolean;
    config?: Omit<SiteConfig, 'updatedAt'>;
    mutationSecret?: string;
    mutationHash?: string;
    error?: string;
  }>(res);

  if (!res.ok || !data?.ok || !data.config) {
    throw new Error(data?.error || 'Unable to save site settings.');
  }

  if (!data.appliedOnServer) {
    if (!data.mutationSecret || !data.mutationHash) {
      throw new Error('Missing admin mutation proof.');
    }
    try {
      await commitWithAdminProof(data.mutationSecret, data.mutationHash, (batch) => {
        batch.set(doc(db, 'siteConfig', 'public'), {
          ...data.config,
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'siteConfig/public');
    }
  }

  return { ...data.config, updatedAt: new Date() };
}

export async function toggleAdminPinPost(
  token: string,
  postId: string,
  isPinned: boolean
): Promise<void> {
  const res = await fetch('/api/admin/posts/pin', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ postId, isPinned }),
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    appliedOnServer?: boolean;
    mutationSecret?: string;
    mutationHash?: string;
    error?: string;
  }>(res);

  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'Unable to update pin state.');
  }

  if (!data.appliedOnServer) {
    if (!data.mutationSecret || !data.mutationHash) {
      throw new Error('Missing admin mutation proof.');
    }
    try {
      await commitWithAdminProof(data.mutationSecret, data.mutationHash, (batch) => {
        batch.update(doc(db, 'posts', postId), {
          isPinned,
          pinnedAt: isPinned ? serverTimestamp() : null,
        });
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `posts/${postId}`);
    }
  }
}

export async function deleteAdminPost(token: string, post: Post): Promise<void> {
  const res = await fetch('/api/admin/posts/delete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ postId: post.id, imageKeys: post.imageKeys }),
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    appliedOnServer?: boolean;
    mutationSecret?: string;
    mutationHash?: string;
    error?: string;
  }>(res);

  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'Unable to delete post.');
  }

  if (!data.appliedOnServer) {
    if (!data.mutationSecret || !data.mutationHash) {
      throw new Error('Missing admin mutation proof.');
    }
    try {
      await commitWithAdminProof(data.mutationSecret, data.mutationHash, (batch) => {
        batch.delete(doc(db, 'posts', post.id));
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `posts/${post.id}`);
    }
  }
}

export async function fetchAdminReports(token: string): Promise<{
  reports: AdminReportItem[];
  serverFirestoreUnavailable: boolean;
}> {
  const res = await fetch('/api/admin/reports', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonSafely<{
    ok?: boolean;
    reports?: AdminReportItem[];
    serverFirestoreUnavailable?: boolean;
    error?: string;
  }>(res);

  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'Unable to load reports.');
  }
  return {
    reports: Array.isArray(data.reports) ? data.reports : [],
    serverFirestoreUnavailable: Boolean(data.serverFirestoreUnavailable),
  };
}

export async function updateAdminReportStatus(
  token: string,
  reportId: string,
  status: 'reviewed' | 'dismissed' | 'action_taken'
): Promise<void> {
  const res = await fetch('/api/admin/reports/status', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ reportId, status }),
  });
  const data = await parseJsonSafely<{ ok?: boolean; error?: string }>(res);
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'Unable to update report status.');
  }
}
