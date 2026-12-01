import Stripe from 'stripe';

let client: Stripe | null = null;

/**
 * Shared Stripe client, created on first use so modules that import it can be
 * loaded (and unit-tested) without STRIPE_SECRET_KEY being set.
 */
export function getStripe(): Stripe {
  if (!client) {
    client = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2026-03-25.dahlia' });
  }
  return client;
}

/** Public site origin used for Stripe success/cancel URLs and emailed links. */
export function siteUrl(fallbackOrigin?: string): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || fallbackOrigin || 'http://localhost:3000').replace(/\/+$/, '');
}
