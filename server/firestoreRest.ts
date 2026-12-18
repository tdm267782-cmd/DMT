import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTotalPostViews } from '../src/lib/viewsAndSchedule.ts';

export interface FirebaseWebConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId?: string;
}

const FALLBACK_FIREBASE_CONFIG: FirebaseWebConfig = {
  projectId: 'gen-lang-client-0078631859',
  apiKey: '',
  firestoreDatabaseId: 'ai-studio-a170d403-215c-4d67-aea1-b37240e6e4b7',
};

let cachedCfg: FirebaseWebConfig | null = null;

export function getFirebaseWebConfig(): FirebaseWebConfig {
  if (cachedCfg) return cachedCfg;
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates: Array<string | URL> = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(currentDir, '../firebase-applet-config.json'),
    path.resolve(currentDir, './firebase-applet-config.json'),
    new URL('../firebase-applet-config.json', import.meta.url),
  ];
  for (const target of candidates) {
    try {
      const raw = fs.readFileSync(target, 'utf8');
      const parsed = JSON.parse(raw) as Partial<FirebaseWebConfig>;
      if (parsed.projectId && parsed.apiKey) {
        cachedCfg = {
          projectId: parsed.projectId,
          apiKey: parsed.apiKey,
          firestoreDatabaseId: parsed.firestoreDatabaseId || '(default)',
        };
        return cachedCfg;
      }
    } catch {
      // try next path
    }
  }
  return FALLBACK_FIREBASE_CONFIG;
}

function getFirestoreBaseUrl(): string | null {
  const cfg = getFirebaseWebConfig();
  if (!cfg.projectId || !cfg.apiKey) return null;
  const dbId = cfg.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(dbId)}/documents`;
}

interface FirestoreRestValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  nullValue?: null;
  arrayValue?: { values?: FirestoreRestValue[] };
}

interface FirestoreRestDoc {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
  createTime?: string;
  updateTime?: string;
}

function parseDocId(name: string | undefined): string {
  if (!name) return '';
  const parts = name.split('/');
  return parts[parts.length - 1] || '';
}

function readStr(f: Record<string, FirestoreRestValue>, k: string, fallback = ''): string {
  return typeof f[k]?.stringValue === 'string' ? f[k].stringValue! : fallback;
}

function readBool(f: Record<string, FirestoreRestValue>, k: string, fallback = false): boolean {
  return typeof f[k]?.booleanValue === 'boolean' ? f[k].booleanValue! : fallback;
}

function readNum(f: Record<string, FirestoreRestValue>, k: string, fallback = 0): number {
  const v = f[k];
  if (!v) return fallback;
  if (v.integerValue !== undefined) return Number(v.integerValue) || fallback;
  if (v.doubleValue !== undefined) return Number(v.doubleValue) || fallback;
  return fallback;
}

function readDateIso(f: Record<string, FirestoreRestValue>, k: string): string | null {
  const s = f[k]?.timestampValue;
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function readStrArray(f: Record<string, FirestoreRestValue>, k: string): string[] {
  const vals = f[k]?.arrayValue?.values;
  if (!Array.isArray(vals)) return [];
  return vals
    .map((v) => v.stringValue || '')
    .filter((s) => s.length > 0);
}

export interface FirestorePostRecord {
  id: string;
  postType: 'text' | 'photo' | 'text_photo';
  hasExpiry: boolean;
  authorAlias: string;
  authorKeyHash: string;
  isEdited: boolean;
  editedAt: string | null;
  isPinned: boolean;
  pinnedAt: string | null;
  content: string;
  images: string[];
  imageKeys: string[];
  topics: string[];
  likesCount: number;
  dislikesCount: number;
  commentsCount: number;
  engagementScore: number;
  status: 'active' | 'removed';
  createdAt: string;
  expiresAt: string | null;
}

export interface FirestoreCommentRecord {
  id: string;
  postId: string;
  parentCommentId: string;
  authorAlias: string;
  content: string;
  isRemoved: boolean;
  createdAt: string;
  expiresAt: string | null;
}

export interface FirestoreVisitorRecord {
  visitorId: string;
  firstSeen: string | null;
  lastSeen: string | null;
  maxSessionSec: number;
}

function mapRestPost(doc: FirestoreRestDoc): FirestorePostRecord {
  const id = parseDocId(doc.name);
  const f = doc.fields || {};
  const images = readStrArray(f, 'images');
  const content = readStr(f, 'content', '');
  const rawType = readStr(f, 'postType', '');
  const postType: 'text' | 'photo' | 'text_photo' =
    rawType === 'text' || rawType === 'photo' || rawType === 'text_photo'
      ? rawType
      : images.length === 0
        ? 'text'
        : content.trim().length > 0
          ? 'text_photo'
          : 'photo';
  const hasExpiry = f.hasExpiry?.booleanValue !== undefined ? Boolean(f.hasExpiry.booleanValue) : postType !== 'text';
  const createdAt = readDateIso(f, 'createdAt') || doc.createTime || new Date().toISOString();
  const expiresAt = hasExpiry ? readDateIso(f, 'expiresAt') : null;

  return {
    id,
    postType,
    hasExpiry,
    authorAlias: readStr(f, 'authorAlias', 'Anonymous'),
    authorKeyHash: readStr(f, 'authorKeyHash', ''),
    isEdited: readBool(f, 'isEdited', false),
    editedAt: readDateIso(f, 'editedAt'),
    isPinned: readBool(f, 'isPinned', false),
    pinnedAt: readDateIso(f, 'pinnedAt'),
    content,
    images,
    imageKeys: readStrArray(f, 'imageKeys'),
    topics: readStrArray(f, 'topics'),
    likesCount: Math.max(0, readNum(f, 'likesCount', 0)),
    dislikesCount: Math.max(0, readNum(f, 'dislikesCount', 0)),
    commentsCount: Math.max(0, readNum(f, 'commentsCount', 0)),
    engagementScore: Math.max(0, readNum(f, 'engagementScore', 0)),
    status: readStr(f, 'status', 'active') === 'removed' ? 'removed' : 'active',
    createdAt,
    expiresAt,
  };
}

export async function fetchSingleFirestorePostRest(
  postId: string,
  options: { retries?: number; retryDelayMs?: number } = {}
): Promise<FirestorePostRecord | null> {
  const base = getFirestoreBaseUrl();
  const cfg = getFirebaseWebConfig();
  if (!base || !cfg.apiKey) return null;

  const url = `${base}/posts/${encodeURIComponent(postId)}?key=${encodeURIComponent(cfg.apiKey)}`;
  const retries = options.retries ?? 0;
  const delayMs = options.retryDelayMs ?? 350;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const json = (await res.json()) as FirestoreRestDoc;
        return mapRestPost(json);
      }
      if (attempt < retries && (res.status === 404 || res.status >= 500)) {
        await new Promise((r) => setTimeout(r, delayMs * (attempt + 1)));
        continue;
      }
      return null;
    } catch {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, delayMs * (attempt + 1)));
        continue;
      }
      return null;
    }
  }
  return null;
}

const FIRESTORE_EPOCH_FLOOR_ISO = '2020-01-01T00:00:00.000Z';

async function runFirestoreCollectionQuery(params: {
  collectionId: string;
  parentDocPath?: string;
  filterField: string;
  direction: 'ASCENDING' | 'DESCENDING';
  pageSize?: number;
  maxDocs?: number;
}): Promise<FirestoreRestDoc[]> {
  const base = getFirestoreBaseUrl();
  const cfg = getFirebaseWebConfig();
  if (!base || !cfg.apiKey) return [];

  const pageSize = Math.min(1000, Math.max(1, params.pageSize || 500));
  const maxDocs = Math.max(pageSize, params.maxDocs || 2000);
  const parentSuffix = params.parentDocPath ? `/${params.parentDocPath}` : '';
  const queryUrl = `${base}${parentSuffix}:runQuery?key=${encodeURIComponent(cfg.apiKey)}`;

  const seenNames = new Set<string>();
  const docs: FirestoreRestDoc[] = [];
  let cursorTimestamp: string | null = null;

  for (let page = 0; page < 6; page++) {
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: params.collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath: params.filterField },
          op: 'GREATER_THAN_OR_EQUAL',
          value: { timestampValue: FIRESTORE_EPOCH_FLOOR_ISO },
        },
      },
      orderBy: [{ field: { fieldPath: params.filterField }, direction: params.direction }],
      limit: pageSize,
    };

    if (cursorTimestamp) {
      structuredQuery.startAt = {
        values: [{ timestampValue: cursorTimestamp }],
        before: false,
      };
    }

    try {
      const res = await fetch(queryUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ structuredQuery }),
      });
      if (!res.ok) {
        console.warn(`[firestoreRest] :runQuery failed for ${params.collectionId}: HTTP ${res.status}`);
        break;
      }
      const rows = (await res.json()) as Array<{ document?: FirestoreRestDoc }>;
      if (!Array.isArray(rows)) break;

      const batchDocs: FirestoreRestDoc[] = [];
      for (const row of rows) {
        if (!row?.document) continue;
        batchDocs.push(row.document);
        const docName = row.document.name || '';
        if (!docName || !seenNames.has(docName)) {
          if (docName) seenNames.add(docName);
          docs.push(row.document);
        }
      }

      if (batchDocs.length < pageSize || docs.length >= maxDocs) break;

      const lastDoc = batchDocs[batchDocs.length - 1];
      const nextCursor =
        lastDoc?.fields?.[params.filterField]?.timestampValue || lastDoc?.createTime || null;
      if (!nextCursor || nextCursor === cursorTimestamp) break;
      cursorTimestamp = nextCursor;
    } catch (err) {
      console.warn(
        `[firestoreRest] :runQuery error for ${params.collectionId}:`,
        err instanceof Error ? err.message : String(err)
      );
      break;
    }
  }

  return docs;
}

export async function listFirestorePostsRest(): Promise<FirestorePostRecord[]> {
  const docs = await runFirestoreCollectionQuery({
    collectionId: 'posts',
    filterField: 'createdAt',
    direction: 'DESCENDING',
    pageSize: 500,
    maxDocs: 2000,
  });
  return docs.map(mapRestPost);
}

export async function listPostCommentsRest(postId: string): Promise<FirestoreCommentRecord[]> {
  const docs = await runFirestoreCollectionQuery({
    collectionId: 'comments',
    parentDocPath: `posts/${encodeURIComponent(postId)}`,
    filterField: 'createdAt',
    direction: 'ASCENDING',
    pageSize: 300,
    maxDocs: 600,
  });
  return docs.map((doc) => {
    const f = doc.fields || {};
    return {
      id: parseDocId(doc.name),
      postId: readStr(f, 'postId', postId),
      parentCommentId: readStr(f, 'parentCommentId', ''),
      authorAlias: readStr(f, 'authorAlias', 'Anonymous'),
      content: readStr(f, 'content', ''),
      isRemoved: readBool(f, 'isRemoved', false),
      createdAt: readDateIso(f, 'createdAt') || doc.createTime || new Date().toISOString(),
      expiresAt: readDateIso(f, 'expiresAt'),
    };
  });
}

export async function listAllRecentCommentsRest(
  posts: FirestorePostRecord[],
  maxPostsToScan = 60
): Promise<FirestoreCommentRecord[]> {
  const targetPosts = posts
    .filter((p) => p.commentsCount > 0)
    .slice(0, maxPostsToScan);
  const results: FirestoreCommentRecord[] = [];
  for (let i = 0; i < targetPosts.length; i += 10) {
    const chunk = targetPosts.slice(i, i + 10);
    const chunkLists = await Promise.all(chunk.map((p) => listPostCommentsRest(p.id)));
    for (const list of chunkLists) {
      results.push(...list);
    }
  }
  return results.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export async function listFirestoreVisitorsRest(): Promise<FirestoreVisitorRecord[]> {
  const docs = await runFirestoreCollectionQuery({
    collectionId: 'visitors',
    filterField: 'lastSeen',
    direction: 'DESCENDING',
    pageSize: 500,
    maxDocs: 2000,
  });
  return docs.map((doc) => {
    const f = doc.fields || {};
    return {
      visitorId: readStr(f, 'visitorId', parseDocId(doc.name)),
      firstSeen: readDateIso(f, 'firstSeen'),
      lastSeen: readDateIso(f, 'lastSeen'),
      maxSessionSec: Math.max(0, readNum(f, 'maxSessionSec', 0)),
    };
  });
}

export async function createFirestoreReportRest(params: {
  reportId: string;
  targetType: 'post' | 'comment';
  targetId: string;
  postId: string;
  reason: string;
  details: string;
}): Promise<boolean> {
  const base = getFirestoreBaseUrl();
  const cfg = getFirebaseWebConfig();
  if (!base || !cfg.apiKey) return false;
  try {
    const url = `${base}/reports?documentId=${encodeURIComponent(params.reportId)}&key=${encodeURIComponent(cfg.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          targetType: { stringValue: params.targetType },
          targetId: { stringValue: params.targetId },
          postId: { stringValue: params.postId },
          reason: { stringValue: params.reason },
          details: { stringValue: params.details.slice(0, 500) },
          status: { stringValue: 'pending' },
          createdAt: { timestampValue: new Date().toISOString() },
        },
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function computeAnalyticsFromCollections(params: {
  posts: FirestorePostRecord[];
  firestoreVisitors: FirestoreVisitorRecord[];
  supabaseVisitors: Array<{
    visitor_id: string;
    ip_hash?: string | null;
    last_seen: string;
    first_seen: string;
    max_session_sec: number;
  }>;
  viewCountsMap?: Map<string, number>;
  postModMap?: Map<
    string,
    {
      is_deleted?: boolean;
      fake_likes_offset?: number;
      fake_views_offset?: number;
    }
  >;
  periodDays?: number;
}) {
  const nowMs = Date.now();
  const activeCutoffMs = nowMs - 3 * 60 * 1000;
  const hourCutoffMs = nowMs - 60 * 60 * 1000;
  const weekCutoffMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  const monthCutoffMs = nowMs - 30 * 24 * 60 * 60 * 1000;
  const filterDays = Math.min(365, Math.max(1, params.periodDays || 30));
  const rangeCutoffMs = nowMs - filterDays * 24 * 60 * 60 * 1000;

  let postsLastHour = 0;
  let postsLastWeek = 0;
  let postsLastMonth = 0;
  let postsInRange = 0;
  let likesLastWeek = 0;
  let likesLastMonth = 0;
  let likesInRange = 0;
  let commentsInRange = 0;
  let totalViews = 0;
  let viewsInRange = 0;
  const hourlyActivity = new Array<number>(24).fill(0);
  const dailyMap = new Map<string, { date: string; posts: number; likes: number; comments: number }>();

  for (let d = Math.min(30, filterDays) - 1; d >= 0; d--) {
    const dt = new Date(nowMs - d * 24 * 60 * 60 * 1000);
    const key = dt.toISOString().slice(0, 10);
    dailyMap.set(key, { date: key, posts: 0, likes: 0, comments: 0 });
  }

  let totalPostsAllTime = 0;
  for (const post of params.posts) {
    const mod = params.postModMap?.get(post.id);
    if (post.status === 'removed' || mod?.is_deleted) continue;
    totalPostsAllTime += 1;
    const fakeLikes = Math.max(0, Number(mod?.fake_likes_offset || 0));
    const fakeViews = Math.max(0, Number(mod?.fake_views_offset || 0));
    const postViews =
      resolveTotalPostViews(post, params.viewCountsMap?.get(post.id) || 0) + fakeViews;
    totalViews += postViews;
    const ts = new Date(post.createdAt).getTime();
    if (!Number.isFinite(ts)) continue;
    const likes = Math.max(0, post.likesCount || 0) + fakeLikes;
    const comments = Math.max(0, post.commentsCount || 0);

    if (ts >= monthCutoffMs) {
      postsLastMonth += 1;
      likesLastMonth += likes;
      hourlyActivity[new Date(ts).getHours()] += 1;
    }
    if (ts >= weekCutoffMs) {
      postsLastWeek += 1;
      likesLastWeek += likes;
    }
    if (ts >= hourCutoffMs) {
      postsLastHour += 1;
    }
    if (ts >= rangeCutoffMs) {
      postsInRange += 1;
      likesInRange += likes;
      commentsInRange += comments;
      viewsInRange += postViews;
      const dayKey = new Date(ts).toISOString().slice(0, 10);
      const bucket = dailyMap.get(dayKey);
      if (bucket) {
        bucket.posts += 1;
        bucket.likes += likes;
        bucket.comments += comments;
      }
    }
  }

  // Merge Firestore & Supabase visitor records by person key (ip_hash when known, else visitor_id)
  // so the same user on phone + laptop counts as 1 unique person.
  const visitorIpLookup = new Map<string, string>();
  for (const sv of params.supabaseVisitors) {
    if (sv.visitor_id && sv.ip_hash && sv.ip_hash !== 'unknown') {
      visitorIpLookup.set(sv.visitor_id, sv.ip_hash);
    }
  }

  const mergedVisitors = new Map<
    string,
    { lastSeenMs: number; firstSeenMs: number; maxSessionSec: number }
  >();

  for (const fv of params.firestoreVisitors) {
    if (!fv.visitorId) continue;
    const ipHash = visitorIpLookup.get(fv.visitorId);
    const personKey = ipHash ? `ip:${ipHash}` : `vis:${fv.visitorId}`;
    const lastMs = fv.lastSeen ? new Date(fv.lastSeen).getTime() : 0;
    const firstMs = fv.firstSeen ? new Date(fv.firstSeen).getTime() : lastMs;
    const existing = mergedVisitors.get(personKey);
    if (!existing) {
      mergedVisitors.set(personKey, {
        lastSeenMs: lastMs,
        firstSeenMs: firstMs,
        maxSessionSec: Math.min(86400, Math.max(0, fv.maxSessionSec || 0)),
      });
    } else {
      mergedVisitors.set(personKey, {
        lastSeenMs: Math.max(existing.lastSeenMs, lastMs),
        firstSeenMs: Math.min(existing.firstSeenMs || firstMs, firstMs || existing.firstSeenMs),
        maxSessionSec: Math.max(existing.maxSessionSec, Math.min(86400, Math.max(0, fv.maxSessionSec || 0))),
      });
    }
  }

  for (const sv of params.supabaseVisitors) {
    if (!sv.visitor_id) continue;
    const personKey =
      sv.ip_hash && sv.ip_hash !== 'unknown' ? `ip:${sv.ip_hash}` : `vis:${sv.visitor_id}`;
    const lastMs = sv.last_seen ? new Date(sv.last_seen).getTime() : 0;
    const firstMs = sv.first_seen ? new Date(sv.first_seen).getTime() : lastMs;
    const existing = mergedVisitors.get(personKey);
    if (!existing) {
      mergedVisitors.set(personKey, {
        lastSeenMs: lastMs,
        firstSeenMs: firstMs,
        maxSessionSec: Math.min(86400, Math.max(0, sv.max_session_sec || 0)),
      });
    } else {
      mergedVisitors.set(personKey, {
        lastSeenMs: Math.max(existing.lastSeenMs, lastMs),
        firstSeenMs: Math.min(existing.firstSeenMs || firstMs, firstMs || existing.firstSeenMs),
        maxSessionSec: Math.max(existing.maxSessionSec, Math.min(86400, Math.max(0, sv.max_session_sec || 0))),
      });
    }
  }

  let activeUsersCount = 0;
  const durations: number[] = [];

  for (const vis of mergedVisitors.values()) {
    if (vis.lastSeenMs >= activeCutoffMs) {
      activeUsersCount += 1;
    }
    if (vis.lastSeenMs >= monthCutoffMs) {
      hourlyActivity[new Date(vis.lastSeenMs).getHours()] += 1;
      if (vis.maxSessionSec > 0) {
        durations.push(vis.maxSessionSec);
      } else if (vis.firstSeenMs > 0) {
        const span = Math.floor((vis.lastSeenMs - vis.firstSeenMs) / 1000);
        if (span > 0 && span <= 4 * 3600) {
          durations.push(span);
        }
      }
    }
  }

  const maxUserActiveSec = durations.length > 0 ? Math.max(...durations) : 0;
  const avgUserActiveSec =
    durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : 0;

  let peakActiveHour: number | null = null;
  let peakActiveHourCount = 0;
  for (let h = 0; h < 24; h++) {
    if (hourlyActivity[h] > peakActiveHourCount) {
      peakActiveHourCount = hourlyActivity[h];
      peakActiveHour = h;
    }
  }

  return {
    activeUsersCount,
    totalUsersCount: Math.max(activeUsersCount, mergedVisitors.size),
    postsLastHour,
    postsLastWeek,
    postsLastMonth,
    postsInRange,
    likesLastWeek,
    likesLastMonth,
    likesInRange,
    commentsInRange,
    totalViews,
    viewsInRange,
    maxUserActiveSec,
    avgUserActiveSec,
    peakActiveHour,
    peakActiveHourCount,
    hourlyActivity,
    dailySeries: Array.from(dailyMap.values()),
    totalPostsAllTime,
    fetchedAt: new Date().toISOString(),
  };
}
