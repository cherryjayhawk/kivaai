-- Merchant-facing privacy disclosure and complaint contact information.
alter table public.tenants
  add column if not exists privacy_policy_url text,
  add column if not exists customer_support_email text,
  add column if not exists customer_support_phone text;

alter table public.tenants
  add constraint tenants_privacy_policy_url_https_check
    check (privacy_policy_url is null or privacy_policy_url ~ '^https://[^[:space:]]+$'),
  add constraint tenants_customer_support_email_check
    check (customer_support_email is null or customer_support_email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$');

-- Structured case purpose allows support staff to handle complaints and privacy
-- requests with the right checks while preserving the existing conversation.
alter table public.support_cases
  add column if not exists case_type text not null default 'general',
  add column if not exists identity_verified_at timestamptz,
  add column if not exists identity_verified_by uuid references auth.users(id) on delete set null,
  add column if not exists resolution_note text;

alter table public.support_cases
  add constraint support_cases_case_type_check
    check (case_type in ('general', 'complaint', 'return_refund', 'order_issue', 'privacy_request'));

create index if not exists support_cases_tenant_type_status_created_idx
  on public.support_cases (tenant_id, case_type, status, created_at desc);

drop function if exists public.create_support_case(uuid, uuid, text);

create function public.create_support_case(
  p_tenant_id uuid,
  p_session_id uuid,
  p_reason text,
  p_case_type text default 'general'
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
  v_case_type text;
begin
  select contact_id into v_contact_id
  from public.chat_sessions
  where id = p_session_id and tenant_id = p_tenant_id and status <> 'closed'
  for update;

  if not found then
    raise exception 'Conversation unavailable' using errcode = '42501';
  end if;

  v_reason := coalesce(nullif(trim(p_reason), ''), 'Pembeli meminta bantuan customer service.');
  v_case_type := coalesce(nullif(trim(p_case_type), ''), 'general');
  if v_case_type not in ('general', 'complaint', 'return_refund', 'order_issue', 'privacy_request') then
    raise exception 'Invalid support case type';
  end if;
  v_order_reference := substring(v_reason from '(?i)(ORD-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})');

  insert into public.support_cases (tenant_id, session_id, contact_id, reason, order_reference, case_type)
  values (p_tenant_id, p_session_id, v_contact_id, v_reason, v_order_reference, v_case_type)
  on conflict (session_id) do update
  set contact_id = excluded.contact_id,
      reason = excluded.reason,
      order_reference = coalesce(excluded.order_reference, support_cases.order_reference),
      case_type = case when support_cases.status in ('new', 'resolved', 'closed') then excluded.case_type else support_cases.case_type end,
      status = case when support_cases.status in ('resolved', 'closed') then 'new' else support_cases.status end,
      assigned_to = case when support_cases.status in ('resolved', 'closed') then null else support_cases.assigned_to end,
      read_at = case when support_cases.status in ('resolved', 'closed') then null else support_cases.read_at end,
      resolved_at = case when support_cases.status in ('resolved', 'closed') then null else support_cases.resolved_at end,
      identity_verified_at = case when support_cases.status in ('resolved', 'closed') then null else support_cases.identity_verified_at end,
      identity_verified_by = case when support_cases.status in ('resolved', 'closed') then null else support_cases.identity_verified_by end,
      resolution_note = case when support_cases.status in ('resolved', 'closed') then null else support_cases.resolution_note end,
      updated_at = now()
  returning * into v_case;

  if v_case.status = 'new' then
    update public.chat_sessions
    set status = 'active', ended_at = null
    where id = p_session_id and tenant_id = p_tenant_id;
  end if;

  return jsonb_build_object(
    'id', v_case.id,
    'status', v_case.status,
    'caseType', v_case.case_type,
    'createdAt', v_case.created_at
  );
end
$function$;

revoke all on function public.create_support_case(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.create_support_case(uuid, uuid, text, text) to service_role;
