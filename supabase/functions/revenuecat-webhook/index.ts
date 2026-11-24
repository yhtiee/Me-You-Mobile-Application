/**
 * RevenueCat → premium.
 *
 * RevenueCat calls this for every subscription event: first purchase, renewal,
 * cancellation (which keeps premium until the period ends), billing problems,
 * expiry, refunds, and transfers between accounts. The event only says *who*
 * changed; what they changed to is re-read from RevenueCat (`syncPremium`), so
 * this never has to interpret event types or their order.
 *
 * Authenticated by a shared secret, set in two places that must match:
 *   - RevenueCat → Integrations → Webhooks → Authorization header value
 *   - the REVENUECAT_WEBHOOK_SECRET function secret
 * `verify_jwt = false` because RevenueCat holds no Supabase session.
 *
 * Contract: POST { event: {...} } -> 200 { ok } | 401 | 500.
 * A 500 makes RevenueCat retry, which is what we want for a transient failure:
 * the sync is idempotent, so a retry can only correct, never double-apply.
 */

import { createClient } from 'jsr:@supabase/supabase-js@2';

import { isProfileId, syncPremium } from '../_shared/premium.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const WEBHOOK_SECRET = Deno.env.get('REVENUECAT_WEBHOOK_SECRET');

type RevenueCatEvent = {
  id?: string;
  type?: string;
  environment?: string;
  app_user_id?: string;
  original_app_user_id?: string;
  aliases?: string[];
  transferred_from?: string[];
  transferred_to?: string[];
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Accepts the secret as configured, with or without a "Bearer " prefix. */
function authorised(header: string | null): boolean {
  if (!WEBHOOK_SECRET || !header) return false;
  const value = header.replace(/^Bearer\s+/i, '');
  return safeEqual(value, WEBHOOK_SECRET);
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  if (!authorised(req.headers.get('Authorization'))) return json({ error: 'Unauthorised.' }, 401);

  let event: RevenueCatEvent;
  try {
    ({ event } = (await req.json()) as { event: RevenueCatEvent });
  } catch {
    return json({ error: 'Send JSON.' }, 400);
  }
  if (!event) return json({ error: 'No event.' }, 400);

  // Everybody this event could have changed. A transfer moves a subscription
  // from one account to another, so both sides need re-reading.
  const ids = new Set(
    [
      event.app_user_id,
      event.original_app_user_id,
      ...(event.aliases ?? []),
      ...(event.transferred_from ?? []),
      ...(event.transferred_to ?? []),
    ].filter(isProfileId)
  );

  console.log(
    JSON.stringify({
      level: 'info',
      event: 'revenuecat.webhook',
      type: event.type,
      environment: event.environment,
      eventId: event.id,
      users: ids.size,
    })
  );

  // TEST events from the dashboard's "Send test event" carry made-up ids.
  if (event.type === 'TEST' || ids.size === 0) return json({ ok: true });

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
  try {
    for (const id of ids) await syncPremium(admin, id);
    return json({ ok: true });
  } catch (thrown) {
    console.error(JSON.stringify({ level: 'error', event: 'revenuecat.webhook_failed', message: String(thrown) }));
    return json({ error: 'Sync failed; retry.' }, 500);
  }
});
