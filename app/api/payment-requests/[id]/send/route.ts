// Staff: (re)send a payment link email to the customer.
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-server';
import { loadRequestForStaff } from '@/lib/payments/staff-access';
import { isExpired } from '@/lib/payments/payment-requests';
import { sendPaymentLinkEmail } from '@/lib/payments/emails';

export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  const loaded = await loadRequestForStaff(req, ctx.params.id);
  if ('response' in loaded) return loaded.response;
  const { staff, request } = loaded;

  if (request.status !== 'open') {
    return NextResponse.json({ error: `This link is ${request.status} and can't be sent` }, { status: 400 });
  }
  if (isExpired(request)) {
    return NextResponse.json({ error: 'This link has expired. Create a new one.' }, { status: 400 });
  }

  try {
    await sendPaymentLinkEmail(request, {
      origin: new URL(req.url).origin,
      triggeredBy: { id: staff.id, fullName: staff.fullName, email: staff.email },
    });
  } catch (err) {
    console.error('Payment link resend failed', err);
    return NextResponse.json({ error: 'Failed to send email' }, { status: 500 });
  }

  const sent_at = new Date().toISOString();
  await supabaseAdmin
    .from('co_payment_requests')
    .update({ sent_at, send_count: (request.send_count || 0) + 1 })
    .eq('id', request.id);

  return NextResponse.json({ ok: true, sent_at, sent_to: request.customer_email });
}
