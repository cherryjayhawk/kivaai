-- Capture buyer details before QRIS checkout and freeze them on the order.
alter table contacts
  add column if not exists address_line text,
  add column if not exists subdistrict text,
  add column if not exists district text,
  add column if not exists city text,
  add column if not exists province text,
  add column if not exists postal_code text,
  add column if not exists delivery_note text,
  add column if not exists updated_at timestamptz default now();

alter table tenants
  add column if not exists shipping_flat_rate_idr numeric(12,2) not null default 0;

alter table orders
  add column if not exists shipping_amount numeric(12,2) not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tenants_shipping_flat_rate_nonnegative'
      and conrelid = 'public.tenants'::regclass
  ) then
    alter table public.tenants
      add constraint tenants_shipping_flat_rate_nonnegative
      check (shipping_flat_rate_idr >= 0 and shipping_flat_rate_idr = trunc(shipping_flat_rate_idr));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'orders_shipping_amount_nonnegative'
      and conrelid = 'public.orders'::regclass
  ) then
    alter table public.orders
      add constraint orders_shipping_amount_nonnegative
      check (shipping_amount >= 0 and shipping_amount = trunc(shipping_amount));
  end if;
end $$;

create or replace function get_widget_buyer_info(p_tenant_id uuid, p_session_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  c contacts%rowtype;
  shipping_fee numeric(12,2) := 0;
begin
  select * into c
  from contacts
  where tenant_id = p_tenant_id and session_id = p_session_id
  limit 1;

  select shipping_flat_rate_idr into shipping_fee
  from tenants where id = p_tenant_id;

  return jsonb_build_object(
    'contactId', c.id,
    'name', c.name,
    'email', c.email,
    'phone', c.phone,
    'addressLine', c.address_line,
    'subdistrict', c.subdistrict,
    'district', c.district,
    'city', c.city,
    'province', c.province,
    'postalCode', c.postal_code,
    'deliveryNote', c.delivery_note,
    'shippingFlatRateIdr', coalesce(shipping_fee, 0)
  );
end;
$$;

create or replace function save_widget_buyer_info(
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
  then
    raise exception 'Lengkapi data pembeli dengan format yang benar.';
  end if;

  insert into contacts (
    tenant_id, session_id, name, email, phone,
    address_line, subdistrict, district, city, province, postal_code,
    delivery_note, source, status, tags, last_seen
  ) values (
    p_tenant_id, p_session_id, btrim(p_name), lower(btrim(p_email)), btrim(p_phone),
    btrim(p_address_line), btrim(p_subdistrict), btrim(p_district), btrim(p_city),
    btrim(p_province), btrim(p_postal_code), nullif(btrim(p_delivery_note), ''),
    'widget', 'warm', '{}', now()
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
    delivery_note = excluded.delivery_note,
    last_seen = now(),
    status = case when contacts.status in ('new', 'warm') then 'warm' else contacts.status end
  returning id into saved_contact_id;

  update chat_sessions
    set contact_id = saved_contact_id
    where tenant_id = p_tenant_id
      and (id::text = p_session_id or session_token_hash = p_session_id);

  update carts
    set contact_id = saved_contact_id
    where tenant_id = p_tenant_id
      and session_id = p_session_id
      and status = 'active';

  return get_widget_buyer_info(p_tenant_id, p_session_id)
    || jsonb_build_object('contactId', saved_contact_id);
end;
$$;

create or replace function preview_widget_checkout(p_tenant_id uuid, p_session_id text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  c carts%rowtype;
  existing_order orders%rowtype;
  buyer contacts%rowtype;
  p products%rowtype;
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
  from carts
  where tenant_id = p_tenant_id and session_id = p_session_id and status = 'active'
  order by updated_at desc
  limit 1;

  if not found or jsonb_typeof(c.items) <> 'array' or jsonb_array_length(c.items) = 0 then
    return jsonb_build_object('success', false, 'empty', true, 'message', 'Keranjang belanja kosong.');
  end if;

  select * into existing_order
  from orders
  where tenant_id = p_tenant_id and cart_id = c.id and status = 'pending'
  order by created_at desc
  limit 1;

  select * into buyer
  from contacts
  where tenant_id = p_tenant_id and session_id = p_session_id
  limit 1;

  select coalesce(shipping_flat_rate_idr, 0) into shipping_fee
  from tenants where id = p_tenant_id;

  if existing_order.id is not null and existing_order.shipping_address is not null then
    buyer_json := existing_order.shipping_address;
    return jsonb_build_object(
      'success', true,
      'requiresBuyerInfo', false,
      'missingFields', '[]'::jsonb,
      'buyer', buyer_json,
      'pendingOrder', true,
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

  if buyer.id is not null then
    buyer_json := jsonb_build_object(
      'contactId', buyer.id,
      'name', buyer.name,
      'email', buyer.email,
      'phone', buyer.phone,
      'addressLine', buyer.address_line,
      'subdistrict', buyer.subdistrict,
      'district', buyer.district,
      'city', buyer.city,
      'province', buyer.province,
      'postalCode', buyer.postal_code,
      'deliveryNote', buyer.delivery_note
    );
  else
    buyer_json := jsonb_build_object(
      'name', null, 'email', null, 'phone', null, 'addressLine', null,
      'subdistrict', null, 'district', null, 'city', null, 'province', null,
      'postalCode', null, 'deliveryNote', null
    );
  end if;

  if existing_order.id is not null then
    items_snapshot := existing_order.items_snapshot;
    subtotal := existing_order.amount - existing_order.shipping_amount;
    shipping_fee := existing_order.shipping_amount;
    select coalesce(sum((value->>'quantity')::integer), 0) into item_count
    from jsonb_array_elements(existing_order.items_snapshot);
  else
    for item in select value from jsonb_array_elements(c.items) order by value->>'product_id' loop
      if jsonb_typeof(item->'quantity') is distinct from 'number'
        or (item->>'quantity')::numeric <> trunc((item->>'quantity')::numeric)
        or (item->>'quantity')::numeric < 1 or (item->>'quantity')::numeric > 10000 then
        raise exception 'Jumlah produk tidak valid.';
      end if;
      qty := (item->>'quantity')::integer;
      select * into p from products
      where id = (item->>'product_id')::uuid and tenant_id = p_tenant_id;
      if not found or p.is_active is not true or p.stock_quantity < qty then
        raise exception 'Stok atau harga produk berubah. Perbarui keranjang sebelum melanjutkan.';
      end if;
      if p.price <= 0 or p.price <> trunc(p.price) then raise exception 'Harga produk tidak valid.'; end if;
      subtotal := subtotal + p.price * qty;
      item_count := item_count + qty;
      items_snapshot := items_snapshot || jsonb_build_array(jsonb_build_object(
        'product_id', p.id, 'sku', p.sku, 'name', p.name, 'price', p.price,
        'quantity', qty, 'subtotal', p.price * qty, 'image', p.images[1]
      ));
    end loop;
  end if;

  return jsonb_build_object(
    'success', true,
    'requiresBuyerInfo', cardinality(missing_fields) > 0,
    'missingFields', to_jsonb(missing_fields),
    'buyer', buyer_json,
    'pendingOrder', existing_order.id is not null,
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

drop function if exists prepare_qris_checkout(uuid, text);

create or replace function prepare_qris_checkout_confirmed(
  p_tenant_id uuid,
  p_session_id text,
  p_expected_items jsonb,
  p_expected_shipping_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  c carts%rowtype;
  o orders%rowtype;
  buyer contacts%rowtype;
  p products%rowtype;
  item jsonb;
  snapshot jsonb := '[]'::jsonb;
  buyer_snapshot jsonb;
  qty integer;
  subtotal numeric(12,2) := 0;
  shipping_fee numeric(12,2) := 0;
  total numeric(12,2);
begin
  perform pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':' || p_session_id, 0));

  select * into c
  from carts
  where tenant_id = p_tenant_id and session_id = p_session_id and status = 'active'
  order by updated_at desc
  limit 1
  for update;
  if not found then raise exception 'Keranjang kosong.'; end if;

  select * into buyer
  from contacts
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
  then
    raise exception 'Lengkapi data pembeli sebelum melanjutkan pembayaran.';
  end if;

  select * into o
  from orders
  where cart_id = c.id and tenant_id = p_tenant_id and status = 'pending'
  order by created_at desc
  limit 1
  for update;
  if found then
    if o.payment_type is distinct from 'qris' then raise exception 'Ada pembayaran lain yang belum selesai. Hubungi toko.'; end if;
    if o.shipping_address is null
      or o.items_snapshot is distinct from p_expected_items
      or o.shipping_amount is distinct from p_expected_shipping_amount then
      raise exception 'Rincian pesanan berubah atau masih memiliki checkout lama. Periksa kembali pesanan sebelum membayar.';
    end if;
    return to_jsonb(o);
  end if;

  if jsonb_typeof(c.items) <> 'array' or jsonb_array_length(c.items) = 0 then
    raise exception 'Keranjang kosong.';
  end if;

  select coalesce(shipping_flat_rate_idr, 0) into shipping_fee
  from tenants where id = p_tenant_id for share;
  if shipping_fee is distinct from p_expected_shipping_amount then
    raise exception 'Ongkir berubah. Periksa kembali rincian pesanan sebelum membayar.';
  end if;

  for item in select value from jsonb_array_elements(c.items) order by value->>'product_id' loop
    if jsonb_typeof(item->'quantity') is distinct from 'number'
      or (item->>'quantity')::numeric <> trunc((item->>'quantity')::numeric)
      or (item->>'quantity')::numeric < 1 or (item->>'quantity')::numeric > 10000 then
      raise exception 'Jumlah produk tidak valid.';
    end if;
    qty := (item->>'quantity')::integer;
    select * into p from products
    where id = (item->>'product_id')::uuid and tenant_id = p_tenant_id
    for update;
    if not found or p.is_active is not true or p.stock_quantity < qty then
      raise exception 'Produk tidak tersedia atau stok tidak cukup.';
    end if;
    if p.price <= 0 or p.price <> trunc(p.price) then raise exception 'Harga harus Rupiah bulat positif.'; end if;
    subtotal := subtotal + p.price * qty;
    snapshot := snapshot || jsonb_build_array(jsonb_build_object(
      'product_id', p.id, 'sku', p.sku, 'name', p.name, 'price', p.price,
      'quantity', qty, 'subtotal', p.price * qty, 'image', p.images[1]
    ));
    update products set stock_quantity = stock_quantity - qty where id = p.id and tenant_id = p_tenant_id;
  end loop;

  if snapshot is distinct from p_expected_items then
    raise exception 'Harga atau rincian produk berubah. Periksa kembali pesanan sebelum membayar.';
  end if;
  total := subtotal + shipping_fee;
  if total <= 0 or total > 10000000 then
    raise exception 'Total QRIS harus antara Rp1 dan Rp10.000.000.';
  end if;

  update carts set contact_id = buyer.id where id = c.id and tenant_id = p_tenant_id returning * into c;
  buyer_snapshot := jsonb_build_object(
    'contactId', buyer.id,
    'name', buyer.name,
    'email', buyer.email,
    'phone', buyer.phone,
    'addressLine', buyer.address_line,
    'subdistrict', buyer.subdistrict,
    'district', buyer.district,
    'city', buyer.city,
    'province', buyer.province,
    'postalCode', buyer.postal_code,
    'deliveryNote', buyer.delivery_note
  );

  insert into orders(
    tenant_id, contact_id, cart_id, midtrans_order_id, amount, original_amount,
    shipping_amount, status, payment_type, shipping_address, items_snapshot,
    metadata, stock_reserved, qris_expires_at
  ) values (
    p_tenant_id, buyer.id, c.id, 'ORD-' || gen_random_uuid(), total, total,
    shipping_fee, 'pending', 'qris', buyer_snapshot, snapshot,
    jsonb_build_object('session_id', p_session_id), true,
    date_trunc('second', now()) + interval '15 minutes'
  ) returning * into o;
  return to_jsonb(o);
end;
$$;

create or replace function mark_contact_converted_after_payment()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.status = 'paid' and old.status is distinct from 'paid' and new.contact_id is not null then
    update contacts set status = 'converted', last_seen = now()
    where id = new.contact_id and tenant_id = new.tenant_id;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_mark_contact_converted on orders;
create trigger orders_mark_contact_converted
  after update of status on orders
  for each row execute function mark_contact_converted_after_payment();

revoke all on function get_widget_buyer_info(uuid, text) from public, anon, authenticated;
revoke all on function save_widget_buyer_info(uuid, text, text, text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function preview_widget_checkout(uuid, text) from public, anon, authenticated;
revoke all on function prepare_qris_checkout_confirmed(uuid, text, jsonb, numeric) from public, anon, authenticated;
grant execute on function get_widget_buyer_info(uuid, text) to service_role;
grant execute on function save_widget_buyer_info(uuid, text, text, text, text, text, text, text, text, text, text, text) to service_role;
grant execute on function preview_widget_checkout(uuid, text) to service_role;
grant execute on function prepare_qris_checkout_confirmed(uuid, text, jsonb, numeric) to service_role;
