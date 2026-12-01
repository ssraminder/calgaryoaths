-- Migration: 'partially_paid' order status
-- The order status now follows payments automatically at any stage: fully paid
-- → 'paid', some money received → 'partially_paid', refunded to $0 →
-- 'awaiting_payment' (see lib/payments/payment-requests.ts nextOrderStatus).

alter table co_orders drop constraint if exists co_orders_status_check;
alter table co_orders add constraint co_orders_status_check
  check (status in (
    'draft', 'awaiting_customer', 'customer_completed',
    'awaiting_payment', 'partially_paid', 'paid', 'completed', 'cancelled'
  ));
