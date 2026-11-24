/**
 * The one place premium is written: RevenueCat's view of a customer, copied
 * onto `profiles.is_premium` / `premium_until`.
 *
 * Both writers use it — the RevenueCat webhook (renewals, cancellations,
 * refunds, expiry) and `sync-premium` (the app, straight after a purchase or
 * restore). Neither trusts what it was told. Each re-reads the customer from
 * RevenueCat's REST API and writes what that says, so a late, duplicated or
 * out-of-order webhook can't leave somebody with the wrong answer: whatever
 * runs last writes the current truth.
 *
 * RevenueCat customers are keyed by the Supabase user id (the app calls
 * `Purchases.logIn(userId)`), so the app user id *is* the profile id.
 */

import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';

/** RevenueCat's secret API key (v1, `sk_…`). Never the public SDK key. */
const REVENUECAT_SECRET_KEY = Deno.env.get('REVENUECAT_SECRET_KEY');

/** Must match PREMIUM_ENTITLEMENT in lib/purchases.ts and the dashboard. */
export const PREMIUM_ENTITLEMENT = Deno.env.get('REVENUECAT_ENTITLEMENT') ?? 'premium';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Anonymous RevenueCat ids ($RCAnonymousID:…) belong to no profile. */
export function isProfileId(id: unknown): id is string {
  return typeof id === 'string' && UUID.test(id);
}

type Entitlement = { expires_date: string | null; product_identifier: string };
type Subscription = { grace_period_expires_date?: string | null };
type Subscriber = {
  entitlements?: Record<string, Entitlement>;
  subscriptions?: Record<string, Subscription>;
};

export type PremiumState = { isPremium: boolean; premiumUntil: string | null };

function later(a: string | null, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/**
 * Reads the customer and works out premium.
 *
 * Active means the entitlement exists and either never expires (null) or
 * expires in the future. A billing-retry grace period counts: Google keeps the
 * subscription alive while it retries the card, and so do we.
 */
export async function fetchPremiumState(userId: string): Promise<PremiumState> {
  if (!REVENUECAT_SECRET_KEY) throw new Error('REVENUECAT_SECRET_KEY is not set');

  const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${REVENUECAT_SECRET_KEY}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`revenuecat ${res.status}: ${await res.text().catch(() => '')}`);

  const { subscriber } = (await res.json()) as { subscriber?: Subscriber };
  const entitlement = subscriber?.entitlements?.[PREMIUM_ENTITLEMENT];
  if (!entitlement) return { isPremium: false, premiumUntil: null };

  // Lifetime / non-expiring.
  if (entitlement.expires_date === null) return { isPremium: true, premiumUntil: null };

  const grace = subscriber?.subscriptions?.[entitlement.product_identifier]?.grace_period_expires_date;
  const until = later(entitlement.expires_date, grace);
  return { isPremium: until !== null && Date.parse(until) > Date.now(), premiumUntil: until };
}

/** Fetches and writes. Returns what was written, or null if there is no such profile. */
export async function syncPremium(admin: SupabaseClient, userId: string): Promise<PremiumState | null> {
  const state = await fetchPremiumState(userId);

  const { data, error } = await admin
    .from('profiles')
    .update({ is_premium: state.isPremium, premium_until: state.premiumUntil })
    .eq('id', userId)
    .select('id');
  if (error) throw new Error(`write premium: ${error.message}`);

  console.log(
    JSON.stringify({
      level: 'info',
      event: 'premium.synced',
      userId,
      isPremium: state.isPremium,
      premiumUntil: state.premiumUntil,
      found: Boolean(data?.length),
    })
  );
  return data?.length ? state : null;
}

/**
 * Removes the customer from RevenueCat (their purchase history and
 * attributes). Used when an account is deleted. It does not cancel billing —
 * only the store can — which is why the delete screen tells subscribers to
 * cancel first. Best effort.
 */
export async function deleteRevenueCatCustomer(userId: string): Promise<void> {
  if (!REVENUECAT_SECRET_KEY) return;
  try {
    const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${REVENUECAT_SECRET_KEY}` },
    });
    if (!res.ok && res.status !== 404) {
      console.warn(JSON.stringify({ level: 'warn', event: 'revenuecat.delete_failed', status: res.status }));
    }
  } catch (thrown) {
    console.warn(JSON.stringify({ level: 'warn', event: 'revenuecat.delete_failed', message: String(thrown) }));
  }
}
