import crypto from 'node:crypto';
import net from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const ADMIN_COOKIE_NAME = 'dm_admin_session';
export const ADMIN_SESSION_MAX_MS = 8 * 60 * 60 * 1000; // 8 hours hard max
export const ADMIN_INACTIVITY_MS = 30 * 60 * 1000; // 30 minutes inactivity timeout
export const ADMIN_CSRF_HEADER = 'x-requested-with';
export const ADMIN_CSRF_VALUE = 'DarkMonastalks-Admin';

const ADMIN_EPHEMERAL_FALLBACK = crypto.randomBytes(32);

interface LoginAttemptRecord {
  failures: number[];
  lockedUntil: number;
}

const loginAttemptsByKey = new Map<string, LoginAttemptRecord>();
const MAX_LOGIN_FAILURES = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [k, rec] of loginAttemptsByKey.entries()) {
    const fresh = rec.failures.filter((t) => now - t < LOGIN_WINDOW_MS);
    if (fresh.length === 0 && rec.lockedUntil < now) {
      loginAttemptsByKey.delete(k);
    } else {
      rec.failures = fresh;
    }
  }
}, 5 * 60 * 1000).unref();

function stripQuotes(val: string): string {
  return val.trim().replace(/^["']+|["']+$/g, '').trim();
}

export function getAdminEnvCredentials(): {
  configured: boolean;
  username: string;
  password: string;
} {
  const username = stripQuotes(process.env.ADMIN_USERNAME || '');
  const password = stripQuotes(process.env.ADMIN_PASSWORD || '');
  return {
    configured: Boolean(username && password),
    username,
    password,
  };
}

/**
 * Derive a deterministic server-side HMAC signing key from existing server
 * configuration without requiring an additional ADMIN_SESSION_SECRET env var.
 */
export function getDerivedAdminSigningKey(): Buffer {
  const seedParts = [
    stripQuotes(process.env.ADMIN_PASSWORD || ''),
    stripQuotes(process.env.SUPABASE_SERVICE_ROLE_KEY || ''),
    stripQuotes(process.env.VOTER_TOKEN_SECRET || ''),
    stripQuotes(process.env.VAPID_PRIVATE_KEY || ''),
    stripQuotes(process.env.VERCEL_PROJECT_ID || ''),
  ].filter(Boolean);

  if (seedParts.length > 0) {
    return crypto
      .createHash('sha256')
      .update(`dm-admin-cookie-key-v2:${seedParts.join('|')}`)
      .digest();
  }
  return ADMIN_EPHEMERAL_FALLBACK;
}

export function getTrustedClientIp(req: IncomingMessage & { ip?: string }): string {
  const vercelFwd = req.headers['x-vercel-forwarded-for'];
  const stdFwd = req.headers['x-forwarded-for'];
  const realIp = req.headers['x-real-ip'];

  let candidate = '';
  if (typeof vercelFwd === 'string' && vercelFwd.trim()) {
    candidate = vercelFwd.split(',')[0].trim();
  } else if (typeof stdFwd === 'string' && stdFwd.trim()) {
    candidate = stdFwd.split(',')[0].trim();
  } else if (typeof realIp === 'string' && realIp.trim()) {
    candidate = realIp.trim();
  } else {
    candidate = req.ip || req.socket?.remoteAddress || 'unknown';
  }

  return normalizeIpAddress(candidate);
}

export function normalizeIpAddress(raw: string): string {
  let clean = raw.trim();
  if (clean.startsWith('[') && clean.includes(']')) {
    clean = clean.slice(1, clean.indexOf(']'));
  }
  if (clean.toLowerCase().startsWith('::ffff:')) {
    const v4 = clean.slice(7);
    if (net.isIP(v4) === 4) {
      clean = v4;
    }
  }
  const ipKind = net.isIP(clean);
  if (ipKind === 4 || ipKind === 6) {
    return clean.toLowerCase();
  }
  return 'unknown';
}

export function hashClientIp(ip: string): string {
  const normalized = normalizeIpAddress(ip);
  if (normalized === 'unknown') return 'unknown';
  return crypto
    .createHmac('sha256', getDerivedAdminSigningKey())
    .update(`ip-v1:${normalized}`)
    .digest('hex')
    .slice(0, 32);
}

export function maskIpHint(ip: string): string {
  const normalized = normalizeIpAddress(ip);
  if (normalized === 'unknown') return 'unknown';
  if (net.isIP(normalized) === 4) {
    const parts = normalized.split('.');
    return `${parts[0]}.${parts[1]}.*.*`;
  }
  const segs = normalized.split(':').filter(Boolean);
  return `${segs.slice(0, 2).join(':') || 'ipv6'}:*:*`;
}

export function parseDeviceBrowser(ua: string): string {
  const raw = ua || '';
  let os = 'Desktop';
  if (/android/i.test(raw)) os = 'Android';
  else if (/iphone|ipad|ipod/i.test(raw)) os = 'iOS';
  else if (/windows/i.test(raw)) os = 'Windows';
  else if (/mac os x|macintosh/i.test(raw)) os = 'macOS';
  else if (/linux/i.test(raw)) os = 'Linux';

  let browser = 'Browser';
  if (/edg\//i.test(raw)) browser = 'Edge';
  else if (/opr\//i.test(raw) || /opera/i.test(raw)) browser = 'Opera';
  else if (/samsungbrowser/i.test(raw)) browser = 'Samsung Internet';
  else if (/firefox|fxios/i.test(raw)) browser = 'Firefox';
  else if (/chrome|crios/i.test(raw)) browser = 'Chrome';
  else if (/safari/i.test(raw)) browser = 'Safari';

  return `${os} · ${browser}`;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function checkAdminLoginLockout(ipHash: string): {
  allowed: boolean;
  retryAfterSec: number;
  remainingAttempts: number;
} {
  const now = Date.now();
  const rec = loginAttemptsByKey.get(ipHash);
  if (!rec) {
    return { allowed: true, retryAfterSec: 0, remainingAttempts: MAX_LOGIN_FAILURES };
  }
  if (rec.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)),
      remainingAttempts: 0,
    };
  }
  rec.failures = rec.failures.filter((t) => now - t < LOGIN_WINDOW_MS);
  return {
    allowed: true,
    retryAfterSec: 0,
    remainingAttempts: Math.max(0, MAX_LOGIN_FAILURES - rec.failures.length),
  };
}

export function recordAdminLoginFailure(ipHash: string): {
  locked: boolean;
  retryAfterSec: number;
  remainingAttempts: number;
} {
  const now = Date.now();
  const rec = loginAttemptsByKey.get(ipHash) || { failures: [], lockedUntil: 0 };
  rec.failures = rec.failures.filter((t) => now - t < LOGIN_WINDOW_MS);
  rec.failures.push(now);

  if (rec.failures.length >= MAX_LOGIN_FAILURES) {
    rec.lockedUntil = now + LOGIN_LOCKOUT_MS;
    loginAttemptsByKey.set(ipHash, rec);
    return {
      locked: true,
      retryAfterSec: Math.ceil(LOGIN_LOCKOUT_MS / 1000),
      remainingAttempts: 0,
    };
  }

  loginAttemptsByKey.set(ipHash, rec);
  return {
    locked: false,
    retryAfterSec: 0,
    remainingAttempts: MAX_LOGIN_FAILURES - rec.failures.length,
  };
}

export function clearAdminLoginFailures(ipHash: string): void {
  loginAttemptsByKey.delete(ipHash);
}

export function verifyEnvAdminCredentials(
  username: string,
  password: string
): { ok: boolean; configured: boolean; username?: string; error?: string } {
  const envCreds = getAdminEnvCredentials();
  if (!envCreds.configured) {
    return {
      ok: false,
      configured: false,
      error:
        'Admin credentials are not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD in your Vercel Environment Variables.',
    };
  }

  const userOk = timingSafeEqualString(username.trim(), envCreds.username);
  const passOk = timingSafeEqualString(password, envCreds.password);
  if (userOk && passOk) {
    return { ok: true, configured: true, username: envCreds.username };
  }
  return { ok: false, configured: true, error: 'Invalid admin username or password.' };
}

export interface AdminCookiePayload {
  sub: string;
  role: 'admin';
  iat: number;
  exp: number;
  lastActive: number;
  jti: string;
}

export function signAdminSessionCookie(params: {
  username: string;
  iat?: number;
  exp?: number;
  lastActive?: number;
  jti?: string;
}): string {
  const now = Date.now();
  const payload: AdminCookiePayload = {
    sub: params.username,
    role: 'admin',
    iat: params.iat ?? now,
    exp: params.exp ?? now + ADMIN_SESSION_MAX_MS,
    lastActive: params.lastActive ?? now,
    jti: params.jti ?? crypto.randomBytes(8).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getDerivedAdminSigningKey())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyAdminSessionCookieValue(
  rawCookieValue: string | undefined
): {
  valid: boolean;
  expiredReason?: 'expired' | 'inactive' | 'invalid';
  payload?: AdminCookiePayload;
} {
  if (!rawCookieValue || typeof rawCookieValue !== 'string') {
    return { valid: false, expiredReason: 'invalid' };
  }
  const parts = rawCookieValue.split('.');
  if (parts.length !== 2) {
    return { valid: false, expiredReason: 'invalid' };
  }
  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getDerivedAdminSigningKey())
    .update(payloadB64)
    .digest('base64url');

  const bufA = Buffer.from(providedSig);
  const bufB = Buffer.from(expectedSig);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { valid: false, expiredReason: 'invalid' };
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as Partial<AdminCookiePayload>;

    if (
      decoded.role !== 'admin' ||
      !decoded.sub ||
      typeof decoded.exp !== 'number' ||
      typeof decoded.lastActive !== 'number' ||
      typeof decoded.iat !== 'number'
    ) {
      return { valid: false, expiredReason: 'invalid' };
    }

    const envCreds = getAdminEnvCredentials();
    if (!envCreds.configured || !timingSafeEqualString(decoded.sub, envCreds.username)) {
      return { valid: false, expiredReason: 'invalid' };
    }

    const now = Date.now();
    if (now > decoded.exp) {
      return { valid: false, expiredReason: 'expired' };
    }
    if (now - decoded.lastActive > ADMIN_INACTIVITY_MS) {
      return { valid: false, expiredReason: 'inactive' };
    }

    return {
      valid: true,
      payload: {
        sub: decoded.sub,
        role: 'admin',
        iat: decoded.iat,
        exp: decoded.exp,
        lastActive: decoded.lastActive,
        jti: decoded.jti || '',
      },
    };
  } catch {
    return { valid: false, expiredReason: 'invalid' };
  }
}

export function parseNamedCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    if (pair.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return pair.slice(idx + 1).trim();
      }
    }
  }
  return undefined;
}

function appendSetCookieHeader(res: ServerResponse, cookieStr: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieStr]);
  }
}

function isRequestHttps(req: IncomingMessage & { secure?: boolean }): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') return true;
  return false;
}

export function emitAdminSessionCookie(
  res: ServerResponse,
  req: IncomingMessage & { secure?: boolean },
  signedToken: string
): void {
  const isSecure = isRequestHttps(req);
  const isCrossSiteIframe = req.headers['sec-fetch-site'] === 'cross-site';
  const maxAgeSec = Math.floor(ADMIN_SESSION_MAX_MS / 1000);

  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(signedToken)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    isSecure && isCrossSiteIframe ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
    if (isCrossSiteIframe) {
      parts.push('Partitioned');
    }
  }
  appendSetCookieHeader(res, parts.join('; '));
}

export function clearAdminSessionCookie(
  res: ServerResponse,
  req: IncomingMessage & { secure?: boolean }
): void {
  const isSecure = isRequestHttps(req);
  const isCrossSiteIframe = req.headers['sec-fetch-site'] === 'cross-site';

  const parts = [
    `${ADMIN_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    isSecure && isCrossSiteIframe ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
    if (isCrossSiteIframe) {
      parts.push('Partitioned');
    }
  }
  appendSetCookieHeader(res, parts.join('; '));
}

export function verifyAdminCsrf(req: IncomingMessage): { ok: boolean; error?: string } {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }

  const customHeader = String(req.headers[ADMIN_CSRF_HEADER] || '').trim();
  if (customHeader !== ADMIN_CSRF_VALUE) {
    return { ok: false, error: 'Missing required CSRF verification header.' };
  }

  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();

  const originHeader = String(req.headers.origin || '').trim();
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (hostHeader && originHost !== hostHeader) {
        return { ok: false, error: 'Cross-origin admin request blocked.' };
      }
    } catch {
      return { ok: false, error: 'Invalid request origin header.' };
    }
  }

  return { ok: true };
}

export function authenticateAdminRequest(
  req: IncomingMessage & { secure?: boolean },
  res: ServerResponse,
  options: { requireCsrf?: boolean } = {}
): { authorized: true; username: string; payload: AdminCookiePayload } | { authorized: false; status: number; error: string } {
  if (options.requireCsrf !== false) {
    const csrf = verifyAdminCsrf(req);
    if (!csrf.ok) {
      return { authorized: false, status: 403, error: csrf.error || 'CSRF check failed.' };
    }
  }

  const rawCookie = parseNamedCookie(req, ADMIN_COOKIE_NAME);
  const verified = verifyAdminSessionCookieValue(rawCookie);
  if (!verified.valid || !verified.payload) {
    if (rawCookie) {
      clearAdminSessionCookie(res, req);
    }
    const msg =
      verified.expiredReason === 'inactive'
        ? 'Admin session expired due to inactivity. Please sign in again.'
        : verified.expiredReason === 'expired'
          ? 'Admin session expired. Please sign in again.'
          : 'Unauthorized administrator access.';
    return { authorized: false, status: 401, error: msg };
  }

  // Sliding inactivity refresh if >60s has elapsed
  const now = Date.now();
  if (now - verified.payload.lastActive > 60_000) {
    const refreshed = signAdminSessionCookie({
      username: verified.payload.sub,
      iat: verified.payload.iat,
      exp: verified.payload.exp,
      lastActive: now,
      jti: verified.payload.jti,
    });
    emitAdminSessionCookie(res, req, refreshed);
  }

  return {
    authorized: true,
    username: verified.payload.sub,
    payload: verified.payload,
  };
}
