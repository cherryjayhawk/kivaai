# Kiva — AI Sales Agent with Built-In Conversational CRM

> **Bukan cuma chatbot yang jawab pertanyaan. Ini agen penjualan AI yang benar-benar jualan — ambil pesanan, cek stok, proses pembayaran QRIS — sambil merekam setiap lead di CRM.**  
> *(Not just a chatbot that answers questions. This is an AI sales agent that actually sells — takes orders, checks stock, processes QRIS payments — while recording every lead in the CRM.)*

---

## Naming Philosophy

**Kiva** is inspired by **Kvasir**, the Norse god of wisdom born from the collective knowledge of all gods. Just as Kvasir traveled the Nine Worlds sharing insight with anyone who sought it, Kiva is born from a business's documents and products — sharing that knowledge to guide every customer to the right purchase.

The name is short, warm, and natural on the Indonesian tongue. Easy to say, easy to remember, and easy to trust.

---

## Identity

Kiva is an **embeddable AI Sales Agent** for Indonesian businesses that operate their own websites. The agent conducts natural conversations with visitors, handles the complete sales cycle from product discovery to QRIS payment, and automatically builds a **CRM database** of every contact, conversation, and intent.

**CRM is the foundation.** Every interaction is captured as a lead, scored, and stored. Conversation history, contact profiles, and handoff queues are table stakes.

**Agentic commerce is the core.** What makes Kiva different from generic chat widgets is that the agent doesn't just collect names and emails — it **executes**. It searches catalogs, checks real-time inventory, manages carts, processes QRIS payments, and tracks orders. It is a sales associate, not a sign-up form.

**Tagline:** *Agen penjualan AI yang kerja 24 jam. CRM tercatat otomatis.*

---

## The Problem

Indonesian businesses are leaving marketplaces (Tokopedia, Shopee) to build their own DTC channels. They lose three things overnight:

1. **Instant customer service** — marketplace chat was handled by platform infrastructure.
2. **Transaction execution** — add-to-cart, checkout, and payment were native to the platform.
3. **Customer data** — they no longer own the relationship.

Existing solutions only solve fragments:
- **Live chat tools** capture conversations but cannot take orders.
- **Chatbot builders** answer FAQs but stop at lead collection.
- **CRM platforms** store contacts but don't talk to customers.
- **E-commerce widgets** are passive — they wait for the customer to click, not guide them.

Businesses need a **single conversational layer** that can both **nurture the relationship (CRM)** and **close the transaction (Agent)**.

---

## The Solution

One embeddable agent that does both:

### A. Conversational CRM (The Foundation — Always On)

Every client gets a full CRM backend because every conversation is a business record:

| Capability | What It Does |
|------------|--------------|
| **Lead Capture** | Collects name, phone, email, and intent through dialogue. No forms. |
| **Lead Qualification** | Asks scoring questions. Tags contacts (hot/warm/cold). |
| **Contact Profiles** | Persistent records with conversation history, source, and status. |
| **Conversation Archive** | Full transcript search and filtering. |
| **Human Handoff** | Escalates qualified leads to WhatsApp, Telegram, or dashboard queue. |
| **Analytics** | Lead volume, qualification funnel, resolution rates, popular questions. |

### B. Agentic Commerce (The Core — The Differentiator)

For businesses with products, the same agent becomes a **closing machine**:

| Capability | What It Does |
|------------|--------------|
| **Catalog Browse** | Searches products by keyword, category, attribute, or concern. |
| **Stock Check** | Validates real-time inventory before recommending. |
| **Recommend** | Personalizes suggestions using RAG-trained product knowledge. |
| **Compare** | Explains differences between products in natural language. |
| **Add to Cart** | Manages cart inline — add, remove, change quantity. |
| **Checkout (QRIS)** | Generates QRIS code in chat. User scans with GoPay, OVO, DANA, or any banking app. |
| **Checkout (Alternatives)** | E-Wallet deeplink, bank transfer virtual account, credit card, COD. |
| **Order Tracking** | Looks up order status and shipment updates. |

**The CRM captures the journey. The Agent closes the sale.** Both run from the same conversation. A visitor asking *"Moisturizer apa yang cocok untuk kulit berminyak?"* gets a recommendation, adds to cart, pays via QRIS — and their full profile is saved in the CRM for future retargeting.

---

## Who It's For

### Primary: DTC Brands & Product Businesses
Indonesian skincare, fashion, F&B, electronics, and lifestyle brands with their own website and catalog. They need both lead intelligence and transaction execution.

- *"Cari serum jerawat di bawah 200 ribu"*
- *"Stoknya masih ada? Tambahin 2, checkout QRIS"*

### Secondary: Service Businesses with Upsells
Clinics, salons, agencies, and consultants who primarily book consultations but also sell products (skincare kits, courses, merchandise). CRM handles the service lead; Agent handles the product sale.

- *"Mau booking facial minggu depan"*
- *"Facialnya pakai serum apa? Boleh beli serumnya juga?"*

### Tertiary: Digital Creators
Course sellers, template makers, eBook authors. The Agent delivers digital products post-payment while the CRM captures the audience for future launches.

---

## Business Model

SaaS subscription via **Midtrans**. CRM is included in all tiers. Higher tiers unlock more agentic actions and commerce volume.

| Tier | Monthly | CRM | Agent Actions | Commerce |
|------|---------|-----|---------------|----------|
| **Free** | Rp 0 | Basic lead capture, 1 admin, 100 chats | Browse only | No checkout |
| **Starter** | Rp 199K | Full CRM, 3 admins, 2,000 chats, WhatsApp handoff | + Stock check, recommendations, cart | QRIS checkout, 500 orders |
| **Pro** | Rp 599K | Full CRM, 10 admins, 10,000 chats, analytics, API | + Compare, order tracking, abandoned cart recovery | Unlimited orders, Shopify/Woo sync |
| **Enterprise** | Rp 2.5M+ | Unlimited CRM, white-label, SLA | + Custom tools, TikTok Shop integration, multi-store | Custom payment flows, dedicated infra |

**Overage:** Rp 50 per 100 agent actions beyond plan limit.

---

## Product Roadmap

### Phase 1: CRM Foundation + Agent Core (Months 1–3)
- Embeddable widget (SolidJS iframe, <50KB).
- Natural language lead capture and qualification.
- RAG-based FAQ from uploaded documents.
- Contact dashboard with conversation history and scoring.
- WhatsApp Business API handoff.
- **Agent launch:** Catalog search, stock check, add-to-cart, QRIS checkout.
- Supabase backend with tenant-isolated RLS.
- Indonesian language optimization.

### Phase 2: Intelligence Layer (Months 4–6)
- Lead scoring rules and automated tagging.
- Abandoned cart recovery via WhatsApp.
- "Top unanswered questions" analytics.
- Custom styling and launcher behavior.
- Product recommendation engine based on browsing history.

### Phase 3: Omnichannel Agent (Months 7–9)
- **WhatsApp as primary channel:** Same agent backend, native WhatsApp interface.
- **TikTok Shop integration:** Agent auto-replies to livestream comments using product catalog.
- Instagram DM connector.
- Multi-user dashboard (owner, admin, viewer roles).

### Phase 4: Scale & Ecosystem (Months 10–12)
- HubSpot / Pipedrive / Zoho two-way sync.
- Webhook API for custom tool integrations.
- White-label widget for Enterprise.
- Digital product delivery mode (auto-send PDF/course post-payment).

---

## Tech Stack (Overview)

*Detailed architecture and coding conventions are documented in `AGENTS.md`.*

- **Monorepo:** Turborepo + Bun
- **Marketing Site:** Astro
- **Docs:** Astro + React + shadcn/ui + MDX
- **Dashboard:** NextJS 16 App Router + shadcn/ui base React Aria + Tanstack Query + Zustand
- **Widget:** SolidJS + Vite
- **API & Agent Logic:** Go (`apps/api-go`); Hono in `apps/api` is retained as a legacy reference and is not part of the active runtime
- **Database & Auth:** Supabase (Postgres, pgvector, RLS, Storage, Realtime)
- **Payments:** Midtrans (Snap for SaaS billing, Core API for QRIS client checkout)
- **LLM:** OpenAI GPT-4o / GPT-4o-mini with function calling

---

## Getting Started

### Prerequisites

- **[Bun](https://bun.sh) 1.1+** — package manager and frontend runtime
- **[Go](https://go.dev/dl/) 1.24+** — API server
- **[Supabase](https://supabase.com) account** — database, auth, storage (free tier works)

### Setup

```bash
# 1. Clone the repository
git clone https://github.com/your-org/kiva.git && cd kiva

# 2. Install all workspace dependencies
bun install

# 3. Create your environment file
cp .env.example .env
# Fill in SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY

# 4. Apply database migrations (requires Supabase project)
bun run db:migrate

# 5. Start all apps, including the Go API
bun run dev
```

The Go API server starts at `http://localhost:3002`. To start only the API, run `bun run dev:api`. Check process liveness separately from dependency readiness:

```bash
curl http://localhost:3002/health/live
# → 200 when the API process responds

curl -i http://localhost:3002/health/ready
# → 200 when Supabase and Redis are reachable; otherwise 503 with component status
```

`/health` is an alias for `/health/ready`. Readiness probes check Supabase and Upstash Redis with a short timeout; missing configuration or an unavailable dependency returns `503`.

### Key Commands

| Command | Description |
|---------|-------------|
| `bun install` | Install all workspace dependencies |
| `bun run dev` | Start all apps in development mode |
| `bun run dev:api` | Start only the Go API server |
| `bun run build` | Build all workspaces |
| `bun run type-check` | Type-check all workspaces |
| `bun run db:migrate` | Apply database migrations to Supabase |
| `bun run db:generate-types` | Regenerate TypeScript types from database |

> *Full architecture details are in `AGENTS.md`.*
> *Development phases and sprint planning are in `PHASES.md`.*

---

## License

Proprietary. All rights reserved.

---

*CRM mencatat. Agen menjual. Satu percakapan, satu transaksi, satu hubungan yang tumbuh.*  
*(The CRM records. The Agent sells. One conversation, one transaction, one relationship growing.)*
