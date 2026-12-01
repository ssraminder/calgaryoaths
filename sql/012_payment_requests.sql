-- Migration: Stripe payment links ("payment requests")
-- Staff (admin/owner or partner/vendor) send a customer a link to pay a set
-- amount by card through Stripe Checkout. A request may be created from an
-- existing order, or on its own before any order exists (e.g. apostille fees
-- collected up front) and attached to an order later.
--
-- The customer-facing URL is /pay/<token>. It never embeds a Stripe Checkout
-- URL (those expire after 24h); each "Pay now" click creates a fresh session.

create table if not exists co_payment_requests (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,                       -- public, unguessable; used in /pay/<token>
  order_id uuid references co_orders(id) on delete set null,

  amount_cents integer not null check (amount_cents >= 50),  -- Stripe minimum is $0.50 CAD
  currency text not null default 'cad',
  description text not null,

  customer_name text,
  customer_email text not null,
  customer_phone text,

  status text not null default 'open' check (status in ('open', 'paid', 'cancelled', 'refunded')),
  expires_at timestamptz,

  -- Stripe references
  stripe_checkout_session_id text,                  -- most recent session created for this request
  stripe_payment_intent_id text,
  paid_at timestamptz,
  amount_paid_cents integer,
  amount_refunded_cents integer not null default 0,

  -- Bookkeeping
  created_by uuid references co_profiles(id) on delete set null,
  created_by_name text,
  sent_at timestamptz,
  send_count integer not null default 0,
  attached_at timestamptz,
  attached_by uuid references co_profiles(id) on delete set null,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_payment_requests_order on co_payment_requests(order_id) where order_id is not null;
create index if not exists idx_payment_requests_status on co_payment_requests(status, created_at desc);
create index if not exists idx_payment_requests_created_by on co_payment_requests(created_by, created_at desc);
create index if not exists idx_payment_requests_email on co_payment_requests(lower(customer_email));
create index if not exists idx_payment_requests_pi on co_payment_requests(stripe_payment_intent_id) where stripe_payment_intent_id is not null;

create or replace function set_co_payment_requests_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_co_payment_requests_updated_at on co_payment_requests;
create trigger trg_co_payment_requests_updated_at
  before update on co_payment_requests
  for each row execute function set_co_payment_requests_updated_at();

-- All access goes through API routes using the service role key (staff routes
-- check the session; the public pay page looks rows up by token). RLS on with
-- no policies means the anon/authenticated keys cannot read or write directly.
alter table co_payment_requests enable row level security;

-- Same lockdown for the order audit/email logs (008, 009), which shipped without
-- RLS. They are only read and written through API routes using the service role.
alter table co_order_events enable row level security;
alter table co_order_emails enable row level security;

-- Orders: allow 'stripe' as a payment method, and keep the manually recorded
-- portion separate so amount_paid_cents can be (manual + Stripe payments).
alter table co_orders drop constraint if exists co_orders_payment_method_check;
alter table co_orders add constraint co_orders_payment_method_check
  check (payment_method is null or payment_method in (
    'cash', 'e_transfer', 'debit', 'credit', 'cheque', 'other', 'stripe'
  ));

alter table co_orders add column if not exists manual_paid_cents integer not null default 0;

-- Backfill: every payment recorded before this migration was manual.
update co_orders
  set manual_paid_cents = coalesce(amount_paid_cents, 0)
  where payment_method is not null and manual_paid_cents = 0;
