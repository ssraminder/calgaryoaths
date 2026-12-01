'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, CreditCard, Link2, Send, XCircle } from 'lucide-react';
import { formatCents } from '@/lib/orders/pricing';
import type { Order } from '@/lib/orders/types';
import CreatePaymentLinkModal from './CreatePaymentLinkModal';
import AttachPaymentModal from './AttachPaymentModal';
import { requestStatus, type PaymentRequestRow } from './types';

interface Props {
  order: Order;
  /** Called after anything that may change the order's payment state. */
  onChanged: () => void | Promise<void>;
}

/**
 * Card payments for an order: send a Stripe payment link, attach a payment taken
 * before the order existed, and confirm the order paid once payments cover it.
 */
export default function OrderOnlinePayments({ order, onChanged }: Props) {
  const [rows, setRows] = useState<PaymentRequestRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/payment-requests?order_id=${order.id}`);
    if (res.ok) setRows((await res.json()).requests || []);
    setLoaded(true);
  }, [order.id]);

  // Reload when the order changes (e.g. the webhook marked a payment while this page was open).
  useEffect(() => { load(); }, [load, order.updated_at]);

  const paid = order.amount_paid_cents ?? 0;
  const balance = Math.max(0, order.total_cents - paid);
  const isPaid = order.status === 'paid' || order.status === 'completed';
  const covered = order.total_cents > 0 && balance === 0;
  const canConfirmPaid = covered && !isPaid && order.status !== 'cancelled' && rows.some((r) => r.status === 'paid');

  async function action(id: string, path: 'send' | 'cancel', confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(id + path);
    setNotice(null);
    try {
      const res = await fetch(`/api/payment-requests/${id}/${path}`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Request failed');
      setNotice(path === 'send' ? `Payment link re-sent to ${data.sent_to}.` : 'Payment link cancelled.');
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(null);
    }
  }

  async function confirmPaid() {
    setBusy('settle');
    setNotice(null);
    try {
      const res = await fetch(`/api/orders/${order.id}/settle-payments`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to mark paid');
      setNotice(data.invoice_sent ? 'Order marked paid. Invoice emailed to the customer.' : 'Order marked paid.');
      await onChanged();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to mark paid');
    } finally {
      setBusy(null);
    }
  }

  async function copy(r: PaymentRequestRow) {
    try {
      await navigator.clipboard.writeText(r.pay_url);
      setCopiedId(r.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      window.prompt('Copy this link:', r.pay_url);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-700">
          <CreditCard className="h-4 w-4" /> Card payments (online)
        </h2>
        {order.status !== 'cancelled' && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setAttachOpen(true)}
              className="flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              <Link2 className="h-3.5 w-3.5" /> Attach existing payment
            </button>
            {!isPaid && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="flex items-center gap-1.5 rounded-md bg-navy px-3 py-1.5 text-xs font-medium text-white hover:bg-navy/90"
              >
                <Send className="h-3.5 w-3.5" /> Send payment link
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2 rounded-md bg-gray-50 px-3 py-2 text-sm">
        <div><div className="text-xs text-gray-500">Order total</div><div className="font-medium">{formatCents(order.total_cents)}</div></div>
        <div><div className="text-xs text-gray-500">Paid so far</div><div className="font-medium text-green-700">{formatCents(paid)}</div></div>
        <div><div className="text-xs text-gray-500">Balance</div><div className={`font-medium ${balance > 0 ? 'text-amber-700' : 'text-gray-900'}`}>{formatCents(balance)}</div></div>
      </div>

      {canConfirmPaid && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          <span>Payments cover this order. Mark it paid and email the invoice?</span>
          <button
            type="button"
            onClick={confirmPaid}
            disabled={busy !== null}
            className="rounded-md bg-green-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-800 disabled:opacity-50"
          >
            {busy === 'settle' ? 'Saving…' : 'Mark paid & send invoice'}
          </button>
        </div>
      )}

      {notice && <p className="rounded-md bg-blue-50 px-3 py-2 text-xs text-blue-800">{notice}</p>}

      {!loaded ? (
        <p className="text-xs text-gray-400">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-gray-500">
          No payment links yet. Send one to let the customer pay by card, or attach a payment they already made.
        </p>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-md border border-gray-100">
          {rows.map((r) => {
            const st = requestStatus(r);
            const openAndValid = r.status === 'open' && st.label !== 'Expired';
            return (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{formatCents(r.amount_paid_cents ?? r.amount_cents)}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${st.tone}`}>{st.label}</span>
                  </div>
                  <div className="text-xs text-gray-500">
                    {r.paid_at
                      ? `Paid ${new Date(r.paid_at).toLocaleString('en-CA')}`
                      : r.sent_at
                        ? `Sent to ${r.customer_email} ${new Date(r.sent_at).toLocaleDateString('en-CA')}`
                        : `Created ${new Date(r.created_at).toLocaleDateString('en-CA')} (not emailed)`}
                    {r.created_by_name ? ` · by ${r.created_by_name}` : ''}
                  </div>
                </div>
                {openAndValid && (
                  <div className="flex gap-1.5">
                    <button type="button" onClick={() => copy(r)} className="flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">
                      {copiedId === r.id ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />} {copiedId === r.id ? 'Copied' : 'Copy link'}
                    </button>
                    <button type="button" disabled={busy !== null} onClick={() => action(r.id, 'send')} className="flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                      <Send className="h-3 w-3" /> {busy === r.id + 'send' ? 'Sending…' : 'Resend'}
                    </button>
                    <button type="button" disabled={busy !== null} onClick={() => action(r.id, 'cancel', `Cancel this ${formatCents(r.amount_cents)} payment link? The customer won't be able to pay with it.`)} className="flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50">
                      <XCircle className="h-3 w-3" /> Cancel
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <CreatePaymentLinkModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => { load(); onChanged(); }}
        order={{
          id: order.id,
          order_number: order.order_number,
          customer_name: order.customer_name,
          customer_email: order.customer_email,
          customer_phone: order.customer_phone,
          balance_cents: balance,
        }}
      />
      <AttachPaymentModal
        open={attachOpen}
        onClose={() => setAttachOpen(false)}
        order={{ id: order.id, order_number: order.order_number, customer_email: order.customer_email }}
        onAttached={async (res) => {
          setAttachOpen(false);
          setNotice(res.invoice_sent ? 'Payment attached. The order is paid and the invoice was emailed.' : 'Payment attached.');
          await load();
          await onChanged();
        }}
      />
    </section>
  );
}
