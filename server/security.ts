import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Request, Response } from 'express';
import path from 'node:path';

// Load Firebase project config safely without JSON import assertion issues in Node 22
interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

export function loadFirebaseConfig(): FirebaseAppletConfig | null {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    new URL('../firebase-applet-config.json', import.meta.url),
  ];

  for (const target of candidates) {
    try {
      const raw = fs.readFileSync(target, 'utf8');
      const parsed = JSON.parse(raw) as FirebaseAppletConfig;
      if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
        return parsed;
      }
    } catch {
      // try next path
    }
  }
  return null;
}

export async function getFirebaseAdminApp() {
  const cfg = loadFirebaseConfig();
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!cfg || !saRaw) return null;
  try {
    const parsed = JSON.parse(saRaw);
    const { cert, getApps, initializeApp, getApp } = await import('firebase-admin/app');
    if (getApps().length > 0) return getApp();
    return initializeApp({ credential: cert(parsed), projectId: cfg.projectId });
  } catch {
    return null;
  }
}

export async function getAdminFirestoreDb() {
  const cfg = loadFirebaseConfig();
  const app = await getFirebaseAdminApp();
  if (!cfg || !app) return null;
  try {
    const { getFirestore } = await import('firebase-admin/firestore');
    return cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
      ? getFirestore(app, cfg.firestoreDatabaseId)
      : getFirestore(app);
  } catch {
    return null;
  }
}

// Ephemeral fallback secret if VOTER_TOKEN_SECRET is not set in env
const EPHEMERAL_SECRET = crypto.randomBytes(32);

function getVoterSecret(): Buffer {
  const envSecret = process.env.VOTER_TOKEN_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return Buffer.from(envSecret, 'utf8');
  }
  return EPHEMERAL_SECRET;
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function hashIp(ip: string): string {
  return crypto.createHmac('sha256', getVoterSecret()).update(ip).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// Sliding-window in-memory rate limiter
// ---------------------------------------------------------------------------
interface RateBucket {
  timestamps: number[];
}

const rateBuckets = new Map<string, RateBucket>();

// Periodically prune expired buckets to keep memory bounded
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [key, bucket] of rateBuckets.entries()) {
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    if (bucket.timestamps.length === 0) {
      rateBuckets.delete(key);
    }
  }
}, 10 * 60 * 1000).unref();

export function checkRateLimit(
  scope: string,
  identifier: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const key = `${scope}:${identifier}`;
  const bucket = rateBuckets.get(key) || { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);

  if (bucket.timestamps.length >= maxRequests) {
    const oldest = bucket.timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateBuckets.set(key, bucket);
    return { allowed: false, retryAfterSec };
  }

  bucket.timestamps.push(now);
  rateBuckets.set(key, bucket);
  return { allowed: true, retryAfterSec: 0 };
}

const cooldownMap = new Map<string, number>();
const userSubmissionHistory = new Map<string, Array<{ hash: string; ts: number }>>();
const globalSubmissionHistory = new Map<string, number[]>();

setInterval(() => {
  const now = Date.now();
  for (const [k, ts] of cooldownMap.entries()) {
    if (now - ts > 10 * 60 * 1000) cooldownMap.delete(k);
  }
  for (const [k, list] of userSubmissionHistory.entries()) {
    const fresh = list.filter((item) => now - item.ts < 15 * 60 * 1000);
    if (fresh.length === 0) userSubmissionHistory.delete(k);
    else userSubmissionHistory.set(k, fresh);
  }
  for (const [k, list] of globalSubmissionHistory.entries()) {
    const fresh = list.filter((ts) => now - ts < 10 * 60 * 1000);
    if (fresh.length === 0) globalSubmissionHistory.delete(k);
    else globalSubmissionHistory.set(k, fresh);
  }
}, 5 * 60 * 1000).unref();

export function checkCooldown(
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

export function recordCooldown(scope: string, identifier: string): void {
  cooldownMap.set(`${scope}:${identifier}`, Date.now());
}

export function checkDuplicateSubmission(
  userKey: string,
  text: string,
  minLengthForCheck: number
): { ok: boolean; error?: string } {
  const normalized = text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length < minLengthForCheck) {
    return { ok: true };
  }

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

// ---------------------------------------------------------------------------
// Signed Anonymous Voter Token (Duplicate Reaction Prevention)
// ---------------------------------------------------------------------------
export const VOTER_COOKIE_NAME = 'dm_voter_token';

export function signVoterId(voterId: string): string {
  const sig = crypto.createHmac('sha256', getVoterSecret()).update(voterId).digest('base64url');
  return `${voterId}.${sig}`;
}

export function verifySignedVoterToken(token: string | undefined): string | null {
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

export function parseCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const pairs = header.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return undefined;
}

export function setVoterCookie(res: Response, req: Request, signedToken: string) {
  const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.cookie(VOTER_COOKIE_NAME, signedToken, {
    httpOnly: true,
    secure: isSecure,
    sameSite: isSecure ? 'none' : 'lax',
    partitioned: isSecure,
    maxAge: 30 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function generateVoterId(): string {
  return `dm_v_${crypto.randomBytes(16).toString('base64url')}`;
}

// Track recent reaction votes per IP + postId to prevent duplicate-account voting bursts
const reactionRegistry = new Map<string, { type: 'like' | 'dislike' | 'none'; updatedAt: number }>();

setInterval(() => {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const [k, v] of reactionRegistry.entries()) {
    if (v.updatedAt < cutoff) reactionRegistry.delete(k);
  }
}, 30 * 60 * 1000).unref();

export function validateReactionTransition(
  _ipHash: string,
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

// ---------------------------------------------------------------------------
// Content & Anti-Spam Validation
// ---------------------------------------------------------------------------
export function validateUserContent(
  text: string,
  options: {
    maxLength: number;
    allowEmpty?: boolean;
    blockedKeywords?: string[];
    maxLinks?: number;
    maxNewlines?: number;
  }
): { ok: boolean; sanitized: string; topics: string[]; error?: string } {
  if (typeof text !== 'string') {
    return { ok: false, sanitized: '', topics: [], error: 'Invalid text payload.' };
  }

  // Strip zero-width characters & normalize excessive blank lines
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
  const maxNewlines = options.maxNewlines ?? 20;
  if (newlineCount > maxNewlines) {
    return { ok: false, sanitized: '', topics: [], error: 'Too many line breaks in submission.' };
  }

  // Anti-spam checks: excessive URL count, repeated characters, repeated word flooding
  const urlMatches = sanitized.match(/(?:https?:\/\/|www\.)\S+/gi) || [];
  const maxLinks = options.maxLinks ?? 6;
  if (urlMatches.length > maxLinks) {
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
      for (const w of words) {
        freq.set(w, (freq.get(w) || 0) + 1);
      }
      const maxCount = Math.max(...freq.values());
      if (maxCount / words.length >= 0.7) {
        return { ok: false, sanitized: '', topics: [], error: 'Repetitive spam content detected.' };
      }
    }
  }

  if (options.blockedKeywords && options.blockedKeywords.length > 0) {
    const lower = sanitized.toLowerCase();
    for (const kw of options.blockedKeywords) {
      const cleanKw = kw.trim().toLowerCase();
      if (cleanKw && lower.includes(cleanKw)) {
        return {
          ok: false,
          sanitized: '',
          topics: [],
          error: 'Submission contains a restricted term.',
        };
      }
    }
  }

  // Extract up to 5 clean standalone hashtags (ignore URL fragments like https://example.com/#section)
  const tagMatches = sanitized.match(/(?:^|\s)#([a-zA-Z0-9_]{2,24})/g) || [];
  if (tagMatches.length > 8) {
    return { ok: false, sanitized: '', topics: [], error: 'Too many #hashtags in a single submission.' };
  }
  const topics = Array.from(
    new Set(tagMatches.map((tag) => tag.trim().slice(1).toLowerCase()))
  ).slice(0, 5);

  return { ok: true, sanitized, topics };
}

// ---------------------------------------------------------------------------
// Admin Authentication Verification (Firebase ID Token)
// ---------------------------------------------------------------------------
const PRIMARY_ADMIN_EMAIL = 'tdm267782@gmail.com';

export function getAllowedAdminEmails(): Set<string> {
  const set = new Set<string>([PRIMARY_ADMIN_EMAIL]);
  const extra = process.env.ADMIN_EMAILS;
  if (extra) {
    for (const item of extra.split(',')) {
      const email = item.trim().toLowerCase();
      if (email) set.add(email);
    }
  }
  return set;
}

export async function verifyAdminRequest(req: Request): Promise<{
  authorized: boolean;
  uid?: string;
  email?: string;
  error?: string;
}> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { authorized: false, error: 'Missing bearer token.' };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return { authorized: false, error: 'Empty bearer token.' };
  }

  const app = await getFirebaseAdminApp();
  if (!app) {
    return { authorized: false, error: 'Firebase project is not configured.' };
  }

  try {
    const { getAuth } = await import('firebase-admin/auth');
    const decoded = await getAuth(app).verifyIdToken(idToken);
    if (!decoded.email || decoded.email_verified !== true) {
      return { authorized: false, error: 'Verified email required for administrator access.' };
    }
    const allowed = getAllowedAdminEmails();
    if (!allowed.has(decoded.email.toLowerCase())) {
      return { authorized: false, error: 'Account is not authorized as an administrator.' };
    }
    return { authorized: true, uid: decoded.uid, email: decoded.email };
  } catch {
    return { authorized: false, error: 'Invalid or expired authentication token.' };
  }
}

// Legacy custom admin auth helpers removed — centralized cookie + CSRF admin auth lives in server/adminAuth.ts

