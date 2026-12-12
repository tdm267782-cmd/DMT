import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_BUCKET = 'darkmonastalks-images';
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB compressed image limit

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

function stripWrappingQuotes(val: string): string {
  return val.trim().replace(/^["']+|["']+$/g, '').trim();
}

export function getSupabaseUrl(): string {
  let raw = stripWrappingQuotes(
    process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  ).replace(/\/+$/, '');
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) {
    raw = `https://${raw}`;
  }
  try {
    return new URL(raw).origin;
  } catch {
    return '';
  }
}

export function getSupabaseAnonKey(): string {
  return stripWrappingQuotes(
    process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || ''
  );
}

function getSupabaseServiceRoleKey(): string {
  return stripWrappingQuotes(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
}

export function isSupabaseStorageConfigured(): boolean {
  const url = getSupabaseUrl();
  const anon = getSupabaseAnonKey();
  const service = getSupabaseServiceRoleKey();
  return Boolean(url && (anon || service));
}

export function isSupabaseAdminConfigured(): boolean {
  return Boolean(getSupabaseUrl() && getSupabaseServiceRoleKey());
}

function getSupabaseAdminClient(): SupabaseClient | null {
  const url = getSupabaseUrl();
  const serviceKey = getSupabaseServiceRoleKey();
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function ensureSupabaseBucket(): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  try {
    const { data: buckets } = await admin.storage.listBuckets();
    const exists = buckets?.some((b) => b.name === SUPABASE_BUCKET);
    if (!exists) {
      await admin.storage.createBucket(SUPABASE_BUCKET, {
        public: true,
        fileSizeLimit: MAX_IMAGE_BYTES,
        allowedMimeTypes: ['image/webp', 'image/jpeg', 'image/png'],
      });
    }
  } catch (err) {
    console.warn('Supabase bucket check skipped:', err instanceof Error ? err.message : err);
  }
}

export async function prepareSupabaseImageUpload(params: {
  contentType: string;
  contentLength: number;
}): Promise<{
  mode: 'signed' | 'direct';
  bucket: string;
  objectKey: string;
  publicUrl: string;
  supabaseUrl: string;
  supabaseAnonKey?: string;
  token?: string;
  signedUrl?: string;
}> {
  const supabaseUrl = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!supabaseUrl || !isSupabaseStorageConfigured()) {
    throw new Error('SUPABASE_NOT_CONFIGURED');
  }
  if (supabaseUrl.includes('supabase.com/dashboard')) {
    throw new Error('INVALID_SUPABASE_URL');
  }

  const ext = ALLOWED_MIME_TO_EXT[params.contentType];
  if (!ext) {
    throw new Error('INVALID_MIME_TYPE');
  }

  if (
    typeof params.contentLength !== 'number' ||
    !Number.isFinite(params.contentLength) ||
    params.contentLength <= 0 ||
    params.contentLength > MAX_IMAGE_BYTES
  ) {
    throw new Error('INVALID_FILE_SIZE');
  }

  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const objectKey = `posts/${ym}/${crypto.randomUUID()}.${ext}`;
  const publicUrl = `${supabaseUrl}/storage/v1/object/public/${SUPABASE_BUCKET}/${objectKey}`;

  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin.storage
      .from(SUPABASE_BUCKET)
      .createSignedUploadUrl(objectKey);

    if (error || !data) {
      throw new Error(error?.message || 'SIGNED_UPLOAD_FAILED');
    }

    return {
      mode: 'signed',
      bucket: SUPABASE_BUCKET,
      objectKey,
      publicUrl,
      supabaseUrl,
      supabaseAnonKey: anonKey || undefined,
      token: data.token,
      signedUrl: data.signedUrl,
    };
  }

  return {
    mode: 'direct',
    bucket: SUPABASE_BUCKET,
    objectKey,
    publicUrl,
    supabaseUrl,
    supabaseAnonKey: anonKey || undefined,
  };
}

export async function relayUploadToSupabase(params: {
  objectKey: string;
  contentType: string;
  buffer: Buffer;
}): Promise<{ ok: boolean; status: number; publicUrl?: string; error?: string }> {
  const supabaseUrl = getSupabaseUrl();
  const authKey = getSupabaseServiceRoleKey() || getSupabaseAnonKey();
  if (!supabaseUrl || !authKey) {
    return { ok: false, status: 503, error: 'Supabase Storage is not configured.' };
  }
  if (!ALLOWED_MIME_TO_EXT[params.contentType]) {
    return { ok: false, status: 400, error: 'Only WebP, JPEG, and PNG images are permitted.' };
  }
  if (!/^posts\/\d{4}-\d{2}\/[0-9a-f-]{36}\.(webp|jpg|png)$/i.test(params.objectKey)) {
    return { ok: false, status: 400, error: 'Invalid upload object key.' };
  }
  if (params.buffer.length === 0 || params.buffer.length > MAX_IMAGE_BYTES) {
    return { ok: false, status: 400, error: 'Compressed image must be 2 MB or smaller.' };
  }

  const endpoint = `${supabaseUrl}/storage/v1/object/${SUPABASE_BUCKET}/${params.objectKey}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: authKey,
      Authorization: `Bearer ${authKey}`,
      'Content-Type': params.contentType,
      'Cache-Control': '2592000',
      'x-upsert': 'false',
    },
    body: new Uint8Array(params.buffer),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      ok: false,
      status: res.status >= 400 && res.status < 500 ? res.status : 502,
      error:
        errText ||
        `Supabase Storage upload failed (${res.status}). Ensure bucket "${SUPABASE_BUCKET}" and storage_policies.sql are configured.`,
    };
  }

  return {
    ok: true,
    status: 200,
    publicUrl: `${supabaseUrl}/storage/v1/object/public/${SUPABASE_BUCKET}/${params.objectKey}`,
  };
}

export async function deleteSupabaseImages(
  keys: string[]
): Promise<{ deleted: number; skipped: number }> {
  if (keys.length === 0) {
    return { deleted: 0, skipped: 0 };
  }

  const validKeys = keys.filter(
    (k) =>
      typeof k === 'string' &&
      /^posts\/[a-zA-Z0-9_.\-/]{6,240}$/.test(k) &&
      !k.includes('..')
  );

  if (validKeys.length === 0) {
    return { deleted: 0, skipped: keys.length };
  }

  const admin = getSupabaseAdminClient();
  if (!admin) {
    return { deleted: 0, skipped: validKeys.length };
  }

  let deleted = 0;
  for (let i = 0; i < validKeys.length; i += 100) {
    const batch = validKeys.slice(i, i + 100);
    const { error } = await admin.storage.from(SUPABASE_BUCKET).remove(batch);
    if (!error) {
      deleted += batch.length;
    }
  }

  return { deleted, skipped: keys.length - deleted };
}

export function isValidPublicSupabaseUrl(url: string): boolean {
  const supabaseUrl = getSupabaseUrl();
  if (!supabaseUrl) return false;
  return url.startsWith(`${supabaseUrl}/storage/v1/object/public/${SUPABASE_BUCKET}/posts/`);
}
