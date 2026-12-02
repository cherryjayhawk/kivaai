# PHASES.md

> Development roadmap organized by weekly sprints.
> Each phase is designed to be completable within a single 1-week sprint.
> Phases are sequential and cumulative—each builds on the output of the previous.
> Historical plan: the initial Hono references describe the earlier prototype. The active backend is now Go in `apps/api-go`; use `AGENTS.md` and `README.md` for current architecture and commands.

---

## Phase 1: Foundation — Monorepo, Database, and API Skeleton

**Goal:** Working repository with database schema, Hono API skeleton, and local development environment.

**Deliverables:**
- Initialize Turborepo with Bun workspace configuration
- Set up `apps/api` with Hono, Zod, and basic middleware chain (CORS, error handling)
- Set up `packages/db` with Supabase client factories and generated types
- Create Supabase project and run initial migrations (tenants, contacts, chat_sessions, messages tables)
- Implement RLS policies for core tables
- Implement `/health` endpoint and basic project structure
- Configure `turbo.json` with build, dev, lint, and type-check tasks
- Document local development setup (Bun install, `bun run dev`)

**Success Criteria:**
- `bun run dev` starts the API server locally
- `bun run db:migrate` applies schema to Supabase
- API liveness responds `200 OK` on `/health/live`; `/health/ready` reports dependency readiness
- RLS policies verified via Supabase dashboard

---

## Phase 2: Authentication & Session Management

**Goal:** Secure widget session issuance and dashboard authentication flow.

**Deliverables:**
- Implement `/v1/session` endpoint: validate `apiKey` + `Origin` against `tenant.allowed_origins`, issue short-lived JWT with fingerprint binding
- Implement JWT validation middleware (`auth.ts`) with signature, expiry, and fingerprint checks
- Implement Redis integration for session blocklist and rate limiting
- Set up Supabase Auth for dashboard (email/password, Google OAuth)
- Implement dashboard login/logout flow in `apps/dashboard` (Next.js 16 App Router + Supabase Auth)
- Implement `tenant.ts` middleware: load tenant config, set `app.current_tenant` for DB queries
- Implement rate limiting middleware: per-IP session creation limits, per-session message limits

**Success Criteria:**
- Widget can request a session token and receive a valid JWT
- Invalid origin returns `403 Forbidden`
- Dashboard user can sign up, log in, and access a protected route via Next.js 16 `proxy.ts`
- JWT with mismatched fingerprint is rejected
- Redis stores and retrieves blocklist entries

---

## Phase 3: Widget Shell & Embedding

**Goal:** Embeddable widget iframe that loads, authenticates, and renders a basic chat interface.

**Deliverables:**
- Set up `apps/widget` with SolidJS + Vite, configured for iframe build target
- Implement loader script (`widget.js`) that reads `data-api-key` and injects iframe
- Implement iframe app with launcher button and expandable chat window
- Implement session initialization: call `/v1/session`, store JWT in `sessionStorage`
- Implement basic chat UI: message input, message bubbles (user + agent), typing indicator
- Implement `postMessage` bridge: widget emits outbound events to parent (chat opened, closed)
- Configure iframe sandbox attributes and CSP headers
- Build and verify widget bundle size (<80KB gzipped initial)

**Success Criteria:**
- Embedding snippet on a test HTML page successfully loads the widget
- Clicking launcher expands chat window
- User can type a message and see it rendered
- JWT is stored in `sessionStorage` and sent with subsequent requests
- Widget bundle size confirmed under 80KB gzipped

---

## Phase 4: Agent Core — ReAct Loop & Tool Registry

**Goal:** AI agent that can receive a message, reason, and execute tool calls in a loop.

**Deliverables:**
- Implement OpenAI client singleton with function calling support
- Implement ReAct orchestrator in `apps/api/src/agent/index.ts`
- Implement tool registry pattern: schema definition, handler registration, dynamic schema exposure to LLM
- Implement 3 core tools: `searchDocs` (RAG FAQ), `captureLead` (collect contact info), `handoff` (escalate to human)
- Implement system prompt with Indonesian language, tone, and guardrails
- Implement conversation history loading (last 10 messages) and context assembly
- Implement message persistence to `messages` table
- Implement max iteration guard (5 tool calls per turn, 20 turns per session)

**Success Criteria:**
- User message "Halo, apa kabar?" receives natural Indonesian response (no tool calls)
- User message "Cara pakai serum ini gimana?" triggers `searchDocs` and returns FAQ answer
- User message "Mau bicara CS" triggers `handoff` tool
- Tool results are persisted and visible in conversation history
- Token usage logged per request

---

## Phase 5: RAG Pipeline — Document Upload & Vector Search

**Goal:** Tenants can upload documents, and the agent retrieves from them during conversations.

**Deliverables:**
- Implement Supabase Storage integration with tenant-prefixed paths (`tenant_id/documents/`)
- Implement document upload endpoint `/v1/documents` with file type validation (PDF, DOCX, XLSX, TXT) and 10MB limit
- Implement async document processing pipeline: parse → chunk → embed → upsert to `document_chunks`
- Implement `searchDocs` tool using pgvector cosine similarity search with `tenant_id` filter
- Implement document management UI in dashboard: upload, list, delete, activation toggle (Next.js 16 Server Components + Server Actions)
- Implement chunking strategy (semantic paragraphs, ~500 tokens per chunk) with overlap
- Implement embedding generation via OpenAI `text-embedding-3-small`

**Success Criteria:**
- Tenant uploads a PDF via dashboard → document appears in list → status shows "processed"
- Asking a question related to uploaded document content returns accurate answer from RAG
- Cross-tenant isolation verified: Tenant A's document content never appears in Tenant B's search
- Document deletion removes all associated chunks from vector store

---

## Phase 6: CRM Foundation — Contacts, Conversations, Dashboard

**Goal:** Full CRM interface in dashboard with contact management and conversation history.

**Deliverables:**
- Implement `captureLead` tool enhancement: collect name, phone, email, create/update `contacts` record
- Implement contact scoring and tagging (new/warm/hot/cold/converted/lost)
- Implement dashboard Contacts page: Server Component list view with searchParams filtering, detail view with full conversation timeline
- Implement dashboard Conversations page: real-time incoming chat monitor (Supabase Realtime in Client Component)
- Implement conversation search and transcript export (Server Action)
- Implement contact import (CSV upload via Server Action) for migrating existing customer lists
- Implement basic analytics: total contacts, new contacts this week, conversation volume
- Integrate goey-toast for CRM notifications ("Kontak baru!", "Data tersimpan")

**Success Criteria:**
- Chatbot conversation where user provides name and phone creates a contact record
- Dashboard user can view all contacts, filter by status, and click into conversation history
- Real-time chat monitor shows new messages within 2 seconds of user sending
- CSV import of 1000 contacts completes without errors and respects tenant isolation
- goey-toast displays on contact creation, update, and bulk import completion

---

## Phase 7: Product Catalog & Commerce Tools

**Goal:** Agent can browse, search, and recommend products from a tenant's catalog.

**Deliverables:**
- Implement `products` table CRUD in dashboard: add, edit, delete, bulk CSV import (Server Components + Server Actions)
- Implement `searchProducts` tool with keyword, category, price range, and stock filtering
- Implement `checkStock` tool for real-time inventory lookups
- Implement product embedding generation for semantic search (hybrid: structured + vector)
- Implement product card rendering in widget: image, name, price, rating, quick-action buttons
- Implement `compareProducts` tool (natural language comparison of 2–3 products)
- Implement product attribute system (JSONB `attributes` for category-specific filters)
- Implement dashboard product analytics: top viewed, low stock alerts

**Success Criteria:**
- Tenant uploads 50 products via CSV → all appear in catalog with correct data
- User asks "Cari moisturizer berminyak di bawah 200 ribu" → returns matching products with cards
- User asks "Stok serum A masih ada?" → returns accurate stock quantity
- User asks "Beda serum A dan B apa?" → returns structured comparison
- Product images load from Supabase Storage with signed URLs

---

## Phase 8: Cart & Checkout — QRIS Payment Flow

**Goal:** Agent can manage carts and initiate QRIS payments within the chat interface.

**Deliverables:**
- Implement `addToCart`, `getCart`, `removeFromCart` tools with cart state management
- Implement cart UI in widget: inline cart preview, quantity adjustment, item removal
- Implement `/v1/checkout` endpoint: validate cart (price integrity, stock), create order, generate Midtrans Snap/Core token for QRIS
- Implement `/v1/qris/generate` endpoint: fetch QR image from Midtrans, return base64 to widget
- Implement `QRISDisplay` component in widget: QR image, countdown timer (15 min), download button, copy order ID
- Implement `/v1/qris/status` endpoint with rate-limited polling (1 req / 3s)
- Implement order status update flow: pending → settlement → paid (webhook + polling)
- Implement Midtrans webhook handler for client checkout (`/v1/webhooks/midtrans/client`)
- Implement dashboard Payments/Orders page: view end-user orders, filter by status, payment method

**Success Criteria:**
- User says "Tambahin 2 serum ke keranjang" → cart updated, widget shows cart preview
- User says "Checkout pakai QRIS" → QR code displays in chat, countdown starts
- Scanning QR with GoPay completes payment → widget shows success within 5 seconds of settlement
- Order record created with correct items, amounts, and status history
- Cart tampering attempt (modified price) is rejected at checkout with clear error
- Dashboard shows order list with QRIS payment method tagged

---

## Phase 9: Order Management & Tracking

**Goal:** Post-purchase experience: order tracking, history, and tenant order management.

**Deliverables:**
- Implement `trackOrder` tool for users to check order status by order ID
- Implement order history in widget: "Pesanan saya kemarin" returns recent orders for session
- Implement dashboard Orders page: view all end-user orders, filter by status, update manually
- Implement order status webhook handling: paid → shipped → delivered (with manual tenant updates for physical goods)
- Implement automated digital product delivery: file download link sent in chat upon settlement
- Implement order analytics: revenue today, orders today, conversion rate from chat
- Implement abandoned cart recovery: 1-hour delay, WhatsApp reminder (if phone collected)
- Integrate goey-toast for order notifications in dashboard ("Pesanan baru!", "Pembayaran diterima")

**Success Criteria:**
- User asks "Pesanan ORD-somethinc-xxx statusnya?" → returns current status and timeline
- Digital product purchase: payment settlement → immediate file download link in chat
- Dashboard shows revenue chart, order list, and conversion funnel
- Abandoned cart with phone number receives WhatsApp reminder after 1 hour
- Tenant can manually mark order as "shipped" and user sees update on next tracking query

---

## Phase 10: SaaS Billing — Midtrans Subscription & Plans

**Goal:** Self-service subscription management with Midtrans recurring billing.

**Deliverables:**
- Implement subscription plans and pricing in database (Free, Starter, Pro, Enterprise)
- Implement dashboard Billing page: view current plan, usage metrics, upgrade/downgrade flow (Server Components + Server Actions)
- Implement `/v1/billing/checkout` endpoint: create Midtrans Snap token for plan subscription
- Implement Midtrans webhook handler for SaaS billing (`/v1/webhooks/midtrans/saas`)
- Implement plan change logic: prorated billing, immediate feature unlock, grace period on downgrade
- Implement usage quota enforcement: real-time Redis counters, hard stop at limit, soft warning at 80%
- Implement usage analytics dashboard: messages used, agent actions, token consumption, estimated cost
- Implement plan downgrade handling: data retention, feature restrictions, re-upgrade path
- Integrate goey-toast for billing notifications ("Upgrade berhasil!", "Pembayaran gagal")

**Success Criteria:**
- Free tenant clicks "Upgrade ke Starter" → Midtrans payment UI opens → payment success → plan updated immediately
- Usage counter increments on every chat message and agent action
- Tenant at 95% of message quota sees warning banner in dashboard
- Tenant at 100% quota receives `402 Payment Required` with Indonesian message
- Subscription cancellation at period end: tenant retains data, reverts to Free limits

---

## Phase 11: Dashboard Polish — shadcn/ui React Aria, goey-toast, Settings

**Goal:** Production-quality dashboard with accessible UI, delightful notifications, and complete settings.

**Deliverables:**
- Migrate all dashboard components to shadcn/ui React Aria base (`bunx shadcn@latest init --base aria`)
- Implement dashboard Settings pages: General (branding, widget config), Security (API key rotation, webhook logs), Team (invites, roles)
- Implement API key rotation flow: generate new key, invalidate old, zero-downtime transition
- Implement webhook logs viewer in dashboard: filter by type, status, payload preview
- Implement widget customization: brand colors, launcher position, avatar upload, greeting message
- Implement team member invitation flow with role-based access (owner, admin, viewer)
- Implement goey-toast throughout dashboard for all CRUD operations
- Implement dashboard onboarding flow for new tenants

**Success Criteria:**
- All dashboard components pass axe-core accessibility scan
- goey-toast triggers on every mutation with contextual messages
- API key rotation completes without widget downtime on test site
- Team member invitation sends email and grants correct permissions on accept
- Widget customization changes reflect immediately on embedded widget
- Onboarding flow guides new tenant through first product upload and widget embed

---

## Phase 12: Marketing Site & Documentation

**Goal:** Public-facing marketing site and comprehensive documentation.

**Deliverables:**
- Set up `apps/marketing` with Astro: landing page, pricing page, fee calculator tool, blog structure
- Implement fee calculator: input product price/category/sales volume → compare marketplace vs DTC profit
- Set up `apps/docs` with Astro + React + shadcn/ui (React Aria) + MDX: getting started, API reference, integration guides, QRIS checkout guide
- Implement docs components: CodeBlock, EndpointCard, Tabs, Callout, QRISDemo
- Implement SEO optimization: meta tags, structured data, sitemap, OpenGraph images
- Implement "Live Demo" playground: pre-loaded fictional brand, visitors can chat with agent
- Implement email capture for waitlist/early access
- Deploy marketing site and docs to production (Vercel/Cloudflare Pages)

**Success Criteria:**
- `yourservice.com` loads landing page with <2s LCP
- Fee calculator produces shareable result with CTA to sign up
- Docs site has searchable content (Pagefind or Algolia)
- Live demo allows visitors to complete a full chat → product search → QRIS checkout flow (simulated payment)
- Lighthouse score >90 on performance, accessibility, SEO

---

## Phase 13: Security Hardening & Production Readiness

**Goal:** Production-grade security, monitoring, and operational tooling.

**Deliverables:**
- Implement comprehensive security headers (HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy)
- Implement SRI (Subresource Integrity) for widget loader script generation and distribution
- Implement CSP reporting endpoint and non-blocking report-only mode for monitoring
- Implement emergency revocation API: block JWT jti, block API key fingerprint, mass session termination
- Implement audit logging: all destructive actions logged to `audit_logs` table with actor, action, before/after state
- Implement Sentry integration for error tracking (API, widget, dashboard)
- Implement structured logging with correlation IDs across request lifecycle
- Implement Cloudflare (or equivalent) DDoS protection and WAF rules
- Implement database backup verification and point-in-time recovery testing
- Implement staging environment mirroring production configuration

**Success Criteria:**
- Security scan (OWASP ZAP or similar) shows no critical vulnerabilities
- API key rotation completes without widget downtime on test site
- Emergency revocation of a compromised key blocks all new sessions within 5 seconds
- Sentry captures and alerts on 500 errors within 1 minute
- Staging environment deploys automatically on every push to `main`
- Database can be restored to any point in the last 7 days

---

## Phase 14: WhatsApp Integration & Omnichannel Handoff

**Goal:** Extend agent capabilities to WhatsApp Business API as a secondary channel.

**Deliverables:**
- Implement WhatsApp Business API connection (360dialog or official Meta API)
- Implement webhook receiver for incoming WhatsApp messages
- Implement message format adapter: WhatsApp text/media → internal message format → agent loop
- Implement outbound message sender: agent responses → WhatsApp formatted messages
- Implement shared session state: user chatting on web widget continues seamlessly on WhatsApp (same contact, same context)
- Implement handoff to human CS via WhatsApp: agent escalates, CS receives context summary in WhatsApp
- Implement WhatsApp-specific rich formats: product catalogs, quick reply buttons, list messages
- Implement opt-in management: user must explicitly consent to WhatsApp communication

**Success Criteria:**
- User sends WhatsApp message to business number → agent responds within 3 seconds
- User starts chat on website, continues on WhatsApp → conversation context preserved
- Handoff triggered → human CS receives full transcript and contact details in WhatsApp
- Product recommendation sent as WhatsApp interactive catalog message
- Opt-in consent recorded and respected (no messages without consent)

---

## Phase 15: TikTok Shop Integration & Creator Mode

**Goal:** Agent can auto-reply to TikTok Shop comments and livestream chats using the same product knowledge.

**Deliverables:**
- Implement TikTok Shop Seller Center API connection (OAuth flow)
- Implement comment webhook receiver: parse product mentions, questions, price inquiries
- Implement livestream chat integration: read chat stream, respond to relevant messages
- Implement TikTok-specific response format: short, punchy, emoji-rich (TikTok style)
- Implement "Creator Mode" in dashboard: lightweight product page generation, digital product upload, auto-delivery
- Implement hosted checkout page for creators: `yourservice.com/p/creator-name/product-name` with embedded agent
- Implement digital product delivery: payment settlement → auto-send file via chat/email
- Implement creator analytics: views, clicks, conversions, revenue per product

**Success Criteria:**
- TikTok livestream comment "Harga berapa?" → agent replies with price and link in real-time
- Creator uploads eBook → gets shareable link → customer buys → receives file automatically
- Creator dashboard shows revenue chart and top-performing products
- TikTok Shop and website widget share the same product knowledge base (single source of truth)

---

## Sprint Cadence & Rituals

| Ritual | Frequency | Purpose |
|--------|-----------|---------|
| Sprint Planning | Monday | Review phase scope, break into tasks, assign ownership |
| Daily Standup | Daily | Blocker identification, progress sync |
| Mid-Sprint Review | Wednesday | Demo working features, adjust scope if needed |
| Sprint Retrospective | Friday | What went well, what to improve, action items |
| Phase Demo | End of Phase | Stakeholder demo of complete deliverables |

**Definition of Done for each phase:**
- All deliverables implemented and manually tested
- Code reviewed and merged to `main`
- Staging deployment successful
- Success criteria verified by at least one team member
- Documentation updated (README, inline comments, API docs if applicable)
- No critical bugs or security issues open

---

## Dependencies & Risk Mitigation

| Risk | Mitigation | Contingency |
|------|-----------|-------------|
| Midtrans API changes or downtime | Abstract payment logic behind internal interface | Fallback to manual bank transfer instructions |
| OpenAI API rate limits or outages | Implement retry with exponential backoff, cache common responses | Graceful degradation to FAQ-only mode |
| Supabase downtime | Local Redis caching for session state | Queue messages for replay on recovery |
| TikTok Shop API instability | Build adapter pattern, isolate from core | Defer TikTok phase, focus on web widget |
| Team capacity constraints | Prioritize Phase 1–8 (MVP), defer 9–15 | Reduce scope per phase, maintain weekly rhythm |

---

*Last updated: 2026-07-19*
*Sprint duration: 1 week*
*Total phases: 15 (15 weeks to full platform)*
*MVP (Phase 1–8): 8 weeks*
