import 'dotenv/config';
import express from 'express';
import {
  checkRateLimit,
  generateVoterId,
  getClientIp,
  hashIp,
  parseCookie,
  setVoterCookie,
  signVoterId,
  validateReactionTransition,
  validateUserContent,
  verifyAdminRequest,
  verifySignedVoterToken,
} from './security.ts';
import {
  ensureSupabaseBucket,
  isSupabaseStorageConfigured,
  isValidPublicSupabaseUrl,
  MAX_IMAGE_BYTES,
  prepareSupabaseImageUpload,
} from './supabase.ts';
import { runExpiredPostsCleanup } from './cleanup.ts';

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
    const kind = req.body?.kind === 'comment' ? 'comment' : 'post';

    const limitCheck = checkRateLimit(
      kind === 'comment' ? 'comment' : 'post',
      hashIp(ip),
      kind === 'comment' ? 25 : 10,
      15 * 60 * 1000
    );

    if (!limitCheck.allowed) {
      res.status(429).json({
        error: `Too many ${kind}s submitted recently. Please wait ${limitCheck.retryAfterSec}s.`,
      });
      return;
    }

    const content = typeof req.body?.content === 'string' ? req.body.content : '';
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
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error || 'Validation failed.' });
      return;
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
      if (msg === 'INVALID_MIME_TYPE') {
        res.status(400).json({ error: 'Only WebP, JPEG, and PNG images are permitted.' });
        return;
      }
      if (msg === 'INVALID_FILE_SIZE') {
        res.status(400).json({ error: 'Compressed image must be 2 MB or smaller.' });
        return;
      }
      res.status(500).json({ error: 'Unable to prepare image upload.' });
    }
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

  return app;
}
