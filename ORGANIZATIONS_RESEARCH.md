# Organizations: Shopify research and Kiva proposal

Researched 16 September 2026. This is a design proposal, not an implemented feature.

> The code findings below were recorded against the earlier Hono backend. `apps/api` is now a legacy reference; the active API is Go in `apps/api-go`. Treat these paths as historical evidence, not a description of current authorization behavior, and re-check the Go implementation before using this audit for a security decision.

## Shopify findings

- An account can access associated stores and organizations. Organization administration and store operations are separate scopes. [Account](https://help.shopify.com/en/manual/your-account)
- Roles bundle granular permissions. Multiple assigned roles grant cumulative permissions. Available role categories depend on plan and organization context. [Roles](https://help.shopify.com/en/manual/your-account/users/roles)
- Store roles apply to selected stores. Product/order access generally cannot be restricted to individual records. Permission dependencies matter when a task spans categories. [Store permissions](https://help.shopify.com/en/manual/your-account/users/roles/permissions/store-permissions)
- Organization billing permissions are distinct from store finance permissions. Custom organization roles are restricted to Plus or Partner organizations. These commercial restrictions need not be copied into Kiva. [Organization permissions](https://help.shopify.com/en/manual/your-account/users/roles/permissions/organization-permissions)
- Each organization has one owner; administrators cannot perform ownership changes. System roles cannot be customized or deleted. [System roles](https://help.shopify.com/en/manual/your-account/users/roles/roles-managed-by-shopify)
- Invitations assign roles and arrive by email. Acceptance requires login or account creation, and invitations expire after seven days. [Invitations](https://help.shopify.com/en/manual/your-account/users/invite-users)
- Administrators can change roles, suspend/reactivate access, and remove users. [User management](https://help.shopify.com/en/manual/your-account/users/manage-users)

## Recommended Kiva model

These are Kiva design decisions, not claims about Shopify's implementation.

An organization owns its workspaces, membership, roles, billing, subscription, quotas, and usage. A workspace belongs to exactly one organization and holds its products, documents, contacts, conversations, carts, orders, widget configuration, and API keys. Thus every business record belongs to the organization, with operational isolation between workspaces. Users are identities with memberships; removing a member never removes business data.

Create a default workspace when creating an organization. Support users belonging to multiple organizations and an explicit organization/workspace switcher. Preserve existing tenants as workspaces to avoid rewriting all commerce foreign keys and changing existing QRIS order IDs. Start by creating one organization for each existing tenant. Multiple workspaces can then share organization billing without merging their carts, customers, or catalogues.

### Ownership and permissions

Keep one transferable organization owner. Transfer must atomically require an active target member; prevent removal or suspension of the current owner. An administrator can manage ordinary membership but cannot transfer ownership or elevate themselves to owner.

Use roles with explicit permission keys and scoped assignments. A member can hold multiple roles; permissions combine only within their assignment scope. Deny access unless an active membership and a matching permission exist. Custom roles provide individual flexibility without maintaining conflicting per-user allow/deny overrides.

| Scope | Permission examples |
| --- | --- |
| Organization | organization.read/update, workspaces.create, team.read/invite/update/remove, roles.read/manage, billing.read/manage, audit.read |
| Workspace | workspace.read/update, products.read/create/update/delete/import, documents.read/create/update/delete |
| Workspace | conversations.read/reply/assign, contacts.read/create/update/delete/export, orders.read/update/refund |
| Workspace | analytics.read, integrations.read/manage, api_keys.manage |

Treat this as a permission catalogue proposal: only expose actions backed by implemented features. For example, a refund permission does not imply a refund endpoint already exists. Mutation roles should include the corresponding read permission. Billing and team management must not implicitly grant chat or product access.

Starter roles: Owner, Organization Admin, Product Manager, Knowledge Manager, Support Agent, Billing Manager, and Viewer. Show an effective-permissions summary before saving an assignment. Role editing/assignment must prevent privilege escalation, including through editing a role already assigned to the editor. Owner-only operations remain explicit checks outside editable role permissions.

### Invitations

An authorized member invites an email address with organization and workspace role assignments. Store a hash of a single-use random token, expiry, inviter, and pending/accepted/revoked status. Use seven-day expiry. Accept only after authentication with the matching verified email; acceptance and membership creation must be atomic. Resending rotates the token; revoke invalidates it immediately. Existing accounts join without receiving a new personal workspace. Never grant access merely because an invitation exists.

Actual email delivery needs a transactional email provider configuration. A development invitation-link preview can exercise the flow before delivery is configured. No invitations should be sent to real recipients during implementation testing without an explicit request.

## Current code findings

- `apps/api/src/middleware/dashboard-auth.ts` validates the Supabase user, then reads `user.user_metadata.tenant_id`; missing metadata automatically provisions a tenant. There is no database membership check in this path. User-editable metadata must not authorize organization access or be trusted alone when backfilling owners.
- `packages/db/supabase/migrations/00001_initial_schema.sql` and subsequent migrations already use tenant foreign keys for business data. Retaining tenant IDs as workspace IDs protects existing payment associations.
- `apps/api/src/middleware/tenant.ts` uses an admin client and invokes `set_tenant_context` in a separate RPC request. A transaction-local setting does not authorize later independent PostgREST requests, and service-role clients bypass RLS. Membership, permission, and resource scope must therefore be checked server-side; database policies must independently protect direct authenticated access.
- Existing SaaS payment activation and quotas are tenant-scoped. Organization billing requires deliberate migration of these paths, not only relabeling dashboard text.

## Implementation sequence

1. Add organizations, organization_memberships, roles, role_permissions, role_assignments, invitation records, and audit events. Link each tenant/workspace to an organization using validated ownership evidence; flag ambiguous existing ownership rather than trusting metadata.
2. Replace metadata-based authorization with database membership and permission checks. Explicitly validate requested organization/workspace IDs and resource ownership on every API route, server action, storage access, and realtime subscription. Keep widget sessions scoped to their workspace; membership is for dashboard users.
3. Migrate subscription ownership, quotas, metering, billing routes, and webhook activation to organizations. Preserve historical payment references and prevent duplicate subscriptions or quota resets during backfill. Keep customer QRIS orders scoped to their original workspace.
4. Build organization creation, switcher, organization settings, members/invitations, role editor, and permission-aware navigation using the existing dashboard UI components. Revoked access must invalidate stale workspace selections and caches.
5. Test two organizations, two workspaces, and multiple members with distinct roles. Cover direct API bypass attempts, cross-organization IDs, cross-workspace records, forbidden CRUD, reply-vs-read chat access, invite expiry/replay/email mismatch, role escalation, suspension, owner transfer, storage/realtime isolation, and QRIS/billing regressions.

Recommended initial scope excludes store transfers between organizations, SCIM/SSO, user groups, and record-by-record permissions. They are separate extensions, not prerequisites for the requested organization ownership and invitations.
