# AGENTS.md

> Engineering specification and development guide for Kiva.
> This document is the source of truth for architecture decisions, coding conventions, and operational runbooks.

## Backend Runtime Decision (2026-10-11)

The Go service in `apps/api-go` is the sole active backend for the dashboard and widget. The Hono project in `apps/api` remains in the repository as a legacy reference only. Do not add active routes, client configuration, development tasks, or deployment steps that use Hono.

---

## 1. Repository Structure (Turborepo + Bun)

```
.
├── apps/
│   ├── marketing/          # Astro — static marketing site, blog, landing pages
│   ├── docs/               # Astro + React + shadcn/ui + MDX — documentation & knowledge base
│   ├── dashboard/          # Next.js 16 App Router + shadcn/ui (React Aria base) — tenant admin panel
│   ├── widget/             # SolidJS + Vite — embeddable chat iframe
│   ├── api-go/             # Go — active HTTP API, agent orchestration, webhooks
│   └── api/                # Legacy Hono reference; not used by the application
│
├── packages/
│   ├── ui/                 # Shared UI primitives (if cross-app needed)
│   ├── config/             # Shared ESLint, TS, Tailwind configs
│   ├── types/              # Shared TypeScript schemas and interfaces
│   └── db/                 # Supabase client factories + generated types
│
├── bun.lockb
├── turbo.json
├── package.json
└── README.md
```

### App Boundaries

| App | Responsibility | Must NOT Do |
|-----|---------------|-------------|
| `marketing` | SEO content, pricing page, fee calculator, docs | No auth, no dynamic data fetching at runtime |
| `docs` | Documentation, API reference, integration guides, MDX content | No auth, no tenant data |
| `dashboard` | Tenant onboarding, CRM views, product/doc upload, analytics, billing portal | No LLM inference, no direct Midtrans token generation |
| `widget` | Render chat UI, handle user input, display rich cards, manage iframe lifecycle | No direct DB access, no Supabase admin key, no LLM calls |
| `api-go` | Auth, session management, tool execution, LLM orchestration, Midtrans webhooks, RAG retrieval | No HTML rendering, no client-side state |

### Package Manager

**Bun is the default.** All commands, lockfile, and runtime assumptions use Bun.

- `bun install` — install dependencies
- `bun run <script>` — run package scripts
- `bun.lockb` — lockfile (commit to git)
- `bun --filter <workspace>` — workspace filtering (or use `turbo` for task orchestration)

Turborepo uses Bun as the package manager. Ensure `"packageManager": "bun@<version>"` in root `package.json`.

---

## 2. Tech Stack Lock

| Layer | Technology | Rationale |
|-------|-----------|-----------|
| Package Manager | Bun 1.1+ | Fast install, built-in bundler, runtime, test runner |
| Monorepo | Turborepo + Bun | Remote caching, task orchestration, shared packages |
| Marketing | Astro 5.x | Islands architecture, minimal JS, SEO-first |
| Docs | Astro 5.x + React 19 + shadcn/ui (React Aria) + MDX | Content-heavy docs with interactive React Aria components |
| Dashboard | Next.js 16 App Router + shadcn/ui (React Aria base) + goey-toast | Full-stack React with server components, accessible UI, morphing toast notifications |
| Widget | SolidJS 1.9 + Vite 6 | Fine-grained reactivity, small bundles, fast DX |
| API | Go 1.24+ (`apps/api-go`) | Active API runtime for all widget and dashboard requests |
| Database | Supabase (Postgres 15 + pgvector) | Auth, RLS, real-time, vector search, storage |
| ORM/Query | Supabase JS client + raw SQL for complex joins | Keep it simple; avoid heavy ORM |
| LLM | OpenAI GPT-4o / GPT-4o-mini | Function calling / tool use native support |
| Payments (SaaS) | Midtrans Snap + Core API | Indonesia-native, subscription webhooks |
| Payments (Client→User) | Midtrans Snap (QRIS, E-Wallet, Bank Transfer, CC) | Server-side token, QRIS QR display in chat |
| Validation | Zod | Shared schemas across API and frontend |
| Styling | Tailwind CSS 4.x | Consistent utility-first across apps |
| Dashboard UI | shadcn/ui with React Aria base | Accessible, composable, first-class ARIA support |
| Dashboard Notifications | goey-toast | Morphing toast notifications with organic blob animations |
| Dashboard State | React Server Components + Server Actions + URL state | Prefer server state; Zustand only when client-only state is unavoidable |

---

## 3. Database Schema (Supabase)

### 3.1 Core Tables

All tables MUST have `tenant_id` and RLS policies enforcing `tenant_id = current_setting('app.current_tenant')::uuid`.

```sql
-- Tenants
create table tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique not null,
  api_key_public text unique not null,
  api_key_secret text unique not null,
  allowed_origins text[] not null default '{}',
  plan text not null default 'free' check (plan in ('free','starter','pro','enterprise')),
  message_quota int not null default 100,
  messages_used int not null default 0,
  agent_action_quota int not null default 100,
  agent_actions_used int not null default 0,
  midtrans_subscription_id text,
  midtrans_customer_id text,
  privacy_policy_url text,
  customer_support_email text,
  customer_support_phone text,
  is_active boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Contacts (CRM core)
create table contacts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  name text,
  phone text,
  email text,
  source text default 'widget',
  status text default 'new' check (status in ('new','warm','hot','cold','converted','lost')),
  tags text[] default '{}',
  first_seen timestamptz default now(),
  last_seen timestamptz default now(),
  metadata jsonb default '{}',
  unique(tenant_id, session_id)
);

-- Chat Sessions
create table chat_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  session_token_hash text not null,
  origin text,
  user_agent text,
  ip inet,
  fingerprint text,
  status text default 'active' check (status in ('active','closed','handoff')),
  created_at timestamptz default now(),
  ended_at timestamptz
);

-- Messages
create table messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id uuid not null references chat_sessions(id) on delete cascade,
  role text not null check (role in ('user','assistant','system','tool')),
  content text not null,
  tool_calls jsonb,
  tool_call_id text,
  tokens_input int default 0,
  tokens_output int default 0,
  latency_ms int,
  created_at timestamptz default now()
);

-- Products (commerce)
create table products (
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
  embedding vector(1536),
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique(tenant_id, sku)
);
create index idx_products_tenant_embedding on products using ivfflat (embedding vector_cosine_ops);

-- Documents (RAG corpus)
create table documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  filename text not null,
  storage_path text not null,
  mime_type text,
  chunk_count int default 0,
  is_active boolean default true,
  created_at timestamptz default now()
);

-- Document Chunks (vector search)
create table document_chunks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  document_id uuid not null references documents(id) on delete cascade,
  content text not null,
  embedding vector(1536),
  metadata jsonb default '{}',
  created_at timestamptz default now()
);
create index idx_chunks_tenant_embedding on document_chunks using ivfflat (embedding vector_cosine_ops);

-- Carts
create table carts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  contact_id uuid references contacts(id),
  items jsonb not null default '[]',
  status text default 'active' check (status in ('active','converted','abandoned')),
  expires_at timestamptz default now() + interval '7 days',
  updated_at timestamptz default now()
);

-- Orders (client -> end-user transactions)
create table orders (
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
  status text default 'pending' check (status in ('pending','paid','shipped','delivered','cancelled','refunded','disputed')),
  payment_type text,
  payment_details jsonb,
  shipping_address jsonb,
  items_snapshot jsonb not null,
  metadata jsonb default '{}',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- SaaS Subscriptions (our billing to clients)
create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  plan text not null,
  midtrans_subscription_id text unique,
  status text default 'active' check (status in ('active','paused','cancelled','expired')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Usage Logs (audit + billing)
create table usage_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text,
  resource_type text not null,
  quantity int not null default 1,
  cost_idr decimal(12,2),
  metadata jsonb default '{}',
  created_at timestamptz default now()
);
create index idx_usage_logs_tenant_date on usage_logs(tenant_id, created_at);
```

### 3.2 Row Level Security (RLS) Policy Template

```sql
alter table <table> enable row level security;

create policy tenant_isolation on <table>
for all
to authenticated
using (tenant_id = current_setting('app.current_tenant')::uuid);
```

---

## 4. API Architecture (Go: apps/api-go)

### 4.1 Active backend

The Go server in apps/api-go is the only active API implementation for the dashboard and widget. It is part of the Go workspace in go.work and is started by Turborepo. The Hono project in apps/api is retained for historical reference; do not wire new routes, client URLs, development tasks, or deployment configuration to it.

The server entry point is cmd/server/main.go. It registers HTTP handlers from internal packages and listens on API_GO_PORT, defaulting to port 3002.

- internal/chat: OpenAI agent loop and commerce/support tools
- internal/session and internal/widgetauth: widget session issuance and token verification
- internal/widgetcart, internal/widgetbuyer, internal/widgetpayment, internal/widgetshipping, and internal/widgetchat: widget commerce, delivery, and CS routes
- internal/dashboardauth and internal/dashboard*: dashboard identity, organization, permission checks, and domain routes
- internal/organizations: membership and organization operations
- internal/biteship and internal/biteshipwebhook: shipping provider client and webhook
- internal/postgrest: Supabase PostgREST helpers
- internal/security: HTTP request security

### 4.2 Authentication and tenant scope

- Widget routes authenticate the short-lived session token issued by POST /v1/session.
- Dashboard routes validate the Supabase access token, active organization membership, and required permission before serving a request.
- Tenant and organization IDs must be checked by the Go handler on every database operation. The service-role key stays on the server.
- Provider webhooks are registered explicitly in cmd/server/main.go and must verify provider authenticity and handle duplicate delivery safely.

### 4.3 Chat and tools

The ReAct loop is implemented in internal/chat. It loads persisted conversation history, calls the configured OpenAI model, validates tool arguments, executes Go tool handlers, persists messages, and records usage. Add or change chat tools in internal/chat/tools.go and related domain handlers. Keep order, payment, shipment, and contact facts server-authoritative.

### 4.4 Frontend integration

Dashboard requests use NEXT_PUBLIC_API_URL and default to http://localhost:3002. The widget uses VITE_API_URL or the apiBaseUrl loader parameter and defaults to http://localhost:3002. Both clients must target the Go API. Do not introduce a second backend URL or a Hono fallback.
## 5. Widget Architecture (`apps/widget`)

### 5.1 Embedding Contract

```html
<script 
  src="https://cdn.yourservice.com/widget/v1/widget.js" 
  data-api-key="pk_live_xxx" 
  data-launcher-position="bottom-right"
  data-primary-color="#10b981"
  async 
  defer
></script>
```

Loader script:
1. Reads `data-*` attributes
2. Creates iframe pointing to `https://widget.yourservice.com/?apiKey=xxx`
3. Injects into `<body>` with fixed positioning
4. Handles launcher click via `postMessage`

**Security:**
- SRI hash support: `<script src="..." integrity="sha384-..." crossorigin="anonymous">`
- Nonce parameter in iframe `src` for injection prevention

### 5.2 Iframe Isolation

```html
<iframe 
  src="https://widget.yourservice.com/?apiKey=pk_live_xxx&nonce=abc123"
  sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
  referrerpolicy="strict-origin-when-cross-origin"
  loading="lazy"
></iframe>
```

### 5.3 Iframe App Structure

```
apps/widget/src/
├── main.tsx
├── App.tsx
├── components/
│   ├── Launcher.tsx
│   ├── ChatWindow.tsx
│   ├── MessageList.tsx
│   ├── MessageBubble.tsx
│   ├── ProductCard.tsx
│   ├── CartSummary.tsx
│   ├── QRISDisplay.tsx
│   ├── QuickReplies.tsx
│   ├── TypingIndicator.tsx
│   └── HandoffBanner.tsx
├── stores/
│   ├── session.ts
│   ├── messages.ts
│   ├── cart.ts
│   └── payment.ts
├── api/
│   └── client.ts
└── types/
    └── index.ts
```

### 5.4 QRIS Payment Flow

```
User: "Checkout pakai QRIS"

Agent -> Go checkout handler validates cart and shipping quote
  -> creates the Midtrans QRIS payment and returns order/payment details

Widget -> Go API checkout and QRIS routes call Midtrans Core API
  -> Go API returns QR and payment state to the widget

Widget renders QRISDisplay:
  ┌─────────────────────────────┐
  │  Scan QRIS untuk bayar      │
  │  Rp 150.000                 │
  │  ┌─────────────────────┐   │
  │  │  [QR CODE IMAGE]    │   │
  │  └─────────────────────┘   │
  │  [Download QR] [Salin URL] │
  │  Status: Menunggu          │
  └─────────────────────────────┘

Widget polls /v1/qris/status every 3s
  -> settlement: success, clear cart, show tracking
  -> expire: gray QR, retry button
```

**QRISDisplay States:**

| State | UI | Action |
|-------|-----|--------|
| `loading` | Skeleton | Fetching QR |
| `pending` | QR + countdown | Polling every 3s |
| `settlement` | Success + details | Stop polling |
| `expire` | Grayed QR + retry | Stop polling |
| `error` | Error message | Log to Sentry |

### 5.5 Host Page Communication (Outbound Only)

```typescript
// Widget emits
window.parent.postMessage({
  type: 'WIDGET_EVENT',
  event: 'LEAD_CAPTURED',
  payload: { contactId: '...' },
  origin: 'https://widget.yourservice.com'
}, '*');

// Host listens
window.addEventListener('message', (e) => {
  if (e.origin !== 'https://widget.yourservice.com') return;
  if (e.data.event === 'ORDER_COMPLETED') {
    gtag('event', 'purchase', { transaction_id: e.data.payload.orderId });
  }
});
```

---

## 6. Dashboard Architecture (`apps/dashboard`)

### 6.1 Next.js 16 App Router + Proxy

Next.js 16 renames Middleware to **Proxy** (`proxy.ts`).

```typescript
// apps/dashboard/proxy.ts
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

export function proxy(request: NextRequest) {
  const token = request.cookies.get('sb-auth-token')?.value
  const isAuthRoute = request.nextUrl.pathname.startsWith('/login')
  const isProtectedRoute = request.nextUrl.pathname.startsWith('/dashboard')

  if (isProtectedRoute && !token) {
    return NextResponse.redirect(new URL('/login', request.url))
  }

  if (isAuthRoute && token) {
    return NextResponse.redirect(new URL('/dashboard', request.url))
  }

  const response = NextResponse.next()
  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')

  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api).*)'],
}
```

**Rules:**
- Only ONE `proxy.ts` per project. Import modular logic into it.
- Proxy is NOT for slow data fetching. Use Server Components.
- Proxy is for: auth redirects, headers, A/B routing, simple rewrites.

### 6.2 Dashboard App Structure

```
apps/dashboard/
├── proxy.ts
├── next.config.ts
├── app/
│   ├── layout.tsx              # Root layout with GooeyToaster
│   ├── page.tsx                # Redirect to /dashboard or /login
│   ├── login/
│   │   └── page.tsx
│   ├── dashboard/
│   │   ├── layout.tsx          # Dashboard shell: sidebar, nav
│   │   ├── page.tsx            # Overview
│   │   ├── contacts/
│   │   │   ├── page.tsx        # CRM list (Server Component)
│   │   │   └── [id]/
│   │   │       └── page.tsx    # Contact detail
│   │   ├── conversations/
│   │   │   └── page.tsx        # Real-time monitor
│   │   ├── products/
│   │   │   ├── page.tsx
│   │   │   └── import/
│   │   │       └── page.tsx
│   │   ├── documents/
│   │   │   └── page.tsx
│   │   ├── analytics/
│   │   │   └── page.tsx
│   │   ├── billing/
│   │   │   └── page.tsx
│   │   ├── payments/
│   │   │   └── orders/
│   │   │       └── page.tsx
│   │   └── settings/
│   │       ├── page.tsx
│   │       ├── security/
│   │       │   └── page.tsx
│   │       └── team/
│   │           └── page.tsx
│   └── api/
│       └── webhooks/
│           └── midtrans/
│               └── route.ts
├── components/
│   ├── ui/                     # shadcn/ui (React Aria base)
│   │   ├── button.tsx
│   │   ├── dialog.tsx
│   │   ├── table.tsx
│   │   ├── tabs.tsx
│   │   └── goey-toaster.tsx    # goey-toast wrapper
│   ├── layout/
│   │   ├── Sidebar.tsx
│   │   ├── TopNav.tsx
│   │   └── TenantSwitcher.tsx
│   ├── contacts/
│   │   ├── ContactTable.tsx
│   │   ├── ContactFilters.tsx
│   │   └── ContactTimeline.tsx
│   ├── products/
│   │   ├── ProductGrid.tsx
│   │   └── ProductImportForm.tsx
│   └── analytics/
│       ├── RevenueChart.tsx
│       └── LeadFunnel.tsx
├── lib/
│   ├── supabase/
│   │   ├── client.ts           # Browser client
│   │   └── server.ts           # Server client
│   ├── actions/                # Server Actions
│   │   ├── contacts.ts
│   │   ├── products.ts
│   │   ├── documents.ts
│   │   └── billing.ts
│   ├── hooks/
│   │   ├── useTenant.ts
│   │   ├── useRealtime.ts
│   │   └── useToast.ts
│   └── utils.ts
├── stores/
│   └── (empty by default)      # Zustand ONLY if unavoidable
├── public/
└── types/
    └── index.ts
```

### 6.3 Server Components First

| Pattern | When to Use | Example |
|---------|-------------|---------|
| **Server Component** | Default. Data fetching, static rendering. | `app/dashboard/contacts/page.tsx` |
| **Server Action** | Form submissions, mutations. | `createContact(formData)` |
| **Client Component** | Interactivity, browser APIs, hooks. | `ContactTable.tsx` with sorting |
| **Zustand** | ONLY when client-only shared state is unavoidable. | Complex multi-step wizard |

**Example: Server Component + Server Action**

```typescript
// app/dashboard/contacts/page.tsx
import { ContactTable } from '@/components/contacts/ContactTable'
import { getContacts } from '@/lib/actions/contacts'

export default async function ContactsPage({
  searchParams,
}: {
  searchParams: { status?: string; search?: string; page?: string }
}) {
  const { contacts, total } = await getContacts({
    status: searchParams.status,
    search: searchParams.search,
    page: Number(searchParams.page) || 1,
  })

  return (
    <div>
      <h1>Kontak</h1>
      <ContactTable contacts={contacts} total={total} />
    </div>
  )
}

// lib/actions/contacts.ts
'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { contactSchema } from '@repo/types'

export async function createContact(formData: FormData) {
  const supabase = await createClient()
  const data = contactSchema.parse({
    name: formData.get('name'),
    phone: formData.get('phone'),
    email: formData.get('email'),
  })
  const { error } = await supabase.from('contacts').insert(data)
  if (error) throw new Error(error.message)
  revalidatePath('/dashboard/contacts')
  return { success: true, message: 'Kontak berhasil ditambahkan' }
}
```

### 6.4 goey-toast Integration

**Installation:**
```bash
bunx shadcn@latest add https://goey-toast.vercel.app/r/goey-toaster.json
```

**Layout setup:**

```typescript
// app/layout.tsx
import { GooeyToaster } from '@/components/ui/goey-toaster'

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id">
      <body>
        {children}
        <GooeyToaster position="bottom-right" />
      </body>
    </html>
  )
}
```

**Triggering from Client Components:**

```typescript
'use client'

import { gooeyToast } from '@/components/ui/goey-toaster'

export function ContactForm() {
  async function handleSubmit(formData: FormData) {
    const result = await createContact(formData)
    if (result.success) {
      gooeyToast.success('Kontak berhasil ditambahkan!', {
        description: 'Data telah tersimpan di CRM.',
      })
    } else {
      gooeyToast.error('Gagal menambahkan kontak', {
        description: result.message,
      })
    }
  }
  return <form action={handleSubmit}>...</form>
}
```

**Promise toasts:**

```typescript
gooeyToast.promise(importProducts(file), {
  loading: 'Mengimpor produk...',
  success: '50 produk berhasil diimpor',
  error: 'Gagal mengimpor produk',
  description: {
    success: 'Semua produk telah tersimpan.',
    error: 'Silakan periksa format CSV Anda.',
  },
})
```

### 6.5 shadcn/ui with React Aria Base

Initialize with:
```bash
bunx shadcn@latest init --base aria
```

Add components:
```bash
bunx shadcn@latest add button dialog table tabs
```

**Benefits:**
- First-class ARIA support
- Built-in accessibility (focus management, keyboard nav, screen readers)
- Unstyled primitives with full Tailwind control
- All 8 shadcn styles supported

### 6.6 Supabase Client Pattern

```typescript
// lib/supabase/server.ts
import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

export async function createClient() {
  const cookieStore = await cookies()
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          )
        },
      },
    }
  )
}

// lib/supabase/client.ts
import { createBrowserClient } from '@supabase/ssr'

export const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)
```

### 6.7 Realtime with Supabase

```typescript
'use client'

import { useEffect } from 'react'
import { supabase } from '@/lib/supabase/client'
import { useQueryClient } from '@tanstack/react-query'
import { gooeyToast } from '@/components/ui/goey-toaster'

export function useRealtimeContacts(tenantId: string) {
  const queryClient = useQueryClient()

  useEffect(() => {
    const channel = supabase
      .channel('contacts')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'contacts',
          filter: `tenant_id=eq.${tenantId}`,
        },
        (payload) => {
          queryClient.invalidateQueries({ queryKey: ['contacts', tenantId] })
          gooeyToast.info('Kontak baru!', {
            description: payload.new.name || 'Pengunjung baru terdeteksi',
          })
        }
      )
      .subscribe()

    return () => { supabase.removeChannel(channel) }
  }, [tenantId, queryClient])
}
```

---

## 7. Docs Architecture (`apps/docs`)

```
apps/docs/
├── src/
│   ├── content/
│   │   ├── docs/
│   │   │   ├── getting-started/
│   │   │   ├── api/
│   │   │   ├── guides/
│   │   │   ├── payments/
│   │   │   │   └── qris-checkout.mdx
│   │   │   └── changelog.mdx
│   │   └── config.ts
│   ├── components/
│   │   ├── CodeBlock.tsx
│   │   ├── EndpointCard.tsx
│   │   ├── Tabs.tsx
│   │   ├── QRISDemo.tsx
│   │   └── Callout.tsx
│   ├── layouts/
│   │   └── DocsLayout.astro
│   └── pages/
│       ├── index.astro
│       └── [...slug].astro
├── astro.config.mjs
├── tailwind.config.ts
└── components.json           # shadcn/ui config (React Aria base)
```

---

## 8. Payment Architecture

### 8.1 Payment Methods (Client -> End-User)

| Method | Midtrans Type | Widget UX | Best For |
|--------|--------------|-----------|----------|
| **QRIS** | `qris` | QR code in chat, scan with any app | Indonesia default, universal |
| **E-Wallet** | `gopay`, `shopeepay` | Deeplink / QR | Speed, young demographics |
| **Bank Transfer** | `bank_transfer` | Virtual account number | B2B, high-value |
| **Credit Card** | `credit_card` | Redirect to 3DS | International |
| **COD** | `cstore` | Payment code | Rural, unbanked |

### 8.2 QRIS Checkout Flow

```
User: "Checkout pakai QRIS"

Agent -> Go checkout handler validates cart and shipping quote -> Midtrans Core API /v2/charge
  -> { payment_type: "qris", transaction_details: {...} }

Midtrans returns:
  {
    status_code: "201",
    transaction_status: "pending",
    actions: [{ name: "generate-qr-code", url: "..." }],
    expiry_time: "2026-06-04T19:53:00+07:00"
  }

Go API returns the QR image and payment state to the widget

Widget displays QRISDisplay with countdown timer

Widget polls /v1/qris/status every 3s
  -> settlement: success, clear cart, show tracking
  -> expire: retry CTA
```

### 8.3 QRIS API Endpoints

```typescript
// POST /v1/checkout
// Body: { paymentType: 'qris' | 'gopay' | 'bank_transfer' | ... }

// POST /v1/qris/generate
// Body: { orderId: string }
// Returns: { qrBase64: string, expiryTime: string, status: string }

// GET /v1/qris/status?order_id=<order_id>
// Rate limit: 1 req / 3s per order_id
```

### 8.4 SaaS Billing (Client -> Us)

```
Dashboard -> Go API /v1/dashboard/billing/checkout
  -> Go API creates Midtrans Snap token (server-side only)
  -> Dashboard opens Midtrans payment UI
  -> User pays
  -> Midtrans webhook -> Go API /v1/webhooks/midtrans/saas
  -> Go API verifies signature and updates subscriptions
```

---

## 9. Security Model

### 9.1 Threat Mitigations

| Threat | Mitigation |
|--------|-----------|
| Stolen API key reused | Origin validation on `/v1/session` |
| JWT theft | Short-lived (1h), `sessionStorage`, fingerprint binding |
| JWT replay | Fingerprint hash in JWT claim |
| Cross-tenant access | RLS on every table, `SET LOCAL app.current_tenant` |
| Prompt injection | System guardrails, Zod validation, no raw SQL from LLM |
| Tool call abuse | Max 5 calls/turn, 20 turns/session |
| Cart tampering | `price_at_add` snapshot, validate at checkout |
| Order isolation | `tenant_id` on every query, order ID encodes tenant |
| QRIS fraud | Only trust Midtrans webhook + API poll |
| Webhook spoofing | Verify Midtrans signature, idempotent handler |
| File upload abuse | Restrict types, 10MB max, tenant-prefixed paths |
| DDoS | Cloudflare, per-IP rate limits, per-tenant quotas |
| Sensitive data in logs | Mask PII, payment details |

### 9.2 Cart Validation

```typescript
async function validateCart(cartId: string, tenantId: string) {
  const cart = await db.carts.findOne({ id: cartId, tenant_id: tenantId });
  let total = 0;
  for (const item of cart.items) {
    const product = await db.products.findOne({ id: item.product_id, tenant_id: tenantId });
    if (!product || !product.is_active) throw new Error('Product not found');
    const priceDiff = Math.abs(product.price - item.price_at_add) / product.price;
    if (priceDiff > 0.01) throw new Error('Price mismatch');
    if (product.stock_quantity < item.qty) throw new Error('Insufficient stock');
    total += product.price * item.qty;
  }
  if (total <= 0 || total > 100_000_000) throw new Error('Invalid amount');
  return { items: cart.items, total };
}
```

### 9.3 Order ID Encoding

```typescript
function generateOrderId(tenantSlug: string): string {
  return `ORD-${tenantSlug.slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
}
// Example: ORD-somethinc-a1b2c3d4
```

### 9.4 Idempotency

```typescript
async function handleWebhook(payload: MidtransWebhookPayload) {
  const key = `webhook:${payload.transaction_id}`;
  const isNew = await redis.set(key, '1', 'EX', 86400, 'NX');
  if (!isNew) return { status: 'already_processed' };
  // Process payment...
}
```

### 9.5 CORS Policy

```typescript
export const strictCors = cors({
  origin: (origin, c) => {
    if (origin === 'https://widget.yourservice.com') return origin;
    if (origin === 'https://dashboard.yourservice.com') return origin;
    if (origin === 'https://yourservice.com') return origin;
    if (origin === 'https://docs.yourservice.com') return origin;
    return null;
  },
  allowMethods: ['POST', 'GET', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
  maxAge: 600,
});
```

### 9.6 CSP — Widget Iframe

```
Content-Security-Policy:
  default-src 'self';
  script-src 'self' 'unsafe-inline' https://cdn.yourservice.com;
  style-src 'self' 'unsafe-inline';
  connect-src 'self' https://api.yourservice.com https://app.midtrans.com;
  frame-src 'self' https://app.midtrans.com;
  img-src 'self' https://cdn.yourservice.com https://*.supabase.co blob: data:;
  font-src 'self';
  object-src 'none';
  base-uri 'none';
  form-action 'self' https://app.midtrans.com;
```

---

## 10. Usage & Cost Controls

### 10.1 Quotas

| Resource | Free | Starter | Pro | Enterprise |
|----------|------|---------|-----|------------|
| Chat messages/month | 100 | 2,000 | 10,000 | Unlimited |
| Agent actions/month | 50 | 2,000 | 15,000 | Unlimited |
| Products | 0 | 50 | 500 | Unlimited |
| Documents | 1 | 10 | 100 | Unlimited |
| Storage | 100MB | 1GB | 10GB | Custom |
| Team members | 1 | 3 | 10 | Unlimited |
| QRIS transactions | 0 | 100 | 1,000 | Unlimited |

### 10.2 Enforcement
- Real-time: Redis counters
- Daily sync to `usage_logs`
- Hard stop: 402 Payment Required
- Soft warning: `X-Quota-Remaining` at 80%

---

## 11. Development Workflow

### 11.1 turbo.json

```json
{
  "$schema": "https://turbo.build/schema.json",
  "globalDependencies": [".env"],
  "pipeline": {
    "build": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**", ".astro/**", ".next/**"]
    },
    "lint": {},
    "type-check": { "dependsOn": ["^build"] },
    "dev": { "cache": false, "persistent": true },
    "db:generate": { "cache": false },
    "db:migrate": { "cache": false }
  }
}
```

### 11.2 Environment Variables

```bash
# Root .env, consumed by apps/api-go
API_GO_PORT=3002
SUPABASE_URL=https://xxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=xxx
SUPABASE_ANON_KEY=xxx
OPENAI_API_KEY=sk-xxx
MIDTRANS_SERVER_KEY=SB-Mid-server-xxx
MIDTRANS_CLIENT_KEY=SB-Mid-client-xxx
MIDTRANS_MERCHANT_ID=Gxxx
UPSTASH_REDIS_REST_URL=https://your-redis.upstash.io
UPSTASH_REDIS_REST_TOKEN=xxx
# Optional; proxy CIDRs only. Loopback is trusted automatically for local tunnels.
TRUSTED_PROXY_CIDRS=203.0.113.10/32
JWT_SECRET=supersecret-at-least-32-chars
WIDGET_BASE_URL=https://widget.yourservice.com
DASHBOARD_BASE_URL=https://dashboard.yourservice.com
MARKETING_BASE_URL=https://yourservice.com
DOCS_BASE_URL=https://docs.yourservice.com

# Dashboard environment
NEXT_PUBLIC_SUPABASE_URL=https://xxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=xxx
NEXT_PUBLIC_API_URL=http://localhost:3002

# Widget environment
VITE_API_URL=http://localhost:3002

# apps/docs/.env
PUBLIC_API_BASE_URL=https://api.yourservice.com
```

**Rule:** `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY`, and `MIDTRANS_SERVER_KEY` are used only by the Go API and never sent to the dashboard or widget.

The session, chat, and Biteship widget rate limiters require the Upstash REST credentials. Current limits are 5 session creations per source IP, 20 chat messages per session, 60 area searches per session, and 10 shipping-rate lookups per session per minute. If Redis is missing or unavailable, those endpoints return `503` rather than accepting unbounded traffic. Set `TRUSTED_PROXY_CIDRS` only to networks for reverse proxies that set `X-Forwarded-For`; requests from other peers are keyed by their socket address.

### 11.3 Commands

```bash
bun install
bun run db:generate-types
bun run dev              # All apps
bun run dev:api           # Go API only
bun --filter dashboard dev
bun --filter widget dev
bun --filter marketing dev
bun --filter docs dev
bun run build
bun run lint
bun run type-check
```

---

## 12. Coding Conventions

### 12.1 TypeScript v7
- Strict mode enabled
- No `any`: use `unknown` + Zod
- Named exports preferred

### 12.2 Naming
- Files: kebab-case (utilities), PascalCase (components)
- DB columns: snake_case
- TS variables: camelCase
- API routes: kebab-case

### 12.3 Error Handling
- API: `HTTPException` with structured JSON
- Dashboard: goey-toast for users, Sentry for logs
- Widget: Indonesian messages, Sentry for logs
- Never expose stack traces or SQL errors

### 12.4 Indonesian Language
- Widget: Bahasa Indonesia conversational
- Dashboard: ID default, EN toggle optional
- LLM prompt: Indonesian with English loanwords
- Errors: *"Maaf, terjadi kesalahan. Coba lagi nanti."*
- Payment copy:
  - *"Scan QRIS dengan aplikasi GoPay, OVO, DANA, atau bank kamu"*
  - *"Pembayaran berhasil! Pesanan sedang diproses"*
  - *"QRIS expired. Buat pembayaran baru?"*

### 12.5 Dashboard Patterns

**Server Component:**
```typescript
// app/dashboard/contacts/page.tsx
import { getContacts } from '@/lib/actions/contacts'

export default async function ContactsPage({ searchParams }) {
  const { contacts } = await getContacts({ page: Number(searchParams.page) || 1 })
  return <ContactTable contacts={contacts} />
}
```

**Client Component:**
```typescript
'use client'
import { useState } from 'react'
import { gooeyToast } from '@/components/ui/goey-toaster'
```

**Server Action:**
```typescript
// lib/actions/contacts.ts
'use server'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'

export async function createContact(formData: FormData) {
  const supabase = await createClient()
  // ... validate, insert, revalidate
}
```

---

## 13. Integration Checklist

| Integration | Test Case |
|-------------|-----------|
| Supabase Auth | Sign up -> RLS blocks cross-tenant data |
| OpenAI Function Calling | "Cari serum" -> calls `searchProducts` -> returns cards |
| Midtrans Snap (SaaS) | Upgrade plan -> payment success -> tenant plan updated |
| Midtrans Core API (QRIS) | Checkout -> QR displayed -> scan -> settlement -> order confirmed |
| Midtrans Core API (E-Wallet) | Checkout -> redirect to GoPay -> payment -> return |
| Midtrans Core API (Bank Transfer) | Checkout -> VA number -> transfer -> webhook |
| Midtrans Subscription | Change plan -> prorated billing -> feature unlock |
| Supabase Storage | Upload PDF -> chunks inserted -> vector search works |
| pgvector | Semantic query returns relevant products |
| WhatsApp Business API | "CS akan menghubungi" sent via WhatsApp |
| Runtime | `bun run dev` starts the Go API and frontend apps; Go API code lives in `apps/api-go`. |

---

## 14. Operational Runbooks

### 14.1 Adding a New Tool
1. Define Zod schema in `packages/types/src/tools.ts`
2. Implement the handler in `apps/api-go/internal/chat/tools.go` or its domain package
3. Register the tool in `apps/api-go/internal/chat/tools.go`
4. Update LLM system prompt if needed
5. Add widget UI component if rich data
6. Write unit test with `bun test`

### 14.2 Adding a New Payment Method
1. Add to `PaymentMethod` enum in `packages/types/src/payments.ts`
2. Implement charge logic in `apps/api-go/internal/widgetpayment/`
3. Add widget UI component for display
4. Add polling endpoint if needed
5. Update dashboard `Payments/Orders.tsx`
6. Update docs

### 14.3 Deploying a New Tenant
1. Insert into `tenants` table
2. Generate `api_key_public` and `api_key_secret`
3. Set `allowed_origins`
4. Send onboarding email with embed snippet + SRI hash

### 14.4 Security Incident (Key Abuse)
1. Query `chat_sessions` for anomalous origins
2. Check `usage_logs` for spikes from unknown IPs
3. Rotate `api_key_public`
4. Add old key to Redis blocklist
5. Invalidate JWTs via Redis or wait for expiry
6. Notify tenant admins

### 14.5 QRIS Payment Failure
1. Check `orders` table for `order_id` and status
2. Query Midtrans Core API directly
3. Check `webhook_logs` for missed webhooks
4. Reconcile manually if needed
5. Log in `audit_logs`

### 14.6 Adding a Docs Page
1. Create `.mdx` in `apps/docs/src/content/docs/<category>/`
2. Add frontmatter (title, description, category)
3. Use shadcn components for interactive elements
4. Run `bun --filter docs dev` to preview
5. Commit. Astro builds static output on deploy.

---

*Last updated: 2026-06-04*
*Owner: Engineering Team*
*Package Manager: Bun*
*Primary Payment Method: QRIS*
