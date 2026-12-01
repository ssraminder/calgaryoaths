import type { PaymentRequest } from '@/lib/payments/payment-requests';

/** A payment request as returned by the staff API (with its public link and order number). */
export type PaymentRequestRow = PaymentRequest & { pay_url: string; order_number: string | null };

export const REQUEST_STATUS: Record<PaymentRequest['status'], { label: string; tone: string }> = {
  open: { label: 'Awaiting payment', tone: 'bg-amber-100 text-amber-800' },
  paid: { label: 'Paid', tone: 'bg-green-100 text-green-800' },
  cancelled: { label: 'Cancelled', tone: 'bg-gray-100 text-gray-600' },
  refunded: { label: 'Refunded', tone: 'bg-red-100 text-red-800' },
};

export function requestStatus(r: Pick<PaymentRequest, 'status' | 'expires_at' | 'amount_refunded_cents'>) {
  if (r.status === 'open' && r.expires_at && new Date(r.expires_at).getTime() <= Date.now()) {
    return { label: 'Expired', tone: 'bg-gray-100 text-gray-600' };
  }
  if (r.status === 'paid' && r.amount_refunded_cents > 0) {
    return { label: 'Partly refunded', tone: 'bg-orange-100 text-orange-800' };
  }
  return REQUEST_STATUS[r.status];
}
