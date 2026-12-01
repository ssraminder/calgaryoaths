'use client';

import { useEffect, useState } from 'react';
import { Check, Copy, CreditCard, X } from 'lucide-react';
import { DecimalInput } from '@/components/orders/NumericInput';
import { formatCents } from '@/lib/orders/pricing';
import type { PaymentRequestRow } from './types';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (row: PaymentRequestRow) => void;
  /** When set, the link is created for this order and the customer fields are prefilled from it. */
  order?: {
    id: string;
    order_number: string;
    customer_name: string | null;
    customer_email: string | null;
    customer_phone: string | null;
    balance_cents: number;
  };
}

const inputClass = 'w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy';

export default function CreatePaymentLinkModal({ open, onClose, onCreated, order }: Props) {
  const [amountCents, setAmountCents] = useState(0);
  const [description, setDescription] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [days, setDays] = useState(30);
  const [send, setSend] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ row: PaymentRequestRow; emailError: string | null } | null>(null);
  const [copied, setCopied] = useState(false);

  // Reset each time it opens.
  useEffect(() => {
    if (!open) return;
    setAmountCents(order?.balance_cents ?? 0);
    setDescription(order ? `Calgary Oaths order ${order.order_number}` : '');
    setName(order?.customer_name ?? '');
    setEmail(order?.customer_email ?? '');
    setPhone(order?.customer_phone ?? '');
    setDays(30);
    setSend(true);
    setError(null);
    setCreated(null);
    setCopied(false);
    // Only when it opens: `order` is a fresh object on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (amountCents < 50) return setError('Amount must be at least $0.50.');
    if (!/\S+@\S+\.\S+/.test(email)) return setError('Enter the customer’s email address.');
    if (!description.trim()) return setError('Describe what the payment is for.');
    setSaving(true);
    try {
      const res = await fetch('/api/payment-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount_cents: amountCents,
          description: description.trim(),
          customer_name: name.trim() || null,
          customer_email: email.trim(),
          customer_phone: phone.trim() || null,
          order_id: order?.id ?? null,
          expires_in_days: days,
          send,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to create payment link');
      setCreated({ row: data.request, emailError: data.emailError ?? null });
      onCreated(data.request);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create payment link');
    } finally {
      setSaving(false);
    }
  }

  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.row.pay_url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this link:', created.row.pay_url);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 md:items-center" role="dialog" aria-modal="true">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-xl">
        <div className="flex items-start justify-between border-b border-gray-200 px-4 py-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-800">
              <CreditCard className="h-4 w-4" /> {created ? 'Payment link ready' : 'Send payment link'}
            </h3>
            {order && <p className="mt-0.5 text-xs text-gray-500">For order {order.order_number}</p>}
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        {created ? (
          <div className="space-y-3 px-4 py-4 text-sm">
            <p className="text-gray-700">
              {created.row.sent_at && !created.emailError
                ? <>Emailed a link for <strong>{formatCents(created.row.amount_cents)}</strong> to <strong className="break-all">{created.row.customer_email}</strong>.</>
                : <>Link for <strong>{formatCents(created.row.amount_cents)}</strong> created. Send it to the customer yourself:</>}
            </p>
            {created.emailError && (
              <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">{created.emailError}</p>
            )}
            <div className="flex gap-2">
              <input readOnly value={created.row.pay_url} className={`${inputClass} bg-gray-50 text-xs`} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" onClick={copy} className="flex shrink-0 items-center gap-1 rounded-md border border-gray-300 px-3 text-xs font-medium text-gray-700 hover:bg-gray-50">
                {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="text-xs text-gray-500">
              {order
                ? 'When the customer pays, the payment is applied to this order automatically.'
                : 'When the customer pays, attach the payment to their order from the Payments page or from the order.'}
            </p>
            <button type="button" onClick={onClose} className="w-full rounded-md bg-navy py-2.5 text-sm font-medium text-white hover:bg-navy/90">
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3 px-4 py-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">Amount (CAD, tax included)</label>
              {/* Empty (placeholder) rather than "0.00" when there's no amount, so typing just works */}
              <DecimalInput cents={amountCents || null} onChange={setAmountCents} placeholder="0.00" />
              {order && order.balance_cents > 0 && (
                <p className="mt-1 text-xs text-gray-500">Balance owing on this order: {formatCents(order.balance_cents)}</p>
              )}
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">What it&apos;s for (shown to the customer)</label>
              <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder="e.g. Apostille for 2 documents - service and government fees" className={inputClass} />
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">Customer name</label>
                <input value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">Phone (optional)</label>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" className={inputClass} />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">Customer email</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required className={inputClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">Link valid for</label>
                <select value={days} onChange={(e) => setDays(parseInt(e.target.value, 10))} className={inputClass}>
                  {[3, 7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} days</option>)}
                </select>
              </div>
              <label className="flex items-end gap-2 pb-2 text-sm text-gray-700">
                <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} className="h-4 w-4" />
                Email it now
              </label>
            </div>
            {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
            <button type="submit" disabled={saving} className="w-full rounded-md bg-navy py-2.5 text-sm font-medium text-white hover:bg-navy/90 disabled:opacity-50">
              {saving ? 'Creating…' : send ? `Send link for ${formatCents(amountCents)}` : `Create link for ${formatCents(amountCents)}`}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
