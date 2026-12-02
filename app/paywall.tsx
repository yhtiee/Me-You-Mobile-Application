import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Screen } from '@/components/ui/screen';
import { Glyph } from '@/components/ui/glyph';
import { Text } from '@/components/ui/text';
import { usePremium } from '@/hooks/use-premium';
import { useTheme } from '@/components/providers/theme-provider';
import { useToast } from '@/components/providers/toast-provider';
import {
  fetchPremiumOffer,
  openManageSubscription,
  purchasePremium,
  restorePremium,
  type PremiumOffer,
} from '@/lib/purchases';
import { legalLinks } from '@/constants/links';
import { gradients, palette, radius, space } from '@/constants/tokens';

/*
 * What Premium actually does today.
 *
 * "Custom themes" and "Deep analytics" used to sit here and neither exists —
 * a paywall that lists features the app does not have is a refund request at
 * best and a store rejection at worst. Add them back when they ship.
 */
const PERKS = [
  { glyph: '🚫', title: 'No more ads', body: 'The banners go, everywhere.' },
  { glyph: '💬', title: 'Unlimited coaching', body: 'Ask the coach as often as you need to.' },
];

const STORE = Platform.OS === 'ios' ? 'the App Store' : 'Google Play';
const MANAGE_PATH = Platform.OS === 'ios' ? 'Settings → Apple ID → Subscriptions' : 'Google Play → Subscriptions';

/**
 * The subscription screen.
 *
 * The price comes from the store, never from this file: Google charges in the
 * buyer's currency, and a hard-coded "$1" is wrong for most of the world.
 *
 * A successful purchase is confirmed by the server (`sync-premium`), and
 * `usePremium` reads the result back. Until that lands this screen trusts
 * nothing the device says about having paid.
 */
export default function Paywall() {
  const theme = useTheme();
  const toast = useToast();
  const { isPremium, reload } = usePremium();

  /** undefined while loading, null when billing isn't available here. */
  const [offer, setOffer] = useState<PremiumOffer | null | undefined>(undefined);
  const [busy, setBusy] = useState<'buy' | 'restore' | null>(null);

  useEffect(() => {
    let active = true;
    void fetchPremiumOffer().then((next) => {
      if (active) setOffer(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const buy = async () => {
    if (!offer || busy) return;
    setBusy('buy');
    try {
      const result = await purchasePremium(offer);
      switch (result.status) {
        case 'purchased':
          reload();
          toast.success('You’re Premium. Thank you.');
          router.back();
          break;
        case 'pending':
          toast.show('Your payment is processing. Premium switches on as soon as it clears.');
          router.back();
          break;
        case 'cancelled':
          break;
        case 'failed':
          toast.error(result.message);
          break;
      }
    } finally {
      setBusy(null);
    }
  };

  const restore = async () => {
    if (busy) return;
    setBusy('restore');
    try {
      const result = await restorePremium();
      if (result.status === 'restored') {
        reload();
        toast.success('Premium restored.');
        router.back();
      } else {
        toast.show(result.message);
      }
    } finally {
      setBusy(null);
    }
  };

  const price = offer?.priceString;

  return (
    <Screen topPad={space.xxl} gap={space.xl}>
      <View
        style={{
          borderRadius: radius.xl,
          borderCurve: 'continuous',
          padding: space.xxl,
          gap: space.sm,
          experimental_backgroundImage: gradients.premium,
        }}
      >
        <Text role="overline" color="rgba(255,255,255,0.75)">
          Closerly Premium
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.sm, minHeight: 46 }}>
          {offer === undefined ? (
            <ActivityIndicator color="#fff" />
          ) : price ? (
            <>
              <Text role="display" color="#fff">
                {price}
              </Text>
              <Text role="body" color="rgba(255,255,255,0.8)">
                per month
              </Text>
            </>
          ) : (
            <Text role="title2" color="#fff">
              Monthly
            </Text>
          )}
        </View>
        <Text role="body" color="rgba(255,255,255,0.85)">
          Less than a coffee, once a month. Cancel whenever.
        </Text>
        {/* Priced per person, so nobody assumes one payment covers the pair. */}
        <Text role="caption" color="rgba(255,255,255,0.75)">
          Covers your account. Your partner can subscribe on their own.
        </Text>
      </View>

      <View style={{ gap: space.lg }}>
        {PERKS.map((perk) => (
          <View key={perk.title} style={{ flexDirection: 'row', gap: space.lg, alignItems: 'center' }}>
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: radius.md,
                borderCurve: 'continuous',
                backgroundColor: palette.brand.irisSoft,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Glyph size={20}>{perk.glyph}</Glyph>
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text role="cardTitle">{perk.title}</Text>
              <Text role="caption" color={theme.color.textSecondary}>
                {perk.body}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <View style={{ gap: space.md }}>
        {isPremium ? (
          <Button
            label="Manage subscription"
            variant="premium"
            full
            onPress={() => void openManageSubscription()}
          />
        ) : (
          <Button
            label={
              busy === 'buy'
                ? `Opening ${STORE}…`
                : price
                  ? `Subscribe for ${price}/month`
                  : 'Subscribe'
            }
            variant="premium"
            full
            disabled={!offer || busy !== null}
            onPress={() => void buy()}
          />
        )}

        {offer === null && !isPremium ? (
          <Text role="caption" center color={theme.color.textSecondary}>
            Subscriptions aren’t available on this device right now.
          </Text>
        ) : null}

        <Pressable accessibilityRole="button" onPress={() => router.back()} hitSlop={8}>
          <Text role="caption" center color={theme.color.textSecondary}>
            Not now
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: busy !== null }}
          onPress={() => void restore()}
          hitSlop={8}
        >
          <Text role="caption" center color={theme.color.textTertiary}>
            {busy === 'restore' ? 'Restoring…' : 'Restore purchases'}
          </Text>
        </Pressable>
      </View>

      {/*
        * The subscription terms Google Play (and Apple) expect beside a
        * subscribe button: what it costs, that it renews, and how to stop it.
        */}
      <View style={{ gap: space.sm }}>
        <Text role="caption" center color={theme.color.textTertiary}>
          {price ? `${price} per month, ` : 'Billed monthly, '}
          renews automatically until you cancel. Cancel any time in {MANAGE_PATH}, at least 24
          hours before the next billing date to avoid being charged for it.
        </Text>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: space.lg }}>
          {legalLinks.terms ? (
            <Pressable onPress={() => void WebBrowser.openBrowserAsync(legalLinks.terms!)} hitSlop={8}>
              <Text role="caption" color={theme.color.textSecondary}>
                Terms
              </Text>
            </Pressable>
          ) : null}
          {legalLinks.privacy ? (
            <Pressable onPress={() => void WebBrowser.openBrowserAsync(legalLinks.privacy!)} hitSlop={8}>
              <Text role="caption" color={theme.color.textSecondary}>
                Privacy
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Screen>
  );
}
