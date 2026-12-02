create table public.support_cases (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  session_id uuid not null unique references public.chat_sessions(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete set null,
  reason text not null,
  order_reference text,
  status text not null default 'new'
    check (status in ('new', 'in_progress', 'waiting_customer', 'waiting_merchant', 'resolved', 'closed')),
  priority text not null default 'normal'
    check (priority in ('normal', 'high', 'urgent')),
  assigned_to uuid references auth.users(id) on delete set null,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index support_cases_tenant_status_created_idx
  on public.support_cases (tenant_id, status, created_at desc);
create index support_cases_unread_idx
  on public.support_cases (tenant_id, created_at desc)
  where read_at is null and status not in ('resolved', 'closed');

alter table public.support_cases enable row level security;
revoke all on public.support_cases from public, anon, authenticated;
grant select, insert, update on public.support_cases to service_role;

-- Make earlier handoffs visible in the new support queue.
insert into public.support_cases (tenant_id, session_id, contact_id, reason, status, created_at, updated_at)
select tenant_id, id, contact_id, 'Percakapan sebelumnya dialihkan ke CS.', 'new',
       coalesce(ended_at, created_at, now()), coalesce(ended_at, created_at, now())
from public.chat_sessions
where status = 'handoff'
on conflict (session_id) do nothing;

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
begin
  select contact_id into v_contact_id
  from public.chat_sessions
  where id = p_session_id and tenant_id = p_tenant_id and status <> 'closed'
  for update;

  if not found then
    raise exception 'Conversation unavailable' using errcode = '42501';
  end if;

  v_reason := coalesce(nullif(trim(p_reason), ''), 'Pembeli meminta bantuan customer service.');

  insert into public.support_cases (tenant_id, session_id, contact_id, reason)
  values (p_tenant_id, p_session_id, v_contact_id, v_reason)
  on conflict (session_id) do update
  set contact_id = excluded.contact_id,
      reason = excluded.reason,
      status = case when support_cases.status in ('resolved', 'closed') then 'new' else support_cases.status end,
      assigned_to = case when support_cases.status in ('resolved', 'closed') then null else support_cases.assigned_to end,
      read_at = case when support_cases.status in ('resolved', 'closed') then null else support_cases.read_at end,
      resolved_at = case when support_cases.status in ('resolved', 'closed') then null else support_cases.resolved_at end,
      updated_at = now()
  returning * into v_case;

  update public.chat_sessions
  set status = 'handoff', ended_at = coalesce(ended_at, now())
  where id = p_session_id and tenant_id = p_tenant_id;

  return jsonb_build_object(
    'id', v_case.id,
    'status', v_case.status,
    'createdAt', v_case.created_at
  );
end
$function$;

revoke all on function public.create_support_case(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_support_case(uuid, uuid, text) to service_role;

-- A merchant reply moves the ticket to "waiting for customer" and clears its unread state.
create or replace function public.reply_to_conversation(p_actor uuid, p_org uuid, p_session uuid, p_content text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  perms text[];
  mid uuid;
begin
  perform 1 from organizations where id = p_org for update;
  perms := organization_permissions(p_org, p_actor);
  if not ('*' = any(perms) or 'conversations.reply' = any(perms)) then
    raise exception 'Reply permission required' using errcode = '42501';
  end if;
  if length(trim(p_content)) not between 1 and 4000 or p_content is null then
    raise exception 'Invalid message';
  end if;
  perform 1 from chat_sessions where id = p_session and tenant_id = p_org and status <> 'closed' for update;
  if not found then
    raise exception 'Conversation unavailable' using errcode = '42501';
  end if;

  insert into messages(tenant_id, session_id, role, content, author_user_id)
  values (p_org, p_session, 'assistant', trim(p_content), p_actor)
  returning id into mid;

  update chat_sessions set status = 'handoff' where id = p_session and tenant_id = p_org;
  update support_cases
  set status = 'waiting_customer', read_at = now(), updated_at = now()
  where session_id = p_session and tenant_id = p_org and status not in ('resolved', 'closed');

  insert into organization_audit_events(organization_id, actor_id, action, target_id)
  values (p_org, p_actor, 'conversations.reply', p_session::text);
  return jsonb_build_object('id', mid);
end
$function$;
