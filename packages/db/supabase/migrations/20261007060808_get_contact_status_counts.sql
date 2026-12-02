-- Analytics API contract: count contacts by status within one tenant.
-- Keep this an invoker function and restrict execution to the backend role.
create or replace function public.get_contact_status_counts(p_tenant_id uuid)
returns table (status text, count bigint)
language sql
stable
security invoker
set search_path = ''
as $function$
  select c.status, count(*) as count
  from public.contacts as c
  where c.tenant_id = p_tenant_id
  group by c.status
  order by c.status nulls last;
$function$;

revoke all on function public.get_contact_status_counts(uuid)
  from public, anon, authenticated;
grant execute on function public.get_contact_status_counts(uuid)
  to service_role;
