// Staff: cancel an unpaid payment link so it can no longer be paid.
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-server';
import { loadRequestForStaff } from '@/lib/payments/staff-access';
import { logOrderEvent } from '@/lib/orders/audit';
import { formatCents } from '@/lib/orders/pricing';
import { getStripe } from '@/lib/stripe';

export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  const loaded = await loadRequestForStaff(req, ctx.params.id);
  if ('response' in loaded) return loaded.response;
  const { staff, request } = loaded;

  if (request.status !== 'open') {
    return NextResponse.json({ error: `Only unpaid links can be cancelled (this one is ${request.status})` }, { status: 400 });
  }

  // Conditional on still being open, so a payment that lands at the same moment wins.
  const { data: updated } = await supabaseAdmin
    .from('co_payment_requests')
    .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
    .eq('id', request.id)
    .eq('status', 'open')
    .select('id');
  if (!updated || updated.length === 0) {
    return NextResponse.json({ error: 'This link was just paid or changed. Refresh and check.' }, { status: 409 });
  }

  // Close any Stripe checkout page the customer may still have open (best-effort).
  if (request.stripe_checkout_session_id) {
    try {
      await getStripe().checkout.sessions.expire(request.stripe_checkout_session_id);
    } catch {
      // Already completed or expired — nothing to do.
    }
  }

  if (request.order_id) {
    await logOrderEvent({
      orderId: request.order_id,
      actor: { id: staff.id, email: staff.email, fullName: staff.fullName, role: staff.role },
      eventType: 'payment_link_cancelled',
      summary: `Payment link for ${formatCents(request.amount_cents)} cancelled`,
      changes: { payment_request_id: request.id },
    });
  }

  return NextResponse.json({ ok: true });
}
