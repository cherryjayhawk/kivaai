create or replace function public.create_support_case(
  p_tenant_id uuid,
  p_session_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $function$
declare
  v_contact_id uuid;
  v_case public.support_cases;
  v_reason text;
  v_order_reference text;
begin
  select contact_id into v_contact_id
  from public.chat_sessions
  where id = p_session_id and tenant_id = p_tenant_id and status <> 'closed'
  for update;

  if not found then
    raise exception 'Conversation unavailable' using errcode = '42501';
  end if;

  v_reason := coalesce(nullif(trim(p_reason), ''), 'Pembeli meminta bantuan customer service.');
  v_order_reference := substring(v_reason from '(?i)(ORD-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})');

  insert into public.support_cases (tenant_id, session_id, contact_id, reason, order_reference)
  values (p_tenant_id, p_session_id, v_contact_id, v_reason, v_order_reference)
  on conflict (session_id) do update
  set contact_id = excluded.contact_id,
      reason = excluded.reason,
      order_reference = coalesce(excluded.order_reference, support_cases.order_reference),
      status = case when support_cases.status in ('resolved', 'closed') then 'new' else support_cases.status end,
      assigned_to = case when support_cases.status in ('resolved', 'closed') then null else support_cases.assigned_to end,
      read_at = case when support_cases.status in ('resolved', 'closed') then null else support_cases.read_at end,
      resolved_at = case when support_cases.status in ('resolved', 'closed') then null else support_cases.resolved_at end,
      updated_at = now()
  returning * into v_case;

  -- A new case is only queued. Keep the conversation active until a merchant
  -- explicitly claims it from the dashboard.
  if v_case.status = 'new' then
    update public.chat_sessions
    set status = 'active', ended_at = null
    where id = p_session_id and tenant_id = p_tenant_id;
  end if;

  return jsonb_build_object('id', v_case.id, 'status', v_case.status, 'createdAt', v_case.created_at);
end
$function$;

revoke all on function public.create_support_case(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_support_case(uuid, uuid, text) to service_role;
