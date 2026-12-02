alter table public.orders
  add column if not exists receipt_email_sent_at timestamptz,
  add column if not exists receipt_email_claimed_at timestamptz;
