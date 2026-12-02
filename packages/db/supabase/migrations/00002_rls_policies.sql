-- ============================================================
-- Migration: 00002_rls_policies
-- Description: Row Level Security policies for tenant isolation
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- Tenants table: service-role only (no tenant_id self-ref)
-- We don't enable RLS on tenants since it's the root table.
-- Access is controlled at the API layer.
-- ────────────────────────────────────────────────────────────

-- ────────────────────────────────────────────────────────────
-- Contacts: tenant isolation
-- ────────────────────────────────────────────────────────────
alter table contacts enable row level security;

create policy tenant_isolation_contacts on contacts
  for all
  to authenticated
  using (tenant_id = current_setting('app.current_tenant', true)::uuid);

-- ────────────────────────────────────────────────────────────
-- Chat Sessions: tenant isolation
-- ────────────────────────────────────────────────────────────
alter table chat_sessions enable row level security;

create policy tenant_isolation_chat_sessions on chat_sessions
  for all
  to authenticated
  using (tenant_id = current_setting('app.current_tenant', true)::uuid);

-- ────────────────────────────────────────────────────────────
-- Messages: tenant isolation
-- ────────────────────────────────────────────────────────────
alter table messages enable row level security;

create policy tenant_isolation_messages on messages
  for all
  to authenticated
  using (tenant_id = current_setting('app.current_tenant', true)::uuid);
