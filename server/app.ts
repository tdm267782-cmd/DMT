import crypto from 'node:crypto';
import 'dotenv/config';
import express from 'express';
import { FieldValue } from 'firebase-admin/firestore';
import {
  checkCooldown,
  checkDuplicateSubmission,
  checkRateLimit,
  claimAdminCredentials,
  generateVoterId,
  getAdminAuthStatus,
  getAdminFirestoreDb,
  getAdminMutationProof,
  getClientIp,
  hashIp,
  issueAdminSessionToken,
  loadFirebaseConfig,
  parseCookie,
  recordCooldown,
  setVoterCookie,
  signVoterId,
  validateReactionTransition,
  validateSiteConfigPayload,
  validateUserContent,
  verifyAdminLogin,
  verifyAdminRequest,
  verifyAdminSessionToken,
  verifySignedVoterToken,
} from './security.ts';
import {
  deleteSupabaseImages,
  ensureSupabaseBucket,
  isSupabaseStorageConfigured,
  isValidPublicSupabaseUrl,
  MAX_IMAGE_BYTES,
  prepareSupabaseImageUpload,
  relayUploadToSupabase,
} from './supabase.ts';
import { runExpiredPostsCleanup } from './cleanup.ts';
import {
  deletePushSubscriptionByEndpoint,
  dispatchNewPostPush,
  dispatchPostInteractionPush,
  dispatchTestPushToEndpoint,
  getVapidConfig,
  isPushStorageConfigured,
  isValidPushEndpointUrl,
  upsertPushSubscription,
  validatePushSubscribeBody,
} from './push.ts';

let bucketInitialized = false;

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Health & Environment Status
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      storageConfigured: isSupabaseStorageConfigured(),
      maxImageBytes: MAX_IMAGE_BYTES,
      timestamp: new Date().toISOString(),
    });
  });

  // Signed Anonymous Voter Session (for duplicate reaction prevention)
  app.get('/api/session/voter', (req, res) => {
    const rawCookie = parseCookie(req, 'dm_voter_token');
    let voterId = verifySignedVoterToken(rawCookie);
    if (!voterId) {
      voterId = generateVoterId();
      const signed = signVoterId(voterId);
      setVoterCookie(res, req, signed);
    }
    res.json({ voterId });
  });

  // Server-Side Content & Anti-Spam Validation
  app.post('/api/content/validate', (req, res) => {
    const ip = getClientIp(req);
    const ipHash = hashIp(ip);
    const rawCookie = parseCookie(req, 'dm_voter_token');
    const voterId = verifySignedVoterToken(rawCookie);
    const sessionKey = voterId ? hashIp(voterId) : ipHash;
    const kind = req.body?.kind === 'comment' ? 'comment' : 'post';
    const isEdit = Boolean(req.body?.isEdit);

    if (!isEdit) {
      const cooldownMs = kind === 'comment' ? 8_000 : 20_000;
      const cooldownCheck = checkCooldown(kind, sessionKey, cooldownMs);
      if (!cooldownCheck.allowed) {
        res.status(429).json({
          error: `Please wait ${cooldownCheck.retryAfterSec}s before sending another ${kind}.`,
        });
        return;
      }

      const limitCheck = checkRateLimit(
        kind === 'comment' ? 'comment' : 'post',
        ipHash,
        kind === 'comment' ? 15 : 8,
        kind === 'comment' ? 10 * 60 * 1000 : 15 * 60 * 1000
      );

      if (!limitCheck.allowed) {
        res.status(429).json({
          error: `Spam protection: too many ${kind}s recently. Please wait ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }
    }

    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const authorAlias = typeof req.body?.authorAlias === 'string' ? req.body.authorAlias.trim() : '';
    if (authorAlias) {
      if (/(?:https?:\/\/|www\.)\S+/i.test(authorAlias) || /(.)\1{8,}/.test(authorAlias)) {
        res.status(400).json({ error: 'Display name cannot contain links or spam characters.' });
        return;
      }
    }

    const imageUrls = Array.isArray(req.body?.images) ? req.body.images : [];
    const maxLength =
      typeof req.body?.maxLength === 'number'
        ? Math.min(2000, Math.max(100, req.body.maxLength))
        : kind === 'comment'
          ? 1000
          : 2000;

    if (kind === 'post' && imageUrls.length > 3) {
      res.status(400).json({ error: 'Maximum 3 images allowed per post.' });
      return;
    }

    if (kind === 'post' && imageUrls.length > 0) {
      for (const url of imageUrls) {
        if (typeof url !== 'string' || !isValidPublicSupabaseUrl(url)) {
          res.status(400).json({ error: 'Invalid or unverified image URL.' });
          return;
        }
      }
    }

    const result = validateUserContent(content, {
      maxLength,
      allowEmpty: kind === 'post' && imageUrls.length > 0,
      maxLinks: kind === 'comment' ? 3 : 6,
      maxNewlines: kind === 'comment' ? 6 : 20,
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error || 'Validation failed.' });
      return;
    }

    if (!isEdit && result.sanitized) {
      const dupCheck = checkDuplicateSubmission(
        `${kind}:${sessionKey}`,
        result.sanitized,
        kind === 'comment' ? 3 : 6
      );
      if (!dupCheck.ok) {
        res.status(429).json({ error: dupCheck.error || 'Duplicate spam blocked.' });
        return;
      }
      recordCooldown(kind, sessionKey);
    }

    res.json({
      ok: true,
      sanitized: result.sanitized,
      topics: result.topics,
    });
  });

  // Server-Side Reaction Validation
  app.post('/api/reactions/validate', (req, res) => {
    const ip = getClientIp(req);
    const ipHash = hashIp(ip);

    const limitCheck = checkRateLimit('reaction', ipHash, 60, 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Reaction rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const postId = typeof req.body?.postId === 'string' ? req.body.postId : '';
    const nextType = req.body?.nextType;

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
      res.status(400).json({ error: 'Invalid post ID.' });
      return;
    }

    if (nextType !== 'like' && nextType !== 'dislike' && nextType !== 'none') {
      res.status(400).json({ error: 'Invalid reaction type.' });
      return;
    }

    const rawCookie = parseCookie(req, 'dm_voter_token');
    let voterId = verifySignedVoterToken(rawCookie);
    if (!voterId) {
      voterId = generateVoterId();
      setVoterCookie(res, req, signVoterId(voterId));
    }

    const check = validateReactionTransition(ipHash, voterId, postId, nextType);
    if (!check.ok) {
      res.status(409).json({ error: check.reason || 'Duplicate reaction blocked.' });
      return;
    }

    res.json({ ok: true, voterId });
  });

  // Supabase Storage Upload Preparation
  app.post('/api/uploads/prepare', async (req, res) => {
    const ip = getClientIp(req);
    const limitCheck = checkRateLimit('upload', hashIp(ip), 15, 15 * 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Upload rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    if (!isSupabaseStorageConfigured()) {
      res.status(503).json({
        code: 'SUPABASE_NOT_CONFIGURED',
        error:
          'Supabase Storage is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (and optionally SUPABASE_SERVICE_ROLE_KEY) in your hosting environment variables and redeploy.',
      });
      return;
    }

    if (!bucketInitialized) {
      bucketInitialized = true;
      await ensureSupabaseBucket();
    }

    const contentType = typeof req.body?.contentType === 'string' ? req.body.contentType : '';
    const contentLength = Number(req.body?.contentLength);

    try {
      const prepared = await prepareSupabaseImageUpload({ contentType, contentLength });
      res.json(prepared);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'UPLOAD_PREP_FAILED';
      if (msg === 'INVALID_SUPABASE_URL') {
        res.status(400).json({
          error:
            'Invalid VITE_SUPABASE_URL. Use your Supabase Project URL (e.g., https://your-project.supabase.co).',
        });
        return;
      }
      if (msg === 'INVALID_MIME_TYPE') {
        res.status(400).json({ error: 'Only WebP, JPEG, and PNG images are permitted.' });
        return;
      }
      if (msg === 'INVALID_FILE_SIZE') {
        res.status(400).json({ error: 'Compressed image must be 250 KB or smaller.' });
        return;
      }
      res.status(500).json({ error: 'Unable to prepare image upload.' });
    }
  });

  // Same-origin binary relay fallback when direct browser -> Supabase fetch fails (e.g., DNS/CORS)
  app.post(
    '/api/uploads/relay',
    express.raw({ type: ['image/webp', 'image/jpeg', 'image/png'], limit: '300kb' }),
    async (req, res) => {
      const ip = getClientIp(req);
      const limitCheck = checkRateLimit('upload', hashIp(ip), 20, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        res.status(429).json({
          error: `Upload rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      if (!bucketInitialized) {
        bucketInitialized = true;
        await ensureSupabaseBucket();
      }

      const contentType = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const objectKey = String(req.headers['x-object-key'] || '').trim();
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

      const result = await relayUploadToSupabase({ objectKey, contentType, buffer });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error || 'Relay upload failed.' });
        return;
      }
      res.json({ ok: true, objectKey, publicUrl: result.publicUrl });
    }
  );

  // Author media cleanup when deleting a photo post
  app.post('/api/posts/delete-media', async (req, res) => {
    const postId = typeof req.body?.postId === 'string' ? req.body.postId : '';
    const authorSecret = typeof req.body?.authorSecret === 'string' ? req.body.authorSecret : '';
    const imageKeys = Array.isArray(req.body?.imageKeys) ? req.body.imageKeys : [];

    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId) || authorSecret.length < 16 || imageKeys.length === 0) {
      res.json({ ok: true, deleted: 0 });
      return;
    }

    const cfg = loadFirebaseConfig() as { projectId?: string; firestoreDatabaseId?: string; apiKey?: string } | null;
    if (!cfg?.projectId || !cfg?.apiKey) {
      res.json({ ok: true, deleted: 0 });
      return;
    }

    const dbId = cfg.firestoreDatabaseId || '(default)';
    const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(dbId)}/documents/posts/${encodeURIComponent(postId)}?key=${encodeURIComponent(cfg.apiKey)}`;
    const docRes = await fetch(docUrl);
    if (!docRes.ok) {
      res.json({ ok: true, deleted: 0 });
      return;
    }
    const docJson = (await docRes.json()) as {
      fields?: { authorKeyHash?: { stringValue?: string } };
    };
    const expectedHash = docJson.fields?.authorKeyHash?.stringValue || '';
    const providedHash = crypto.createHash('sha256').update(authorSecret).digest('hex');
    if (
      expectedHash.length !== 64 ||
      !crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(providedHash))
    ) {
      res.status(403).json({ error: 'Author ownership verification failed.' });
      return;
    }

    const delRes = await deleteSupabaseImages(imageKeys.map(String));
    res.json({ ok: true, deleted: delRes.deleted });
  });

  // Scheduled 30-Day Photo Post Expiration Cleanup (supports POST and Vercel Cron GET)
  const handleCleanup = async (req: express.Request, res: express.Response) => {
    const cronSecret = process.env.CRON_SECRET?.trim();
    const providedCron = req.headers['x-cron-secret'];
    const bearerCron = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice('Bearer '.length).trim()
      : '';

    let authorized = false;
    if (
      cronSecret &&
      ((typeof providedCron === 'string' && providedCron === cronSecret) ||
        bearerCron === cronSecret)
    ) {
      authorized = true;
    } else {
      const adminCheck = await verifyAdminRequest(req);
      authorized = adminCheck.authorized;
    }

    if (!authorized) {
      res.status(403).json({ error: 'Unauthorized cleanup trigger.' });
      return;
    }

    const result = await runExpiredPostsCleanup();
    res.json(result);
  };

  app.post('/api/cron/cleanup', handleCleanup);
  app.get('/api/cron/cleanup', handleCleanup);

  // ---------------------------------------------------------------------------
  // Admin Console (/adminlogin) Endpoints
  // ---------------------------------------------------------------------------
  app.get('/api/admin/auth-status', async (_req, res) => {
    const status = await getAdminAuthStatus();
    res.json(status);
  });

  app.post('/api/admin/claim', async (req, res) => {
    const ip = getClientIp(req);
    const limitCheck = checkRateLimit('admin-auth', hashIp(ip), 10, 15 * 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Too many authentication attempts. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const claimed = await claimAdminCredentials(username, password);
    if (!claimed.ok) {
      res.status(400).json({ error: claimed.error || 'Unable to initialize admin credentials.' });
      return;
    }

    const cleanUser = username.trim();
    const token = issueAdminSessionToken(cleanUser);
    const proof = getAdminMutationProof();
    res.json({ ok: true, token, username: cleanUser, ...proof });
  });

  app.post('/api/admin/login', async (req, res) => {
    const ip = getClientIp(req);
    const limitCheck = checkRateLimit('admin-auth', hashIp(ip), 10, 15 * 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Too many login attempts. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const verified = await verifyAdminLogin(username, password);
    if (!verified.ok || !verified.username) {
      res.status(401).json({ error: verified.error || 'Invalid credentials.' });
      return;
    }

    const token = issueAdminSessionToken(verified.username);
    const proof = getAdminMutationProof();
    res.json({ ok: true, token, username: verified.username, ...proof });
  });

  app.get('/api/admin/verify', (req, res) => {
    const check = verifyAdminSessionToken(req.headers.authorization);
    if (!check.authorized) {
      res.status(401).json({ error: 'Admin session expired or invalid.' });
      return;
    }
    res.json({ ok: true, username: check.username, ...getAdminMutationProof() });
  });

  app.post('/api/admin/site-config', async (req, res) => {
    const check = verifyAdminSessionToken(req.headers.authorization);
    if (!check.authorized) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const validated = validateSiteConfigPayload((req.body || {}) as Record<string, unknown>);
    if ('error' in validated) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const proof = getAdminMutationProof();
    try {
      const db = getAdminFirestoreDb();
      if (db) {
        await db.doc('siteConfig/adminLock').set({
          tokenHash: proof.mutationHash,
          ts: FieldValue.serverTimestamp(),
        });
        await db.doc('siteConfig/public').set({
          ...validated.config,
          updatedAt: FieldValue.serverTimestamp(),
        });
        res.json({ ok: true, appliedOnServer: true, config: validated.config });
        return;
      }
    } catch {
      // Fallback to client proof commit when Firestore Admin ADC is unavailable
    }

    res.json({ ok: true, appliedOnServer: false, config: validated.config, ...proof });
  });

  app.post('/api/admin/posts/pin', async (req, res) => {
    const check = verifyAdminSessionToken(req.headers.authorization);
    if (!check.authorized) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const postId = typeof req.body?.postId === 'string' ? req.body.postId : '';
    const isPinned = Boolean(req.body?.isPinned);
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
      res.status(400).json({ error: 'Invalid post ID.' });
      return;
    }

    const proof = getAdminMutationProof();
    try {
      const db = getAdminFirestoreDb();
      if (db) {
        await db.doc('siteConfig/adminLock').set({
          tokenHash: proof.mutationHash,
          ts: FieldValue.serverTimestamp(),
        });
        await db.doc(`posts/${postId}`).update({
          isPinned,
          pinnedAt: isPinned ? FieldValue.serverTimestamp() : null,
        });
        res.json({ ok: true, appliedOnServer: true, isPinned });
        return;
      }
    } catch {
      // Fallback below
    }

    res.json({ ok: true, appliedOnServer: false, isPinned, ...proof });
  });

  app.post('/api/admin/posts/delete', async (req, res) => {
    const check = verifyAdminSessionToken(req.headers.authorization);
    if (!check.authorized) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const postId = typeof req.body?.postId === 'string' ? req.body.postId : '';
    const imageKeys = Array.isArray(req.body?.imageKeys) ? req.body.imageKeys.map(String) : [];
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
      res.status(400).json({ error: 'Invalid post ID.' });
      return;
    }

    const mediaRes = imageKeys.length > 0 ? await deleteSupabaseImages(imageKeys) : { deleted: 0 };
    const proof = getAdminMutationProof();

    try {
      const db = getAdminFirestoreDb();
      if (db) {
        const postRef = db.doc(`posts/${postId}`);
        const commentsSnap = await postRef.collection('comments').limit(400).get();
        if (!commentsSnap.empty) {
          const b = db.batch();
          commentsSnap.docs.forEach((c) => b.delete(c.ref));
          await b.commit();
        }
        const reactionsSnap = await postRef.collection('reactions').limit(400).get();
        if (!reactionsSnap.empty) {
          const b = db.batch();
          reactionsSnap.docs.forEach((r) => b.delete(r.ref));
          await b.commit();
        }
        await postRef.delete();
        res.json({ ok: true, appliedOnServer: true, imagesDeleted: mediaRes.deleted });
        return;
      }
    } catch {
      // Fallback below
    }

    res.json({ ok: true, appliedOnServer: false, imagesDeleted: mediaRes.deleted, ...proof });
  });

  app.get('/api/admin/reports', async (req, res) => {
    const check = verifyAdminSessionToken(req.headers.authorization);
    if (!check.authorized) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    try {
      const db = getAdminFirestoreDb();
      if (!db) {
        res.json({ ok: true, reports: [], serverFirestoreUnavailable: true });
        return;
      }
      const snap = await db.collection('reports').orderBy('createdAt', 'desc').limit(50).get();
      const reports = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          targetType: data.targetType || 'post',
          targetId: data.targetId || '',
          postId: data.postId || '',
          reason: data.reason || 'other',
          details: data.details || '',
          status: data.status || 'pending',
          createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
        };
      });
      res.json({ ok: true, reports, serverFirestoreUnavailable: false });
    } catch {
      res.json({ ok: true, reports: [], serverFirestoreUnavailable: true });
    }
  });

  app.post('/api/admin/reports/status', async (req, res) => {
    const check = verifyAdminSessionToken(req.headers.authorization);
    if (!check.authorized) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const reportId = typeof req.body?.reportId === 'string' ? req.body.reportId : '';
    const status = req.body?.status;
    if (
      !/^[a-zA-Z0-9_-]{1,128}$/.test(reportId) ||
      !['reviewed', 'dismissed', 'action_taken'].includes(status)
    ) {
      res.status(400).json({ error: 'Invalid report update.' });
      return;
    }

    try {
      const db = getAdminFirestoreDb();
      if (!db) {
        res.status(503).json({ error: 'Server Firestore credentials unavailable.' });
        return;
      }
      await db.doc(`reports/${reportId}`).update({ status });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to update report status.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Standard Web Push (VAPID + Supabase) Endpoints
  // ---------------------------------------------------------------------------
  app.get('/api/push/public-key', (_req, res) => {
    const vapid = getVapidConfig();
    res.json({
      ok: true,
      configured: vapid.configured && isPushStorageConfigured(),
      vapidConfigured: vapid.configured,
      storageReady: isPushStorageConfigured(),
      publicKey: vapid.configured ? vapid.publicKey : null,
    });
  });

  app.post('/api/push/subscribe', async (req, res) => {
    const ip = getClientIp(req);
    const limitCheck = checkRateLimit('push-sub', hashIp(ip), 20, 15 * 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Too many subscription updates. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const vapid = getVapidConfig();
    if (!vapid.configured) {
      res.status(503).json({
        code: 'VAPID_NOT_CONFIGURED',
        error: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured on the server.',
      });
      return;
    }

    const validated = validatePushSubscribeBody((req.body || {}) as Record<string, unknown>);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const ua = String(req.headers['user-agent'] || '');
    const saved = await upsertPushSubscription(validated.data, ua);
    if (!saved.ok) {
      res.status(saved.status).json({ code: saved.code, error: saved.error });
      return;
    }

    res.json({ ok: true });
  });

  app.post('/api/push/unsubscribe', async (req, res) => {
    const ip = getClientIp(req);
    const limitCheck = checkRateLimit('push-unsub', hashIp(ip), 30, 15 * 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const endpoint = req.body?.endpoint;
    if (!isValidPushEndpointUrl(endpoint)) {
      res.status(400).json({ error: 'Invalid push subscription endpoint.' });
      return;
    }

    const result = await deletePushSubscriptionByEndpoint(endpoint);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/push/notify-new-post', async (req, res) => {
    const ip = getClientIp(req);
    const limitCheck = checkRateLimit('push-new-post', hashIp(ip), 15, 15 * 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Push rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const postId = typeof req.body?.postId === 'string' ? req.body.postId : '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
      res.status(400).json({ error: 'Invalid post ID.' });
      return;
    }

    const result = await dispatchNewPostPush(postId);
    res.json(result);
  });

  app.post('/api/push/notify-interaction', async (req, res) => {
    const ip = getClientIp(req);
    const ipHash = hashIp(ip);
    const limitCheck = checkRateLimit('push-interaction', ipHash, 40, 5 * 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Push rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const postId = typeof req.body?.postId === 'string' ? req.body.postId : '';
    const kind = req.body?.kind === 'like' || req.body?.kind === 'comment' ? req.body.kind : null;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId) || !kind) {
      res.status(400).json({ error: 'Invalid interaction notification request.' });
      return;
    }

    const rawCookie = parseCookie(req, 'dm_voter_token');
    const voterId = verifySignedVoterToken(rawCookie);
    const actorKey = voterId ? hashIp(voterId) : ipHash;

    const result = await dispatchPostInteractionPush({ postId, kind, actorKey });
    res.json(result);
  });

  app.post('/api/push/test', async (req, res) => {
    const ip = getClientIp(req);
    const limitCheck = checkRateLimit('push-test', hashIp(ip), 10, 10 * 60 * 1000);
    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Test notification limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const endpoint = req.body?.endpoint;
    if (!isValidPushEndpointUrl(endpoint)) {
      res.status(400).json({ error: 'Invalid push subscription endpoint.' });
      return;
    }

    const result = await dispatchTestPushToEndpoint(endpoint);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  return app;
}
