import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const SUPABASE_BUCKET = 'darkmonastalks-images';
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const VOTER_COOKIE_NAME = 'dm_voter_token';

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

interface VercelRequest extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface VercelResponse extends ServerResponse {
  status?: (code: number) => VercelResponse;
  json?: (data: unknown) => void;
}

function sendJson(res: VercelResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

async function readRawBody(req: VercelRequest, maxBytes: number): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
    return req.body;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: VercelRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  const raw = await readRawBody(req, 64 * 1024);
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function getVoterSecret(): Buffer {
  const envSecret = process.env.VOTER_TOKEN_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return Buffer.from(envSecret, 'utf8');
  }
  const fallbackSeed =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.VITE_SUPABASE_ANON_KEY?.trim() ||
    process.env.VERCEL_PROJECT_ID?.trim() ||
    'dark-monastalks-default-voter-hmac-2026';
  return crypto.createHash('sha256').update(fallbackSeed).digest();
}

function getClientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function hashIp(ip: string): string {
  return crypto.createHmac('sha256', getVoterSecret()).update(ip).digest('hex').slice(0, 16);
}

const rateBuckets = new Map<string, number[]>();

function checkRateLimit(
  scope: string,
  identifier: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const key = `${scope}:${identifier}`;
  const list = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxRequests) {
    const oldest = list[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateBuckets.set(key, list);
    return { allowed: false, retryAfterSec };
  }
  list.push(now);
  rateBuckets.set(key, list);
  return { allowed: true, retryAfterSec: 0 };
}

function parseCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    if (pair.slice(0, idx).trim() === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return undefined;
}

function generateVoterId(): string {
  return `dm_v_${crypto.randomBytes(16).toString('base64url')}`;
}

function signVoterId(voterId: string): string {
  const sig = crypto.createHmac('sha256', getVoterSecret()).update(voterId).digest('base64url');
  return `${voterId}.${sig}`;
}

function verifySignedVoterToken(token: string | undefined): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [voterId, providedSig] = parts;
  if (!/^dm_v_[a-zA-Z0-9_-]{12,48}$/.test(voterId)) return null;
  const expectedSig = crypto.createHmac('sha256', getVoterSecret()).update(voterId).digest('base64url');
  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return voterId;
}

function setVoterCookie(res: ServerResponse, req: IncomingMessage, signedToken: string): void {
  const isSecure = req.headers['x-forwarded-proto'] === 'https';
  const maxAge = 30 * 24 * 60 * 60;
  const parts = [
    `${VOTER_COOKIE_NAME}=${encodeURIComponent(signedToken)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    isSecure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

const reactionRegistry = new Map<string, { type: 'like' | 'dislike' | 'none'; updatedAt: number }>();

function validateReactionTransition(
  voterId: string,
  postId: string,
  nextType: 'like' | 'dislike' | 'none'
): { ok: boolean; reason?: string } {
  const key = `${voterId}:${postId}`;
  const existing = reactionRegistry.get(key);
  if (existing && existing.type === nextType && nextType !== 'none') {
    return { ok: false, reason: 'Duplicate reaction on the same post is not permitted.' };
  }
  reactionRegistry.set(key, { type: nextType, updatedAt: Date.now() });
  return { ok: true };
}

function stripWrappingQuotes(val: string): string {
  return val.trim().replace(/^["']+|["']+$/g, '').trim();
}

function getSupabaseUrl(): string {
  let raw = stripWrappingQuotes(
    process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  ).replace(/\/+$/, '');
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) {
    raw = `https://${raw}`;
  }
  try {
    const parsed = new URL(raw);
    return parsed.origin;
  } catch {
    return '';
  }
}

function getSupabaseAnonKey(): string {
  return stripWrappingQuotes(
    process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || ''
  );
}

function getSupabaseServiceRoleKey(): string {
  return stripWrappingQuotes(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
}

function isSupabaseStorageConfigured(): boolean {
  return Boolean(getSupabaseUrl() && (getSupabaseAnonKey() || getSupabaseServiceRoleKey()));
}

function isValidPublicSupabaseUrl(url: string): boolean {
  const base = getSupabaseUrl();
  if (!base) return false;
  return url.startsWith(`${base}/storage/v1/object/public/${SUPABASE_BUCKET}/posts/`);
}

function loadFirebaseWebConfig(): { projectId: string; apiKey: string; firestoreDatabaseId?: string } {
  const cfgRaw = fs.readFileSync(
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    'utf8'
  );
  return JSON.parse(cfgRaw) as { projectId: string; apiKey: string; firestoreDatabaseId?: string };
}

function validateUserContent(
  text: string,
  options: { maxLength: number; allowEmpty?: boolean }
): { ok: boolean; sanitized: string; topics: string[]; error?: string } {
  const sanitized = text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();

  if (!options.allowEmpty && sanitized.length === 0) {
    return { ok: false, sanitized: '', topics: [], error: 'Content cannot be empty.' };
  }
  if (sanitized.length > options.maxLength) {
    return {
      ok: false,
      sanitized: '',
      topics: [],
      error: `Content exceeds maximum length of ${options.maxLength} characters.`,
    };
  }
  const urlMatches = sanitized.match(/https?:\/\/\S+/gi) || [];
  if (urlMatches.length > 4) {
    return { ok: false, sanitized: '', topics: [], error: 'Too many links in a single submission.' };
  }
  if (/(.)\1{24,}/.test(sanitized)) {
    return { ok: false, sanitized: '', topics: [], error: 'Excessive repeated characters detected.' };
  }
  const tagMatches = sanitized.match(/#([a-zA-Z0-9_]{2,24})/g) || [];
  const topics = Array.from(new Set(tagMatches.map((t) => t.slice(1).toLowerCase()))).slice(0, 5);
  return { ok: true, sanitized, topics };
}

function resolveRoute(req: VercelRequest): string {
  const qRoute = req.query?.__route;
  if (typeof qRoute === 'string' && qRoute.length > 0) {
    return `/api/${qRoute.replace(/^\/+|\/+$/g, '')}`;
  }
  if (Array.isArray(qRoute) && qRoute.length > 0) {
    return `/api/${qRoute.join('/').replace(/^\/+|\/+$/g, '')}`;
  }
  const rawUrl = req.url || '/';
  const urlObj = new URL(rawUrl, 'http://localhost');
  const param = urlObj.searchParams.get('__route');
  if (param) {
    return `/api/${param.replace(/^\/+|\/+$/g, '')}`;
  }
  const normalized = urlObj.pathname.replace(/\/+$/, '');
  return normalized || '/';
}

let bucketChecked = false;

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  const route = resolveRoute(req);
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    if (route === '/api/health' && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        storageConfigured: isSupabaseStorageConfigured(),
        maxImageBytes: MAX_IMAGE_BYTES,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (route === '/api/session/voter' && method === 'GET') {
      const rawCookie = parseCookie(req, VOTER_COOKIE_NAME);
      let voterId = verifySignedVoterToken(rawCookie);
      if (!voterId) {
        voterId = generateVoterId();
        setVoterCookie(res, req, signVoterId(voterId));
      }
      sendJson(res, 200, { voterId });
      return;
    }

    if (route === '/api/content/validate' && method === 'POST') {
      const ip = getClientIp(req);
      const body = await readJsonBody(req);
      const kind = body.kind === 'comment' ? 'comment' : 'post';

      const limitCheck = checkRateLimit(
        kind === 'comment' ? 'comment' : 'post',
        hashIp(ip),
        kind === 'comment' ? 25 : 10,
        15 * 60 * 1000
      );
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Too many ${kind}s submitted recently. Please wait ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const content = typeof body.content === 'string' ? body.content : '';
      const imageUrls = Array.isArray(body.images) ? body.images : [];
      const maxLength =
        typeof body.maxLength === 'number'
          ? Math.min(2000, Math.max(100, body.maxLength))
          : kind === 'comment'
            ? 1000
            : 2000;

      if (kind === 'post' && imageUrls.length > 3) {
        sendJson(res, 400, { error: 'Maximum 3 images allowed per post.' });
        return;
      }

      if (kind === 'post' && imageUrls.length > 0) {
        for (const url of imageUrls) {
          if (typeof url !== 'string' || !isValidPublicSupabaseUrl(url)) {
            sendJson(res, 400, { error: 'Invalid or unverified image URL.' });
            return;
          }
        }
      }

      const result = validateUserContent(content, {
        maxLength,
        allowEmpty: kind === 'post' && imageUrls.length > 0,
      });

      if (!result.ok) {
        sendJson(res, 400, { error: result.error || 'Validation failed.' });
        return;
      }

      sendJson(res, 200, {
        ok: true,
        sanitized: result.sanitized,
        topics: result.topics,
      });
      return;
    }

    if (route === '/api/reactions/validate' && method === 'POST') {
      const ip = getClientIp(req);
      const ipHash = hashIp(ip);
      const limitCheck = checkRateLimit('reaction', ipHash, 60, 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Reaction rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId : '';
      const nextType = body.nextType;

      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }
      if (nextType !== 'like' && nextType !== 'dislike' && nextType !== 'none') {
        sendJson(res, 400, { error: 'Invalid reaction type.' });
        return;
      }

      const rawCookie = parseCookie(req, VOTER_COOKIE_NAME);
      const clientVoterId =
        typeof body.voterId === 'string' && /^dm_v_[a-zA-Z0-9_-]{12,48}$/.test(body.voterId)
          ? body.voterId
          : null;
      let voterId = verifySignedVoterToken(rawCookie) || clientVoterId;
      if (!voterId) {
        voterId = generateVoterId();
      }
      if (!verifySignedVoterToken(rawCookie)) {
        setVoterCookie(res, req, signVoterId(voterId));
      }

      const check = validateReactionTransition(voterId, postId, nextType);
      if (!check.ok) {
        sendJson(res, 409, { error: check.reason || 'Duplicate reaction blocked.' });
        return;
      }

      sendJson(res, 200, { ok: true, voterId });
      return;
    }

    if (route === '/api/uploads/prepare' && method === 'POST') {
      const ip = getClientIp(req);
      const limitCheck = checkRateLimit('upload', hashIp(ip), 15, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Upload rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      if (!isSupabaseStorageConfigured()) {
        sendJson(res, 503, {
          code: 'SUPABASE_NOT_CONFIGURED',
          error:
            'Supabase Storage is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel Environment Variables and redeploy.',
        });
        return;
      }

      const body = await readJsonBody(req);
      const contentType = typeof body.contentType === 'string' ? body.contentType : '';
      const contentLength = Number(body.contentLength);

      const ext = ALLOWED_MIME_TO_EXT[contentType];
      if (!ext) {
        sendJson(res, 400, { error: 'Only WebP, JPEG, and PNG images are permitted.' });
        return;
      }
      if (!Number.isFinite(contentLength) || contentLength <= 0 || contentLength > MAX_IMAGE_BYTES) {
        sendJson(res, 400, { error: 'Compressed image must be 2 MB or smaller.' });
        return;
      }

      const supabaseUrl = getSupabaseUrl();
      const anonKey = getSupabaseAnonKey();
      const serviceKey = getSupabaseServiceRoleKey();
      if (!supabaseUrl || supabaseUrl.includes('supabase.com/dashboard')) {
        sendJson(res, 400, {
          error:
            'Invalid VITE_SUPABASE_URL. Use your Supabase Project URL (e.g., https://your-project.supabase.co), not the dashboard link.',
        });
        return;
      }

      const now = new Date();
      const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
      const objectKey = `posts/${ym}/${crypto.randomUUID()}.${ext}`;
      const publicUrl = `${supabaseUrl}/storage/v1/object/public/${SUPABASE_BUCKET}/${objectKey}`;

      if (serviceKey) {
        const { createClient } = await import('@supabase/supabase-js');
        const admin = createClient(supabaseUrl, serviceKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        if (!bucketChecked) {
          bucketChecked = true;
          try {
            const { data: buckets } = await admin.storage.listBuckets();
            if (!buckets?.some((b) => b.name === SUPABASE_BUCKET)) {
              await admin.storage.createBucket(SUPABASE_BUCKET, {
                public: true,
                fileSizeLimit: MAX_IMAGE_BYTES,
                allowedMimeTypes: ['image/webp', 'image/jpeg', 'image/png'],
              });
            }
          } catch {
            // continue to createSignedUploadUrl
          }
        }
        const { data, error } = await admin.storage
          .from(SUPABASE_BUCKET)
          .createSignedUploadUrl(objectKey);

        if (error || !data) {
          sendJson(res, 500, { error: error?.message || 'Unable to prepare signed upload.' });
          return;
        }
        sendJson(res, 200, {
          mode: 'signed',
          bucket: SUPABASE_BUCKET,
          objectKey,
          publicUrl,
          supabaseUrl,
          supabaseAnonKey: anonKey || undefined,
          token: data.token,
          signedUrl: data.signedUrl,
        });
        return;
      }

      sendJson(res, 200, {
        mode: 'direct',
        bucket: SUPABASE_BUCKET,
        objectKey,
        publicUrl,
        supabaseUrl,
        supabaseAnonKey: anonKey || undefined,
      });
      return;
    }

    if (route === '/api/uploads/relay' && method === 'POST') {
      const ip = getClientIp(req);
      const limitCheck = checkRateLimit('upload', hashIp(ip), 20, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Upload rate limit reached. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const supabaseUrl = getSupabaseUrl();
      const authKey = getSupabaseServiceRoleKey() || getSupabaseAnonKey();
      if (!supabaseUrl || !authKey) {
        sendJson(res, 503, {
          error:
            'Supabase Storage is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Vercel Environment Variables and redeploy.',
        });
        return;
      }

      const contentTypeHeader = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!ALLOWED_MIME_TO_EXT[contentTypeHeader]) {
        sendJson(res, 400, { error: 'Only WebP, JPEG, and PNG images are permitted.' });
        return;
      }

      const objectKeyHeader = String(req.headers['x-object-key'] || '').trim();
      if (!/^posts\/\d{4}-\d{2}\/[0-9a-f-]{36}\.(webp|jpg|png)$/i.test(objectKeyHeader)) {
        sendJson(res, 400, { error: 'Invalid upload object key.' });
        return;
      }

      const fileBuf = await readRawBody(req, MAX_IMAGE_BYTES + 1024);
      if (fileBuf.length === 0 || fileBuf.length > MAX_IMAGE_BYTES) {
        sendJson(res, 400, { error: 'Compressed image must be 2 MB or smaller.' });
        return;
      }

      const serviceKey = getSupabaseServiceRoleKey();
      if (serviceKey && !bucketChecked) {
        bucketChecked = true;
        try {
          const { createClient } = await import('@supabase/supabase-js');
          const admin = createClient(supabaseUrl, serviceKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          const { data: buckets } = await admin.storage.listBuckets();
          if (!buckets?.some((b) => b.name === SUPABASE_BUCKET)) {
            await admin.storage.createBucket(SUPABASE_BUCKET, {
              public: true,
              fileSizeLimit: MAX_IMAGE_BYTES,
              allowedMimeTypes: ['image/webp', 'image/jpeg', 'image/png'],
            });
          }
        } catch {
          // ignore
        }
      }

      const uploadEndpoint = `${supabaseUrl}/storage/v1/object/${SUPABASE_BUCKET}/${objectKeyHeader}`;
      const supaRes = await fetch(uploadEndpoint, {
        method: 'POST',
        headers: {
          apikey: authKey,
          Authorization: `Bearer ${authKey}`,
          'Content-Type': contentTypeHeader,
          'Cache-Control': '2592000',
          'x-upsert': 'false',
        },
        body: new Uint8Array(fileBuf),
      });

      if (!supaRes.ok) {
        const errText = await supaRes.text().catch(() => '');
        sendJson(res, supaRes.status >= 400 && supaRes.status < 500 ? supaRes.status : 502, {
          error:
            errText ||
            `Supabase Storage upload failed (${supaRes.status}). Check that bucket "${SUPABASE_BUCKET}" and supabase/storage_policies.sql are configured.`,
        });
        return;
      }

      const publicUrl = `${supabaseUrl}/storage/v1/object/public/${SUPABASE_BUCKET}/${objectKeyHeader}`;
      sendJson(res, 200, { ok: true, objectKey: objectKeyHeader, publicUrl });
      return;
    }

    if (route === '/api/posts/delete-media' && method === 'POST') {
      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId : '';
      const authorSecret = typeof body.authorSecret === 'string' ? body.authorSecret : '';
      const imageKeys = Array.isArray(body.imageKeys) ? body.imageKeys : [];

      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId) || authorSecret.length < 16) {
        sendJson(res, 400, { error: 'Invalid post deletion request.' });
        return;
      }

      const serviceKey = getSupabaseServiceRoleKey();
      const supabaseUrl = getSupabaseUrl();
      if (!serviceKey || !supabaseUrl || imageKeys.length === 0) {
        sendJson(res, 200, { ok: true, deleted: 0 });
        return;
      }

      const cfg = loadFirebaseWebConfig();
      const dbId = cfg.firestoreDatabaseId || '(default)';
      const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(dbId)}/documents/posts/${encodeURIComponent(postId)}?key=${encodeURIComponent(cfg.apiKey)}`;
      const docRes = await fetch(docUrl);
      if (!docRes.ok) {
        sendJson(res, 200, { ok: true, deleted: 0 });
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
        sendJson(res, 403, { error: 'Author ownership verification failed.' });
        return;
      }

      const validKeys = imageKeys.filter(
        (k): k is string =>
          typeof k === 'string' &&
          /^posts\/[a-zA-Z0-9_.\-/]{6,240}$/.test(k) &&
          !k.includes('..')
      );
      if (validKeys.length === 0) {
        sendJson(res, 200, { ok: true, deleted: 0 });
        return;
      }

      const { createClient } = await import('@supabase/supabase-js');
      const admin = createClient(supabaseUrl, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error } = await admin.storage.from(SUPABASE_BUCKET).remove(validKeys);
      sendJson(res, 200, { ok: !error, deleted: error ? 0 : validKeys.length });
      return;
    }

    if (route === '/api/cron/cleanup' && (method === 'GET' || method === 'POST')) {
      const cronSecret = process.env.CRON_SECRET?.trim();
      const providedCron = req.headers['x-cron-secret'];
      const authHeader = req.headers.authorization;
      const bearer =
        typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
          ? authHeader.slice('Bearer '.length).trim()
          : '';

      if (!cronSecret || (providedCron !== cronSecret && bearer !== cronSecret)) {
        sendJson(res, 403, { error: 'Unauthorized cleanup trigger.' });
        return;
      }

      const cfgRaw = fs.readFileSync(
        path.resolve(process.cwd(), 'firebase-applet-config.json'),
        'utf8'
      );
      const cfg = JSON.parse(cfgRaw) as { projectId: string; firestoreDatabaseId?: string };

      const { getApps, getApp, initializeApp } = await import('firebase-admin/app');
      const { getFirestore, Timestamp } = await import('firebase-admin/firestore');

      const app = getApps().length ? getApp() : initializeApp({ projectId: cfg.projectId });
      const db =
        cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
          ? getFirestore(app, cfg.firestoreDatabaseId)
          : getFirestore(app);

      const expiredSnap = await db
        .collection('posts')
        .where('expiresAt', '<=', Timestamp.now())
        .limit(50)
        .get();

      let postsDeleted = 0;
      const keysToDelete: string[] = [];

      for (const postDoc of expiredSnap.docs) {
        const data = postDoc.data();
        const hasImages = Array.isArray(data.images) && data.images.length > 0;
        if (data.postType === 'text' || data.hasExpiry !== true || !data.expiresAt || !hasImages) {
          continue;
        }
        if (Array.isArray(data.imageKeys)) {
          for (const k of data.imageKeys) {
            if (typeof k === 'string' && k.length > 0) keysToDelete.push(k);
          }
        }
        const commentsSnap = await postDoc.ref.collection('comments').limit(400).get();
        if (!commentsSnap.empty) {
          const b = db.batch();
          commentsSnap.docs.forEach((c) => b.delete(c.ref));
          await b.commit();
        }
        const reactionsSnap = await postDoc.ref.collection('reactions').limit(400).get();
        if (!reactionsSnap.empty) {
          const b = db.batch();
          reactionsSnap.docs.forEach((r) => b.delete(r.ref));
          await b.commit();
        }
        await postDoc.ref.delete();
        postsDeleted += 1;
      }

      const supabaseUrl = getSupabaseUrl();
      const serviceKey = getSupabaseServiceRoleKey();
      let imagesDeleted = 0;
      if (supabaseUrl && serviceKey && keysToDelete.length > 0) {
        const { createClient } = await import('@supabase/supabase-js');
        const admin = createClient(supabaseUrl, serviceKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const validKeys = keysToDelete.filter(
          (k) => /^posts\/[a-zA-Z0-9_.\-/]{6,240}$/.test(k) && !k.includes('..')
        );
        if (validKeys.length > 0) {
          const { error } = await admin.storage.from(SUPABASE_BUCKET).remove(validKeys);
          if (!error) imagesDeleted = validKeys.length;
        }
      }

      sendJson(res, 200, { ok: true, postsDeleted, imagesDeleted });
      return;
    }

    sendJson(res, 404, { error: 'API endpoint not found.' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Internal server error.';
    if (msg === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, { error: 'Payload too large.' });
      return;
    }
    sendJson(res, 500, { error: msg });
  }
}
