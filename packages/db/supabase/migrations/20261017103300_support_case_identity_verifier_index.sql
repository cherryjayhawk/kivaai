create index if not exists support_cases_identity_verified_by_idx
  on public.support_cases (identity_verified_by);
