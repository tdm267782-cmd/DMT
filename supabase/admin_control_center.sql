-- Dark Monastalks Centralized Admin Control Center Schema (Supabase Free Tier Compatible)
-- Non-destructive, additive migration: preserves existing push_subscriptions & storage setup.
-- Run this once in your Supabase SQL Editor.

-- 1. Centralized Website Controls, Maintenance Mode & Feature Switches
CREATE TABLE IF NOT EXISTS public.site_controls (
  id text PRIMARY KEY DEFAULT 'default',
  maintenance_mode boolean NOT NULL DEFAULT false,
  maintenance_message text NOT NULL DEFAULT 'Dark Monastalks is temporarily down for scheduled maintenance. Check back shortly.',
  maintenance_eta timestamptz,
  maintenance_schedule_enabled boolean NOT NULL DEFAULT false,
  maintenance_schedule_days jsonb NOT NULL DEFAULT '[0,1,2,3,4,5,6]'::jsonb,
  maintenance_schedule_start_time text NOT NULL DEFAULT '00:00',
  maintenance_schedule_end_time text NOT NULL DEFAULT '06:00',
  maintenance_schedule_timezone text NOT NULL DEFAULT 'UTC',
  site_name text NOT NULL DEFAULT 'DARK MONASTALKS',
  site_subtitle text NOT NULL DEFAULT 'SINCE 2026',
  logo_url text NOT NULL DEFAULT '/assets/aistudio/logo.webp',
  community_description text NOT NULL DEFAULT 'An anonymous confession and campus discussion wall. Speak freely without an account.',
  announcement_enabled boolean NOT NULL DEFAULT false,
  announcement_message text NOT NULL DEFAULT '',
  announcement_start_at timestamptz,
  announcement_end_at timestamptz,
  composer_notice_enabled boolean NOT NULL DEFAULT true,
  composer_notice_text text NOT NULL DEFAULT 'Speak freely, stay respectful, and never share private details, phone numbers, or personal addresses.',
  enable_text_posts boolean NOT NULL DEFAULT true,
  enable_image_posts boolean NOT NULL DEFAULT true,
  enable_comments boolean NOT NULL DEFAULT true,
  enable_replies boolean NOT NULL DEFAULT true,
  enable_likes boolean NOT NULL DEFAULT true,
  enable_dislikes boolean NOT NULL DEFAULT true,
  enable_views boolean NOT NULL DEFAULT true,
  enable_notifications boolean NOT NULL DEFAULT true,
  enable_public_feed boolean NOT NULL DEFAULT true,
  enable_reporting boolean NOT NULL DEFAULT true,
  enable_new_visitor_interactions boolean NOT NULL DEFAULT true,
  posting_enabled boolean NOT NULL DEFAULT true,
  max_post_length integer NOT NULL DEFAULT 2000,
  max_images_per_post integer NOT NULL DEFAULT 3,
  post_retention_days integer NOT NULL DEFAULT 30,
  guidelines jsonb NOT NULL DEFAULT '["No harassment, threats, hate speech, or targeted bullying.","Never share private personal details, addresses, or phone numbers.","Text-only posts stay permanently; photo posts purge after 30 days.","Rate limits and spam filters protect against flooding and abuse."]'::jsonb,
  watchlist_keywords jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.site_controls
  ADD COLUMN IF NOT EXISTS maintenance_schedule_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS maintenance_schedule_days jsonb NOT NULL DEFAULT '[0,1,2,3,4,5,6]'::jsonb,
  ADD COLUMN IF NOT EXISTS maintenance_schedule_start_time text NOT NULL DEFAULT '00:00',
  ADD COLUMN IF NOT EXISTS maintenance_schedule_end_time text NOT NULL DEFAULT '06:00',
  ADD COLUMN IF NOT EXISTS maintenance_schedule_timezone text NOT NULL DEFAULT 'UTC',
  ADD COLUMN IF NOT EXISTS composer_notice_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS composer_notice_text text NOT NULL DEFAULT 'Speak freely, stay respectful, and never share private details, phone numbers, or personal addresses.',
  ADD COLUMN IF NOT EXISTS enable_views boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS watchlist_keywords jsonb NOT NULL DEFAULT '[]'::jsonb;

INSERT INTO public.site_controls (id) VALUES ('default') ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.site_controls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.site_controls FROM anon, authenticated;

-- 2. Anonymous Visitor Sessions Registry (No Accounts, No PII)
CREATE TABLE IF NOT EXISTS public.visitor_sessions (
  visitor_id text PRIMARY KEY,
  author_key_hash text,
  ip_hash text,
  ip_hint text,
  device_browser text,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  max_session_sec integer NOT NULL DEFAULT 0,
  session_revoked_before timestamptz,
  posts_count integer NOT NULL DEFAULT 0,
  comments_count integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_visitor_sessions_last_seen
  ON public.visitor_sessions (last_seen DESC);

CREATE INDEX IF NOT EXISTS idx_visitor_sessions_ip_hash
  ON public.visitor_sessions (ip_hash)
  WHERE ip_hash IS NOT NULL;

ALTER TABLE public.visitor_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.visitor_sessions FROM anon, authenticated;

-- 3. Moderation Bans, Kicks & IP Restrictions (Keyed IP Hashes Only)
CREATE TABLE IF NOT EXISTS public.visitor_bans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id text,
  ip_hash text,
  ip_hint text,
  ban_scope text NOT NULL CHECK (ban_scope IN ('kick', 'visitor', 'ip', 'both')),
  ban_type text NOT NULL CHECK (ban_type IN ('kick', 'temporary', 'permanent')),
  reason text NOT NULL DEFAULT 'Community guideline violation',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by text,
  created_by text NOT NULL DEFAULT 'admin'
);

CREATE INDEX IF NOT EXISTS idx_visitor_bans_active_visitor
  ON public.visitor_bans (visitor_id, is_active)
  WHERE visitor_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_visitor_bans_active_ip
  ON public.visitor_bans (ip_hash, is_active)
  WHERE ip_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_visitor_bans_created
  ON public.visitor_bans (created_at DESC);

ALTER TABLE public.visitor_bans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.visitor_bans FROM anon, authenticated;

-- 4. Post Moderation State (Hide, Restore, Pin, Feature, Edit, Delete Overrides)
CREATE TABLE IF NOT EXISTS public.post_moderation (
  post_id text PRIMARY KEY,
  is_hidden boolean NOT NULL DEFAULT false,
  is_pinned boolean NOT NULL DEFAULT false,
  pinned_at timestamptz,
  is_featured boolean NOT NULL DEFAULT false,
  featured_at timestamptz,
  edited_content text,
  edited_topics jsonb,
  edited_at timestamptz,
  is_deleted boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  fake_likes_offset integer NOT NULL DEFAULT 0,
  fake_dislikes_offset integer NOT NULL DEFAULT 0,
  fake_views_offset integer NOT NULL DEFAULT 0,
  views_hidden boolean NOT NULL DEFAULT false,
  is_official boolean NOT NULL DEFAULT false,
  poll_question text,
  poll_options jsonb,
  author_ip_hash text,
  author_key_hash text,
  moderation_note text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.post_moderation
  ADD COLUMN IF NOT EXISTS edited_topics jsonb,
  ADD COLUMN IF NOT EXISTS fake_likes_offset integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fake_dislikes_offset integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fake_views_offset integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS views_hidden boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_official boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS poll_question text,
  ADD COLUMN IF NOT EXISTS poll_options jsonb,
  ADD COLUMN IF NOT EXISTS author_ip_hash text,
  ADD COLUMN IF NOT EXISTS author_key_hash text;

CREATE INDEX IF NOT EXISTS idx_post_moderation_flags
  ON public.post_moderation (is_hidden, is_deleted, is_pinned, is_featured);

CREATE INDEX IF NOT EXISTS idx_post_moderation_author_ip
  ON public.post_moderation (author_ip_hash)
  WHERE author_ip_hash IS NOT NULL;

ALTER TABLE public.post_moderation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_moderation FROM anon, authenticated;

-- 5. Comment & Reply Moderation State
CREATE TABLE IF NOT EXISTS public.comment_moderation (
  comment_id text PRIMARY KEY,
  post_id text NOT NULL,
  parent_comment_id text NOT NULL DEFAULT '',
  is_hidden boolean NOT NULL DEFAULT false,
  is_deleted boolean NOT NULL DEFAULT false,
  moderation_note text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_comment_moderation_post
  ON public.comment_moderation (post_id);

ALTER TABLE public.comment_moderation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.comment_moderation FROM anon, authenticated;

-- 6. Abuse Reports & Moderation Triage
CREATE TABLE IF NOT EXISTS public.moderation_reports (
  id text PRIMARY KEY,
  target_type text NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id text NOT NULL,
  post_id text NOT NULL,
  reason text NOT NULL,
  details text NOT NULL DEFAULT '',
  target_snapshot text NOT NULL DEFAULT '',
  target_author_alias text NOT NULL DEFAULT 'Anonymous',
  target_visitor_id text,
  target_ip_hash text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'dismissed', 'action_taken')),
  moderation_note text NOT NULL DEFAULT '',
  resolved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_moderation_reports_status_created
  ON public.moderation_reports (status, created_at DESC);

ALTER TABLE public.moderation_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.moderation_reports FROM anon, authenticated;

-- 7. Push Subscriptions Table (Created if missing, then extended non-destructively)
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint text NOT NULL UNIQUE,
  endpoint_hash text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  notify_new_posts boolean NOT NULL DEFAULT true,
  notify_likes boolean NOT NULL DEFAULT true,
  notify_comments boolean NOT NULL DEFAULT true,
  author_key_hash text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS fail_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS last_http_status integer,
  ADD COLUMN IF NOT EXISTS device_browser text,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS unsubscribed_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_new_posts
  ON public.push_subscriptions (notify_new_posts)
  WHERE notify_new_posts = true;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_author_hash
  ON public.push_subscriptions (author_key_hash)
  WHERE author_key_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_active
  ON public.push_subscriptions (is_active)
  WHERE is_active = true;

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_subscriptions FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.push_dispatches (
  event_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.push_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_dispatches FROM anon, authenticated;

-- 8. Push Delivery Attempts & Diagnostics Logs
CREATE TABLE IF NOT EXISTS public.push_delivery_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL,
  post_id text,
  title text NOT NULL DEFAULT '',
  subscriber_count integer NOT NULL DEFAULT 0,
  sent_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  invalid_removed integer NOT NULL DEFAULT 0,
  status_summary text NOT NULL DEFAULT 'ok',
  error_summary text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_delivery_logs_created
  ON public.push_delivery_logs (created_at DESC);

ALTER TABLE public.push_delivery_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_delivery_logs FROM anon, authenticated;

-- 9. Admin Audit & Activity Logs (Never store passwords, tokens, or secrets)
CREATE TABLE IF NOT EXISTS public.admin_activity_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_username text NOT NULL DEFAULT 'admin',
  action_type text NOT NULL,
  target_type text NOT NULL DEFAULT 'system',
  target_id text,
  summary text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_activity_logs_created
  ON public.admin_activity_logs (created_at DESC);

ALTER TABLE public.admin_activity_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_activity_logs FROM anon, authenticated;

-- 10. Unique Post Views (Strictly 1 view per anonymous visitor per post)
CREATE TABLE IF NOT EXISTS public.post_views (
  post_id text NOT NULL,
  visitor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, visitor_id)
);

CREATE INDEX IF NOT EXISTS idx_post_views_post_id
  ON public.post_views (post_id);

CREATE INDEX IF NOT EXISTS idx_post_views_created_at
  ON public.post_views (created_at DESC);

ALTER TABLE public.post_views ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_views FROM anon, authenticated;

-- 11. Anonymous Post Poll Votes (1 Vote per IP / Person per Post)
CREATE TABLE IF NOT EXISTS public.post_poll_votes (
  post_id text NOT NULL,
  voter_key text NOT NULL,
  option_index integer NOT NULL CHECK (option_index >= 0 AND option_index <= 9),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, voter_key)
);

CREATE INDEX IF NOT EXISTS idx_post_poll_votes_post_id
  ON public.post_poll_votes (post_id);

ALTER TABLE public.post_poll_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_poll_votes FROM anon, authenticated;

-- Ensure server-side service_role can always read/write all Admin Control Center tables
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON TABLE
  public.site_controls,
  public.visitor_sessions,
  public.visitor_bans,
  public.post_moderation,
  public.comment_moderation,
  public.moderation_reports,
  public.push_subscriptions,
  public.push_dispatches,
  public.push_delivery_logs,
  public.admin_activity_logs,
  public.post_views,
  public.post_poll_votes
TO service_role;

-- Immediately refresh PostgREST schema cache so API endpoints see new tables & columns right away
NOTIFY pgrst, 'reload schema';
