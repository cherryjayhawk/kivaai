-- Cover the foreign-key lookups used by deletes and shipment reconciliation.
create index if not exists idx_orders_shipping_quote_id
  on public.orders (shipping_quote_id);

create index if not exists idx_shipping_quotes_cart_id
  on public.shipping_quotes (cart_id);

create index if not exists idx_shipping_quotes_consumed_order_id
  on public.shipping_quotes (consumed_order_id);

create index if not exists idx_shipment_webhook_events_tenant_id
  on public.shipment_webhook_events (tenant_id);
