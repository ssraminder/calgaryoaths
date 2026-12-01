'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, CreditCard, Link2, Plus, Send, XCircle } from 'lucide-react';
import { formatCents } from '@/lib/orders/pricing';
import CreatePaymentLinkModal from './CreatePaymentLinkModal';
import AttachToOrderModal from './AttachToOrderModal';
import { requestStatus, type PaymentRequestRow } from './types';

type Filter = 'all' | 'unattached_paid' | 'open' | 'paid';

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'unattached_paid', label: 'Paid, needs an order' },
  { key: 'open', label: 'Awaiting payment' },
  { key: 'paid', label: 'Paid' },
  { key: 'all', label: 'All' },
];

export default function PaymentLinksPage({ basePath }: { basePath: '/admin' | '/vendor' }) {
  const [rows, setRows] = useState<PaymentRequestRow[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [attachFor, setAttachFor] = useState<PaymentRequestRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ limit: '200' });
    if (filter === 'unattached_paid') { params.set('status', 'paid'); params.set('unattached', '1'); }
    if (filter === 'open') params.set('status', 'open');
    if (filter === 'paid') params.set('status', 'paid');
    if (q.trim()) params.set('q', q.trim());
    const res = await fetch(`/api/payment-requests?${params.toString()}`);
    if (res.ok) setRows((await res.json()).requests || []);
    setLoading(false);
  }, [filter, q]);

  useEffect(() => {
    const t = setTimeout(load, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  async function action(r: PaymentRequestRow, path: 'send' | 'cancel') {
    if (path === 'cancel' && !window.confirm(`Cancel this ${formatCents(r.amount_cents)} payment link? The customer won't be able to pay with it.`)) return;
    setBusy(r.id + path);
    setNotice(null);
    try {
      const res = await fetch(`/api/payment-requests/${r.id}/${path}`, { method: 'POST' });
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Payments</h1>
          <p className="text-sm text-gray-500">Send customers a secure card payment link. Attach payments to an order when it&apos;s created.</p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="flex items-center gap-1.5 rounded-md bg-navy px-4 py-2 text-sm font-medium text-white hover:bg-navy/90"
        >
          <Plus className="h-4 w-4" /> New payment link
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-gray-200 bg-white p-3">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`rounded-full px-3 py-1 text-xs font-medium ${filter === f.key ? 'bg-navy text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search customer or description"
          className="min-w-[180px] flex-1 rounded-md border border-gray-300 px-3 py-2 text-sm"
        />
      </div>

      {notice && <p className="rounded-md bg-blue-50 px-3 py-2 text-sm text-blue-800">{notice}</p>}

      <div className="overflow-hidden rounded-md border border-gray-200 bg-white">
        {loading ? (
          <p className="p-6 text-center text-sm text-gray-400">Loading…</p>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center">
            <CreditCard className="mx-auto h-8 w-8 text-gray-300" />
            <p className="mt-2 text-sm text-gray-500">No payment links here yet.</p>
          </div>
        ) : (
          <ul className="divide-y divide-gray-100">
            {rows.map((r) => {
              const st = requestStatus(r);
              const openAndValid = r.status === 'open' && st.label !== 'Expired';
              const needsOrder = !r.order_id && (r.status === 'paid' || openAndValid);
              return (
                <li key={r.id} className="flex flex-col gap-2 px-4 py-3 md:flex-row md:items-center md:justify-between">
                  <div className="min-w-0 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-gray-900">{formatCents(r.amount_paid_cents ?? r.amount_cents)}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${st.tone}`}>{st.label}</span>
                      {r.order_id ? (
                        <Link href={`${basePath}/orders/${r.order_id}`} className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-800 hover:underline">
                          {r.order_number || 'Order'}
                        </Link>
                      ) : r.status === 'paid' ? (
                        <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-800">No order yet</span>
                      ) : null}
                    </div>
                    <div className="truncate text-gray-800">{r.customer_name || '—'} <span className="text-gray-500">· {r.customer_email}</span></div>
                    <div className="truncate text-xs text-gray-500">
                      {r.description}
                      {' · '}
                      {r.paid_at ? `paid ${new Date(r.paid_at).toLocaleString('en-CA')}` : `created ${new Date(r.created_at).toLocaleDateString('en-CA')}`}
                      {basePath === '/admin' && r.created_by_name ? ` · by ${r.created_by_name}` : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {needsOrder && (
                      <button type="button" onClick={() => setAttachFor(r)} className="flex items-center gap-1 rounded border border-navy px-2 py-1 text-xs font-medium text-navy hover:bg-navy hover:text-white">
                        <Link2 className="h-3 w-3" /> Attach to order
                      </button>
                    )}
                    {openAndValid && (
                      <>
                        <button type="button" onClick={() => copy(r)} className="flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">
                          {copiedId === r.id ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />} {copiedId === r.id ? 'Copied' : 'Copy link'}
                        </button>
                        <button type="button" disabled={busy !== null} onClick={() => action(r, 'send')} className="flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                          <Send className="h-3 w-3" /> {busy === r.id + 'send' ? 'Sending…' : 'Resend'}
                        </button>
                        <button type="button" disabled={busy !== null} onClick={() => action(r, 'cancel')} className="flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50">
                          <XCircle className="h-3 w-3" /> Cancel
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <CreatePaymentLinkModal open={createOpen} onClose={() => setCreateOpen(false)} onCreated={() => load()} />
      <AttachToOrderModal
        open={attachFor !== null}
        request={attachFor}
        newOrderHref={`${basePath}/orders/new`}
        onClose={() => setAttachFor(null)}
        onAttached={async (res) => {
          setAttachFor(null);
          setNotice(
            res.invoice_sent
              ? `Attached to ${res.order_number}. The order is paid and the invoice was emailed.`
              : `Attached to ${res.order_number}.`,
          );
          await load();
        }}
      />
    </div>
  );
}
