-- ============================================================
-- Migration: 00003_commerce_tables
-- Description: Phase 5-10 tables — products, documents,
--              document_chunks, carts, orders, subscriptions,
--              usage_logs
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- Table: products (commerce)
-- ────────────────────────────────────────────────────────────
create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  sku text not null,
  name text not null,
  description text,
  price decimal(12,2) not null,
  compare_at_price decimal(12,2),
  category text,
  attributes jsonb default '{}',
  stock_quantity int not null default 0,
  images text[],
  is_active boolean default true,
  embedding extensions.vector(1536),
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique(tenant_id, sku)
);

create index if not exists idx_products_tenant_embedding
  on products using hnsw (embedding extensions.vector_cosine_ops);

create trigger products_updated_at
  before update on products
  for each row execute function update_updated_at();

-- ────────────────────────────────────────────────────────────
-- Table: documents (RAG corpus)
-- ────────────────────────────────────────────────────────────
create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  filename text not null,
  storage_path text not null,
  mime_type text,
  chunk_count int default 0,
  is_active boolean default true,
  created_at timestamptz default now()
);

-- ────────────────────────────────────────────────────────────
-- Table: document_chunks (vector search)
-- ────────────────────────────────────────────────────────────
create table if not exists document_chunks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  document_id uuid not null references documents(id) on delete cascade,
  content text not null,
  embedding extensions.vector(1536),
  metadata jsonb default '{}',
  created_at timestamptz default now()
);

create index if not exists idx_chunks_tenant_embedding
  on document_chunks using hnsw (embedding extensions.vector_cosine_ops);

-- ────────────────────────────────────────────────────────────
-- Table: carts
-- ────────────────────────────────────────────────────────────
create table if not exists carts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  contact_id uuid references contacts(id),
  items jsonb not null default '[]',
  status text default 'active'
    check (status in ('active', 'converted', 'abandoned')),
  expires_at timestamptz default now() + interval '7 days',
  updated_at timestamptz default now()
);

create trigger carts_updated_at
  before update on carts
  for each row execute function update_updated_at();

-- ────────────────────────────────────────────────────────────
-- Table: orders
-- ────────────────────────────────────────────────────────────
create table if not exists orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  contact_id uuid references contacts(id),
  cart_id uuid references carts(id),
  midtrans_order_id text unique,
  midtrans_transaction_id text,
  midtrans_transaction_status text,
  amount decimal(12,2) not null,
  original_amount decimal(12,2),
  discount_amount decimal(12,2) default 0,
  status text default 'pending'
    check (status in ('pending', 'paid', 'shipped', 'delivered', 'cancelled', 'refunded', 'disputed')),
  payment_type text,
  payment_details jsonb,
  shipping_address jsonb,
  items_snapshot jsonb not null,
  metadata jsonb default '{}',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create trigger orders_updated_at
  before update on orders
  for each row execute function update_updated_at();

-- ────────────────────────────────────────────────────────────
-- Table: subscriptions (SaaS billing)
-- ────────────────────────────────────────────────────────────
create table if not exists subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  plan text not null,
  midtrans_subscription_id text unique,
  status text default 'active'
    check (status in ('active', 'paused', 'cancelled', 'expired')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create trigger subscriptions_updated_at
  before update on subscriptions
  for each row execute function update_updated_at();

-- ────────────────────────────────────────────────────────────
-- Table: usage_logs (audit + billing)
-- ────────────────────────────────────────────────────────────
create table if not exists usage_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text,
  resource_type text not null,
  quantity int not null default 1,
  cost_idr decimal(12,2),
  metadata jsonb default '{}',
  created_at timestamptz default now()
);

create index if not exists idx_usage_logs_tenant_date
  on usage_logs(tenant_id, created_at);

-- ────────────────────────────────────────────────────────────
-- RLS Policies for new tables
-- ────────────────────────────────────────────────────────────
alter table products enable row level security;
create policy tenant_isolation_products on products
  for all to authenticated
  using (tenant_id = current_setting('app.current_tenant')::uuid);

alter table documents enable row level security;
create policy tenant_isolation_documents on documents
  for all to authenticated
  using (tenant_id = current_setting('app.current_tenant')::uuid);

alter table document_chunks enable row level security;
create policy tenant_isolation_document_chunks on document_chunks
  for all to authenticated
  using (tenant_id = current_setting('app.current_tenant')::uuid);

alter table carts enable row level security;
create policy tenant_isolation_carts on carts
  for all to authenticated
  using (tenant_id = current_setting('app.current_tenant')::uuid);

alter table orders enable row level security;
create policy tenant_isolation_orders on orders
  for all to authenticated
  using (tenant_id = current_setting('app.current_tenant')::uuid);

alter table subscriptions enable row level security;
create policy tenant_isolation_subscriptions on subscriptions
  for all to authenticated
  using (tenant_id = current_setting('app.current_tenant')::uuid);

alter table usage_logs enable row level security;
create policy tenant_isolation_usage_logs on usage_logs
  for all to authenticated
  using (tenant_id = current_setting('app.current_tenant')::uuid);
