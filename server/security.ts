import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Request, Response } from 'express';
import { cert, getApps, initializeApp, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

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

export function getFirebaseAdminApp() {
  const cfg = loadFirebaseConfig();
  if (!cfg) return null;
  if (getApps().length > 0) return getApp();
  const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (saRaw) {
    try {
      const parsed = JSON.parse(saRaw);
      return initializeApp({ credential: cert(parsed), projectId: cfg.projectId });
    } catch {
      // fallback below
    }
  }
  return initializeApp({ projectId: cfg.projectId });
}

export function getAdminFirestoreDb() {
  const cfg = loadFirebaseConfig();
  const app = getFirebaseAdminApp();
  if (!cfg || !app) return null;
  return cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, cfg.firestoreDatabaseId)
    : getFirestore(app);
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

  const app = getFirebaseAdminApp();
  if (!app) {
    return { authorized: false, error: 'Firebase project is not configured.' };
  }

  try {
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

// ---------------------------------------------------------------------------
// Custom Admin Console (/adminlogin) Authentication & Site Config Validation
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

export function getAdminMutationProof(): { mutationSecret: string; mutationHash: string } {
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
    const db = getAdminFirestoreDb();
    if (!db) return null;
    const snap = await db.doc('siteConfig/adminAuth').get();
    if (!snap.exists) return null;
    const d = snap.data() as Partial<StoredAdminAuth>;
    if (d.username && d.salt && d.hashHex) {
      memoryClaimedAdmin = { username: d.username, salt: d.salt, hashHex: d.hashHex };
      return memoryClaimedAdmin;
    }
  } catch {
    // Firestore Admin unavailable (e.g., Vercel without service account)
  }
  return null;
}

export async function getAdminAuthStatus(): Promise<{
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

export async function claimAdminCredentials(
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
    const db = getAdminFirestoreDb();
    if (db) {
      await db.doc('siteConfig/adminAuth').set({
        ...record,
        claimedAt: new Date(),
      });
    }
  } catch {
    // Kept in memory for current runtime if Firestore Admin ADC is unavailable
  }

  return { ok: true };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = crypto.createHash('sha256').update(a).digest();
  const bufB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function verifyAdminLogin(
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

export function issueAdminSessionToken(username: string): string {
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

export function verifyAdminSessionToken(
  authHeader: string | undefined
): { authorized: boolean; username?: string } {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { authorized: false };
  }
  const token = authHeader.slice('Bearer '.length).trim();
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

export interface ValidatedSiteConfigPayload {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  siteName: string;
  siteSubtitle: string;
  logoUrl: string;
  communityDescription: string;
  announcementBanner: string;
  postingEnabled: boolean;
  maxPostLength: number;
  maxImagesPerPost: number;
  postRetentionDays: number;
  guidelines: string[];
}

export function validateSiteConfigPayload(
  raw: Record<string, unknown>
): { ok: true; config: ValidatedSiteConfigPayload } | { ok: false; error: string } {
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
    return { ok: false, error: 'Logo URL must start with "/" or "https://".' };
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
    ok: true,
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
