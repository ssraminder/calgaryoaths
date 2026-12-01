import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-server';
import { verifyStaff } from '@/lib/orders/auth';
import { canAccessRequest, type PaymentRequest } from './payment-requests';

type Staff = NonNullable<Awaited<ReturnType<typeof verifyStaff>>>;

/** Load a payment request for a staff route, enforcing auth and partner scoping. */
export async function loadRequestForStaff(
  req: NextRequest,
  id: string,
  mode: 'read' | 'write' = 'write',
): Promise<{ staff: Staff; request: PaymentRequest } | { response: NextResponse }> {
  const staff = await verifyStaff(req, mode);
  if (!staff) return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };

  const { data } = await supabaseAdmin.from('co_payment_requests').select('*').eq('id', id).maybeSingle();
  if (!data || !canAccessRequest(staff, data as PaymentRequest)) {
    return { response: NextResponse.json({ error: 'Payment link not found' }, { status: 404 }) };
  }
  return { staff, request: data as PaymentRequest };
}
