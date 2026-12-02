-- ============================================================
-- Migration: 00001_initial_schema
-- Description: Core Phase 1 tables — tenants, contacts,
--              chat_sessions, messages
-- ============================================================

-- Enable required extensions
create extension if not exists "vector" with schema "extensions";
create extension if not exists "uuid-ossp";

-- ────────────────────────────────────────────────────────────
-- Helper: set_tenant_context(uuid)
-- Sets the app.current_tenant config variable for RLS.
-- Must be called within a transaction (is_local = true).
-- ────────────────────────────────────────────────────────────
create or replace function set_tenant_context(tenant_id uuid)
returns void as $$
begin
  perform set_config('app.current_tenant', tenant_id::text, true);
end;
$$ language plpgsql security definer;

-- ────────────────────────────────────────────────────────────
-- Helper: auto-update updated_at on row modification
-- ────────────────────────────────────────────────────────────
create or replace function update_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

-- ────────────────────────────────────────────────────────────
-- Table: tenants
-- ────────────────────────────────────────────────────────────
create table tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique not null,
  api_key_public text unique not null,
  api_key_secret text unique not null,
  allowed_origins text[] not null default '{}',
  plan text not null default 'free'
    check (plan in ('free', 'starter', 'pro', 'enterprise')),
  message_quota int not null default 100,
  messages_used int not null default 0,
  agent_action_quota int not null default 100,
  agent_actions_used int not null default 0,
  midtrans_subscription_id text,
  midtrans_customer_id text,
  is_active boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create trigger tenants_updated_at
  before update on tenants
  for each row execute function update_updated_at();

-- ────────────────────────────────────────────────────────────
-- Table: contacts
-- ────────────────────────────────────────────────────────────
create table contacts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  name text,
  phone text,
  email text,
  source text default 'widget',
  status text default 'new'
    check (status in ('new', 'warm', 'hot', 'cold', 'converted', 'lost')),
  tags text[] default '{}',
  first_seen timestamptz default now(),
  last_seen timestamptz default now(),
  metadata jsonb default '{}',
  unique(tenant_id, session_id)
);

create trigger contacts_updated_at
  before update on contacts
  for each row execute function update_updated_at();

-- ────────────────────────────────────────────────────────────
-- Table: chat_sessions
-- ────────────────────────────────────────────────────────────
create table chat_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  session_token_hash text not null,
  origin text,
  user_agent text,
  ip inet,
  fingerprint text,
  status text default 'active'
    check (status in ('active', 'closed', 'handoff')),
  created_at timestamptz default now(),
  ended_at timestamptz
);

-- ────────────────────────────────────────────────────────────
-- Table: messages
-- ────────────────────────────────────────────────────────────
create table messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id uuid not null references chat_sessions(id) on delete cascade,
  role text not null
    check (role in ('user', 'assistant', 'system', 'tool')),
  content text not null,
  tool_calls jsonb,
  tool_call_id text,
  tokens_input int default 0,
  tokens_output int default 0,
  latency_ms int,
  created_at timestamptz default now()
);
