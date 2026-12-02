-- Add indexes for foreign key columns identified by Supabase's database advisor.
create index if not exists idx_carts_contact_id on public.carts (contact_id);
create index if not exists idx_carts_tenant_id on public.carts (tenant_id);
create index if not exists idx_chat_sessions_contact_id on public.chat_sessions (contact_id);
create index if not exists idx_chat_sessions_tenant_id on public.chat_sessions (tenant_id);
create index if not exists idx_messages_author_user_id on public.messages (author_user_id);
create index if not exists idx_messages_session_id on public.messages (session_id);
create index if not exists idx_messages_tenant_id on public.messages (tenant_id);
create index if not exists idx_orders_cart_id on public.orders (cart_id);
create index if not exists idx_orders_contact_id on public.orders (contact_id);
create index if not exists idx_orders_tenant_id on public.orders (tenant_id);
create index if not exists idx_organization_audit_events_actor_id on public.organization_audit_events (actor_id);
create index if not exists idx_organization_audit_events_organization_id on public.organization_audit_events (organization_id);
create index if not exists idx_organization_invitations_invited_by on public.organization_invitations (invited_by);
create index if not exists idx_organizations_owner_id on public.organizations (owner_id);
create index if not exists idx_subscriptions_tenant_id on public.subscriptions (tenant_id);
