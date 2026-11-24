import { FunctionsHttpError } from '@supabase/supabase-js';
import type {
  CustomerInfo,
  PurchasesError,
  PurchasesPackage,
} from 'react-native-purchases';
import { Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

/**
 * Subscriptions, through RevenueCat (`react-native-purchases`).
 *
 * Who decides premium: the server. RevenueCat verifies the purchase with Google,
 * then `revenuecat-webhook` / `sync-premium` write `profiles.is_premium` and
 * `premium_until`, and `usePremium` reads that back through
 * `current_user_is_premium()`. Nothing in this file grants premium on its own
 * — a device saying "I paid" is not trusted, and ads and the coach limit are
 * both enforced from the database.
 *
 * Purchases are tied to the Supabase user id (`logIn(userId)`), which is what
 * lets the server map a RevenueCat customer back to a profile. That is why
 * nothing here works before sign-in, and why sign-out calls `logOut`.
 *
 * Lazily required, like `lib/notifications.ts`: in Expo Go the native module is
 * absent or mocked, and a top-level import would take every route that touches
 * premium down with it. Every export degrades to "not available".
 */

/** The entitlement id configured in the RevenueCat dashboard. */
export const PREMIUM_ENTITLEMENT = 'premium';

type PurchasesModule = typeof import('react-native-purchases');

let cached: PurchasesModule | null | undefined;

function api(): PurchasesModule | null {
  if (cached !== undefined) return cached;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cached = require('react-native-purchases') as PurchasesModule;
  } catch {
    cached = null;
  }
  return cached;
}

function apiKey(): string | null {
  const key =
    Platform.OS === 'android'
      ? process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY
      : Platform.OS === 'ios'
        ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY
        : undefined;
  return key?.trim() || null;
}

let configuredFor: string | null = null;

/**
 * Configures the SDK for this user, or switches it to them.
 *
 * Called by `AuthProvider` whenever a session appears. Safe to call repeatedly:
 * the same user is a no-op. Never throws — billing being unavailable must not
 * break sign-in.
 */
export async function identifyPurchaser(userId: string): Promise<void> {
  const mod = api();
  const key = apiKey();
  if (!mod || !key || configuredFor === userId) return;

  try {
    const Purchases = mod.default;
    if (!(await Purchases.isConfigured())) {
      Purchases.configure({ apiKey: key, appUserID: userId });
    } else {
      await Purchases.logIn(userId);
    }
    configuredFor = userId;
  } catch (thrown) {
    console.warn('Billing unavailable:', thrown instanceof Error ? thrown.message : thrown);
  }
}

/**
 * Detaches this device from the account that just signed out, so the next
 * person to sign in on it doesn't inherit their purchases.
 */
export async function forgetPurchaser(): Promise<void> {
  const mod = api();
  if (!mod || !configuredFor) return;
  configuredFor = null;
  try {
    await mod.default.logOut();
  } catch {
    // Already anonymous, or never configured. Either way there's nothing to undo.
  }
}

export type PremiumOffer = {
  pkg: PurchasesPackage;
  /** Localised by the store, e.g. "$1.00", "₦1,500.00". Never hard-code a price. */
  priceString: string;
};

/** The monthly plan from the current offering, or null if billing isn't available. */
export async function fetchPremiumOffer(): Promise<PremiumOffer | null> {
  const mod = api();
  if (!mod || !configuredFor) return null;
  try {
    const offerings = await mod.default.getOfferings();
    const current = offerings.current;
    const pkg = current?.monthly ?? current?.availablePackages[0] ?? null;
    return pkg ? { pkg, priceString: pkg.product.priceString } : null;
  } catch (thrown) {
    console.warn('Could not load the premium offer:', thrown instanceof Error ? thrown.message : thrown);
    return null;
  }
}

export type PurchaseOutcome =
  | { status: 'purchased' }
  | { status: 'cancelled' }
  /** Paid with a slow method (e.g. cash at a shop). Premium arrives when it clears. */
  | { status: 'pending' }
  | { status: 'failed'; message: string };

function hasPremium(info: CustomerInfo): boolean {
  return info.entitlements.active[PREMIUM_ENTITLEMENT]?.isActive === true;
}

/**
 * Asks the server to re-read this account's subscription from RevenueCat and
 * write it to `profiles`. The webhook does the same thing moments later; this
 * just means the person who paid doesn't wait for it.
 */
export async function syncPremiumWithServer(): Promise<boolean> {
  try {
    const { data, error } = await supabase.functions.invoke<{ isPremium: boolean }>('sync-premium', {
      method: 'POST',
    });
    if (error) {
      if (error instanceof FunctionsHttpError) {
        const body = (await error.context.json().catch(() => null)) as { error?: string } | null;
        console.warn('Premium sync failed:', body?.error ?? error.message);
      }
      return false;
    }
    return data?.isPremium === true;
  } catch {
    return false;
  }
}

export async function purchasePremium(offer: PremiumOffer): Promise<PurchaseOutcome> {
  const mod = api();
  if (!mod) return { status: 'failed', message: 'Purchases aren’t available on this device.' };

  try {
    const { customerInfo } = await mod.default.purchasePackage(offer.pkg);
    await syncPremiumWithServer();
    return hasPremium(customerInfo)
      ? { status: 'purchased' }
      : { status: 'failed', message: 'The purchase went through but Premium didn’t switch on. Try Restore purchases.' };
  } catch (thrown) {
    const error = thrown as Partial<PurchasesError>;
    const codes = mod.PURCHASES_ERROR_CODE;

    if (error.code === codes.PURCHASE_CANCELLED_ERROR) return { status: 'cancelled' };
    if (error.code === codes.PAYMENT_PENDING_ERROR) return { status: 'pending' };
    if (error.code === codes.PRODUCT_ALREADY_PURCHASED_ERROR) {
      // Bought before, on this Google account. Restoring attaches it here.
      const restored = await restorePremium();
      return restored.status === 'restored' ? { status: 'purchased' } : { status: 'failed', message: restored.message };
    }
    return { status: 'failed', message: error.message ?? 'The purchase didn’t go through. Please try again.' };
  }
}

export type RestoreOutcome =
  | { status: 'restored' }
  | { status: 'nothing'; message: string }
  | { status: 'failed'; message: string };

export async function restorePremium(): Promise<RestoreOutcome> {
  const mod = api();
  if (!mod || !configuredFor) {
    return { status: 'failed', message: 'Purchases aren’t available on this device.' };
  }
  try {
    const info = await mod.default.restorePurchases();
    await syncPremiumWithServer();
    return hasPremium(info)
      ? { status: 'restored' }
      : {
          status: 'nothing',
          message:
            Platform.OS === 'android'
              ? 'No active subscription on this Google account.'
              : 'No active subscription on this Apple ID.',
        };
  } catch (thrown) {
    const error = thrown as Partial<PurchasesError>;
    return { status: 'failed', message: error.message ?? 'Couldn’t restore just now. Please try again.' };
  }
}

/** Opens the store's own subscription page, where cancelling happens. */
export async function openManageSubscription(): Promise<void> {
  const mod = api();
  if (mod && configuredFor) {
    try {
      await mod.default.showManageSubscriptions();
      return;
    } catch {
      // Fall through to the plain link.
    }
  }
  const { openURL } = await import('expo-linking');
  await openURL(
    Platform.OS === 'android'
      ? 'https://play.google.com/store/account/subscriptions?package=tech.meandyou.app'
      : 'https://apps.apple.com/account/subscriptions'
  );
}
