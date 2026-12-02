# Organization implementation

> Historical implementation and verification log. The live API is now Go in `apps/api-go`; earlier test/build results below came from the prior Hono implementation and do not verify Go behavior. The organization verification script is standalone Bun tooling; its default API target is Go on port 3002.

## Model

The initial release has one workspace per organization. Organization IDs equal existing tenant IDs, preserving product, document, contact, chat, cart, order, subscription, usage, and QRIS foreign keys. Business data belongs to the organization; users are members with role assignments. Multiple independently scoped organizations per account are supported. Multiple workspaces inside a single organization are not part of this release.

`organizations` records ownership. `organization_memberships` records active/suspended access and assigned role IDs. `organization_roles` stores system/custom permission bundles. Effective permissions are the union of assigned roles. Owner permissions are implicit and ownership can only transfer to an active member. Organization mutations serialize on the organization row and generate audit events.

## Flows captured in the previous implementation

- `/organizations`: create an organization or select an existing membership; a new creator becomes owner.
- Sidebar: organization name, switching, permission-aware navigation.
- `/dashboard/settings/team`: membership, multiple-role assignment, suspension/reactivation, removal, custom roles, organization name, ownership transfer.
- Invitations: verified recipient email, seven-day expiry, hashed single-use token, revoke and replacement. The authorized inviter receives a shareable link. The UI explicitly states that no email is sent; transactional email delivery is not configured.
- `/invitations/accept`: account login/signup followed by explicit acceptance. Invitation secret is in a URL fragment, then held in sessionStorage; it is not sent to the page server or in referrer headers.
- API: Supabase user verification plus database membership and permissions on every dashboard request. User-editable metadata is not authorization. An `X-Organization-ID` header selects scope; changing it never grants access.
- Dashboard server actions and browser requests carry the selected organization. Direct messages-table transcript reads and realtime subscriptions were replaced with permission-checked API requests.
- Chat: support members with reply permission can send replies; these pause the AI, and the widget polls for team messages. Read-only members cannot reply.
- Order editors can advance paid → shipped → delivered. They cannot forge payment state or overwrite buyer session metadata.
- Direct anonymous/authenticated access to public business tables and privileged RPCs is revoked. Documents storage is private and blocks direct client access. Service-role access remains server-side.

## Migration and existing owner

Migration: `packages/db/supabase/migrations/00007_organizations.sql`.

Existing workspaces are imported without inferring ownership from user-editable metadata. An operator explicitly assigns the verified owner. The user approved `ikaruinerokun@gmail.com` for their current workspace, `Mubirastudio test` (`9f807659-1133-486b-841e-fb1f59cca42e`). Six other legacy workspaces remain unassigned until their owners are confirmed; their data is preserved.

From `packages/db`, apply the migration with `bunx supabase db push --linked --yes`. Then from `apps/api` run:

```powershell
bun run --env-file=../../.env scripts/assign-organization-owner.ts 9f807659-1133-486b-841e-fb1f59cca42e ikaruinerokun@gmail.com
```

The script refuses already-owned organizations and unverified accounts. No password is needed for owner assignment. If Supabase's temporary-login service is unavailable, a configured `SUPABASE_DB_PASSWORD` can be supplied to the CLI through its environment, without logging it.

## Historical verification status (Hono runtime)

- 37 backend tests pass: 16 organization/authorization tests and 21 payment regression tests. Payment tests execute migration 00007 as well as the payment migrations.
- Four widget QRIS polling tests pass.
- Type-checks pass for API, dashboard, and widget; builds passed for all three.
- Next.js 16.3.5 runtime reports no compilation issues.
- Real browser login with the user-provided account succeeded.
- The real organization team components were checked in a temporary development fixture: rendering, role selection, effective-permission summary, React state, and accessibility. A React Aria header composition error was fixed. The primary theme color was darkened to meet text contrast requirements; the fixture passed 41 accessibility checks with zero violations. The temporary route was removed afterward.
- Migration 00007 is now applied to the connected development Supabase; local and remote histories match through 00007. The approved owner was assigned to Mubirastudio test. The six unrelated legacy workspaces were not reassigned.
- Live HTTP verification passed using isolated temporary organizations and verified test accounts: organization creation and scope selection, team listing, invitation creation/acceptance/replay rejection, viewer reads and denied product/document mutations, billing denial, cross-organization denial, suspension and reactivation, member removal, support replies, widget delivery, and AI handoff. All temporary users and organizations were removed afterward. No emails or payments were sent.
- The signed-in owner's actual organization picker, workspace selection, and team page were verified in the browser. Next.js reports no runtime or configuration errors. Restricted-member permissions were verified through real authenticated HTTP requests, not a second browser session.
- Read-only remote checks confirm all six QRIS/cart/subscription RPCs and payment columns remain available. These checks do not initiate or certify merchant payments.
- No automatic retry was created; rollout resumed in this task after the user confirmed maintenance had ended.

## Operational notes

The live verification can be repeated from apps/api with `bun run --env-file=../../.env scripts/verify-organizations-live.ts`. It creates isolated development fixtures and removes only the IDs created by that invocation. Configure an email provider separately if email invitations are desired; current links are fully email-bound but delivered by the inviter. Initial owner assignment is a one-time operation and should not be repeated for this workspace.
