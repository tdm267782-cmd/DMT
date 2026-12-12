import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_BUCKET = 'darkmonastalks-images';

function normalizeUrl(raw: string | undefined): string {
  let clean = (raw || '').trim().replace(/^["']+|["']+$/g, '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (!/^https?:\/\//i.test(clean)) {
    clean = `https://${clean}`;
  }
  try {
    return new URL(clean).origin;
  } catch {
    return '';
  }
}

const envSupabaseUrl = normalizeUrl(import.meta.env.VITE_SUPABASE_URL as string | undefined);
const envSupabaseAnonKey = ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || '')
  .trim()
  .replace(/^["']+|["']+$/g, '');

const clientCache = new Map<string, SupabaseClient>();

export function isSupabaseClientConfigured(): boolean {
  return Boolean(envSupabaseUrl && envSupabaseAnonKey);
}

export function getSupabaseClient(overrideUrl?: string, overrideAnonKey?: string): SupabaseClient | null {
  const url = normalizeUrl(overrideUrl) || envSupabaseUrl;
  const anonKey = (overrideAnonKey || envSupabaseAnonKey).trim();
  if (!url || !anonKey) return null;

  const cacheKey = `${url}::${anonKey}`;
  let client = clientCache.get(cacheKey);
  if (!client) {
    client = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    clientCache.set(cacheKey, client);
  }
  return client;
}
