-- QRIS checkout and fulfillment are serialized in PostgreSQL, not in process memory.
alter table orders add column if not exists stock_reserved boolean not null default false;
alter table orders add column if not exists payment_fulfilled_at timestamptz;
alter table orders add column if not exists qris_expires_at timestamptz;
alter table orders add column if not exists qris_polled_at timestamptz;
-- Preserve ownership and expiry for orders created by the earlier checkout tool.
update orders o set metadata=coalesce(o.metadata,'{}')||jsonb_build_object('session_id',c.session_id)
from carts c where o.cart_id=c.id and o.tenant_id=c.tenant_id
  and o.metadata->>'session_id' is null;
update orders set qris_expires_at=created_at+interval '15 minutes'
where payment_type='qris' and qris_expires_at is null;
-- Do not replay fulfillment for historical paid orders.
update orders set payment_fulfilled_at = updated_at
where status in ('paid','shipped','delivered','refunded') and payment_fulfilled_at is null;

create or replace function prepare_qris_checkout(p_tenant_id uuid, p_session_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c carts%rowtype; o orders%rowtype; p products%rowtype;
  item jsonb; snapshot jsonb := '[]'; qty integer; total numeric := 0;
begin
  select * into c from carts where tenant_id=p_tenant_id and session_id=p_session_id
    and status='active' order by updated_at desc limit 1 for update;
  if not found then raise exception 'Keranjang kosong.'; end if;
  select * into o from orders where cart_id=c.id and tenant_id=p_tenant_id and status='pending'
    order by created_at desc limit 1;
  if found then
    if o.payment_type is distinct from 'qris' then raise exception 'Ada pembayaran lain yang belum selesai. Hubungi toko.'; end if;
    return to_jsonb(o);
  end if;
  if jsonb_typeof(c.items) <> 'array' or jsonb_array_length(c.items)=0 then
    raise exception 'Keranjang kosong.';
  end if;
  -- Deterministic product lock order avoids deadlocks across carts.
  for item in select value from jsonb_array_elements(c.items) order by value->>'product_id' loop
    if jsonb_typeof(item->'quantity') is distinct from 'number'
       or (item->>'quantity')::numeric <> trunc((item->>'quantity')::numeric)
       or (item->>'quantity')::numeric < 1 or (item->>'quantity')::numeric > 10000 then
      raise exception 'Jumlah produk tidak valid.';
    end if;
    qty := (item->>'quantity')::integer;
    select * into p from products where id=(item->>'product_id')::uuid and tenant_id=p_tenant_id for update;
    if not found or p.is_active is not true or p.stock_quantity < qty then
      raise exception 'Produk tidak tersedia atau stok tidak cukup.';
    end if;
    if p.price <= 0 or p.price <> trunc(p.price) then raise exception 'Harga harus Rupiah bulat positif.'; end if;
    total := total + p.price*qty;
    snapshot := snapshot || jsonb_build_array(jsonb_build_object(
      'product_id',p.id,'sku',p.sku,'name',p.name,'price',p.price,
      'quantity',qty,'subtotal',p.price*qty,'image',p.images[1]));
    update products set stock_quantity=stock_quantity-qty where id=p.id and tenant_id=p_tenant_id;
  end loop;
  if total<=0 or total>10000000 then raise exception 'Nominal QRIS harus antara Rp1 dan Rp10.000.000.'; end if;
  insert into orders(tenant_id,contact_id,cart_id,midtrans_order_id,amount,original_amount,
    status,payment_type,items_snapshot,metadata,stock_reserved,qris_expires_at)
  values(p_tenant_id,c.contact_id,c.id,'ORD-'||gen_random_uuid(),total,total,'pending','qris',
    snapshot,jsonb_build_object('session_id',p_session_id),true,date_trunc('second',now())+interval '15 minutes')
  returning * into o;
  return to_jsonb(o);
end $$;

create or replace function apply_qris_status(p_order_id text, p_transaction jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype; item jsonb; tx text := p_transaction->>'transaction_status';
  next_status text; is_new_payment boolean := false;
begin
  select * into o from orders where midtrans_order_id=p_order_id;
  if not found then raise exception 'Order not found'; end if;
  perform 1 from carts where id=o.cart_id for update;
  select * into o from orders where midtrans_order_id=p_order_id for update;
  if p_transaction->>'order_id' is distinct from o.midtrans_order_id
    or p_transaction->>'payment_type' is distinct from 'qris'
    or (p_transaction->>'gross_amount')::numeric is distinct from o.amount
    or coalesce(p_transaction->>'transaction_id','')=''
    or (o.midtrans_transaction_id is not null and o.midtrans_transaction_id <> p_transaction->>'transaction_id')
    or (p_transaction ? 'currency' and p_transaction->>'currency' <> 'IDR') then
    raise exception 'Payment identity or amount mismatch';
  end if;
  if tx not in ('pending','settlement','expire','deny','cancel','refund','partial_refund') or tx is null then
    raise exception 'Unsupported QRIS status';
  end if;
  if tx='settlement' and coalesce(p_transaction->>'fraud_status','accept') <> 'accept' then
    raise exception 'Payment not accepted';
  end if;
  next_status := o.status;
  if tx='settlement' and o.payment_fulfilled_at is null then
    -- New checkouts already reserved stock. Legacy orders must deduct it once.
    if not o.stock_reserved then
      for item in select value from jsonb_array_elements(o.items_snapshot) order by value->>'product_id' loop
        if jsonb_typeof(item->'quantity') is distinct from 'number'
          or (item->>'quantity')::numeric <= 0
          or (item->>'quantity')::numeric <> trunc((item->>'quantity')::numeric) then
          raise exception 'Invalid legacy order quantity; manual reconciliation required';
        end if;
        update products set stock_quantity=stock_quantity-(item->>'quantity')::integer
          where tenant_id=o.tenant_id and id=(item->>'product_id')::uuid
          and stock_quantity >= (item->>'quantity')::integer;
        if not found then raise exception 'Insufficient stock for paid order; manual reconciliation required'; end if;
      end loop;
    end if;
    update carts set status='converted' where id=o.cart_id and tenant_id=o.tenant_id;
    insert into usage_logs(tenant_id,resource_type,quantity,cost_idr,metadata)
      values(o.tenant_id,'order_payment',1,o.amount,jsonb_build_object('order_id',p_order_id));
    next_status := 'paid'; is_new_payment := true;
  elsif tx in ('expire','deny','cancel') and o.payment_fulfilled_at is null then
    if o.stock_reserved then
      for item in select value from jsonb_array_elements(o.items_snapshot) order by value->>'product_id' loop
        update products set stock_quantity=stock_quantity+(item->>'quantity')::integer
          where tenant_id=o.tenant_id and id=(item->>'product_id')::uuid;
      end loop;
    end if;
    next_status := 'cancelled';
  elsif tx='refund' and o.payment_fulfilled_at is not null then
    next_status := 'refunded';
  end if;
  -- Ignore stale notifications. Never undo paid/shipped/refunded status with pending/expiry.
  if (o.payment_fulfilled_at is not null and tx not in ('refund','partial_refund'))
    or (o.status='cancelled' and tx='pending') then return to_jsonb(o); end if;
  update orders set status=next_status,
    midtrans_transaction_id=p_transaction->>'transaction_id',
    midtrans_transaction_status=tx,
    payment_details=coalesce(payment_details,'{}')||p_transaction,
    payment_fulfilled_at=case when is_new_payment then now() else payment_fulfilled_at end,
    stock_reserved=case when tx in ('settlement','expire','deny','cancel') then false else stock_reserved end,
    updated_at=now()
    where id=o.id returning * into o;
  return to_jsonb(o);
end $$;

-- An issued QR pays an immutable cart snapshot. Edits resume after terminal failure.
create or replace function guard_checkout_cart() returns trigger
language plpgsql set search_path=public as $$
begin
  if new.items is distinct from old.items and exists(
    select 1 from orders where cart_id=old.id and status='pending'
  ) then raise exception 'Selesaikan pembayaran QRIS atau tunggu kedaluwarsa sebelum mengubah keranjang.'; end if;
  return new;
end $$;
create trigger guard_checkout_cart before update of items on carts
for each row execute function guard_checkout_cart();

revoke all on function prepare_qris_checkout(uuid,text) from public, anon, authenticated;
revoke all on function apply_qris_status(text,jsonb) from public, anon, authenticated;
grant execute on function prepare_qris_checkout(uuid,text) to service_role;
grant execute on function apply_qris_status(text,jsonb) to service_role;

create or replace function claim_qris_poll(p_tenant_id uuid,p_session_id text,p_order_id text)
returns boolean language plpgsql security definer set search_path=public as $$
begin
  update orders set qris_polled_at=clock_timestamp() where tenant_id=p_tenant_id
    and midtrans_order_id=p_order_id and metadata->>'session_id'=p_session_id
    and (qris_polled_at is null or qris_polled_at < clock_timestamp()-interval '3 seconds');
  return found;
end $$;
revoke all on function claim_qris_poll(uuid,text,text) from public,anon,authenticated;
grant execute on function claim_qris_poll(uuid,text,text) to service_role;

-- Called only after GET Status returns 404, beyond the immutable charge deadline.
create or replace function release_uncreated_qris(p_order_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare o orders%rowtype; item jsonb;
begin
  select * into o from orders where midtrans_order_id=p_order_id;
  if not found then raise exception 'Order not found'; end if;
  perform 1 from carts where id=o.cart_id for update;
  select * into o from orders where midtrans_order_id=p_order_id for update;
  if o.status<>'pending' or o.midtrans_transaction_id is not null
    or o.qris_expires_at is null or o.qris_expires_at>=now()-interval '1 minute' then return to_jsonb(o); end if;
  if o.stock_reserved then
    for item in select value from jsonb_array_elements(o.items_snapshot) order by value->>'product_id' loop
      update products set stock_quantity=stock_quantity+(item->>'quantity')::integer
        where tenant_id=o.tenant_id and id=(item->>'product_id')::uuid;
    end loop;
  end if;
  update orders set stock_reserved=false,status='cancelled',midtrans_transaction_status='charge_failed'
    where id=o.id returning * into o;
  return to_jsonb(o);
end $$;
revoke all on function release_uncreated_qris(text) from public,anon,authenticated;
grant execute on function release_uncreated_qris(text) to service_role;
