-- Migration: order_date defaults to the Calgary calendar date
-- The default was CURRENT_DATE, which is the UTC date: orders created after
-- 5 PM MST / 6 PM MDT were stamped with tomorrow's date. The API now sets
-- order_date explicitly; this keeps the default correct for any other insert.

alter table co_orders
  alter column order_date set default ((now() at time zone 'America/Edmonton')::date);
