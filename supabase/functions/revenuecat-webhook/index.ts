// RevenueCat → Supabase webhook (Integrations → Webhooks in the RevenueCat
// dashboard). Keeps public.store_subscriptions in sync with store-billed
// Donor subscriptions so server-side logic can see them through the
// donor_status view (071_store_subscriptions_webhook.sql).
//
// Auth: RevenueCat can't send a Supabase JWT, so this is deployed with
// --no-verify-jwt and instead requires the exact Authorization header value
// configured in RevenueCat, stored as the REVENUECAT_WEBHOOK_SECRET secret.
//
// The app identifies users to RevenueCat with Purchases.logIn(<supabase user
// id>), so app_user_id is our profile id. Events for anonymous RevenueCat ids
// ($RCAnonymousID:…) or unknown users are acknowledged and ignored.
//   supabase functions deploy revenuecat-webhook --no-verify-jwt
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const DONOR_ENTITLEMENT = 'donor';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// EXPIRATION ends access. CANCELLATION and BILLING_ISSUE only stop renewal /
// flag a payment problem — access continues until expiration_at, which the
// donor_status view already enforces. Everything else (purchase, renewal,
// product change, uncancellation) means access is active.
const ENDS_ACCESS = new Set(['EXPIRATION']);
const IGNORED = new Set(['TEST', 'TRANSFER', 'SUBSCRIBER_ALIAS', 'SUBSCRIPTION_PAUSED', 'TEMPORARY_ENTITLEMENT_GRANT']);

Deno.serve(async (req) => {
  const secret = Deno.env.get('REVENUECAT_WEBHOOK_SECRET');
  if (!secret || req.headers.get('Authorization') !== secret) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  let event: any;
  try {
    event = (await req.json())?.event;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400 });
  }
  if (!event?.type) return new Response(JSON.stringify({ error: 'Missing event' }), { status: 400 });
  if (IGNORED.has(event.type)) return new Response(JSON.stringify({ ignored: event.type }), { status: 200 });

  // Only the Donor entitlement matters; other products would be ignored.
  const entitlements: string[] = event.entitlement_ids ?? (event.entitlement_id ? [event.entitlement_id] : []);
  if (entitlements.length > 0 && !entitlements.includes(DONOR_ENTITLEMENT)) {
    return new Response(JSON.stringify({ ignored: 'not donor' }), { status: 200 });
  }

  const candidates = [event.app_user_id, event.original_app_user_id, ...(event.aliases ?? [])];
  const userId = candidates.find((id: unknown) => typeof id === 'string' && UUID_RE.test(id));
  if (!userId) return new Response(JSON.stringify({ ignored: 'no app user id' }), { status: 200 });

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: profile } = await supabase.from('profiles').select('id').eq('id', userId).maybeSingle();
  if (!profile) return new Response(JSON.stringify({ ignored: 'unknown user' }), { status: 200 });

  const eventAt = event.event_timestamp_ms ? new Date(event.event_timestamp_ms).toISOString() : new Date().toISOString();

  // Webhooks can arrive out of order — never let an older event overwrite a
  // newer one.
  const { data: existing } = await supabase.from('store_subscriptions').select('last_event_at').eq('user_id', userId).maybeSingle();
  if (existing?.last_event_at && new Date(existing.last_event_at) > new Date(eventAt)) {
    return new Response(JSON.stringify({ ignored: 'stale event' }), { status: 200 });
  }

  const { error } = await supabase.from('store_subscriptions').upsert({
    user_id: userId,
    active: !ENDS_ACCESS.has(event.type),
    expires_at: event.expiration_at_ms ? new Date(event.expiration_at_ms).toISOString() : null,
    product_id: event.product_id ?? null,
    store: event.store ?? null,
    environment: event.environment ?? null,
    last_event: event.type,
    last_event_at: eventAt,
    updated_at: new Date().toISOString(),
  });
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });

  return new Response(JSON.stringify({ ok: true, type: event.type }), { status: 200 });
});
