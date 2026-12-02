create index support_cases_contact_id_idx on public.support_cases (contact_id);
create index support_cases_assigned_to_idx on public.support_cases (assigned_to);

create policy support_cases_service_role_only
  on public.support_cases
  for all
  to service_role
  using (true)
  with check (true);
