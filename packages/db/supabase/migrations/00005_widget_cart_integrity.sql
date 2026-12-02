-- Session cart mutations share a database lock and preserve the issued payment snapshot.
create or replace function mutate_widget_cart(p_tenant_id uuid,p_session_id text,p_action text,p_product text default null,p_quantity integer default 1)
returns jsonb language plpgsql security definer set search_path=public as $$
declare c carts%rowtype; p products%rowtype; item jsonb; result jsonb:='[]'; qty integer; present boolean:=false; total numeric:=0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_tenant_id::text||':'||p_session_id,0));
  if p_action not in ('add','set','remove','clear') then raise exception 'Aksi keranjang tidak valid.'; end if;
  select * into c from carts where tenant_id=p_tenant_id and session_id=p_session_id and status='active'
    order by updated_at desc limit 1 for update;
  if not found then
    if p_action<>'add' then return jsonb_build_object('items','[]'::jsonb,'total',0,'itemCount',0); end if;
    insert into carts(tenant_id,session_id,contact_id) values(p_tenant_id,p_session_id,
      (select id from contacts where tenant_id=p_tenant_id and session_id=p_session_id limit 1)) returning * into c;
  end if;
  if exists(select 1 from orders where cart_id=c.id and status='pending') then
    raise exception 'Selesaikan pembayaran atau tunggu kedaluwarsa sebelum mengubah keranjang.';
  end if;
  if p_action<>'clear' then
    select * into p from products where tenant_id=p_tenant_id and
      (sku=p_product or lower(name)=lower(p_product))
      order by (sku=p_product) desc limit 1;
    if not found then raise exception 'Produk tidak ditemukan. Gunakan nama atau SKU yang tepat.'; end if;
    if p_action in ('add','set') and (p_quantity<1 or p_quantity>10000 or p.is_active is not true) then
      raise exception 'Jumlah atau produk tidak valid.';
    end if;
    for item in select value from jsonb_array_elements(c.items) loop
      if item->>'product_id'=p.id::text then
        present:=true;
        if p_action='remove' then continue; end if;
        qty:=case when p_action='add' then (item->>'quantity')::integer+p_quantity else p_quantity end;
        if qty>p.stock_quantity then raise exception 'Stok produk tidak cukup.'; end if;
        item:=item||jsonb_build_object('quantity',qty,'price',p.price,'subtotal',p.price*qty);
      end if;
      result:=result||jsonb_build_array(item);
    end loop;
    if not present and p_action='add' then
      if p_quantity>p.stock_quantity then raise exception 'Stok produk tidak cukup.'; end if;
      result:=result||jsonb_build_array(jsonb_build_object('product_id',p.id,'sku',p.sku,'name',p.name,
        'quantity',p_quantity,'price',p.price,'subtotal',p.price*p_quantity,'image',p.images[1]));
    elsif not present and p_action='set' then raise exception 'Produk tidak ada di keranjang.';
    end if;
  end if;
  update carts set items=result where id=c.id;
  select coalesce(sum((value->>'price')::numeric*(value->>'quantity')::integer),0) into total from jsonb_array_elements(result);
  return jsonb_build_object('items',result,'total',total,'itemCount',
    (select coalesce(sum((value->>'quantity')::integer),0) from jsonb_array_elements(result)));
end $$;
revoke all on function mutate_widget_cart(uuid,text,text,text,integer) from public,anon,authenticated;
grant execute on function mutate_widget_cart(uuid,text,text,text,integer) to service_role;

