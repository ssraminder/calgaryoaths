import crypto from 'crypto';
import { supabaseAdmin } from '@/lib/supabase-server';
import type { OrderStatus } from '@/lib/orders/types';

export type PaymentRequestStatus = 'open' | 'paid' | 'cancelled' | 'refunded';

export interface PaymentRequest {
  id: string;
  token: string;
  order_id: string | null;
  amount_cents: number;
  currency: string;
  description: string;
  customer_name: string | null;
  customer_email: string;
  customer_phone: string | null;
  status: PaymentRequestStatus;
  expires_at: string | null;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  paid_at: string | null;
  amount_paid_cents: number | null;
  amount_refunded_cents: number;
  created_by: string | null;
  created_by_name: string | null;
  sent_at: string | null;
  send_count: number;
  attached_at: string | null;
  attached_by: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Stripe's minimum charge for CAD is $0.50. */
export const MIN_AMOUNT_CENTS = 50;
export const MAX_AMOUNT_CENTS = 5_000_000; // $50,000 — guards against typos
export const DEFAULT_EXPIRY_DAYS = 30;

export function newPaymentToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function payPath(token: string): string {
  return `/pay/${token}`;
}

export function isExpired(req: Pick<PaymentRequest, 'expires_at'>, now = new Date()): boolean {
  return Boolean(req.expires_at && new Date(req.expires_at).getTime() <= now.getTime());
}

/** Money actually kept from a request: what was paid minus anything refunded. */
export function netPaidCents(req: Pick<PaymentRequest, 'status' | 'amount_paid_cents' | 'amount_refunded_cents'>): number {
  if (req.status !== 'paid' && req.status !== 'refunded') return 0;
  return Math.max(0, (req.amount_paid_cents ?? 0) - (req.amount_refunded_cents ?? 0));
}

export interface OrderPaymentSummary {
  manualPaidCents: number;
  stripePaidCents: number;
  paidCents: number;
  balanceCents: number;
}

export function summarizeOrderPayments(args: {
  totalCents: number;
  manualPaidCents: number;
  requests: Array<Pick<PaymentRequest, 'status' | 'amount_paid_cents' | 'amount_refunded_cents'>>;
}): OrderPaymentSummary {
  const stripePaidCents = args.requests.reduce((sum, r) => sum + netPaidCents(r), 0);
  const manualPaidCents = Math.max(0, args.manualPaidCents || 0);
  const paidCents = manualPaidCents + stripePaidCents;
  return {
    manualPaidCents,
    stripePaidCents,
    paidCents,
    balanceCents: Math.max(0, (args.totalCents || 0) - paidCents),
  };
}

/** Statuses where the order is ready to be paid: covered online payments flip it to 'paid' automatically. */
const AUTO_PAY_STATUSES: OrderStatus[] = ['customer_completed', 'awaiting_payment'];
/** Statuses that payment changes never touch. */
const FROZEN_STATUSES: OrderStatus[] = ['completed', 'cancelled'];

/**
 * Decide the order status after its payments change.
 * - Covered and ready for payment → 'paid'. With `settle` (staff confirming a
 *   prepaid order) any open status may become 'paid'.
 * - Previously 'paid' but no longer covered → 'awaiting_payment', only when
 *   `revert` is set (a refund). Staff can mark an order paid for less than its
 *   total by hand, so a recompute alone must not undo that.
 * - Otherwise unchanged: a prepaid draft keeps going through the normal flow.
 */
export function nextOrderStatus(args: {
  status: OrderStatus;
  totalCents: number;
  paidCents: number;
  settle?: boolean;
  revert?: boolean;
}): OrderStatus {
  const { status, totalCents, paidCents, settle, revert } = args;
  if (FROZEN_STATUSES.includes(status)) return status;
  const covered = totalCents > 0 && paidCents >= totalCents;
  if (status === 'paid') return covered || !revert ? 'paid' : 'awaiting_payment';
  if (covered && (AUTO_PAY_STATUSES.includes(status) || settle)) return 'paid';
  return status;
}

export interface RecomputeResult {
  summary: OrderPaymentSummary;
  status: OrderStatus;
  becamePaid: boolean;
}

/**
 * Re-derive an order's payment fields from its manual payment plus every Stripe
 * payment attached to it, and move its status when that changes coverage.
 * Issues the invoice number the moment the order becomes paid.
 */
export async function recomputeOrderPayments(
  orderId: string,
  opts: { settle?: boolean; revert?: boolean } = {},
): Promise<RecomputeResult | null> {
  const { data: order } = await supabaseAdmin
    .from('co_orders')
    .select('id, order_number, status, total_cents, manual_paid_cents, payment_method, payment_reference, paid_at, invoice_number, invoice_generated_at')
    .eq('id', orderId)
    .single();
  if (!order) return null;

  const { data: requests } = await supabaseAdmin
    .from('co_payment_requests')
    .select('status, amount_paid_cents, amount_refunded_cents, stripe_payment_intent_id, paid_at')
    .eq('order_id', orderId);

  const paidRequests = (requests || []).filter((r) => netPaidCents(r) > 0);
  const summary = summarizeOrderPayments({
    totalCents: order.total_cents,
    manualPaidCents: order.manual_paid_cents ?? 0,
    requests: requests || [],
  });
  const status = nextOrderStatus({
    status: order.status,
    totalCents: order.total_cents,
    paidCents: summary.paidCents,
    settle: opts.settle,
    revert: opts.revert,
  });
  const becamePaid = status === 'paid' && order.status !== 'paid';

  const update: Record<string, unknown> = { amount_paid_cents: summary.paidCents, status };

  // A manual payment keeps its own method/reference; Stripe-only orders show 'stripe'.
  if (summary.manualPaidCents === 0) {
    if (summary.stripePaidCents > 0) {
      update.payment_method = 'stripe';
      update.payment_reference = paidRequests.map((r) => r.stripe_payment_intent_id).filter(Boolean).join(', ') || null;
    } else if (order.payment_method === 'stripe') {
      update.payment_method = null;
      update.payment_reference = null;
    }
  }

  if (becamePaid) {
    const latestStripe = paidRequests
      .map((r) => r.paid_at as string | null)
      .filter((d): d is string => Boolean(d))
      .sort()
      .pop();
    update.paid_at = order.paid_at || latestStripe || new Date().toISOString();
    update.invoice_number = order.invoice_number || order.order_number;
    update.invoice_generated_at = order.invoice_generated_at || new Date().toISOString();
  } else if (status !== 'paid' && order.status === 'paid') {
    update.paid_at = null;
  }

  const { error } = await supabaseAdmin.from('co_orders').update(update).eq('id', orderId);
  if (error) {
    console.error('recomputeOrderPayments update failed', error);
    return null;
  }

  return { summary, status, becamePaid };
}

/** Staff who may see/act on a request: admins see all; partners see their own and any attached to an order. */
export function canAccessRequest(
  staff: { id: string; role: string },
  req: Pick<PaymentRequest, 'created_by' | 'order_id'>,
): boolean {
  if (staff.role !== 'vendor') return true;
  return req.created_by === staff.id || req.order_id !== null;
}
