import { deleteSupabaseImages } from './supabase.ts';
import { getFirebaseAdminApp, loadFirebaseConfig } from './security.ts';
import { deletePostViewsForPostIds } from './supabaseAdmin.ts';

export interface CleanupResult {
  ranAt: string;
  mode: 'server-admin' | 'skipped-no-iam';
  postsDeleted: number;
  textPostsSkipped: number;
  commentsDeleted: number;
  reactionsDeleted: number;
  reportsDeleted: number;
  imagesDeleted: number;
  message?: string;
}

let lastCleanupResult: CleanupResult | null = null;

export function getLastCleanupResult(): CleanupResult | null {
  return lastCleanupResult;
}

export async function runExpiredPostsCleanup(): Promise<CleanupResult> {
  const ranAt = new Date().toISOString();
  const app = await getFirebaseAdminApp();
  const cfg = loadFirebaseConfig();

  if (!app || !cfg) {
    const res: CleanupResult = {
      ranAt,
      mode: 'skipped-no-iam',
      postsDeleted: 0,
      textPostsSkipped: 0,
      commentsDeleted: 0,
      reactionsDeleted: 0,
      reportsDeleted: 0,
      imagesDeleted: 0,
      message: 'Firebase service account not configured; expired photo posts remain hidden by client & overlay rules.',
    };
    lastCleanupResult = res;
    return res;
  }

  try {
    const { getFirestore, Timestamp } = await import('firebase-admin/firestore');
    const db =
      cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
        ? getFirestore(app, cfg.firestoreDatabaseId)
        : getFirestore(app);

    const now = Timestamp.now();
    // Single-field inequality on expiresAt only matches Timestamp documents (never null),
    // and we additionally guard in code so text-only posts are never touched.
    const expiredSnap = await db
      .collection('posts')
      .where('expiresAt', '<=', now)
      .limit(50)
      .get();

    let postsDeleted = 0;
    let textPostsSkipped = 0;
    let commentsDeleted = 0;
    let reactionsDeleted = 0;
    let reportsDeleted = 0;
    const keysToDelete: string[] = [];
    const deletedPostIds: string[] = [];

    for (const postDoc of expiredSnap.docs) {
      const data = postDoc.data();

      // CRITICAL RETENTION GUARD: Never delete text-only posts!
      const hasImages = Array.isArray(data.images) && data.images.length > 0;
      if (data.postType === 'text' || data.hasExpiry !== true || !data.expiresAt || !hasImages) {
        textPostsSkipped += 1;
        continue;
      }

      if (Array.isArray(data.imageKeys)) {
        for (const k of data.imageKeys) {
          if (typeof k === 'string' && k.length > 0) keysToDelete.push(k);
        }
      }

      // Delete comments & threaded replies subcollection in batches
      while (true) {
        const commentsSnap = await postDoc.ref.collection('comments').limit(400).get();
        if (commentsSnap.empty) break;
        const batch = db.batch();
        for (const c of commentsSnap.docs) {
          batch.delete(c.ref);
          commentsDeleted += 1;
        }
        await batch.commit();
        if (commentsSnap.size < 400) break;
      }

      // Delete reactions subcollection in batches
      while (true) {
        const reactionsSnap = await postDoc.ref.collection('reactions').limit(400).get();
        if (reactionsSnap.empty) break;
        const batch = db.batch();
        for (const r of reactionsSnap.docs) {
          batch.delete(r.ref);
          reactionsDeleted += 1;
        }
        await batch.commit();
        if (reactionsSnap.size < 400) break;
      }

      // Delete reports referencing the expired post
      const reportsSnap = await db
        .collection('reports')
        .where('postId', '==', postDoc.id)
        .limit(100)
        .get();
      if (!reportsSnap.empty) {
        const reportBatch = db.batch();
        for (const rep of reportsSnap.docs) {
          reportBatch.delete(rep.ref);
          reportsDeleted += 1;
        }
        await reportBatch.commit();
      }

      await postDoc.ref.delete();
      deletedPostIds.push(postDoc.id);
      postsDeleted += 1;
    }

    if (deletedPostIds.length > 0) {
      await deletePostViewsForPostIds(deletedPostIds);
    }

    let imagesDeleted = 0;
    if (keysToDelete.length > 0) {
      const supaRes = await deleteSupabaseImages(keysToDelete);
      imagesDeleted = supaRes.deleted;
    }

    const res: CleanupResult = {
      ranAt,
      mode: 'server-admin',
      postsDeleted,
      textPostsSkipped,
      commentsDeleted,
      reactionsDeleted,
      reportsDeleted,
      imagesDeleted,
    };
    lastCleanupResult = res;
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const res: CleanupResult = {
      ranAt,
      mode: 'skipped-no-iam',
      postsDeleted: 0,
      textPostsSkipped: 0,
      commentsDeleted: 0,
      reactionsDeleted: 0,
      reportsDeleted: 0,
      imagesDeleted: 0,
      message: msg.includes('PERMISSION_DENIED')
        ? 'Server-side Firestore IAM unavailable in current preview runtime; expired photo posts remain hidden from feed.'
        : msg,
    };
    lastCleanupResult = res;
    return res;
  }
}

export function startScheduledCleanup(): void {
  // Run initial check 30s after server boot, then every 6 hours
  setTimeout(() => {
    void runExpiredPostsCleanup();
  }, 30_000).unref();

  setInterval(() => {
    void runExpiredPostsCleanup();
  }, 6 * 60 * 60 * 1000).unref();
}
