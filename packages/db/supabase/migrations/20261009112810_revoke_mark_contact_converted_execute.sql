-- Trigger functions do not need to be callable through Supabase RPC.
revoke all on function public.mark_contact_converted_after_payment()
  from public, anon, authenticated, service_role;
