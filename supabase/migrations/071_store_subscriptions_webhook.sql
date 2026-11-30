-- Store-billed Donor status, written by the revenuecat-webhook Edge Function.
--
-- Until now the server only knew Donors granted in Supabase itself (admin
-- override / email invite → public.subscriptions). People who pay through
-- Google Play or the App Store only existed in RevenueCat, on the client, so
-- server-side logic (e.g. the 30-day re-post window in
-- expire-unconfirmed-posts) treated them as Free.
--
-- Kept in its own table, not public.subscriptions: that table has one row
-- per user (UNIQUE user_id) that admin/invite grants own, and a store event
-- must never overwrite or downgrade one of those. donor_status now ORs both.
CREATE TABLE IF NOT EXISTS public.store_subscriptions (
  user_id        UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  active         BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at     TIMESTAMPTZ,
  product_id     TEXT,
  store          TEXT,
  environment    TEXT,
  last_event     TEXT,
  last_event_at  TIMESTAMPTZ,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Server-only: written by the webhook with the service role, read through
-- donor_status. RLS on with no policies = no client access at all.
ALTER TABLE public.store_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE VIEW public.donor_status AS
  SELECT p.id AS user_id,
    COALESCE((s.status = 'active' AND s.plan = 'donor' AND (s.period_end IS NULL OR s.period_end > NOW())), FALSE)
    OR COALESCE((ss.active AND (ss.expires_at IS NULL OR ss.expires_at > NOW())), FALSE) AS is_donor
  FROM public.profiles p
  LEFT JOIN public.subscriptions s ON s.user_id = p.id
  LEFT JOIN public.store_subscriptions ss ON ss.user_id = p.id;

GRANT SELECT ON public.donor_status TO authenticated, anon;
