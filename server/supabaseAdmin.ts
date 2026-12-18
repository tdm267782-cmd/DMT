import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseUrl, deleteSupabaseImages, SUPABASE_BUCKET } from './supabase.ts';
import {
  isScheduledMaintenanceActive,
  isValidIanaTimeZone,
  isValidScheduleTime,
  normalizeScheduleDays,
  parseTimeToMinutes,
} from '../src/lib/viewsAndSchedule.ts';

function stripQuotes(val: string): string {
  return val.trim().replace(/^["']+|["']+$/g, '').trim();
}

export function getSupabaseServiceClient(): SupabaseClient | null {
  const url = getSupabaseUrl();
  const key = stripQuotes(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function getSupabaseProjectHost(): string | null {
  const url = getSupabaseUrl();
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function detectWrongSupabaseKeyType(rawKey?: string): string | null {
  const key = stripQuotes(rawKey ?? (process.env.SUPABASE_SERVICE_ROLE_KEY || ''));
  if (!key) return null;
  if (key.startsWith('sb_publishable_')) {
    return 'SUPABASE_SERVICE_ROLE_KEY is set to a publishable/anon key (sb_publishable_...). Replace it with the secret/service_role key from Supabase Project Settings -> API.';
  }
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
        role?: string;
      };
      if (payload.role === 'anon' || payload.role === 'authenticated') {
        return `SUPABASE_SERVICE_ROLE_KEY is a "${payload.role}" JWT key instead of the "service_role" key. Replace it with the service_role key from Supabase Project Settings -> API.`;
      }
    } catch {
      // non-JWT or opaque key
    }
  }
  return null;
}

export function isMissingRelationError(
  err: { code?: string; message?: string } | null | undefined
): boolean {
  if (!err) return false;
  const msg = String(err.message || '').toLowerCase();
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    err.code === 'PGRST204' ||
    err.code === '42703' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

export interface SupabaseSchemaProbe {
  dbConfigured: boolean;
  dbConnected: boolean;
  schemaReady: boolean;
  supabaseProjectHost: string | null;
  keyTypeWarning: string | null;
  dbError: string | null;
  missingTables: string[];
}

export async function probeAdminSupabaseSchema(): Promise<SupabaseSchemaProbe> {
  const url = getSupabaseUrl();
  const key = stripQuotes(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  const host = getSupabaseProjectHost();
  const keyTypeWarning = detectWrongSupabaseKeyType(key);

  if (!url || !key) {
    const missingVars = [
      !url ? 'VITE_SUPABASE_URL (or SUPABASE_URL)' : null,
      !key ? 'SUPABASE_SERVICE_ROLE_KEY' : null,
    ].filter(Boolean);
    return {
      dbConfigured: false,
      dbConnected: false,
      schemaReady: false,
      supabaseProjectHost: host,
      keyTypeWarning,
      dbError: `Missing server environment variable(s): ${missingVars.join(', ')}.`,
      missingTables: [],
    };
  }

  if (keyTypeWarning) {
    return {
      dbConfigured: true,
      dbConnected: false,
      schemaReady: false,
      supabaseProjectHost: host,
      keyTypeWarning,
      dbError: keyTypeWarning,
      missingTables: [],
    };
  }

  const admin = getSupabaseServiceClient();
  if (!admin) {
    return {
      dbConfigured: false,
      dbConnected: false,
      schemaReady: false,
      supabaseProjectHost: host,
      keyTypeWarning: null,
      dbError: 'Unable to initialize Supabase admin client.',
      missingTables: [],
    };
  }

  const checks: Array<{ name: string; run: () => Promise<{ error: { code?: string; message?: string } | null }> }> = [
    {
      name: 'site_controls (schedule, notice bar, views & watchlist columns)',
      run: async () =>
        await admin
          .from('site_controls')
          .select('id, composer_notice_enabled, composer_notice_text, enable_views, watchlist_keywords, maintenance_schedule_enabled, maintenance_schedule_days, maintenance_schedule_start_time, maintenance_schedule_end_time, maintenance_schedule_timezone')
          .limit(1),
    },
    { name: 'visitor_sessions', run: async () => await admin.from('visitor_sessions').select('visitor_id').limit(1) },
    { name: 'visitor_bans', run: async () => await admin.from('visitor_bans').select('id').limit(1) },
    {
      name: 'post_moderation (boost, poll, official & ownership columns)',
      run: async () =>
        await admin
          .from('post_moderation')
          .select('post_id, edited_topics, fake_likes_offset, fake_dislikes_offset, fake_views_offset, views_hidden, is_official, poll_question, poll_options, author_ip_hash, author_key_hash')
          .limit(1),
    },
    { name: 'comment_moderation', run: async () => await admin.from('comment_moderation').select('comment_id').limit(1) },
    { name: 'moderation_reports', run: async () => await admin.from('moderation_reports').select('id').limit(1) },
    {
      name: 'push_subscriptions',
      run: async () => await admin.from('push_subscriptions').select('id, is_active').limit(1),
    },
    { name: 'push_dispatches', run: async () => await admin.from('push_dispatches').select('event_key').limit(1) },
    { name: 'push_delivery_logs', run: async () => await admin.from('push_delivery_logs').select('id').limit(1) },
    { name: 'admin_activity_logs', run: async () => await admin.from('admin_activity_logs').select('id').limit(1) },
    { name: 'post_views', run: async () => await admin.from('post_views').select('post_id, visitor_id').limit(1) },
    { name: 'post_poll_votes', run: async () => await admin.from('post_poll_votes').select('post_id, voter_key').limit(1) },
  ];

  const missingTables: string[] = [];
  let firstFatalError: string | null = null;
  let anyConnected = false;

  const results = await Promise.all(
    checks.map(async (c) => {
      try {
        const res = await c.run();
        return { name: c.name, error: res.error };
      } catch (err) {
        return {
          name: c.name,
          error: { message: err instanceof Error ? err.message : 'Network error connecting to Supabase.' },
        };
      }
    })
  );

  for (const r of results) {
    if (!r.error) {
      anyConnected = true;
      continue;
    }
    if (isMissingRelationError(r.error)) {
      anyConnected = true;
      missingTables.push(r.name);
    } else if (!firstFatalError) {
      firstFatalError = r.error.message || 'Supabase query failed.';
    }
  }

  return {
    dbConfigured: true,
    dbConnected: anyConnected && !firstFatalError,
    schemaReady: anyConnected && !firstFatalError && missingTables.length === 0,
    supabaseProjectHost: host,
    keyTypeWarning: null,
    dbError: firstFatalError,
    missingTables,
  };
}

// ---------------------------------------------------------------------------
// Centralized Website Controls & Maintenance Mode
// ---------------------------------------------------------------------------
export interface SiteControlsState {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  maintenanceEta: string | null;
  maintenanceScheduleEnabled: boolean;
  maintenanceScheduleDays: number[];
  maintenanceScheduleStartTime: string;
  maintenanceScheduleEndTime: string;
  maintenanceScheduleTimezone: string;
  siteName: string;
  siteSubtitle: string;
  logoUrl: string;
  communityDescription: string;
  announcementEnabled: boolean;
  announcementBanner: string;
  announcementStartAt: string | null;
  announcementEndAt: string | null;
  composerNoticeEnabled: boolean;
  composerNoticeText: string;
  enableTextPosts: boolean;
  enableImagePosts: boolean;
  enableComments: boolean;
  enableReplies: boolean;
  enableLikes: boolean;
  enableDislikes: boolean;
  enableViews: boolean;
  enableNotifications: boolean;
  enablePublicFeed: boolean;
  enableReporting: boolean;
  enableNewVisitorInteractions: boolean;
  postingEnabled: boolean;
  maxPostLength: number;
  maxImagesPerPost: number;
  postRetentionDays: number;
  guidelines: string[];
  watchlistKeywords: string[];
  updatedAt: string | null;
}

export const DEFAULT_SITE_CONTROLS: SiteControlsState = {
  maintenanceMode: false,
  maintenanceMessage:
    'Dark Monastalks is temporarily down for scheduled maintenance. Check back shortly.',
  maintenanceEta: null,
  maintenanceScheduleEnabled: false,
  maintenanceScheduleDays: [0, 1, 2, 3, 4, 5, 6],
  maintenanceScheduleStartTime: '00:00',
  maintenanceScheduleEndTime: '06:00',
  maintenanceScheduleTimezone: 'UTC',
  siteName: 'DARK MONASTALKS',
  siteSubtitle: 'SINCE 2026',
  logoUrl: '/assets/aistudio/logo.webp',
  communityDescription:
    'An anonymous confession and campus discussion wall. Speak freely without an account.',
  announcementEnabled: false,
  announcementBanner: '',
  announcementStartAt: null,
  announcementEndAt: null,
  composerNoticeEnabled: true,
  composerNoticeText:
    'Speak freely, stay respectful, and never share private details, phone numbers, or personal addresses.',
  enableTextPosts: true,
  enableImagePosts: true,
  enableComments: true,
  enableReplies: true,
  enableLikes: true,
  enableDislikes: true,
  enableViews: true,
  enableNotifications: true,
  enablePublicFeed: true,
  enableReporting: true,
  enableNewVisitorInteractions: true,
  postingEnabled: true,
  maxPostLength: 2000,
  maxImagesPerPost: 3,
  postRetentionDays: 30,
  guidelines: [
    'No harassment, threats, hate speech, or targeted bullying.',
    'Never share private personal details, addresses, or phone numbers.',
    'Text-only posts stay permanently; photo posts purge after 30 days.',
    'Rate limits and spam filters protect against flooding and abuse.',
  ],
  watchlistKeywords: [],
  updatedAt: null,
};

function mapControlsRow(row: Record<string, unknown>): SiteControlsState {
  const guidelines = Array.isArray(row.guidelines)
    ? row.guidelines.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
    : DEFAULT_SITE_CONTROLS.guidelines;
  const watchlistKeywords = Array.isArray(row.watchlist_keywords)
    ? row.watchlist_keywords
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim().toLowerCase().slice(0, 40))
        .filter(Boolean)
        .slice(0, 40)
    : [];

  const announcementMsg =
    typeof row.announcement_message === 'string' ? row.announcement_message : '';
  const announcementEnabled =
    row.announcement_enabled === undefined
      ? announcementMsg.trim().length > 0
      : Boolean(row.announcement_enabled);

  const scheduleDays =
    row.maintenance_schedule_days !== undefined
      ? normalizeScheduleDays(row.maintenance_schedule_days)
      : DEFAULT_SITE_CONTROLS.maintenanceScheduleDays;

  return {
    maintenanceMode: Boolean(row.maintenance_mode),
    maintenanceMessage:
      typeof row.maintenance_message === 'string' && row.maintenance_message.trim()
        ? row.maintenance_message.trim()
        : DEFAULT_SITE_CONTROLS.maintenanceMessage,
    maintenanceEta: typeof row.maintenance_eta === 'string' ? row.maintenance_eta : null,
    maintenanceScheduleEnabled: Boolean(row.maintenance_schedule_enabled),
    maintenanceScheduleDays: scheduleDays,
    maintenanceScheduleStartTime: isValidScheduleTime(row.maintenance_schedule_start_time)
      ? row.maintenance_schedule_start_time.trim()
      : DEFAULT_SITE_CONTROLS.maintenanceScheduleStartTime,
    maintenanceScheduleEndTime: isValidScheduleTime(row.maintenance_schedule_end_time)
      ? row.maintenance_schedule_end_time.trim()
      : DEFAULT_SITE_CONTROLS.maintenanceScheduleEndTime,
    maintenanceScheduleTimezone: isValidIanaTimeZone(row.maintenance_schedule_timezone)
      ? row.maintenance_schedule_timezone.trim()
      : DEFAULT_SITE_CONTROLS.maintenanceScheduleTimezone,
    siteName:
      typeof row.site_name === 'string' && row.site_name.trim()
        ? row.site_name.trim()
        : DEFAULT_SITE_CONTROLS.siteName,
    siteSubtitle:
      typeof row.site_subtitle === 'string'
        ? row.site_subtitle.trim()
        : DEFAULT_SITE_CONTROLS.siteSubtitle,
    logoUrl:
      typeof row.logo_url === 'string' &&
      (row.logo_url.startsWith('/') || row.logo_url.startsWith('https://'))
        ? row.logo_url
        : DEFAULT_SITE_CONTROLS.logoUrl,
    communityDescription:
      typeof row.community_description === 'string'
        ? row.community_description
        : DEFAULT_SITE_CONTROLS.communityDescription,
    announcementEnabled,
    announcementBanner: announcementMsg,
    announcementStartAt:
      typeof row.announcement_start_at === 'string' ? row.announcement_start_at : null,
    announcementEndAt:
      typeof row.announcement_end_at === 'string' ? row.announcement_end_at : null,
    composerNoticeEnabled:
      row.composer_notice_enabled === undefined ? true : Boolean(row.composer_notice_enabled),
    composerNoticeText:
      typeof row.composer_notice_text === 'string'
        ? row.composer_notice_text
        : DEFAULT_SITE_CONTROLS.composerNoticeText,
    enableTextPosts: row.enable_text_posts === undefined ? true : Boolean(row.enable_text_posts),
    enableImagePosts: row.enable_image_posts === undefined ? true : Boolean(row.enable_image_posts),
    enableComments: row.enable_comments === undefined ? true : Boolean(row.enable_comments),
    enableReplies: row.enable_replies === undefined ? true : Boolean(row.enable_replies),
    enableLikes: row.enable_likes === undefined ? true : Boolean(row.enable_likes),
    enableDislikes: row.enable_dislikes === undefined ? true : Boolean(row.enable_dislikes),
    enableViews: row.enable_views === undefined ? true : Boolean(row.enable_views),
    enableNotifications:
      row.enable_notifications === undefined ? true : Boolean(row.enable_notifications),
    enablePublicFeed: row.enable_public_feed === undefined ? true : Boolean(row.enable_public_feed),
    enableReporting: row.enable_reporting === undefined ? true : Boolean(row.enable_reporting),
    enableNewVisitorInteractions:
      row.enable_new_visitor_interactions === undefined
        ? true
        : Boolean(row.enable_new_visitor_interactions),
    postingEnabled: row.posting_enabled === undefined ? true : Boolean(row.posting_enabled),
    maxPostLength: Math.min(
      2000,
      Math.max(200, Number(row.max_post_length) || DEFAULT_SITE_CONTROLS.maxPostLength)
    ),
    maxImagesPerPost: Math.min(
      3,
      Math.max(0, row.max_images_per_post === undefined ? 3 : Number(row.max_images_per_post))
    ),
    postRetentionDays: Math.min(
      30,
      Math.max(1, Number(row.post_retention_days) || DEFAULT_SITE_CONTROLS.postRetentionDays)
    ),
    guidelines: guidelines.length > 0 ? guidelines : DEFAULT_SITE_CONTROLS.guidelines,
    watchlistKeywords,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
  };
}

export async function getSiteControls(): Promise<{
  controls: SiteControlsState;
  schemaReady: boolean;
  dbConfigured: boolean;
  dbError?: string;
}> {
  const keyWarning = detectWrongSupabaseKeyType();
  const admin = getSupabaseServiceClient();
  if (!admin) {
    return {
      controls: { ...DEFAULT_SITE_CONTROLS },
      schemaReady: false,
      dbConfigured: false,
      dbError: 'SUPABASE_SERVICE_ROLE_KEY or VITE_SUPABASE_URL is missing on the server.',
    };
  }
  if (keyWarning) {
    return {
      controls: { ...DEFAULT_SITE_CONTROLS },
      schemaReady: false,
      dbConfigured: true,
      dbError: keyWarning,
    };
  }

  try {
    const { data, error } = await admin
      .from('site_controls')
      .select('*')
      .eq('id', 'default')
      .maybeSingle();

    if (error) {
      if (isMissingRelationError(error)) {
        return {
          controls: { ...DEFAULT_SITE_CONTROLS },
          schemaReady: false,
          dbConfigured: true,
        };
      }
      return {
        controls: { ...DEFAULT_SITE_CONTROLS },
        schemaReady: false,
        dbConfigured: true,
        dbError: error.message,
      };
    }

    if (!data) {
      const { error: seedErr } = await admin
        .from('site_controls')
        .upsert({ id: 'default' }, { onConflict: 'id' });
      if (seedErr) {
        return {
          controls: { ...DEFAULT_SITE_CONTROLS },
          schemaReady: false,
          dbConfigured: true,
          dbError: isMissingRelationError(seedErr) ? undefined : seedErr.message,
        };
      }
      return {
        controls: { ...DEFAULT_SITE_CONTROLS },
        schemaReady: true,
        dbConfigured: true,
      };
    }

    return {
      controls: mapControlsRow(data as Record<string, unknown>),
      schemaReady: true,
      dbConfigured: true,
    };
  } catch (err) {
    return {
      controls: { ...DEFAULT_SITE_CONTROLS },
      schemaReady: false,
      dbConfigured: true,
      dbError: err instanceof Error ? err.message : 'Database read failed',
    };
  }
}

export function isEffectiveMaintenanceActive(
  controls: SiteControlsState,
  nowMs = Date.now()
): { active: boolean; source: 'manual' | 'scheduled' | 'none' } {
  if (controls.maintenanceMode) return { active: true, source: 'manual' };
  if (isScheduledMaintenanceActive(controls, nowMs)) return { active: true, source: 'scheduled' };
  return { active: false, source: 'none' };
}

export function isAnnouncementCurrentlyActive(controls: SiteControlsState): boolean {
  if (!controls.announcementEnabled || !controls.announcementBanner.trim()) return false;
  const now = Date.now();
  if (controls.announcementStartAt) {
    const startMs = new Date(controls.announcementStartAt).getTime();
    if (Number.isFinite(startMs) && now < startMs) return false;
  }
  if (controls.announcementEndAt) {
    const endMs = new Date(controls.announcementEndAt).getTime();
    if (Number.isFinite(endMs) && now > endMs) return false;
  }
  return true;
}

function normalizeOptionalIso(val: unknown): string | null {
  if (typeof val !== 'string' || !val.trim()) return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function sanitizeControlsPatch(
  raw: Record<string, unknown>,
  current: SiteControlsState
): { ok: true; controls: SiteControlsState } | { ok: false; error: string } {
  const siteName =
    raw.siteName !== undefined
      ? typeof raw.siteName === 'string' && raw.siteName.trim()
        ? raw.siteName.trim().slice(0, 64)
        : current.siteName
      : current.siteName;

  const siteSubtitle =
    raw.siteSubtitle !== undefined
      ? typeof raw.siteSubtitle === 'string'
        ? raw.siteSubtitle.trim().slice(0, 48)
        : current.siteSubtitle
      : current.siteSubtitle;

  const logoUrl =
    raw.logoUrl !== undefined
      ? typeof raw.logoUrl === 'string' && raw.logoUrl.trim()
        ? raw.logoUrl.trim().slice(0, 512)
        : current.logoUrl
      : current.logoUrl;

  if (!logoUrl.startsWith('/') && !logoUrl.startsWith('https://')) {
    return { ok: false, error: 'Logo URL must start with "/" or "https://".' };
  }

  const guidelines = Array.isArray(raw.guidelines)
    ? raw.guidelines
        .filter((g): g is string => typeof g === 'string')
        .map((g) => g.trim().slice(0, 200))
        .filter(Boolean)
        .slice(0, 10)
    : current.guidelines;

  const watchlistKeywords = Array.isArray(raw.watchlistKeywords)
    ? Array.from(
        new Set(
          raw.watchlistKeywords
            .filter((k): k is string => typeof k === 'string')
            .map((k) => k.trim().toLowerCase().slice(0, 40))
            .filter(Boolean)
        )
      ).slice(0, 40)
    : current.watchlistKeywords;

  const announcementBanner =
    raw.announcementBanner !== undefined
      ? typeof raw.announcementBanner === 'string'
        ? raw.announcementBanner.trim().slice(0, 300)
        : current.announcementBanner
      : current.announcementBanner;

  const announcementEnabled =
    raw.announcementEnabled !== undefined
      ? Boolean(raw.announcementEnabled)
      : raw.announcementBanner !== undefined
        ? announcementBanner.length > 0
        : current.announcementEnabled;

  const composerNoticeText =
    raw.composerNoticeText !== undefined
      ? typeof raw.composerNoticeText === 'string'
        ? raw.composerNoticeText.trim().slice(0, 500)
        : current.composerNoticeText
      : current.composerNoticeText;

  const composerNoticeEnabled =
    raw.composerNoticeEnabled !== undefined
      ? Boolean(raw.composerNoticeEnabled)
      : current.composerNoticeEnabled;

  const maintenanceScheduleEnabled =
    raw.maintenanceScheduleEnabled !== undefined
      ? Boolean(raw.maintenanceScheduleEnabled)
      : current.maintenanceScheduleEnabled;

  const maintenanceScheduleDays =
    raw.maintenanceScheduleDays !== undefined
      ? normalizeScheduleDays(raw.maintenanceScheduleDays)
      : current.maintenanceScheduleDays;

  const maintenanceScheduleStartTime =
    raw.maintenanceScheduleStartTime !== undefined
      ? isValidScheduleTime(raw.maintenanceScheduleStartTime)
        ? raw.maintenanceScheduleStartTime.trim()
        : ''
      : current.maintenanceScheduleStartTime;

  const maintenanceScheduleEndTime =
    raw.maintenanceScheduleEndTime !== undefined
      ? isValidScheduleTime(raw.maintenanceScheduleEndTime)
        ? raw.maintenanceScheduleEndTime.trim()
        : ''
      : current.maintenanceScheduleEndTime;

  const maintenanceScheduleTimezone =
    raw.maintenanceScheduleTimezone !== undefined
      ? isValidIanaTimeZone(raw.maintenanceScheduleTimezone)
        ? raw.maintenanceScheduleTimezone.trim()
        : 'UTC'
      : current.maintenanceScheduleTimezone;

  if (
    raw.maintenanceScheduleStartTime !== undefined &&
    !isValidScheduleTime(maintenanceScheduleStartTime)
  ) {
    return { ok: false, error: 'Schedule start time must use HH:MM (24-hour) format.' };
  }
  if (
    raw.maintenanceScheduleEndTime !== undefined &&
    !isValidScheduleTime(maintenanceScheduleEndTime)
  ) {
    return { ok: false, error: 'Schedule stop time must use HH:MM (24-hour) format.' };
  }
  if (maintenanceScheduleEnabled) {
    if (maintenanceScheduleDays.length === 0) {
      return { ok: false, error: 'Select at least one day of the week for the maintenance schedule.' };
    }
    const sMin = parseTimeToMinutes(maintenanceScheduleStartTime);
    const eMin = parseTimeToMinutes(maintenanceScheduleEndTime);
    if (sMin === null || eMin === null || sMin === eMin) {
      return { ok: false, error: 'Schedule start time and stop time cannot be identical.' };
    }
  }

  const next: SiteControlsState = {
    maintenanceMode:
      raw.maintenanceMode !== undefined ? Boolean(raw.maintenanceMode) : current.maintenanceMode,
    maintenanceMessage:
      raw.maintenanceMessage !== undefined && typeof raw.maintenanceMessage === 'string'
        ? raw.maintenanceMessage.trim().slice(0, 500) || DEFAULT_SITE_CONTROLS.maintenanceMessage
        : current.maintenanceMessage,
    maintenanceEta:
      raw.maintenanceEta !== undefined
        ? normalizeOptionalIso(raw.maintenanceEta)
        : current.maintenanceEta,
    maintenanceScheduleEnabled,
    maintenanceScheduleDays,
    maintenanceScheduleStartTime:
      maintenanceScheduleStartTime || DEFAULT_SITE_CONTROLS.maintenanceScheduleStartTime,
    maintenanceScheduleEndTime:
      maintenanceScheduleEndTime || DEFAULT_SITE_CONTROLS.maintenanceScheduleEndTime,
    maintenanceScheduleTimezone,
    siteName,
    siteSubtitle,
    logoUrl,
    communityDescription:
      raw.communityDescription !== undefined && typeof raw.communityDescription === 'string'
        ? raw.communityDescription.trim().slice(0, 400)
        : current.communityDescription,
    announcementEnabled,
    announcementBanner,
    announcementStartAt:
      raw.announcementStartAt !== undefined
        ? normalizeOptionalIso(raw.announcementStartAt)
        : current.announcementStartAt,
    announcementEndAt:
      raw.announcementEndAt !== undefined
        ? normalizeOptionalIso(raw.announcementEndAt)
        : current.announcementEndAt,
    composerNoticeEnabled,
    composerNoticeText,
    enableTextPosts:
      raw.enableTextPosts !== undefined ? Boolean(raw.enableTextPosts) : current.enableTextPosts,
    enableImagePosts:
      raw.enableImagePosts !== undefined ? Boolean(raw.enableImagePosts) : current.enableImagePosts,
    enableComments:
      raw.enableComments !== undefined ? Boolean(raw.enableComments) : current.enableComments,
    enableReplies:
      raw.enableReplies !== undefined ? Boolean(raw.enableReplies) : current.enableReplies,
    enableLikes: raw.enableLikes !== undefined ? Boolean(raw.enableLikes) : current.enableLikes,
    enableDislikes:
      raw.enableDislikes !== undefined ? Boolean(raw.enableDislikes) : current.enableDislikes,
    enableViews:
      raw.enableViews !== undefined ? Boolean(raw.enableViews) : current.enableViews,
    enableNotifications:
      raw.enableNotifications !== undefined
        ? Boolean(raw.enableNotifications)
        : current.enableNotifications,
    enablePublicFeed:
      raw.enablePublicFeed !== undefined ? Boolean(raw.enablePublicFeed) : current.enablePublicFeed,
    enableReporting:
      raw.enableReporting !== undefined ? Boolean(raw.enableReporting) : current.enableReporting,
    enableNewVisitorInteractions:
      raw.enableNewVisitorInteractions !== undefined
        ? Boolean(raw.enableNewVisitorInteractions)
        : current.enableNewVisitorInteractions,
    postingEnabled:
      raw.postingEnabled !== undefined ? Boolean(raw.postingEnabled) : current.postingEnabled,
    maxPostLength:
      raw.maxPostLength !== undefined
        ? Math.min(2000, Math.max(200, Math.round(Number(raw.maxPostLength) || 2000)))
        : current.maxPostLength,
    maxImagesPerPost:
      raw.maxImagesPerPost !== undefined
        ? Math.min(3, Math.max(0, Math.round(Number(raw.maxImagesPerPost ?? 3))))
        : current.maxImagesPerPost,
    postRetentionDays:
      raw.postRetentionDays !== undefined
        ? Math.min(30, Math.max(1, Math.round(Number(raw.postRetentionDays) || 30)))
        : current.postRetentionDays,
    guidelines,
    watchlistKeywords,
    updatedAt: new Date().toISOString(),
  };

  return { ok: true, controls: next };
}

export async function saveSiteControls(
  controls: SiteControlsState,
  options?: {
    updatingSchedule?: boolean;
    updatingViews?: boolean;
    updatingWatchlist?: boolean;
    updatingComposerNotice?: boolean;
  }
): Promise<{ ok: boolean; error?: string }> {
  const admin = getSupabaseServiceClient();
  if (!admin) {
    return {
      ok: false,
      error: 'SUPABASE_SERVICE_ROLE_KEY is required on the server to save site controls.',
    };
  }

  const basePayload = {
    id: 'default',
    maintenance_mode: controls.maintenanceMode,
    maintenance_message: controls.maintenanceMessage,
    maintenance_eta: controls.maintenanceEta,
    site_name: controls.siteName,
    site_subtitle: controls.siteSubtitle,
    logo_url: controls.logoUrl,
    community_description: controls.communityDescription,
    announcement_enabled: controls.announcementEnabled,
    announcement_message: controls.announcementBanner,
    announcement_start_at: controls.announcementStartAt,
    announcement_end_at: controls.announcementEndAt,
    enable_text_posts: controls.enableTextPosts,
    enable_image_posts: controls.enableImagePosts,
    enable_comments: controls.enableComments,
    enable_replies: controls.enableReplies,
    enable_likes: controls.enableLikes,
    enable_dislikes: controls.enableDislikes,
    enable_notifications: controls.enableNotifications,
    enable_public_feed: controls.enablePublicFeed,
    enable_reporting: controls.enableReporting,
    enable_new_visitor_interactions: controls.enableNewVisitorInteractions,
    posting_enabled: controls.postingEnabled,
    max_post_length: controls.maxPostLength,
    max_images_per_post: controls.maxImagesPerPost,
    post_retention_days: controls.postRetentionDays,
    guidelines: controls.guidelines,
    updated_at: new Date().toISOString(),
  };

  const fullPayload = {
    ...basePayload,
    composer_notice_enabled: controls.composerNoticeEnabled,
    composer_notice_text: controls.composerNoticeText,
    enable_views: controls.enableViews,
    watchlist_keywords: controls.watchlistKeywords,
    maintenance_schedule_enabled: controls.maintenanceScheduleEnabled,
    maintenance_schedule_days: controls.maintenanceScheduleDays,
    maintenance_schedule_start_time: controls.maintenanceScheduleStartTime,
    maintenance_schedule_end_time: controls.maintenanceScheduleEndTime,
    maintenance_schedule_timezone: controls.maintenanceScheduleTimezone,
  };

  const { error } = await admin.from('site_controls').upsert(fullPayload, { onConflict: 'id' });

  if (error) {
    // Graceful backward compatibility if new schedule/views/watchlist/notice columns aren't migrated yet
    if (
      isMissingRelationError(error) &&
      !options?.updatingSchedule &&
      !options?.updatingViews &&
      !options?.updatingWatchlist &&
      !options?.updatingComposerNotice &&
      !controls.maintenanceScheduleEnabled &&
      controls.enableViews &&
      controls.watchlistKeywords.length === 0
    ) {
      const { error: fallbackErr } = await admin
        .from('site_controls')
        .upsert(basePayload, { onConflict: 'id' });
      if (!fallbackErr) return { ok: true };
    }
    if (isMissingRelationError(error)) {
      return {
        ok: false,
        error: 'Run the updated supabase/admin_control_center.sql in Supabase SQL Editor to persist website controls, Write-a-Post notice bar, watchlist keywords, views visibility & maintenance schedule.',
      };
    }
    return { ok: false, error: error.message || 'Unable to save website controls.' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Anonymous Visitor Sessions & Ban Enforcement
// ---------------------------------------------------------------------------
export interface VisitorSessionRow {
  visitor_id: string;
  author_key_hash: string | null;
  ip_hash: string | null;
  ip_hint: string | null;
  device_browser: string | null;
  first_seen: string;
  last_seen: string;
  max_session_sec: number;
  session_revoked_before: string | null;
  posts_count: number;
  comments_count: number;
}

export interface VisitorBanRow {
  id: string;
  visitor_id: string | null;
  ip_hash: string | null;
  ip_hint: string | null;
  ban_scope: 'kick' | 'visitor' | 'ip' | 'both';
  ban_type: 'kick' | 'temporary' | 'permanent';
  reason: string;
  is_active: boolean;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  created_by: string;
}

export async function recordVisitorHeartbeat(params: {
  visitorId: string;
  authorKeyHash?: string;
  ipHash: string;
  ipHint: string;
  deviceBrowser: string;
  maxSessionSec?: number;
  incrementPost?: boolean;
  incrementComment?: boolean;
}): Promise<{ ok: boolean }> {
  const admin = getSupabaseServiceClient();
  if (!admin || !/^dm_vis_[a-zA-Z0-9_-]{8,80}$/.test(params.visitorId)) {
    return { ok: false };
  }

  try {
    const { data: existing, error: selErr } = await admin
      .from('visitor_sessions')
      .select('visitor_id, max_session_sec, posts_count, comments_count')
      .eq('visitor_id', params.visitorId)
      .maybeSingle();

    if (selErr && isMissingRelationError(selErr)) {
      return { ok: false };
    }

    const nowIso = new Date().toISOString();
    const safeSec = Math.min(
      86400,
      Math.max(
        Number(existing?.max_session_sec || 0),
        Math.floor(Number(params.maxSessionSec || 0))
      )
    );

    const payload: Record<string, unknown> = {
      visitor_id: params.visitorId,
      ip_hash: params.ipHash !== 'unknown' ? params.ipHash : undefined,
      ip_hint: params.ipHint !== 'unknown' ? params.ipHint : undefined,
      device_browser: params.deviceBrowser.slice(0, 80),
      last_seen: nowIso,
      max_session_sec: safeSec,
      posts_count: Number(existing?.posts_count || 0) + (params.incrementPost ? 1 : 0),
      comments_count: Number(existing?.comments_count || 0) + (params.incrementComment ? 1 : 0),
    };

    if (params.authorKeyHash && /^[a-f0-9]{64}$/i.test(params.authorKeyHash)) {
      payload.author_key_hash = params.authorKeyHash.toLowerCase();
    }
    if (!existing) {
      payload.first_seen = nowIso;
    }

    await admin.from('visitor_sessions').upsert(payload, { onConflict: 'visitor_id' });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function checkVisitorRestriction(params: {
  visitorId?: string | null;
  ipHash?: string | null;
  sessionIssuedAtMs?: number;
}): Promise<{
  restricted: boolean;
  kicked?: boolean;
  reason?: string;
  banType?: 'kick' | 'temporary' | 'permanent';
  banScope?: string;
  expiresAt?: string | null;
}> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { restricted: false };

  const visitorId =
    params.visitorId && /^dm_vis_[a-zA-Z0-9_-]{8,80}$/.test(params.visitorId)
      ? params.visitorId
      : null;
  const ipHash = params.ipHash && params.ipHash !== 'unknown' ? params.ipHash : null;

  if (!visitorId && !ipHash) return { restricted: false };

  try {
    // 1. Check kick revocation timestamp on visitor_sessions
    if (visitorId) {
      const { data: vis, error: visErr } = await admin
        .from('visitor_sessions')
        .select('session_revoked_before')
        .eq('visitor_id', visitorId)
        .maybeSingle();

      if (visErr && isMissingRelationError(visErr)) {
        return { restricted: false };
      }

      if (vis?.session_revoked_before) {
        const revokedMs = new Date(vis.session_revoked_before as string).getTime();
        // If visitor has not re-issued after kick or was kicked within last 10 minutes
        if (
          !params.sessionIssuedAtMs ||
          params.sessionIssuedAtMs <= revokedMs ||
          Date.now() - revokedMs < 10 * 60 * 1000
        ) {
          // Check if an active non-expired kick record still exists
          const { data: activeKick } = await admin
            .from('visitor_bans')
            .select('reason, expires_at')
            .eq('visitor_id', visitorId)
            .eq('ban_type', 'kick')
            .eq('is_active', true)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (
            activeKick &&
            (!activeKick.expires_at || new Date(activeKick.expires_at as string).getTime() > Date.now())
          ) {
            return {
              restricted: true,
              kicked: true,
              banType: 'kick',
              banScope: 'kick',
              reason:
                (activeKick.reason as string) ||
                'Your anonymous session was disconnected by a moderator.',
              expiresAt: (activeKick.expires_at as string | null) || null,
            };
          }
        }
      }
    }

    // 2. Check active bans matching visitorId or ipHash
    const orFilters: string[] = [];
    if (visitorId) orFilters.push(`visitor_id.eq.${visitorId}`);
    if (ipHash) orFilters.push(`ip_hash.eq.${ipHash}`);

    const { data: bans, error: banErr } = await admin
      .from('visitor_bans')
      .select('*')
      .eq('is_active', true)
      .or(orFilters.join(','))
      .order('created_at', { ascending: false })
      .limit(20);

    if (banErr || !bans || bans.length === 0) {
      return { restricted: false };
    }

    const nowMs = Date.now();
    const expiredIds: string[] = [];

    for (const row of bans as VisitorBanRow[]) {
      if (row.expires_at) {
        const expMs = new Date(row.expires_at).getTime();
        if (Number.isFinite(expMs) && expMs <= nowMs) {
          expiredIds.push(row.id);
          continue;
        }
      }

      if (expiredIds.length > 0) {
        await admin
          .from('visitor_bans')
          .update({ is_active: false, revoked_at: new Date().toISOString(), revoked_by: 'system_expiry' })
          .in('id', expiredIds);
      }

      return {
        restricted: true,
        kicked: row.ban_type === 'kick',
        reason: row.reason || 'Access restricted by community moderation.',
        banType: row.ban_type,
        banScope: row.ban_scope,
        expiresAt: row.expires_at,
      };
    }

    if (expiredIds.length > 0) {
      await admin
        .from('visitor_bans')
        .update({ is_active: false, revoked_at: new Date().toISOString(), revoked_by: 'system_expiry' })
        .in('id', expiredIds);
    }

    return { restricted: false };
  } catch {
    return { restricted: false };
  }
}

export async function listVisitorSessions(limit = 200): Promise<{
  visitors: VisitorSessionRow[];
  schemaMissing: boolean;
  dbConfigured: boolean;
  dbError?: string;
}> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { visitors: [], schemaMissing: false, dbConfigured: false, dbError: 'SUPABASE_SERVICE_ROLE_KEY is missing on the server.' };

  const { data, error } = await admin
    .from('visitor_sessions')
    .select('*')
    .order('last_seen', { ascending: false })
    .limit(limit);

  if (error) {
    const missing = isMissingRelationError(error);
    return {
      visitors: [],
      schemaMissing: missing,
      dbConfigured: true,
      dbError: missing ? undefined : error.message,
    };
  }
  return { visitors: (data || []) as VisitorSessionRow[], schemaMissing: false, dbConfigured: true };
}

export async function listVisitorBans(limit = 300): Promise<{
  bans: VisitorBanRow[];
  schemaMissing: boolean;
  dbConfigured: boolean;
  dbError?: string;
}> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { bans: [], schemaMissing: false, dbConfigured: false, dbError: 'SUPABASE_SERVICE_ROLE_KEY is missing on the server.' };

  const { data, error } = await admin
    .from('visitor_bans')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    const missing = isMissingRelationError(error);
    return {
      bans: [],
      schemaMissing: missing,
      dbConfigured: true,
      dbError: missing ? undefined : error.message,
    };
  }

  // Mark any expired temporary bans inactive accurately on read
  const nowMs = Date.now();
  const rows = (data || []) as VisitorBanRow[];
  const expiredIds = rows
    .filter((b) => b.is_active && b.expires_at && new Date(b.expires_at).getTime() <= nowMs)
    .map((b) => b.id);

  if (expiredIds.length > 0) {
    await admin
      .from('visitor_bans')
      .update({ is_active: false, revoked_at: new Date().toISOString(), revoked_by: 'system_expiry' })
      .in('id', expiredIds);
    for (const r of rows) {
      if (expiredIds.includes(r.id)) {
        r.is_active = false;
        r.revoked_at = new Date().toISOString();
        r.revoked_by = 'system_expiry';
      }
    }
  }

  return { bans: rows, schemaMissing: false, dbConfigured: true };
}

export async function createVisitorBanOrKick(params: {
  visitorId?: string | null;
  ipHash?: string | null;
  ipHint?: string | null;
  banScope: 'kick' | 'visitor' | 'ip' | 'both';
  banType: 'kick' | 'temporary' | 'permanent';
  durationMinutes?: number;
  reason: string;
  adminUsername: string;
}): Promise<{ ok: boolean; ban?: VisitorBanRow; error?: string }> {
  const admin = getSupabaseServiceClient();
  if (!admin) {
    return { ok: false, error: 'SUPABASE_SERVICE_ROLE_KEY is required on the server.' };
  }

  let resolvedIpHash = params.ipHash || null;
  let resolvedIpHint = params.ipHint || null;

  if (params.visitorId && (!resolvedIpHash || !resolvedIpHint) && (params.banScope === 'ip' || params.banScope === 'both')) {
    const { data: vis } = await admin
      .from('visitor_sessions')
      .select('ip_hash, ip_hint')
      .eq('visitor_id', params.visitorId)
      .maybeSingle();
    if (vis) {
      resolvedIpHash = resolvedIpHash || (vis.ip_hash as string | null);
      resolvedIpHint = resolvedIpHint || (vis.ip_hint as string | null);
    }
  }

  if (params.banScope === 'ip' && !resolvedIpHash) {
    return { ok: false, error: 'No IP hash available for this visitor.' };
  }
  if ((params.banScope === 'visitor' || params.banScope === 'kick') && !params.visitorId) {
    return { ok: false, error: 'Visitor ID is required.' };
  }

  const now = Date.now();
  let expiresAt: string | null = null;
  if (params.banType === 'kick') {
    // Kick revokes current session token & enforces a short 10m disconnect window unless extended
    const mins = Math.min(1440, Math.max(1, params.durationMinutes || 10));
    expiresAt = new Date(now + mins * 60 * 1000).toISOString();
  } else if (params.banType === 'temporary') {
    const mins = Math.min(365 * 24 * 60, Math.max(1, params.durationMinutes || 60));
    expiresAt = new Date(now + mins * 60 * 1000).toISOString();
  }

  const { data, error } = await admin
    .from('visitor_bans')
    .insert({
      visitor_id: params.visitorId || null,
      ip_hash: params.banScope === 'ip' || params.banScope === 'both' ? resolvedIpHash : null,
      ip_hint: params.banScope === 'ip' || params.banScope === 'both' ? resolvedIpHint : null,
      ban_scope: params.banScope,
      ban_type: params.banType,
      reason: params.reason.trim().slice(0, 300) || 'Community guideline violation',
      is_active: true,
      expires_at: expiresAt,
      created_by: params.adminUsername,
    })
    .select('*')
    .single();

  if (error) {
    return {
      ok: false,
      error: isMissingRelationError(error)
        ? 'Run supabase/admin_control_center.sql in Supabase SQL Editor first.'
        : error.message,
    };
  }

  if (params.visitorId && (params.banType === 'kick' || params.banScope === 'visitor' || params.banScope === 'both')) {
    await admin
      .from('visitor_sessions')
      .update({ session_revoked_before: new Date(now).toISOString() })
      .eq('visitor_id', params.visitorId);
  }

  return { ok: true, ban: data as VisitorBanRow };
}

export async function updateOrRevokeVisitorBan(params: {
  banId: string;
  action: 'unban' | 'extend' | 'shorten';
  minutesDelta?: number;
  adminUsername: string;
}): Promise<{ ok: boolean; ban?: VisitorBanRow; error?: string }> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { ok: false, error: 'Supabase admin client unavailable.' };

  const { data: existing, error: getErr } = await admin
    .from('visitor_bans')
    .select('*')
    .eq('id', params.banId)
    .maybeSingle();

  if (getErr || !existing) {
    return { ok: false, error: 'Ban record not found.' };
  }

  if (params.action === 'unban') {
    const { data, error } = await admin
      .from('visitor_bans')
      .update({
        is_active: false,
        revoked_at: new Date().toISOString(),
        revoked_by: params.adminUsername,
      })
      .eq('id', params.banId)
      .select('*')
      .single();

    if (error) return { ok: false, error: error.message };
    return { ok: true, ban: data as VisitorBanRow };
  }

  const baseMs = existing.expires_at
    ? Math.max(Date.now(), new Date(existing.expires_at as string).getTime())
    : Date.now();
  const deltaMins = Math.max(1, Math.min(365 * 24 * 60, params.minutesDelta || 60));
  const nextExpMs =
    params.action === 'extend'
      ? baseMs + deltaMins * 60 * 1000
      : Math.max(Date.now() + 60_000, baseMs - deltaMins * 60 * 1000);

  const { data, error } = await admin
    .from('visitor_bans')
    .update({
      ban_type: 'temporary',
      is_active: true,
      expires_at: new Date(nextExpMs).toISOString(),
      revoked_at: null,
      revoked_by: null,
    })
    .eq('id', params.banId)
    .select('*')
    .single();

  if (error) return { ok: false, error: error.message };
  return { ok: true, ban: data as VisitorBanRow };
}

// ---------------------------------------------------------------------------
// Post & Comment Moderation State Maps
// ---------------------------------------------------------------------------
export interface PostModerationRow {
  post_id: string;
  is_hidden: boolean;
  is_pinned: boolean;
  pinned_at: string | null;
  is_featured: boolean;
  featured_at: string | null;
  edited_content: string | null;
  edited_topics?: string[] | null;
  edited_at: string | null;
  is_deleted: boolean;
  deleted_at: string | null;
  fake_likes_offset?: number;
  fake_dislikes_offset?: number;
  fake_views_offset?: number;
  views_hidden?: boolean;
  is_official?: boolean;
  poll_question?: string | null;
  poll_options?: string[] | null;
  author_ip_hash?: string | null;
  author_key_hash?: string | null;
  moderation_note: string | null;
  updated_at: string;
}

export interface CommentModerationRow {
  comment_id: string;
  post_id: string;
  parent_comment_id: string;
  is_hidden: boolean;
  is_deleted: boolean;
  moderation_note: string | null;
  updated_at: string;
}

const fallbackPostOverlays = new Map<string, Partial<PostModerationRow>>();

export async function getPostModerationMap(): Promise<Map<string, PostModerationRow>> {
  const map = new Map<string, PostModerationRow>();
  const admin = getSupabaseServiceClient();
  if (admin) {
    try {
      const { data, error } = await admin.from('post_moderation').select('*').limit(1500);
      if (!error && data) {
        for (const row of data as PostModerationRow[]) {
          map.set(row.post_id, row);
        }
      }
    } catch {
      // ignore
    }
  }

  for (const [postId, fb] of fallbackPostOverlays.entries()) {
    const existing = map.get(postId);
    if (!existing) {
      map.set(postId, {
        post_id: postId,
        is_hidden: Boolean(fb.is_hidden),
        is_pinned: Boolean(fb.is_pinned),
        pinned_at: fb.pinned_at ?? null,
        is_featured: Boolean(fb.is_featured),
        featured_at: fb.featured_at ?? null,
        edited_content: fb.edited_content ?? null,
        edited_topics: fb.edited_topics ?? null,
        edited_at: fb.edited_at ?? null,
        is_deleted: Boolean(fb.is_deleted),
        deleted_at: fb.deleted_at ?? null,
        fake_likes_offset: fb.fake_likes_offset ?? 0,
        fake_dislikes_offset: fb.fake_dislikes_offset ?? 0,
        fake_views_offset: fb.fake_views_offset ?? 0,
        views_hidden: Boolean(fb.views_hidden),
        is_official: Boolean(fb.is_official),
        poll_question: fb.poll_question ?? null,
        poll_options: fb.poll_options ?? null,
        author_ip_hash: fb.author_ip_hash ?? null,
        author_key_hash: fb.author_key_hash ?? null,
        moderation_note: fb.moderation_note ?? null,
        updated_at: fb.updated_at || new Date().toISOString(),
      });
    } else {
      map.set(postId, {
        ...existing,
        ...(fb.is_hidden !== undefined ? { is_hidden: fb.is_hidden } : {}),
        ...(fb.is_deleted !== undefined ? { is_deleted: fb.is_deleted } : {}),
        ...(fb.deleted_at !== undefined ? { deleted_at: fb.deleted_at } : {}),
        ...(fb.edited_content !== undefined ? { edited_content: fb.edited_content } : {}),
        ...(fb.edited_at !== undefined ? { edited_at: fb.edited_at } : {}),
        ...(fb.edited_topics !== undefined ? { edited_topics: fb.edited_topics } : {}),
        ...(fb.is_official !== undefined ? { is_official: fb.is_official } : {}),
        ...(fb.poll_question !== undefined ? { poll_question: fb.poll_question } : {}),
        ...(fb.poll_options !== undefined ? { poll_options: fb.poll_options } : {}),
        ...(fb.author_ip_hash !== undefined ? { author_ip_hash: fb.author_ip_hash } : {}),
        ...(fb.author_key_hash !== undefined ? { author_key_hash: fb.author_key_hash } : {}),
      });
    }
  }

  return map;
}

export async function getCommentModerationMap(): Promise<Map<string, CommentModerationRow>> {
  const map = new Map<string, CommentModerationRow>();
  const admin = getSupabaseServiceClient();
  if (!admin) return map;
  try {
    const { data, error } = await admin.from('comment_moderation').select('*').limit(2000);
    if (error || !data) return map;
    for (const row of data as CommentModerationRow[]) {
      map.set(row.comment_id, row);
    }
  } catch {
    // ignore
  }
  return map;
}

function clampFakeOffset(val: unknown): number {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(1_000_000_000, n);
}

export type PostModerationAction =
  | 'hide'
  | 'restore'
  | 'pin'
  | 'unpin'
  | 'feature'
  | 'unfeature'
  | 'edit'
  | 'delete'
  | 'hide_views'
  | 'reveal_views'
  | 'set_engagement'
  | 'mark_official'
  | 'unmark_official';

export async function upsertPostModeration(params: {
  postId: string;
  action: PostModerationAction;
  editedContent?: string;
  editedTopics?: string[];
  imageKeys?: string[];
  moderationNote?: string;
  fakeLikesOffset?: number;
  fakeDislikesOffset?: number;
  fakeViewsOffset?: number;
  viewsHidden?: boolean;
}): Promise<{ ok: boolean; row?: PostModerationRow; imagesDeleted?: number; error?: string }> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { ok: false, error: 'SUPABASE_SERVICE_ROLE_KEY is required on the server.' };

  const { data: existing } = await admin
    .from('post_moderation')
    .select('*')
    .eq('post_id', params.postId)
    .maybeSingle();

  const fbExisting = fallbackPostOverlays.get(params.postId);
  const nowIso = new Date().toISOString();
  const legacyPayload: Record<string, unknown> = {
    post_id: params.postId,
    is_hidden: Boolean(existing?.is_hidden ?? fbExisting?.is_hidden),
    is_pinned: Boolean(existing?.is_pinned ?? fbExisting?.is_pinned),
    pinned_at: existing?.pinned_at ?? fbExisting?.pinned_at ?? null,
    is_featured: Boolean(existing?.is_featured ?? fbExisting?.is_featured),
    featured_at: existing?.featured_at ?? fbExisting?.featured_at ?? null,
    edited_content: existing?.edited_content ?? fbExisting?.edited_content ?? null,
    edited_at: existing?.edited_at ?? fbExisting?.edited_at ?? null,
    is_deleted: Boolean(existing?.is_deleted ?? fbExisting?.is_deleted),
    deleted_at: existing?.deleted_at ?? fbExisting?.deleted_at ?? null,
    moderation_note: params.moderationNote ?? existing?.moderation_note ?? null,
    updated_at: nowIso,
  };

  let fakeLikesOffset = clampFakeOffset(existing?.fake_likes_offset);
  let fakeDislikesOffset = clampFakeOffset(existing?.fake_dislikes_offset);
  let fakeViewsOffset = clampFakeOffset(existing?.fake_views_offset);
  let viewsHidden = Boolean(existing?.views_hidden);
  let isOfficial = Boolean(existing?.is_official ?? fbExisting?.is_official);
  let editedTopics: string[] | null = Array.isArray(existing?.edited_topics)
    ? (existing.edited_topics as string[])
    : fbExisting?.edited_topics ?? null;

  let imagesDeleted = 0;
  switch (params.action) {
    case 'hide':
      legacyPayload.is_hidden = true;
      break;
    case 'restore':
      legacyPayload.is_hidden = false;
      legacyPayload.is_deleted = false;
      legacyPayload.deleted_at = null;
      break;
    case 'pin':
      legacyPayload.is_pinned = true;
      legacyPayload.pinned_at = nowIso;
      break;
    case 'unpin':
      legacyPayload.is_pinned = false;
      legacyPayload.pinned_at = null;
      break;
    case 'feature':
      legacyPayload.is_featured = true;
      legacyPayload.featured_at = nowIso;
      break;
    case 'unfeature':
      legacyPayload.is_featured = false;
      legacyPayload.featured_at = null;
      break;
    case 'edit':
      legacyPayload.edited_content = (params.editedContent || '').trim().slice(0, 2000);
      legacyPayload.edited_at = nowIso;
      if (Array.isArray(params.editedTopics)) {
        editedTopics = params.editedTopics;
      }
      break;
    case 'delete':
      legacyPayload.is_deleted = true;
      legacyPayload.is_hidden = true;
      legacyPayload.deleted_at = nowIso;
      if (params.imageKeys && params.imageKeys.length > 0) {
        const delRes = await deleteSupabaseImages(params.imageKeys);
        imagesDeleted = delRes.deleted;
      }
      await admin.from('post_views').delete().eq('post_id', params.postId);
      break;
    case 'hide_views':
      viewsHidden = true;
      break;
    case 'reveal_views':
      viewsHidden = false;
      break;
    case 'mark_official':
      isOfficial = true;
      break;
    case 'unmark_official':
      isOfficial = false;
      break;
    case 'set_engagement':
      if (params.fakeLikesOffset !== undefined) {
        fakeLikesOffset = clampFakeOffset(params.fakeLikesOffset);
      }
      if (params.fakeDislikesOffset !== undefined) {
        fakeDislikesOffset = clampFakeOffset(params.fakeDislikesOffset);
      }
      if (params.fakeViewsOffset !== undefined) {
        fakeViewsOffset = clampFakeOffset(params.fakeViewsOffset);
      }
      if (params.viewsHidden !== undefined) {
        viewsHidden = Boolean(params.viewsHidden);
      }
      break;
  }

  const boostPayload: Record<string, unknown> = {
    ...legacyPayload,
    fake_likes_offset: fakeLikesOffset,
    fake_dislikes_offset: fakeDislikesOffset,
    fake_views_offset: fakeViewsOffset,
    views_hidden: viewsHidden,
  };

  const fullPayload: Record<string, unknown> = {
    ...boostPayload,
    edited_topics: editedTopics,
    is_official: isOfficial,
  };

  const { data, error } = await admin
    .from('post_moderation')
    .upsert(fullPayload, { onConflict: 'post_id' })
    .select('*')
    .single();

  if (error) {
    const isBoostOrViewsAction =
      params.action === 'hide_views' ||
      params.action === 'reveal_views' ||
      params.action === 'set_engagement';
    const isNewColAction =
      params.action === 'mark_official' ||
      params.action === 'unmark_official';

    if (isMissingRelationError(error)) {
      if (isNewColAction) {
        fallbackPostOverlays.set(params.postId, {
          ...fbExisting,
          is_official: isOfficial,
        });
      }
      if (!isBoostOrViewsAction && !isNewColAction) {
        const { data: fbBoost, error: fbBoostErr } = await admin
          .from('post_moderation')
          .upsert(boostPayload, { onConflict: 'post_id' })
          .select('*')
          .single();
        if (!fbBoostErr) {
          if (editedTopics) {
            fallbackPostOverlays.set(params.postId, { ...fbExisting, edited_topics: editedTopics });
          }
          return { ok: true, row: fbBoost as PostModerationRow, imagesDeleted };
        }
        const { data: fbLegacy, error: fbLegacyErr } = await admin
          .from('post_moderation')
          .upsert(legacyPayload, { onConflict: 'post_id' })
          .select('*')
          .single();
        if (!fbLegacyErr) {
          return { ok: true, row: fbLegacy as PostModerationRow, imagesDeleted };
        }
      }
    }

    return {
      ok: false,
      error: isMissingRelationError(error)
        ? 'Run the updated supabase/admin_control_center.sql in Supabase SQL Editor first.'
        : error.message,
    };
  }

  fallbackPostOverlays.delete(params.postId);
  return { ok: true, row: data as PostModerationRow, imagesDeleted };
}

export async function upsertCommentModeration(params: {
  commentId: string;
  postId: string;
  parentCommentId?: string;
  action: 'hide' | 'restore' | 'delete';
  moderationNote?: string;
}): Promise<{ ok: boolean; row?: CommentModerationRow; error?: string }> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { ok: false, error: 'SUPABASE_SERVICE_ROLE_KEY is required on the server.' };

  const { data: existing } = await admin
    .from('comment_moderation')
    .select('*')
    .eq('comment_id', params.commentId)
    .maybeSingle();

  const payload = {
    comment_id: params.commentId,
    post_id: params.postId,
    parent_comment_id: params.parentCommentId ?? existing?.parent_comment_id ?? '',
    is_hidden:
      params.action === 'hide' || params.action === 'delete'
        ? true
        : params.action === 'restore'
          ? false
          : Boolean(existing?.is_hidden),
    is_deleted:
      params.action === 'delete'
        ? true
        : params.action === 'restore'
          ? false
          : Boolean(existing?.is_deleted),
    moderation_note: params.moderationNote ?? existing?.moderation_note ?? null,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await admin
    .from('comment_moderation')
    .upsert(payload, { onConflict: 'comment_id' })
    .select('*')
    .single();

  if (error) {
    return {
      ok: false,
      error: isMissingRelationError(error)
        ? 'Run supabase/admin_control_center.sql in Supabase SQL Editor first.'
        : error.message,
    };
  }
  return { ok: true, row: data as CommentModerationRow };
}

// ---------------------------------------------------------------------------
// Reports Storage & Moderation Triage (Manual Only - Zero Auto-Punishment)
// ---------------------------------------------------------------------------
export interface ModerationReportRow {
  id: string;
  target_type: 'post' | 'comment';
  target_id: string;
  post_id: string;
  reason: string;
  details: string;
  target_snapshot: string;
  target_author_alias: string;
  target_visitor_id: string | null;
  target_ip_hash: string | null;
  status: 'pending' | 'reviewed' | 'dismissed' | 'action_taken';
  moderation_note: string;
  resolved_by: string | null;
  created_at: string;
  updated_at: string;
}

export async function createModerationReport(params: {
  id: string;
  targetType: 'post' | 'comment';
  targetId: string;
  postId: string;
  reason: string;
  details: string;
  targetSnapshot?: string;
  targetAuthorAlias?: string;
  targetVisitorId?: string | null;
  targetIpHash?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { ok: false, error: 'Database unavailable.' };

  const { error } = await admin.from('moderation_reports').upsert(
    {
      id: params.id,
      target_type: params.targetType,
      target_id: params.targetId,
      post_id: params.postId,
      reason: params.reason,
      details: params.details.slice(0, 500),
      target_snapshot: (params.targetSnapshot || '').slice(0, 1000),
      target_author_alias: (params.targetAuthorAlias || 'Anonymous').slice(0, 64),
      target_visitor_id: params.targetVisitorId || null,
      target_ip_hash: params.targetIpHash || null,
      status: 'pending',
      moderation_note: '',
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'id' }
  );

  if (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

export async function listModerationReports(limit = 200): Promise<{
  reports: ModerationReportRow[];
  schemaMissing: boolean;
  dbConfigured: boolean;
  dbError?: string;
}> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { reports: [], schemaMissing: false, dbConfigured: false, dbError: 'SUPABASE_SERVICE_ROLE_KEY is missing on the server.' };

  const { data, error } = await admin
    .from('moderation_reports')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    const missing = isMissingRelationError(error);
    return {
      reports: [],
      schemaMissing: missing,
      dbConfigured: true,
      dbError: missing ? undefined : error.message,
    };
  }
  return { reports: (data || []) as ModerationReportRow[], schemaMissing: false, dbConfigured: true };
}

export async function updateModerationReportStatus(params: {
  reportId: string;
  status: 'pending' | 'reviewed' | 'dismissed' | 'action_taken';
  moderationNote?: string;
  adminUsername: string;
}): Promise<{ ok: boolean; error?: string }> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { ok: false, error: 'Supabase admin client unavailable.' };

  const updatePayload: Record<string, unknown> = {
    status: params.status,
    resolved_by: params.adminUsername,
    updated_at: new Date().toISOString(),
  };
  if (params.moderationNote !== undefined) {
    updatePayload.moderation_note = params.moderationNote.trim().slice(0, 500);
  }

  const { error } = await admin
    .from('moderation_reports')
    .update(updatePayload)
    .eq('id', params.reportId);

  if (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Admin Audit Logs (No Passwords, Secrets, or Raw Private Tokens)
// ---------------------------------------------------------------------------
export interface AdminActivityLogRow {
  id: string;
  admin_username: string;
  action_type: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  details: Record<string, unknown>;
  ip_hash: string | null;
  created_at: string;
}

export async function logAdminAction(params: {
  adminUsername: string;
  actionType: string;
  targetType: string;
  targetId?: string | null;
  summary: string;
  details?: Record<string, unknown>;
  ipHash?: string | null;
}): Promise<void> {
  const admin = getSupabaseServiceClient();
  if (!admin) return;
  try {
    const safeDetails: Record<string, unknown> = {};
    if (params.details) {
      for (const [k, v] of Object.entries(params.details)) {
        const lower = k.toLowerCase();
        if (
          lower.includes('password') ||
          lower.includes('secret') ||
          lower.includes('token') ||
          lower.includes('key') ||
          lower.includes('p256dh') ||
          lower.includes('auth')
        ) {
          continue;
        }
        safeDetails[k] = v;
      }
    }
    await admin.from('admin_activity_logs').insert({
      admin_username: params.adminUsername.slice(0, 64),
      action_type: params.actionType.slice(0, 64),
      target_type: params.targetType.slice(0, 48),
      target_id: params.targetId ? params.targetId.slice(0, 128) : null,
      summary: params.summary.slice(0, 300),
      details: safeDetails,
      ip_hash: params.ipHash ? params.ipHash.slice(0, 32) : null,
    });
  } catch {
    // Non-blocking audit logging
  }
}

export async function listAdminActivityLogs(limit = 200): Promise<{
  logs: AdminActivityLogRow[];
  schemaMissing: boolean;
  dbConfigured: boolean;
  dbError?: string;
}> {
  const admin = getSupabaseServiceClient();
  if (!admin) return { logs: [], schemaMissing: false, dbConfigured: false, dbError: 'SUPABASE_SERVICE_ROLE_KEY is missing on the server.' };

  const { data, error } = await admin
    .from('admin_activity_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    const missing = isMissingRelationError(error);
    return {
      logs: [],
      schemaMissing: missing,
      dbConfigured: true,
      dbError: missing ? undefined : error.message,
    };
  }
  return { logs: (data || []) as AdminActivityLogRow[], schemaMissing: false, dbConfigured: true };
}

// ---------------------------------------------------------------------------
// Storage Stats & Safe Export Helpers
// ---------------------------------------------------------------------------
export async function getSupabaseStorageUsage(): Promise<{
  available: boolean;
  bucketName: string;
  fileCount: number;
  totalBytes: number;
}> {
  const admin = getSupabaseServiceClient();
  if (!admin) {
    return { available: false, bucketName: SUPABASE_BUCKET, fileCount: 0, totalBytes: 0 };
  }

  try {
    let fileCount = 0;
    let totalBytes = 0;

    const { data: folders, error: rootErr } = await admin.storage
      .from(SUPABASE_BUCKET)
      .list('posts', { limit: 100 });
    if (rootErr || !folders) {
      return { available: false, bucketName: SUPABASE_BUCKET, fileCount: 0, totalBytes: 0 };
    }

    for (const item of folders) {
      if (item.id === null) {
        // Subfolder e.g. 2026-12
        const { data: files } = await admin.storage
          .from(SUPABASE_BUCKET)
          .list(`posts/${item.name}`, { limit: 500 });
        if (files) {
          for (const f of files) {
            if (f.id !== null) {
              fileCount += 1;
              const size = Number((f.metadata as { size?: number } | null)?.size || 0);
              totalBytes += Number.isFinite(size) ? size : 0;
            }
          }
        }
      } else {
        fileCount += 1;
        const size = Number((item.metadata as { size?: number } | null)?.size || 0);
        totalBytes += Number.isFinite(size) ? size : 0;
      }
    }

    return { available: true, bucketName: SUPABASE_BUCKET, fileCount, totalBytes };
  } catch {
    return { available: false, bucketName: SUPABASE_BUCKET, fileCount: 0, totalBytes: 0 };
  }
}

export function sanitizeCsvCell(value: unknown): string {
  let str =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);

  // Neutralize CSV/Excel formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export function convertRecordsToCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return '';
  const headers = Object.keys(rows[0]);
  const lines = [headers.map((h) => sanitizeCsvCell(h)).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => sanitizeCsvCell(row[h])).join(','));
  }
  return lines.join('\r\n');
}

// ---------------------------------------------------------------------------
// Unique Post Views Tracking (1 Person = 1 View Only via Composite Key)
// ---------------------------------------------------------------------------
const fallbackViewsByPost = new Map<string, Set<string>>();

function recordFallbackView(postId: string, viewerKey: string): { recorded: boolean; count: number } {
  let set = fallbackViewsByPost.get(postId);
  if (!set) {
    set = new Set<string>();
    fallbackViewsByPost.set(postId, set);
  }
  const before = set.size;
  set.add(viewerKey);
  return { recorded: set.size > before, count: set.size };
}

export async function deletePostViewsForPostIds(postIds: string[]): Promise<void> {
  const cleanIds = postIds.filter((id) => typeof id === 'string' && id.trim().length > 0);
  if (cleanIds.length === 0) return;

  for (const id of cleanIds) {
    fallbackViewsByPost.delete(id);
  }

  const admin = getSupabaseServiceClient();
  if (!admin) return;
  try {
    await admin.from('post_views').delete().in('post_id', cleanIds);
  } catch {
    // non-fatal if table does not exist yet
  }
}

export async function recordUniquePostView(
  postId: string,
  viewerKey: string
): Promise<{ ok: boolean; recorded: boolean; trackedViews: number; schemaMissing?: boolean }> {
  const cleanPostId = postId.trim();
  const cleanViewer = viewerKey.trim().slice(0, 140);
  if (!cleanPostId || !cleanViewer) {
    return { ok: false, recorded: false, trackedViews: 0 };
  }

  const admin = getSupabaseServiceClient();
  if (!admin) {
    const fb = recordFallbackView(cleanPostId, cleanViewer);
    return { ok: true, recorded: fb.recorded, trackedViews: fb.count, schemaMissing: true };
  }

  try {
    const { data: insertedRows, error: upsertErr } = await admin
      .from('post_views')
      .upsert(
        { post_id: cleanPostId, visitor_id: cleanViewer },
        { onConflict: 'post_id,visitor_id', ignoreDuplicates: true }
      )
      .select('post_id');

    if (upsertErr) {
      if (isMissingRelationError(upsertErr)) {
        const fb = recordFallbackView(cleanPostId, cleanViewer);
        return { ok: true, recorded: fb.recorded, trackedViews: fb.count, schemaMissing: true };
      }
      const fb = recordFallbackView(cleanPostId, cleanViewer);
      return { ok: true, recorded: fb.recorded, trackedViews: fb.count };
    }

    const recorded = Array.isArray(insertedRows) && insertedRows.length > 0;
    const { count, error: countErr } = await admin
      .from('post_views')
      .select('post_id', { count: 'exact', head: true })
      .eq('post_id', cleanPostId);

    if (countErr && isMissingRelationError(countErr)) {
      const fb = recordFallbackView(cleanPostId, cleanViewer);
      return { ok: true, recorded: fb.recorded, trackedViews: fb.count, schemaMissing: true };
    }

    const fallbackExtra = fallbackViewsByPost.get(cleanPostId)?.size || 0;
    const trackedViews = Math.max(Number(count) || 0, fallbackExtra);
    return { ok: true, recorded, trackedViews, schemaMissing: false };
  } catch {
    const fb = recordFallbackView(cleanPostId, cleanViewer);
    return { ok: true, recorded: fb.recorded, trackedViews: fb.count, schemaMissing: true };
  }
}

export async function getPostViewCountsMap(
  postIds?: string[]
): Promise<{ counts: Map<string, number>; schemaMissing: boolean }> {
  const counts = new Map<string, number>();

  const filterSet =
    Array.isArray(postIds) && postIds.length > 0
      ? new Set(postIds.filter((id) => typeof id === 'string' && id.trim().length > 0))
      : null;

  if (Array.isArray(postIds) && postIds.length === 0) {
    return { counts, schemaMissing: false };
  }

  const mergeFallbackCounts = () => {
    for (const [pid, viewers] of fallbackViewsByPost.entries()) {
      if (filterSet && !filterSet.has(pid)) continue;
      counts.set(pid, Math.max(counts.get(pid) || 0, viewers.size));
    }
  };

  const admin = getSupabaseServiceClient();
  if (!admin) {
    mergeFallbackCounts();
    return { counts, schemaMissing: true };
  }

  try {
    const pageSize = 1000;
    const filterIds = filterSet ? Array.from(filterSet).slice(0, 200) : null;

    for (let page = 0; page < 50; page++) {
      const from = page * pageSize;
      const to = from + pageSize - 1;
      let query = admin.from('post_views').select('post_id').range(from, to);
      if (filterIds) {
        query = query.in('post_id', filterIds);
      }

      const { data, error } = await query;
      if (error) {
        mergeFallbackCounts();
        return { counts, schemaMissing: isMissingRelationError(error) };
      }

      const rows = (data || []) as Array<{ post_id?: string }>;
      for (const row of rows) {
        if (!row.post_id) continue;
        counts.set(row.post_id, (counts.get(row.post_id) || 0) + 1);
      }

      if (rows.length < pageSize) break;
    }

    mergeFallbackCounts();
    return { counts, schemaMissing: false };
  } catch {
    mergeFallbackCounts();
    return { counts, schemaMissing: true };
  }
}

// ---------------------------------------------------------------------------
// Cross-Device IP Ownership, Overlays, Polls & Visitor IP Deduplication
// ---------------------------------------------------------------------------
export interface PostPollSummary {
  question: string;
  options: string[];
  counts: number[];
  totalVotes: number;
  userVoteIndex: number | null;
}

const fallbackPollVotes = new Map<string, Map<string, number>>();

export async function registerPostOwnershipAndExtras(params: {
  postId: string;
  authorIpHash?: string | null;
  authorKeyHash?: string | null;
  pollQuestion?: string | null;
  pollOptions?: string[] | null;
}): Promise<{ ok: boolean }> {
  const cleanId = params.postId.trim();
  if (!cleanId) return { ok: false };

  const cleanIpHash =
    params.authorIpHash && params.authorIpHash !== 'unknown'
      ? params.authorIpHash.trim().slice(0, 64)
      : null;
  const cleanKeyHash = params.authorKeyHash ? params.authorKeyHash.trim().slice(0, 128) : null;
  const cleanPollQuestion =
    params.pollQuestion && params.pollQuestion.trim().length > 0
      ? params.pollQuestion.trim().slice(0, 160)
      : null;
  const cleanPollOptions =
    Array.isArray(params.pollOptions) && params.pollOptions.length >= 2
      ? params.pollOptions
          .map((o) => String(o || '').trim().slice(0, 80))
          .filter((o) => o.length > 0)
          .slice(0, 4)
      : null;
  const validPoll = cleanPollQuestion && cleanPollOptions && cleanPollOptions.length >= 2;

  const fbExisting = fallbackPostOverlays.get(cleanId) || {};
  fallbackPostOverlays.set(cleanId, {
    ...fbExisting,
    ...(cleanIpHash ? { author_ip_hash: cleanIpHash } : {}),
    ...(cleanKeyHash ? { author_key_hash: cleanKeyHash } : {}),
    poll_question: validPoll ? cleanPollQuestion : fbExisting.poll_question ?? null,
    poll_options: validPoll ? cleanPollOptions : fbExisting.poll_options ?? null,
    updated_at: new Date().toISOString(),
  });

  const admin = getSupabaseServiceClient();
  if (!admin) return { ok: true };

  try {
    const { data: existing } = await admin
      .from('post_moderation')
      .select('post_id')
      .eq('post_id', cleanId)
      .maybeSingle();

    const payload: Record<string, unknown> = {
      post_id: cleanId,
      updated_at: new Date().toISOString(),
    };
    if (cleanIpHash) payload.author_ip_hash = cleanIpHash;
    if (cleanKeyHash) payload.author_key_hash = cleanKeyHash;
    if (validPoll) {
      payload.poll_question = cleanPollQuestion;
      payload.poll_options = cleanPollOptions;
    }

    if (existing) {
      const { error } = await admin
        .from('post_moderation')
        .update(payload)
        .eq('post_id', cleanId);
      if (!error) fallbackPostOverlays.delete(cleanId);
    } else {
      const { error } = await admin.from('post_moderation').insert(payload);
      if (!error) fallbackPostOverlays.delete(cleanId);
    }
  } catch {
    // fallbackPostOverlays already holds values
  }

  return { ok: true };
}

export async function saveAuthorEditOverlay(params: {
  postId: string;
  editedContent: string;
  editedTopics?: string[];
}): Promise<{ ok: boolean; editedAt: string; error?: string }> {
  const cleanId = params.postId.trim();
  const nowIso = new Date().toISOString();
  const cleanContent = params.editedContent.trim().slice(0, 2000);
  const cleanTopics = Array.isArray(params.editedTopics) ? params.editedTopics.slice(0, 5) : undefined;
  const fbExisting = fallbackPostOverlays.get(cleanId) || {};

  fallbackPostOverlays.set(cleanId, {
    ...fbExisting,
    edited_content: cleanContent,
    edited_at: nowIso,
    ...(cleanTopics ? { edited_topics: cleanTopics } : {}),
    updated_at: nowIso,
  });

  const admin = getSupabaseServiceClient();
  if (!admin) return { ok: true, editedAt: nowIso };

  try {
    const { data: existing } = await admin
      .from('post_moderation')
      .select('post_id, is_hidden, is_pinned, pinned_at, is_featured, featured_at, is_deleted, deleted_at')
      .eq('post_id', cleanId)
      .maybeSingle();

    const basePayload: Record<string, unknown> = {
      post_id: cleanId,
      is_hidden: Boolean(existing?.is_hidden),
      is_pinned: Boolean(existing?.is_pinned),
      pinned_at: existing?.pinned_at ?? null,
      is_featured: Boolean(existing?.is_featured),
      featured_at: existing?.featured_at ?? null,
      edited_content: cleanContent,
      edited_at: nowIso,
      is_deleted: Boolean(existing?.is_deleted),
      deleted_at: existing?.deleted_at ?? null,
      updated_at: nowIso,
    };

    const fullPayload: Record<string, unknown> = {
      ...basePayload,
      ...(cleanTopics ? { edited_topics: cleanTopics } : {}),
    };

    const { error } = await admin
      .from('post_moderation')
      .upsert(fullPayload, { onConflict: 'post_id' });

    if (error) {
      if (isMissingRelationError(error)) {
        await admin.from('post_moderation').upsert(basePayload, { onConflict: 'post_id' });
        return { ok: true, editedAt: nowIso };
      }
      return { ok: false, editedAt: nowIso, error: error.message };
    }

    fallbackPostOverlays.delete(cleanId);
    return { ok: true, editedAt: nowIso };
  } catch (err) {
    return {
      ok: true,
      editedAt: nowIso,
      error: err instanceof Error ? err.message : undefined,
    };
  }
}

export async function saveAuthorDeleteOverlay(params: {
  postId: string;
  imageKeys?: string[];
}): Promise<{ ok: boolean; error?: string }> {
  const cleanId = params.postId.trim();
  const nowIso = new Date().toISOString();
  const fbExisting = fallbackPostOverlays.get(cleanId) || {};

  fallbackPostOverlays.set(cleanId, {
    ...fbExisting,
    is_deleted: true,
    is_hidden: true,
    deleted_at: nowIso,
    updated_at: nowIso,
  });
  fallbackPollVotes.delete(cleanId);

  if (params.imageKeys && params.imageKeys.length > 0) {
    try {
      await deleteSupabaseImages(params.imageKeys);
    } catch {
      // non-fatal
    }
  }

  const admin = getSupabaseServiceClient();
  if (!admin) return { ok: true };

  try {
    await admin.from('post_views').delete().eq('post_id', cleanId);
    await admin.from('post_poll_votes').delete().eq('post_id', cleanId);
  } catch {
    // non-fatal
  }

  try {
    const { error } = await admin.from('post_moderation').upsert(
      {
        post_id: cleanId,
        is_deleted: true,
        is_hidden: true,
        deleted_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: 'post_id' }
    );
    if (!error) {
      fallbackPostOverlays.delete(cleanId);
    }
  } catch {
    // fallback holds deletion
  }

  return { ok: true };
}

export async function getPostPollsSummary(params: {
  postModMap: Map<string, PostModerationRow>;
  callerVoterKey?: string | null;
}): Promise<Record<string, PostPollSummary>> {
  const summary: Record<string, PostPollSummary> = {};
  const pollPostIds: string[] = [];

  for (const [postId, row] of params.postModMap.entries()) {
    if (row.is_deleted || row.is_hidden) continue;
    if (
      row.poll_question &&
      Array.isArray(row.poll_options) &&
      row.poll_options.length >= 2
    ) {
      pollPostIds.push(postId);
      summary[postId] = {
        question: row.poll_question,
        options: row.poll_options,
        counts: new Array<number>(row.poll_options.length).fill(0),
        totalVotes: 0,
        userVoteIndex: null,
      };
    }
  }

  if (pollPostIds.length === 0) return summary;

  const admin = getSupabaseServiceClient();
  let dbLoaded = false;
  if (admin) {
    try {
      const { data, error } = await admin
        .from('post_poll_votes')
        .select('post_id, voter_key, option_index')
        .in('post_id', pollPostIds.slice(0, 400))
        .limit(10000);

      if (!error && Array.isArray(data)) {
        dbLoaded = true;
        for (const vote of data as Array<{
          post_id: string;
          voter_key: string;
          option_index: number;
        }>) {
          const poll = summary[vote.post_id];
          if (!poll) continue;
          const idx = Number(vote.option_index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= poll.counts.length) continue;
          poll.counts[idx] += 1;
          poll.totalVotes += 1;
          if (params.callerVoterKey && vote.voter_key === params.callerVoterKey) {
            poll.userVoteIndex = idx;
          }
        }
      }
    } catch {
      // fall through to memory fallback
    }
  }

  if (!dbLoaded) {
    for (const postId of pollPostIds) {
      const voteMap = fallbackPollVotes.get(postId);
      const poll = summary[postId];
      if (!voteMap || !poll) continue;
      for (const [vKey, idx] of voteMap.entries()) {
        if (idx < 0 || idx >= poll.counts.length) continue;
        poll.counts[idx] += 1;
        poll.totalVotes += 1;
        if (params.callerVoterKey && vKey === params.callerVoterKey) {
          poll.userVoteIndex = idx;
        }
      }
    }
  }

  return summary;
}

export async function castPostPollVote(params: {
  postId: string;
  voterKey: string;
  optionIndex: number;
  postModMap: Map<string, PostModerationRow>;
}): Promise<{ ok: boolean; poll?: PostPollSummary; error?: string }> {
  const cleanId = params.postId.trim();
  const cleanVoter = params.voterKey.trim().slice(0, 140);
  const mod = params.postModMap.get(cleanId);
  if (!mod || mod.is_deleted || mod.is_hidden) {
    return { ok: false, error: 'Post not found.' };
  }
  if (!mod.poll_question || !Array.isArray(mod.poll_options) || mod.poll_options.length < 2) {
    return { ok: false, error: 'This post does not have a poll.' };
  }
  if (
    !Number.isInteger(params.optionIndex) ||
    params.optionIndex < 0 ||
    params.optionIndex >= mod.poll_options.length
  ) {
    return { ok: false, error: 'Invalid poll option selected.' };
  }

  let mapForPost = fallbackPollVotes.get(cleanId);
  if (!mapForPost) {
    mapForPost = new Map<string, number>();
    fallbackPollVotes.set(cleanId, mapForPost);
  }
  mapForPost.set(cleanVoter, params.optionIndex);

  const admin = getSupabaseServiceClient();
  if (admin) {
    try {
      await admin.from('post_poll_votes').upsert(
        {
          post_id: cleanId,
          voter_key: cleanVoter,
          option_index: params.optionIndex,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'post_id,voter_key' }
      );
    } catch {
      // memory fallback remains populated
    }
  }

  const singleMap = new Map<string, PostModerationRow>([[cleanId, mod]]);
  const all = await getPostPollsSummary({
    postModMap: singleMap,
    callerVoterKey: cleanVoter,
  });
  return { ok: true, poll: all[cleanId] };
}

export function resolveEditablePostIdsForIp(params: {
  ipHash: string;
  posts: Array<{ id: string; authorKeyHash?: string; status?: string }>;
  postModMap: Map<string, PostModerationRow>;
  visitorSessions: Array<{
    visitor_id: string;
    author_key_hash?: string | null;
    ip_hash: string | null;
  }>;
}): string[] {
  if (!params.ipHash || params.ipHash === 'unknown') return [];

  const matchingAuthorKeyHashes = new Set<string>();
  for (const vs of params.visitorSessions) {
    if (vs.ip_hash && vs.ip_hash === params.ipHash) {
      const akh = (vs.author_key_hash || '').trim().toLowerCase();
      if (akh) matchingAuthorKeyHashes.add(akh);
      if (vs.visitor_id) matchingAuthorKeyHashes.add(vs.visitor_id.trim().toLowerCase());
    }
  }

  const editable: string[] = [];
  for (const post of params.posts) {
    if (post.status === 'removed') continue;
    const mod = params.postModMap.get(post.id);
    if (mod?.is_deleted) continue;

    if (mod?.author_ip_hash && mod.author_ip_hash === params.ipHash) {
      editable.push(post.id);
      continue;
    }

    const postKeyHash = (post.authorKeyHash || '').trim().toLowerCase();
    if (postKeyHash && matchingAuthorKeyHashes.has(postKeyHash)) {
      editable.push(post.id);
    }
  }

  return editable;
}

export function deduplicateVisitorsByPerson(params: {
  firestoreVisitors: Array<{
    visitorId: string;
    firstSeen: string | null;
    lastSeen: string | null;
    maxSessionSec: number;
  }>;
  supabaseVisitors: Array<{
    visitor_id: string;
    ip_hash?: string | null;
    last_seen: string;
    first_seen: string;
    max_session_sec: number;
  }>;
  activeCutoffMs: number;
}): {
  uniqueTotalCount: number;
  uniqueActiveCount: number;
  personKeyByVisitorId: Map<string, string>;
  sessionsCountByPersonKey: Map<string, number>;
} {
  const personKeyByVisitorId = new Map<string, string>();
  const rawSessions = new Map<
    string,
    { visitorId: string; ipHash: string | null; lastSeenMs: number }
  >();

  for (const sv of params.supabaseVisitors) {
    if (!sv.visitor_id) continue;
    const ipHash = sv.ip_hash && sv.ip_hash !== 'unknown' ? sv.ip_hash : null;
    const lastMs = sv.last_seen ? new Date(sv.last_seen).getTime() : 0;
    rawSessions.set(sv.visitor_id, {
      visitorId: sv.visitor_id,
      ipHash,
      lastSeenMs: Number.isFinite(lastMs) ? lastMs : 0,
    });
  }

  for (const fv of params.firestoreVisitors) {
    if (!fv.visitorId) continue;
    const lastMs = fv.lastSeen ? new Date(fv.lastSeen).getTime() : 0;
    const existing = rawSessions.get(fv.visitorId);
    if (!existing) {
      rawSessions.set(fv.visitorId, {
        visitorId: fv.visitorId,
        ipHash: null,
        lastSeenMs: Number.isFinite(lastMs) ? lastMs : 0,
      });
    } else if (Number.isFinite(lastMs) && lastMs > existing.lastSeenMs) {
      existing.lastSeenMs = lastMs;
    }
  }

  const sessionsCountByPersonKey = new Map<string, number>();
  const activePeople = new Set<string>();
  const allPeople = new Set<string>();

  for (const s of rawSessions.values()) {
    const personKey = s.ipHash ? `ip:${s.ipHash}` : `vis:${s.visitorId}`;
    personKeyByVisitorId.set(s.visitorId, personKey);
    allPeople.add(personKey);
    sessionsCountByPersonKey.set(personKey, (sessionsCountByPersonKey.get(personKey) || 0) + 1);
    if (s.lastSeenMs >= params.activeCutoffMs) {
      activePeople.add(personKey);
    }
  }

  return {
    uniqueTotalCount: allPeople.size,
    uniqueActiveCount: activePeople.size,
    personKeyByVisitorId,
    sessionsCountByPersonKey,
  };
}


