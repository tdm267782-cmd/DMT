import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const SUPABASE_BUCKET = 'darkmonastalks-images';
const MAX_IMAGE_BYTES = 250 * 1024;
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

const cooldownMap = new Map<string, number>();
const userSubmissionHistory = new Map<string, Array<{ hash: string; ts: number }>>();
const globalSubmissionHistory = new Map<string, number[]>();

function checkCooldown(
  scope: string,
  identifier: string,
  cooldownMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const key = `${scope}:${identifier}`;
  const last = cooldownMap.get(key);
  if (last && now - last < cooldownMs) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((cooldownMs - (now - last)) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordCooldown(scope: string, identifier: string): void {
  cooldownMap.set(`${scope}:${identifier}`, Date.now());
}

function checkDuplicateSubmission(
  userKey: string,
  text: string,
  minLengthForCheck: number
): { ok: boolean; error?: string } {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (normalized.length < minLengthForCheck) return { ok: true };

  const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 24);
  const now = Date.now();

  const existingUser = (userSubmissionHistory.get(userKey) || []).filter(
    (entry) => now - entry.ts < 10 * 60 * 1000
  );
  if (existingUser.some((entry) => entry.hash === hash)) {
    return {
      ok: false,
      error: 'Duplicate message detected. Please do not post the same content repeatedly.',
    };
  }

  const globalHits = (globalSubmissionHistory.get(hash) || []).filter(
    (ts) => now - ts < 5 * 60 * 1000
  );
  if (globalHits.length >= 3) {
    return {
      ok: false,
      error: 'Repetitive spam detected. Please wait or share something original.',
    };
  }

  existingUser.push({ hash, ts: now });
  userSubmissionHistory.set(userKey, existingUser.slice(-20));
  globalHits.push(now);
  globalSubmissionHistory.set(hash, globalHits.slice(-10));
  return { ok: true };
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

async function getAdminFirestoreDb() {
  const cfg = loadFirebaseWebConfig();
  const { cert, getApps, getApp, initializeApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');

  let app;
  if (getApps().length > 0) {
    app = getApp();
  } else {
    const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
    if (saRaw) {
      try {
        app = initializeApp({ credential: cert(JSON.parse(saRaw)), projectId: cfg.projectId });
      } catch {
        app = initializeApp({ projectId: cfg.projectId });
      }
    } else {
      app = initializeApp({ projectId: cfg.projectId });
    }
  }

  return cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, cfg.firestoreDatabaseId)
    : getFirestore(app);
}

// ---------------------------------------------------------------------------
// Admin Console (/adminlogin) Auth, Session & Config Helpers
// ---------------------------------------------------------------------------
const ADMIN_EPHEMERAL_SECRET = crypto.randomBytes(32);

interface StoredAdminAuth {
  username: string;
  salt: string;
  hashHex: string;
}

let memoryClaimedAdmin: StoredAdminAuth | null = null;

function getAdminSessionSecret(): Buffer {
  const envSecret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return Buffer.from(envSecret, 'utf8');
  }
  const envSeed = [
    process.env.ADMIN_PASSWORD?.trim(),
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
    process.env.VOTER_TOKEN_SECRET?.trim(),
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim(),
    process.env.VERCEL_PROJECT_ID?.trim(),
  ]
    .filter(Boolean)
    .join('|');
  if (envSeed) {
    return crypto.createHash('sha256').update(`dm-admin-session-v1:${envSeed}`).digest();
  }
  return ADMIN_EPHEMERAL_SECRET;
}

function getAdminMutationProof(): { mutationSecret: string; mutationHash: string } {
  const mutationSecret = crypto
    .createHmac('sha256', getAdminSessionSecret())
    .update('admin-mutation-proof-v1')
    .digest('hex');
  const mutationHash = crypto.createHash('sha256').update(mutationSecret).digest('hex');
  return { mutationSecret, mutationHash };
}

function getEnvAdminCreds(): { username: string; password: string } | null {
  const username = process.env.ADMIN_USERNAME?.trim() || '';
  const password = process.env.ADMIN_PASSWORD?.trim() || '';
  if (username && password) {
    return { username, password };
  }
  return null;
}

async function getClaimedAdminCreds(): Promise<StoredAdminAuth | null> {
  if (memoryClaimedAdmin) return memoryClaimedAdmin;
  try {
    const db = await getAdminFirestoreDb();
    const snap = await db.doc('siteConfig/adminAuth').get();
    if (!snap.exists) return null;
    const d = snap.data() as Partial<StoredAdminAuth>;
    if (d.username && d.salt && d.hashHex) {
      memoryClaimedAdmin = { username: d.username, salt: d.salt, hashHex: d.hashHex };
      return memoryClaimedAdmin;
    }
  } catch {
    // Firestore Admin unavailable without service account
  }
  return null;
}

async function getAdminAuthStatus(): Promise<{
  configured: boolean;
  mode: 'env' | 'claimed' | 'unclaimed';
}> {
  if (getEnvAdminCreds()) {
    return { configured: true, mode: 'env' };
  }
  const claimed = await getClaimedAdminCreds();
  if (claimed) {
    return { configured: true, mode: 'claimed' };
  }
  return { configured: false, mode: 'unclaimed' };
}

async function claimAdminCredentials(
  username: string,
  password: string
): Promise<{ ok: boolean; error?: string }> {
  const status = await getAdminAuthStatus();
  if (status.configured) {
    return { ok: false, error: 'Admin credentials are already configured.' };
  }
  const cleanUser = username.trim();
  if (cleanUser.length < 3 || cleanUser.length > 36) {
    return { ok: false, error: 'Username must be between 3 and 36 characters.' };
  }
  if (password.length < 8 || password.length > 128) {
    return { ok: false, error: 'Password must be between 8 and 128 characters.' };
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hashHex = crypto.scryptSync(password, salt, 64).toString('hex');
  const record: StoredAdminAuth = { username: cleanUser, salt, hashHex };
  memoryClaimedAdmin = record;

  try {
    const db = await getAdminFirestoreDb();
    await db.doc('siteConfig/adminAuth').set({
      ...record,
      claimedAt: new Date(),
    });
  } catch {
    // Stored in runtime memory if Firestore Admin ADC is unavailable
  }

  return { ok: true };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = crypto.createHash('sha256').update(a).digest();
  const bufB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

async function verifyAdminLogin(
  username: string,
  password: string
): Promise<{ ok: boolean; username?: string; error?: string }> {
  const cleanUser = username.trim();
  const envCreds = getEnvAdminCreds();
  if (envCreds) {
    const userOk = timingSafeStringEqual(cleanUser, envCreds.username);
    const passOk = timingSafeStringEqual(password, envCreds.password);
    if (userOk && passOk) {
      return { ok: true, username: envCreds.username };
    }
    return { ok: false, error: 'Invalid admin username or password.' };
  }

  const claimed = await getClaimedAdminCreds();
  if (!claimed) {
    return { ok: false, error: 'Admin account is not initialized yet.' };
  }
  const userOk = timingSafeStringEqual(cleanUser, claimed.username);
  const candidateHash = crypto.scryptSync(password, claimed.salt, 64);
  const storedHash = Buffer.from(claimed.hashHex, 'hex');
  const passOk =
    candidateHash.length === storedHash.length && crypto.timingSafeEqual(candidateHash, storedHash);
  if (userOk && passOk) {
    return { ok: true, username: claimed.username };
  }
  return { ok: false, error: 'Invalid admin username or password.' };
}

function issueAdminSessionToken(username: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: username,
      role: 'admin',
      exp: Date.now() + 8 * 60 * 60 * 1000,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAdminSessionSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminSessionToken(
  authHeader: string | string[] | undefined
): { authorized: boolean; username?: string } {
  const rawHeader = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!rawHeader || !rawHeader.startsWith('Bearer ')) {
    return { authorized: false };
  }
  const token = rawHeader.slice('Bearer '.length).trim();
  const parts = token.split('.');
  if (parts.length !== 2) return { authorized: false };
  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getAdminSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  const bufA = Buffer.from(providedSig);
  const bufB = Buffer.from(expectedSig);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { authorized: false };
  }
  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: string;
      role?: string;
      exp?: number;
    };
    if (decoded.role !== 'admin' || !decoded.sub || typeof decoded.exp !== 'number') {
      return { authorized: false };
    }
    if (decoded.exp < Date.now()) {
      return { authorized: false };
    }
    return { authorized: true, username: decoded.sub };
  } catch {
    return { authorized: false };
  }
}

function validateSiteConfigPayload(raw: Record<string, unknown>) {
  const siteName =
    typeof raw.siteName === 'string' && raw.siteName.trim().length > 0
      ? raw.siteName.trim().slice(0, 64)
      : 'DARK MONASTALKS';
  const siteSubtitle =
    typeof raw.siteSubtitle === 'string' ? raw.siteSubtitle.trim().slice(0, 48) : 'SINCE 2026';
  const logoRaw =
    typeof raw.logoUrl === 'string' && raw.logoUrl.trim().length > 0
      ? raw.logoUrl.trim().slice(0, 512)
      : '/assets/aistudio/logo.webp';

  if (!logoRaw.startsWith('/') && !logoRaw.startsWith('https://')) {
    return { ok: false as const, error: 'Logo URL must start with "/" or "https://".' };
  }

  const maintenanceMode = Boolean(raw.maintenanceMode);
  const maintenanceMessage =
    typeof raw.maintenanceMessage === 'string'
      ? raw.maintenanceMessage.trim().slice(0, 500)
      : 'Dark Monastalks is currently under maintenance. Please check back soon.';
  const communityDescription =
    typeof raw.communityDescription === 'string'
      ? raw.communityDescription.trim().slice(0, 400)
      : '';
  const announcementBanner =
    typeof raw.announcementBanner === 'string'
      ? raw.announcementBanner.trim().slice(0, 240)
      : '';
  const postingEnabled = raw.postingEnabled === undefined ? true : Boolean(raw.postingEnabled);

  const maxPostLength = Math.min(
    2000,
    Math.max(200, Math.round(Number(raw.maxPostLength) || 2000))
  );
  const maxImagesPerPost = Math.min(
    3,
    Math.max(0, Math.round(Number(raw.maxImagesPerPost ?? 3)))
  );
  const postRetentionDays = Math.min(
    30,
    Math.max(1, Math.round(Number(raw.postRetentionDays) || 30))
  );

  const guidelines = Array.isArray(raw.guidelines)
    ? raw.guidelines
        .filter((g): g is string => typeof g === 'string')
        .map((g) => g.trim().slice(0, 200))
        .filter(Boolean)
        .slice(0, 10)
    : [];

  return {
    ok: true as const,
    config: {
      maintenanceMode,
      maintenanceMessage,
      siteName,
      siteSubtitle,
      logoUrl: logoRaw,
      communityDescription,
      announcementBanner,
      postingEnabled,
      maxPostLength,
      maxImagesPerPost,
      postRetentionDays,
      guidelines,
    },
  };
}

function validateUserContent(
  text: string,
  options: { maxLength: number; allowEmpty?: boolean; maxLinks?: number; maxNewlines?: number }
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
  const newlineCount = (sanitized.match(/\n/g) || []).length;
  if (newlineCount > (options.maxNewlines ?? 20)) {
    return { ok: false, sanitized: '', topics: [], error: 'Too many line breaks in submission.' };
  }
  const urlMatches = sanitized.match(/(?:https?:\/\/|www\.)\S+/gi) || [];
  if (urlMatches.length > (options.maxLinks ?? 6)) {
    return { ok: false, sanitized: '', topics: [], error: 'Too many links in a single submission.' };
  }
  if (/(.)\1{10,}/.test(sanitized)) {
    return { ok: false, sanitized: '', topics: [], error: 'Excessive repeated characters detected.' };
  }
  const words = sanitized.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 6) {
    let consecutive = 1;
    for (let i = 1; i < words.length; i++) {
      if (words[i] === words[i - 1]) {
        consecutive++;
        if (consecutive >= 5) {
          return { ok: false, sanitized: '', topics: [], error: 'Repetitive word spam detected.' };
        }
      } else {
        consecutive = 1;
      }
    }
    if (words.length >= 10) {
      const freq = new Map<string, number>();
      for (const w of words) freq.set(w, (freq.get(w) || 0) + 1);
      const maxCount = Math.max(...freq.values());
      if (maxCount / words.length >= 0.7) {
        return { ok: false, sanitized: '', topics: [], error: 'Repetitive spam content detected.' };
      }
    }
  }
  const tagMatches = sanitized.match(/(?:^|\s)#([a-zA-Z0-9_]{2,24})/g) || [];
  if (tagMatches.length > 8) {
    return { ok: false, sanitized: '', topics: [], error: 'Too many #hashtags in a single submission.' };
  }
  const topics = Array.from(
    new Set(tagMatches.map((t) => t.trim().slice(1).toLowerCase()))
  ).slice(0, 5);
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
      const ipHash = hashIp(ip);
      const rawCookie = parseCookie(req, VOTER_COOKIE_NAME);
      const voterId = verifySignedVoterToken(rawCookie);
      const sessionKey = voterId ? hashIp(voterId) : ipHash;
      const body = await readJsonBody(req);
      const kind = body.kind === 'comment' ? 'comment' : 'post';
      const isEdit = Boolean(body.isEdit);

      if (!isEdit) {
        const cooldownMs = kind === 'comment' ? 8_000 : 20_000;
        const cooldownCheck = checkCooldown(kind, sessionKey, cooldownMs);
        if (!cooldownCheck.allowed) {
          sendJson(res, 429, {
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
          sendJson(res, 429, {
            error: `Spam protection: too many ${kind}s recently. Please wait ${limitCheck.retryAfterSec}s.`,
          });
          return;
        }
      }

      const content = typeof body.content === 'string' ? body.content : '';
      const authorAlias = typeof body.authorAlias === 'string' ? body.authorAlias.trim() : '';
      if (authorAlias) {
        if (/(?:https?:\/\/|www\.)\S+/i.test(authorAlias) || /(.)\1{8,}/.test(authorAlias)) {
          sendJson(res, 400, { error: 'Display name cannot contain links or spam characters.' });
          return;
        }
      }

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
        maxLinks: kind === 'comment' ? 3 : 6,
        maxNewlines: kind === 'comment' ? 6 : 20,
      });

      if (!result.ok) {
        sendJson(res, 400, { error: result.error || 'Validation failed.' });
        return;
      }

      if (!isEdit && result.sanitized) {
        const dupCheck = checkDuplicateSubmission(
          `${kind}:${sessionKey}`,
          result.sanitized,
          kind === 'comment' ? 3 : 6
        );
        if (!dupCheck.ok) {
          sendJson(res, 429, { error: dupCheck.error || 'Duplicate spam blocked.' });
          return;
        }
        recordCooldown(kind, sessionKey);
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
        sendJson(res, 400, { error: 'Compressed image must be 250 KB or smaller.' });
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
        sendJson(res, 400, { error: 'Compressed image must be 250 KB or smaller.' });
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

      const { Timestamp } = await import('firebase-admin/firestore');
      const db = await getAdminFirestoreDb();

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

    if (route === '/api/admin/auth-status' && method === 'GET') {
      const status = await getAdminAuthStatus();
      sendJson(res, 200, status);
      return;
    }

    if (route === '/api/admin/claim' && method === 'POST') {
      const ip = getClientIp(req);
      const limitCheck = checkRateLimit('admin-auth', hashIp(ip), 10, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Too many authentication attempts. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const body = await readJsonBody(req);
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const claimed = await claimAdminCredentials(username, password);
      if (!claimed.ok) {
        sendJson(res, 400, { error: claimed.error || 'Unable to initialize admin credentials.' });
        return;
      }

      const cleanUser = username.trim();
      const token = issueAdminSessionToken(cleanUser);
      const proof = getAdminMutationProof();
      sendJson(res, 200, { ok: true, token, username: cleanUser, ...proof });
      return;
    }

    if (route === '/api/admin/login' && method === 'POST') {
      const ip = getClientIp(req);
      const limitCheck = checkRateLimit('admin-auth', hashIp(ip), 10, 15 * 60 * 1000);
      if (!limitCheck.allowed) {
        sendJson(res, 429, {
          error: `Too many login attempts. Try again in ${limitCheck.retryAfterSec}s.`,
        });
        return;
      }

      const body = await readJsonBody(req);
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const verified = await verifyAdminLogin(username, password);
      if (!verified.ok || !verified.username) {
        sendJson(res, 401, { error: verified.error || 'Invalid credentials.' });
        return;
      }

      const token = issueAdminSessionToken(verified.username);
      const proof = getAdminMutationProof();
      sendJson(res, 200, { ok: true, token, username: verified.username, ...proof });
      return;
    }

    if (route === '/api/admin/verify' && method === 'GET') {
      const check = verifyAdminSessionToken(req.headers.authorization);
      if (!check.authorized) {
        sendJson(res, 401, { error: 'Admin session expired or invalid.' });
        return;
      }
      sendJson(res, 200, { ok: true, username: check.username, ...getAdminMutationProof() });
      return;
    }

    if (route === '/api/admin/site-config' && method === 'POST') {
      const check = verifyAdminSessionToken(req.headers.authorization);
      if (!check.authorized) {
        sendJson(res, 401, { error: 'Unauthorized.' });
        return;
      }

      const body = await readJsonBody(req);
      const validated = validateSiteConfigPayload(body);
      if (!validated.ok) {
        sendJson(res, 400, { error: validated.error });
        return;
      }

      const proof = getAdminMutationProof();
      if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
        try {
          const { FieldValue } = await import('firebase-admin/firestore');
          const db = await getAdminFirestoreDb();
          await db.doc('siteConfig/adminLock').set({
            tokenHash: proof.mutationHash,
            ts: FieldValue.serverTimestamp(),
          });
          await db.doc('siteConfig/public').set({
            ...validated.config,
            updatedAt: FieldValue.serverTimestamp(),
          });
          sendJson(res, 200, { ok: true, appliedOnServer: true, config: validated.config });
          return;
        } catch {
          // Fall back to client proof batch when service account credentials fail
        }
      }

      sendJson(res, 200, { ok: true, appliedOnServer: false, config: validated.config, ...proof });
      return;
    }

    if (route === '/api/admin/posts/pin' && method === 'POST') {
      const check = verifyAdminSessionToken(req.headers.authorization);
      if (!check.authorized) {
        sendJson(res, 401, { error: 'Unauthorized.' });
        return;
      }

      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId : '';
      const isPinned = Boolean(body.isPinned);
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }

      const proof = getAdminMutationProof();
      if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
        try {
          const { FieldValue } = await import('firebase-admin/firestore');
          const db = await getAdminFirestoreDb();
          await db.doc('siteConfig/adminLock').set({
            tokenHash: proof.mutationHash,
            ts: FieldValue.serverTimestamp(),
          });
          await db.doc(`posts/${postId}`).update({
            isPinned,
            pinnedAt: isPinned ? FieldValue.serverTimestamp() : null,
          });
          sendJson(res, 200, { ok: true, appliedOnServer: true, isPinned });
          return;
        } catch {
          // Fall back below
        }
      }

      sendJson(res, 200, { ok: true, appliedOnServer: false, isPinned, ...proof });
      return;
    }

    if (route === '/api/admin/posts/delete' && method === 'POST') {
      const check = verifyAdminSessionToken(req.headers.authorization);
      if (!check.authorized) {
        sendJson(res, 401, { error: 'Unauthorized.' });
        return;
      }

      const body = await readJsonBody(req);
      const postId = typeof body.postId === 'string' ? body.postId : '';
      const imageKeys = Array.isArray(body.imageKeys) ? body.imageKeys.map(String) : [];
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) {
        sendJson(res, 400, { error: 'Invalid post ID.' });
        return;
      }

      let imagesDeleted = 0;
      const supabaseUrl = getSupabaseUrl();
      const serviceKey = getSupabaseServiceRoleKey();
      const validKeys = imageKeys.filter(
        (k) => /^posts\/[a-zA-Z0-9_.\-/]{6,240}$/.test(k) && !k.includes('..')
      );
      if (supabaseUrl && serviceKey && validKeys.length > 0) {
        try {
          const { createClient } = await import('@supabase/supabase-js');
          const admin = createClient(supabaseUrl, serviceKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          const { error } = await admin.storage.from(SUPABASE_BUCKET).remove(validKeys);
          if (!error) imagesDeleted = validKeys.length;
        } catch {
          // continue to post deletion
        }
      }

      const proof = getAdminMutationProof();
      if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
        try {
          const db = await getAdminFirestoreDb();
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
          sendJson(res, 200, { ok: true, appliedOnServer: true, imagesDeleted });
          return;
        } catch {
          // Fall back below
        }
      }

      sendJson(res, 200, { ok: true, appliedOnServer: false, imagesDeleted, ...proof });
      return;
    }

    if (route === '/api/admin/reports' && method === 'GET') {
      const check = verifyAdminSessionToken(req.headers.authorization);
      if (!check.authorized) {
        sendJson(res, 401, { error: 'Unauthorized.' });
        return;
      }

      if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
        sendJson(res, 200, { ok: true, reports: [], serverFirestoreUnavailable: true });
        return;
      }

      try {
        const db = await getAdminFirestoreDb();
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
            createdAt: data.createdAt?.toDate
              ? data.createdAt.toDate().toISOString()
              : new Date().toISOString(),
          };
        });
        sendJson(res, 200, { ok: true, reports, serverFirestoreUnavailable: false });
        return;
      } catch {
        sendJson(res, 200, { ok: true, reports: [], serverFirestoreUnavailable: true });
        return;
      }
    }

    if (route === '/api/admin/reports/status' && method === 'POST') {
      const check = verifyAdminSessionToken(req.headers.authorization);
      if (!check.authorized) {
        sendJson(res, 401, { error: 'Unauthorized.' });
        return;
      }

      const body = await readJsonBody(req);
      const reportId = typeof body.reportId === 'string' ? body.reportId : '';
      const status = typeof body.status === 'string' ? body.status : '';
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(reportId) ||
        !['reviewed', 'dismissed', 'action_taken'].includes(status)
      ) {
        sendJson(res, 400, { error: 'Invalid report update.' });
        return;
      }

      if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
        sendJson(res, 503, { error: 'Server Firestore credentials unavailable.' });
        return;
      }

      try {
        const db = await getAdminFirestoreDb();
        await db.doc(`reports/${reportId}`).update({ status });
        sendJson(res, 200, { ok: true });
        return;
      } catch {
        sendJson(res, 500, { error: 'Unable to update report status.' });
        return;
      }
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
