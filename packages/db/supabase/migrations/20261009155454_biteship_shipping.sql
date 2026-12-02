-- Biteship-backed checkout and shipment lifecycle.
-- Keep payment state on orders and carrier state on shipments.

alter table public.products
  add column if not exists weight_grams integer,
  add column if not exists length_cm numeric(8,2),
  add column if not exists width_cm numeric(8,2),
  add column if not exists height_cm numeric(8,2);

alter table public.products
  add constraint products_weight_grams_positive
    check (weight_grams is null or weight_grams > 0),
  add constraint products_length_cm_positive
    check (length_cm is null or length_cm > 0),
  add constraint products_width_cm_positive
    check (width_cm is null or width_cm > 0),
  add constraint products_height_cm_positive
    check (height_cm is null or height_cm > 0);

alter table public.tenants
  add column if not exists shipping_origin_contact_name text,
  add column if not exists shipping_origin_contact_phone text,
  add column if not exists shipping_origin_address text,
  add column if not exists shipping_origin_subdistrict text,
  add column if not exists shipping_origin_area_id text,
  add column if not exists shipping_origin_district text,
  add column if not exists shipping_origin_city text,
  add column if not exists shipping_origin_province text,
  add column if not exists shipping_origin_postal_code text,
  add column if not exists shipping_origin_note text;

alter table public.contacts
  add column if not exists destination_area_id text;

create table if not exists public.shipping_quotes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  session_id text not null,
  cart_id uuid not null references public.carts(id) on delete cascade,
  origin_area_id text not null,
  destination_area_id text not null,
  destination_snapshot jsonb not null,
  items_snapshot jsonb not null,
  rates jsonb not null,
  expires_at timestamptz not null,
  consumed_order_id uuid references public.orders(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint shipping_quotes_destination_snapshot_object
    check (jsonb_typeof(destination_snapshot) = 'object'),
  constraint shipping_quotes_items_snapshot_array
    check (jsonb_typeof(items_snapshot) = 'array'),
  constraint shipping_quotes_rates_array
    check (jsonb_typeof(rates) = 'array' and jsonb_array_length(rates) > 0)
);

create index if not exists idx_shipping_quotes_session_expiry
  on public.shipping_quotes (tenant_id, session_id, expires_at desc);
create index if not exists idx_shipping_quotes_cart_expiry
  on public.shipping_quotes (tenant_id, cart_id, expires_at desc);

create table if not exists public.shipments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  order_id uuid not null unique references public.orders(id) on delete cascade,
  provider text not null default 'biteship' check (provider = 'biteship'),
  reference_id text not null unique,
  biteship_order_id text unique,
  status text not null default 'ready_to_ship'
    check (status in ('ready_to_ship','booking','booked','picked_up','in_transit','delivered','failed','cancelled','returned','on_hold')),
  provider_status text,
  courier_company text not null,
  courier_type text not null,
  courier_name text,
  courier_service_name text,
  courier_duration text,
  tracking_id text,
  waybill_id text,
  tracking_url text,
  quoted_amount numeric(12,2) not null check (quoted_amount >= 0),
  actual_amount numeric(12,2),
  booking_error text,
  last_provider_payload jsonb,
  ready_at timestamptz,
  booked_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shipments_actual_amount_nonnegative
    check (actual_amount is null or actual_amount >= 0)
);

create index if not exists idx_shipments_tenant_status_updated
  on public.shipments (tenant_id, status, updated_at desc);
create index if not exists idx_shipments_biteship_order_id
  on public.shipments (biteship_order_id) where biteship_order_id is not null;

create table if not exists public.shipment_webhook_events (
  event_hash text primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  shipment_id uuid not null references public.shipments(id) on delete cascade,
  event_type text not null,
  payload jsonb not null,
  received_at timestamptz not null default now()
);

create index if not exists idx_shipment_webhook_events_shipment_received
  on public.shipment_webhook_events (shipment_id, received_at desc);

alter table public.orders
  add column if not exists shipping_quote_id uuid references public.shipping_quotes(id) on delete set null,
  add column if not exists shipping_snapshot jsonb;

alter table public.shipping_quotes enable row level security;
alter table public.shipments enable row level security;
alter table public.shipment_webhook_events enable row level security;

create policy shipping_quotes_tenant_isolation on public.shipping_quotes
  for all to authenticated
  using (tenant_id = ((select current_setting('app.current_tenant', true))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant', true))::uuid));
create policy shipments_tenant_isolation on public.shipments
  for all to authenticated
  using (tenant_id = ((select current_setting('app.current_tenant', true))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant', true))::uuid));
create policy shipment_webhook_events_tenant_isolation on public.shipment_webhook_events
  for all to authenticated
  using (tenant_id = ((select current_setting('app.current_tenant', true))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant', true))::uuid));

revoke all on public.shipping_quotes, public.shipments, public.shipment_webhook_events
  from public, anon, authenticated;
grant select, insert, update, delete on public.shipping_quotes, public.shipments, public.shipment_webhook_events
  to service_role;

create or replace function public.process_biteship_shipment_event(
  p_event_hash text,
  p_biteship_order_id text,
  p_reference_id text,
  p_event_type text,
  p_payload jsonb,
  p_provider_status text,
  p_shipment_status text,
  p_tracking_id text,
  p_waybill_id text,
  p_tracking_url text,
  p_actual_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  s public.shipments%rowtype;
  inserted_count integer;
begin
  select * into s
  from public.shipments
  where (p_biteship_order_id is not null and biteship_order_id = p_biteship_order_id)
     or (p_reference_id is not null and reference_id = p_reference_id)
  order by case when biteship_order_id = p_biteship_order_id then 0 else 1 end
  limit 1
  for update;
  if not found then raise exception 'Shipment tidak ditemukan.'; end if;

  insert into public.shipment_webhook_events(event_hash, tenant_id, shipment_id, event_type, payload)
  values (p_event_hash, s.tenant_id, s.id, p_event_type, p_payload)
  on conflict (event_hash) do nothing;
  get diagnostics inserted_count = row_count;
  if inserted_count = 0 then
    return jsonb_build_object('duplicate', true, 'shipmentId', s.id, 'status', s.status);
  end if;

  update public.shipments
  set status = case
        when p_shipment_status is null then status
        when status in ('delivered', 'cancelled', 'returned') then status
        when status = 'in_transit' and p_shipment_status in ('ready_to_ship', 'booking', 'booked', 'picked_up') then status
        when status = 'picked_up' and p_shipment_status in ('ready_to_ship', 'booking', 'booked') then status
        else p_shipment_status
      end,
      provider_status = coalesce(p_provider_status, provider_status),
      tracking_id = coalesce(p_tracking_id, tracking_id),
      waybill_id = coalesce(p_waybill_id, waybill_id),
      tracking_url = coalesce(p_tracking_url, tracking_url),
      actual_amount = coalesce(p_actual_amount, actual_amount),
      picked_up_at = case when p_shipment_status = 'picked_up' then coalesce(picked_up_at, now()) else picked_up_at end,
      delivered_at = case when p_shipment_status = 'delivered' then coalesce(delivered_at, now()) else delivered_at end,
      updated_at = now()
  where id = s.id
  returning * into s;

  if p_shipment_status = 'picked_up' then
    update public.orders set status = 'shipped', updated_at = now()
    where id = s.order_id and tenant_id = s.tenant_id and status = 'paid';
  elsif p_shipment_status = 'delivered' then
    update public.orders set status = 'delivered', updated_at = now()
    where id = s.order_id and tenant_id = s.tenant_id and status in ('paid', 'shipped');
  end if;

  return jsonb_build_object('duplicate', false, 'shipmentId', s.id, 'status', s.status);
end;
$$;

revoke all on function public.process_biteship_shipment_event(text, text, text, text, jsonb, text, text, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.process_biteship_shipment_event(text, text, text, text, jsonb, text, text, text, text, text, numeric) to service_role;

-- The widget stores the Biteship-selected administrative area with buyer info.
create or replace function public.get_widget_buyer_info(p_tenant_id uuid, p_session_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  c public.contacts%rowtype;
begin
  select * into c
  from public.contacts
  where tenant_id = p_tenant_id and session_id = p_session_id
  limit 1;

  return jsonb_build_object(
    'contactId', c.id,
    'name', c.name,
    'email', c.email,
    'phone', c.phone,
    'addressLine', c.address_line,
    'subdistrict', c.subdistrict,
    'destinationAreaId', c.destination_area_id,
    'district', c.district,
    'city', c.city,
    'province', c.province,
    'postalCode', c.postal_code,
    'deliveryNote', c.delivery_note
  );
end;
$$;

drop function if exists public.save_widget_buyer_info(uuid, text, text, text, text, text, text, text, text, text, text, text);
create function public.save_widget_buyer_info(
  p_tenant_id uuid,
  p_session_id text,
  p_name text,
  p_email text,
  p_phone text,
  p_address_line text,
  p_subdistrict text,
  p_district text,
  p_city text,
  p_province text,
  p_postal_code text,
  p_destination_area_id text,
  p_delivery_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  saved_contact_id uuid;
begin
  if nullif(btrim(p_name), '') is null
    or nullif(btrim(p_email), '') is null
    or btrim(p_email) !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$'
    or nullif(btrim(p_phone), '') is null
    or btrim(p_phone) !~ '^\+[1-9][0-9]{7,14}$'
    or nullif(btrim(p_address_line), '') is null
    or nullif(btrim(p_subdistrict), '') is null
    or nullif(btrim(p_district), '') is null
    or nullif(btrim(p_city), '') is null
    or nullif(btrim(p_province), '') is null
    or nullif(btrim(p_postal_code), '') is null
    or btrim(p_postal_code) !~ '^[0-9]{5}$'
    or nullif(btrim(p_destination_area_id), '') is null
    or btrim(p_destination_area_id) !~ '^IDNP[0-9]+IDNC[0-9]+IDND[0-9]+IDZ[0-9]+$'
  then
    raise exception 'Lengkapi data pembeli dan pilih area tujuan dari daftar.';
  end if;

  insert into public.contacts (
    tenant_id, session_id, name, email, phone,
    address_line, subdistrict, district, city, province, postal_code,
    destination_area_id, delivery_note, source, status, tags, last_seen
  ) values (
    p_tenant_id, p_session_id, btrim(p_name), lower(btrim(p_email)), btrim(p_phone),
    btrim(p_address_line), btrim(p_subdistrict), btrim(p_district), btrim(p_city),
    btrim(p_province), btrim(p_postal_code), btrim(p_destination_area_id),
    nullif(btrim(p_delivery_note), ''), 'widget', 'warm', '{}', now()
  )
  on conflict (tenant_id, session_id) do update set
    name = excluded.name,
    email = excluded.email,
    phone = excluded.phone,
    address_line = excluded.address_line,
    subdistrict = excluded.subdistrict,
    district = excluded.district,
    city = excluded.city,
    province = excluded.province,
    postal_code = excluded.postal_code,
    destination_area_id = excluded.destination_area_id,
    delivery_note = excluded.delivery_note,
    last_seen = now(),
    status = case when contacts.status in ('new', 'warm') then 'warm' else contacts.status end
  returning id into saved_contact_id;

  update public.chat_sessions
    set contact_id = saved_contact_id
    where tenant_id = p_tenant_id
      and (id::text = p_session_id or session_token_hash = p_session_id);

  update public.carts
    set contact_id = saved_contact_id
    where tenant_id = p_tenant_id
      and session_id = p_session_id
      and status = 'active';

  return public.get_widget_buyer_info(p_tenant_id, p_session_id)
    || jsonb_build_object('contactId', saved_contact_id);
end;
$$;

create or replace function public.preview_widget_checkout(p_tenant_id uuid, p_session_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  c public.carts%rowtype;
  existing_order public.orders%rowtype;
  buyer public.contacts%rowtype;
  p public.products%rowtype;
  item jsonb;
  items_snapshot jsonb := '[]'::jsonb;
  missing_fields text[] := '{}';
  qty integer;
  subtotal numeric(12,2) := 0;
  shipping_fee numeric(12,2) := 0;
  item_count integer := 0;
  buyer_json jsonb;
begin
  select * into c
  from public.carts
  where tenant_id = p_tenant_id and session_id = p_session_id and status = 'active'
  order by updated_at desc
  limit 1;

  if not found or jsonb_typeof(c.items) <> 'array' or jsonb_array_length(c.items) = 0 then
    return jsonb_build_object('success', false, 'empty', true, 'message', 'Keranjang belanja kosong.');
  end if;

  select * into existing_order
  from public.orders
  where tenant_id = p_tenant_id and cart_id = c.id and status = 'pending'
  order by created_at desc
  limit 1;

  select * into buyer
  from public.contacts
  where tenant_id = p_tenant_id and session_id = p_session_id
  limit 1;

  if existing_order.id is not null and existing_order.shipping_address is not null then
    buyer_json := existing_order.shipping_address;
    return jsonb_build_object(
      'success', true,
      'requiresBuyerInfo', false,
      'missingFields', '[]'::jsonb,
      'buyer', buyer_json,
      'pendingOrder', true,
      'shipping', existing_order.shipping_snapshot,
      'cart', jsonb_build_object(
        'items', existing_order.items_snapshot,
        'subtotal', existing_order.amount - existing_order.shipping_amount,
        'shippingFee', existing_order.shipping_amount,
        'total', existing_order.amount,
        'itemCount', (select coalesce(sum((value->>'quantity')::integer), 0)
                      from jsonb_array_elements(existing_order.items_snapshot))
      )
    );
  end if;
  if existing_order.id is not null then
    return jsonb_build_object(
      'success', false,
      'empty', false,
      'message', 'Ada pesanan sebelumnya yang masih menunggu pembayaran. Selesaikan atau tunggu pesanan itu kedaluwarsa sebelum membuat checkout baru.'
    );
  end if;

  if buyer.id is null or nullif(btrim(buyer.name), '') is null then missing_fields := array_append(missing_fields, 'name'); end if;
  if buyer.id is null or nullif(btrim(buyer.email), '') is null or btrim(buyer.email) !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$' then missing_fields := array_append(missing_fields, 'email'); end if;
  if buyer.id is null or nullif(btrim(buyer.phone), '') is null or btrim(buyer.phone) !~ '^\+[1-9][0-9]{7,14}$' then missing_fields := array_append(missing_fields, 'phone'); end if;
  if buyer.id is null or nullif(btrim(buyer.address_line), '') is null then missing_fields := array_append(missing_fields, 'addressLine'); end if;
  if buyer.id is null or nullif(btrim(buyer.subdistrict), '') is null then missing_fields := array_append(missing_fields, 'subdistrict'); end if;
  if buyer.id is null or nullif(btrim(buyer.district), '') is null then missing_fields := array_append(missing_fields, 'district'); end if;
  if buyer.id is null or nullif(btrim(buyer.city), '') is null then missing_fields := array_append(missing_fields, 'city'); end if;
  if buyer.id is null or nullif(btrim(buyer.province), '') is null then missing_fields := array_append(missing_fields, 'province'); end if;
  if buyer.id is null or nullif(btrim(buyer.postal_code), '') is null or btrim(buyer.postal_code) !~ '^[0-9]{5}$' then missing_fields := array_append(missing_fields, 'postalCode'); end if;
  if buyer.id is null or nullif(btrim(buyer.destination_area_id), '') is null then missing_fields := array_append(missing_fields, 'destinationAreaId'); end if;

  if buyer.id is not null then
    buyer_json := jsonb_build_object(
      'contactId', buyer.id,
      'name', buyer.name,
      'email', buyer.email,
      'phone', buyer.phone,
      'addressLine', buyer.address_line,
      'subdistrict', buyer.subdistrict,
      'destinationAreaId', buyer.destination_area_id,
      'district', buyer.district,
      'city', buyer.city,
      'province', buyer.province,
      'postalCode', buyer.postal_code,
      'deliveryNote', buyer.delivery_note
    );
  else
    buyer_json := jsonb_build_object(
      'name', null, 'email', null, 'phone', null, 'addressLine', null,
      'subdistrict', null, 'destinationAreaId', null, 'district', null,
      'city', null, 'province', null, 'postalCode', null, 'deliveryNote', null
    );
  end if;

  for item in select value from jsonb_array_elements(c.items) order by value->>'product_id' loop
    if jsonb_typeof(item->'quantity') is distinct from 'number'
      or (item->>'quantity')::numeric <> trunc((item->>'quantity')::numeric)
      or (item->>'quantity')::numeric < 1 or (item->>'quantity')::numeric > 10000 then
      raise exception 'Jumlah produk tidak valid.';
    end if;
    qty := (item->>'quantity')::integer;
    select * into p from public.products
    where id = (item->>'product_id')::uuid and tenant_id = p_tenant_id;
    if not found or p.is_active is not true or p.stock_quantity < qty then
      raise exception 'Stok atau harga produk berubah. Perbarui keranjang sebelum melanjutkan.';
    end if;
    if p.price <= 0 or p.price <> trunc(p.price) then raise exception 'Harga produk tidak valid.'; end if;
    subtotal := subtotal + p.price * qty;
    item_count := item_count + qty;
    items_snapshot := items_snapshot || jsonb_build_array(jsonb_build_object(
      'product_id', p.id, 'sku', p.sku, 'name', p.name, 'price', p.price,
      'quantity', qty, 'subtotal', p.price * qty, 'image', p.images[1],
      'weight_grams', p.weight_grams, 'length_cm', p.length_cm,
      'width_cm', p.width_cm, 'height_cm', p.height_cm
    ));
  end loop;

  return jsonb_build_object(
    'success', true,
    'requiresBuyerInfo', cardinality(missing_fields) > 0,
    'missingFields', to_jsonb(missing_fields),
    'buyer', buyer_json,
    'pendingOrder', false,
    'shipping', null,
    'cart', jsonb_build_object(
      'items', items_snapshot,
      'subtotal', subtotal,
      'shippingFee', shipping_fee,
      'total', subtotal + shipping_fee,
      'itemCount', item_count
    )
  );
end;
$$;

drop function if exists public.prepare_qris_checkout_confirmed(uuid, text, jsonb, numeric);
create function public.prepare_qris_checkout_confirmed(
  p_tenant_id uuid,
  p_session_id text,
  p_shipping_quote_id uuid,
  p_rate_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  c public.carts%rowtype;
  o public.orders%rowtype;
  buyer public.contacts%rowtype;
  p public.products%rowtype;
  quote public.shipping_quotes%rowtype;
  item jsonb;
  selected_rate jsonb;
  snapshot jsonb := '[]'::jsonb;
  buyer_snapshot jsonb;
  shipping_snapshot jsonb;
  qty integer;
  subtotal numeric(12,2) := 0;
  shipping_fee numeric(12,2) := 0;
  total numeric(12,2);
begin
  perform pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':' || p_session_id, 0));

  select * into c
  from public.carts
  where tenant_id = p_tenant_id and session_id = p_session_id and status = 'active'
  order by updated_at desc
  limit 1
  for update;
  if not found then raise exception 'Keranjang kosong.'; end if;

  select * into buyer
  from public.contacts
  where tenant_id = p_tenant_id and session_id = p_session_id
  limit 1
  for update;
  if not found
    or nullif(btrim(buyer.name), '') is null
    or nullif(btrim(buyer.email), '') is null
    or btrim(buyer.email) !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$'
    or nullif(btrim(buyer.phone), '') is null
    or btrim(buyer.phone) !~ '^\+[1-9][0-9]{7,14}$'
    or nullif(btrim(buyer.address_line), '') is null
    or nullif(btrim(buyer.subdistrict), '') is null
    or nullif(btrim(buyer.district), '') is null
    or nullif(btrim(buyer.city), '') is null
    or nullif(btrim(buyer.province), '') is null
    or nullif(btrim(buyer.postal_code), '') is null
    or btrim(buyer.postal_code) !~ '^[0-9]{5}$'
    or nullif(btrim(buyer.destination_area_id), '') is null
  then
    raise exception 'Lengkapi data pembeli dan pilih area tujuan sebelum checkout.';
  end if;

  select * into o
  from public.orders
  where cart_id = c.id and tenant_id = p_tenant_id and status = 'pending'
  order by created_at desc
  limit 1
  for update;
  if found then
    if o.payment_type is distinct from 'qris' then raise exception 'Ada pembayaran lain yang belum selesai. Hubungi toko.'; end if;
    if o.shipping_quote_id is distinct from p_shipping_quote_id
      or o.shipping_snapshot->>'rateId' is distinct from p_rate_id then
      raise exception 'Ada checkout lama yang masih menunggu pembayaran. Selesaikan atau tunggu pesanan itu kedaluwarsa.';
    end if;
    return to_jsonb(o);
  end if;

  if jsonb_typeof(c.items) <> 'array' or jsonb_array_length(c.items) = 0 then
    raise exception 'Keranjang kosong.';
  end if;

  select * into quote
  from public.shipping_quotes
  where id = p_shipping_quote_id
    and tenant_id = p_tenant_id
    and session_id = p_session_id
    and cart_id = c.id
  for update;
  if not found or quote.expires_at <= now() or quote.consumed_order_id is not null then
    raise exception 'Tarif pengiriman sudah kedaluwarsa. Hitung ulang ongkir sebelum membayar.';
  end if;
  if not exists (
    select 1 from public.tenants t
    where t.id = p_tenant_id and t.shipping_origin_area_id = quote.origin_area_id
  ) then
    raise exception 'Alamat asal toko berubah. Hitung ulang ongkir sebelum membayar.';
  end if;
  if quote.destination_area_id is distinct from buyer.destination_area_id then
    raise exception 'Alamat tujuan berubah. Hitung ulang ongkir sebelum membayar.';
  end if;
  if quote.destination_snapshot->>'name' is distinct from buyer.name
    or quote.destination_snapshot->>'email' is distinct from buyer.email
    or quote.destination_snapshot->>'phone' is distinct from buyer.phone
    or quote.destination_snapshot->>'addressLine' is distinct from buyer.address_line
    or quote.destination_snapshot->>'subdistrict' is distinct from buyer.subdistrict
    or quote.destination_snapshot->>'district' is distinct from buyer.district
    or quote.destination_snapshot->>'city' is distinct from buyer.city
    or quote.destination_snapshot->>'province' is distinct from buyer.province
    or quote.destination_snapshot->>'postalCode' is distinct from buyer.postal_code
    or quote.destination_snapshot->>'deliveryNote' is distinct from buyer.delivery_note then
    raise exception 'Alamat pembeli berubah. Hitung ulang ongkir sebelum membayar.';
  end if;

  select value into selected_rate
  from jsonb_array_elements(quote.rates)
  where value->>'rateId' = p_rate_id
  limit 1;
  if selected_rate is null then raise exception 'Pilihan kurir tidak ditemukan. Hitung ulang ongkir.'; end if;
  if coalesce(selected_rate->>'collectionMethod', '') <> 'pickup' then
    raise exception 'Pilihan kurir tidak mendukung pickup dari toko.';
  end if;
  shipping_fee := (selected_rate->>'price')::numeric;
  if shipping_fee < 0 or shipping_fee <> trunc(shipping_fee) then
    raise exception 'Tarif pengiriman tidak valid.';
  end if;

  for item in select value from jsonb_array_elements(c.items) order by value->>'product_id' loop
    if jsonb_typeof(item->'quantity') is distinct from 'number'
      or (item->>'quantity')::numeric <> trunc((item->>'quantity')::numeric)
      or (item->>'quantity')::numeric < 1 or (item->>'quantity')::numeric > 10000 then
      raise exception 'Jumlah produk tidak valid.';
    end if;
    qty := (item->>'quantity')::integer;
    select * into p from public.products
    where id = (item->>'product_id')::uuid and tenant_id = p_tenant_id
    for update;
    if not found or p.is_active is not true or p.stock_quantity < qty then
      raise exception 'Produk tidak tersedia atau stok tidak cukup.';
    end if;
    if p.price <= 0 or p.price <> trunc(p.price) then raise exception 'Harga harus Rupiah bulat positif.'; end if;
    if p.weight_grams is null or p.weight_grams <= 0 then
      raise exception 'Produk belum memiliki berat pengiriman. Minta toko memperbarui data produk.';
    end if;
    subtotal := subtotal + p.price * qty;
    snapshot := snapshot || jsonb_build_array(jsonb_build_object(
      'product_id', p.id, 'sku', p.sku, 'name', p.name, 'price', p.price,
      'quantity', qty, 'subtotal', p.price * qty, 'image', p.images[1],
      'weight_grams', p.weight_grams, 'length_cm', p.length_cm,
      'width_cm', p.width_cm, 'height_cm', p.height_cm
    ));
    update public.products set stock_quantity = stock_quantity - qty where id = p.id and tenant_id = p_tenant_id;
  end loop;

  if snapshot is distinct from quote.items_snapshot then
    raise exception 'Produk atau paket berubah. Hitung ulang ongkir sebelum membayar.';
  end if;
  total := subtotal + shipping_fee;
  if total <= 0 or total > 10000000 then
    raise exception 'Total QRIS harus antara Rp1 dan Rp10.000.000.';
  end if;

  update public.carts set contact_id = buyer.id where id = c.id and tenant_id = p_tenant_id returning * into c;
  buyer_snapshot := jsonb_build_object(
    'contactId', buyer.id,
    'name', buyer.name,
    'email', buyer.email,
    'phone', buyer.phone,
    'addressLine', buyer.address_line,
    'subdistrict', buyer.subdistrict,
    'destinationAreaId', buyer.destination_area_id,
    'district', buyer.district,
    'city', buyer.city,
    'province', buyer.province,
    'postalCode', buyer.postal_code,
    'deliveryNote', buyer.delivery_note
  );
  shipping_snapshot := selected_rate || jsonb_build_object(
    'quoteId', quote.id,
    'originAreaId', quote.origin_area_id,
    'destinationAreaId', quote.destination_area_id,
    'expiresAt', quote.expires_at
  );

  insert into public.orders(
    tenant_id, contact_id, cart_id, midtrans_order_id, amount, original_amount,
    shipping_amount, shipping_quote_id, shipping_snapshot, status, payment_type,
    shipping_address, items_snapshot, metadata, stock_reserved, qris_expires_at
  ) values (
    p_tenant_id, buyer.id, c.id, 'ORD-' || gen_random_uuid(), total, total,
    shipping_fee, quote.id, shipping_snapshot, 'pending', 'qris',
    buyer_snapshot, snapshot, jsonb_build_object('session_id', p_session_id), true,
    date_trunc('second', now()) + interval '15 minutes'
  ) returning * into o;

  update public.shipping_quotes set consumed_order_id = o.id where id = quote.id;
  return to_jsonb(o);
end;
$$;

revoke all on function public.get_widget_buyer_info(uuid, text) from public, anon, authenticated;
revoke all on function public.save_widget_buyer_info(uuid, text, text, text, text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.preview_widget_checkout(uuid, text) from public, anon, authenticated;
revoke all on function public.prepare_qris_checkout_confirmed(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.get_widget_buyer_info(uuid, text) to service_role;
grant execute on function public.save_widget_buyer_info(uuid, text, text, text, text, text, text, text, text, text, text, text, text) to service_role;
grant execute on function public.preview_widget_checkout(uuid, text) to service_role;
grant execute on function public.prepare_qris_checkout_confirmed(uuid, text, uuid, text) to service_role;
