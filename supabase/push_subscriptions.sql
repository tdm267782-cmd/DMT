-- Secure Web Push (VAPID) subscription & dispatch deduplication tables for Dark Monastalks
-- Run this once in your Supabase SQL Editor (Free Plan compatible).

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

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_new_posts
  ON public.push_subscriptions (notify_new_posts)
  WHERE notify_new_posts = true;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_author_hash
  ON public.push_subscriptions (author_key_hash)
  WHERE author_key_hash IS NOT NULL;

-- Enable Row Level Security and block all anon/authenticated direct client access.
-- Only server-side API endpoints using SUPABASE_SERVICE_ROLE_KEY can read/write subscriptions.
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_subscriptions FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.push_dispatches (
  event_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.push_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_dispatches FROM anon, authenticated;
