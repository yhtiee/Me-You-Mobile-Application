/**
 * Re-reads the caller's subscription from RevenueCat and writes it to their
 * profile, now.
 *
 * The app calls this straight after a purchase or a restore, so premium
 * switches on while the person is still looking at the paywall instead of
 * whenever the webhook arrives. It writes exactly what the webhook would.
 *
 * Only ever the caller: the user id comes from the session, so this can't be
 * used to look up or change anyone else's subscription. And it can't be used
 * to *grant* premium — it copies RevenueCat's answer, which only a verified
 * store purchase changes.
 *
 * Contract: POST (no body) with the user's session -> { isPremium, premiumUntil }.
 */

import { createClient } from 'jsr:@supabase/supabase-js@2';

import { syncPremium } from '../_shared/premium.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Sign in first.' }, 401);

  const caller = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: auth } = await caller.auth.getUser();
  const uid = auth?.user?.id;
  if (!uid) return json({ error: 'Your session ended.' }, 401);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });
  try {
    const state = await syncPremium(admin, uid);
    return json(state ?? { isPremium: false, premiumUntil: null });
  } catch (thrown) {
    console.error(JSON.stringify({ level: 'error', event: 'premium.sync_failed', uid, message: String(thrown) }));
    return json({ error: 'Couldn’t check your subscription just now.' }, 502);
  }
});
