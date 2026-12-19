-- Migration: Calgary is permanently UTC-6
-- Alberta no longer switches to MST (UTC-7) in winter. The database's
-- 'America/Edmonton' zone data may still apply UTC-7, so use a fixed offset.
-- (An interval in AT TIME ZONE uses ISO sign: '-06:00' means UTC-6.)

alter table co_orders
  alter column order_date set default ((now() at time zone interval '-06:00')::date);
