// Staff: confirm an order is paid when online payments already cover its total
// (e.g. it was prepaid before the customer finished the order form).
import { NextRequest, NextResponse } from 'next/server';
import { verifyStaff } from '@/lib/orders/auth';
import { recomputeOrderPayments } from '@/lib/payments/payment-requests';
import { sendPaidInvoiceEmail } from '@/lib/payments/emails';
import { logOrderEvent } from '@/lib/orders/audit';
import { formatCents } from '@/lib/orders/pricing';

export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  const staff = await verifyStaff(req);
  if (!staff) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const result = await recomputeOrderPayments(ctx.params.id, { settle: true });
  if (!result) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  if (result.status !== 'paid') {
    return NextResponse.json(
      { error: `Payments don't cover the order yet (${formatCents(result.summary.balanceCents)} outstanding)` },
      { status: 400 },
    );
  }

  let invoiceSent = false;
  if (result.becamePaid) {
    await logOrderEvent({
      orderId: ctx.params.id,
      actor: { id: staff.id, email: staff.email, fullName: staff.fullName, role: staff.role },
      eventType: 'payment_settled',
      summary: `Marked paid from online payments (${formatCents(result.summary.paidCents)})`,
    });
    try {
      invoiceSent = await sendPaidInvoiceEmail(ctx.params.id, { triggeredBy: { id: staff.id, fullName: staff.fullName, email: staff.email } });
    } catch (err) {
      console.error('Paid invoice email failed after settle', err);
    }
  }

  return NextResponse.json({ ok: true, status: result.status, invoice_sent: invoiceSent });
}
