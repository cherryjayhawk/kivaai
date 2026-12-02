import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import { getAdminClient } from "../lib/supabase";
import { accountAuth, organizationAuth } from "../middleware/organization-auth";
import { PERMISSIONS, hasPermission } from "../lib/organization-permissions";

const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const roles = z.array(z.string().uuid()).min(1).max(20);
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("rename"),
    name: z.string().trim().min(1).max(80),
  }),
  z.object({
    action: z.literal("invite"),
    email: z.string().email().max(254),
    role_ids: roles,
  }),
  z.object({ action: z.literal("revoke"), id: z.string().uuid() }),
  z.object({
    action: z.literal("member"),
    user_id: z.string().uuid(),
    role_ids: roles,
    status: z.enum(["active", "suspended"]),
  }),
  z.object({ action: z.literal("remove"), user_id: z.string().uuid() }),
  z.object({ action: z.literal("transfer"), user_id: z.string().uuid() }),
  z.object({
    action: z.literal("role"),
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(80),
    permissions: z.array(z.enum(PERMISSIONS)).max(100),
  }),
  z.object({ action: z.literal("delete_role"), id: z.string().uuid() }),
]);
async function mutate(
  actor: string,
  org: string | null,
  action: string,
  data: unknown,
) {
  const { data: result, error } = await (getAdminClient() as any).rpc(
    "manage_organization",
    { p_actor: actor, p_org: org, p_action: action, p_data: data },
  );
  if (error)
    throw new HTTPException(error.code === "42501" ? 403 : 400, {
      message: error.message,
    });
  return result;
}
const app = new Hono();
app.use("*", accountAuth);
app.get("/", async (c) => {
  const db = getAdminClient() as any;
  const { data, error } = await db
    .from("organization_memberships")
    .select("organization_id,status")
    .eq("user_id", c.get("userId"))
    .eq("status", "active")
    .order("created_at");
  if (error)
    throw new HTTPException(503, { message: "Organizations unavailable" });
  const organizations = await Promise.all(
    (data || []).map(async (m: any) => {
      const [tenant, org, permissions] = await Promise.all([
        db
          .from("tenants")
          .select("id,name,plan")
          .eq("id", m.organization_id)
          .single(),
        db
          .from("organizations")
          .select("owner_id")
          .eq("id", m.organization_id)
          .single(),
        db.rpc("organization_permissions", {
          p_org: m.organization_id,
          p_user: c.get("userId"),
        }),
      ]);
      if (tenant.error || org.error || permissions.error)
        throw new HTTPException(503, { message: "Organization unavailable" });
      return {
        ...tenant.data,
        ownerId: org.data.owner_id,
        permissions: permissions.data,
      };
    }),
  );
  return c.json({
    organizations,
    userId: c.get("userId"),
    permissionCatalog: PERMISSIONS,
  });
});
app.post("/", async (c) => {
  const parsed = z
    .object({ name: z.string().trim().min(1).max(80) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    throw new HTTPException(400, { message: "Enter an organization name" });
  return c.json(
    await mutate(c.get("userId"), null, "create", parsed.data),
    201,
  );
});
app.post("/accept", async (c) => {
  const parsed = z
    .object({ token: z.string().regex(/^[a-f0-9]{64}$/) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    throw new HTTPException(400, { message: "Invalid invitation" });
  return c.json(
    await mutate(c.get("userId"), null, "accept", {
      token_hash: hash(parsed.data.token),
    }),
  );
});
app.use("/current/*", organizationAuth);
app.get("/current/team", async (c) => {
  const db = getAdminClient() as any;
  const org = c.get("tenantId");
  const perms = c.get("permissions");
  if (!hasPermission(perms, "team.read"))
    throw new HTTPException(403, { message: "Team access required" });
  const [members, roleRows, invitations] = await Promise.all([
    db
      .from("organization_memberships")
      .select("*")
      .eq("organization_id", org)
      .order("created_at"),
    db
      .from("organization_roles")
      .select("*")
      .eq("organization_id", org)
      .order("name"),
    db
      .from("organization_invitations")
      .select("id,email,role_ids,status,expires_at,created_at")
      .eq("organization_id", org)
      .eq("status", "pending")
      .order("created_at", { ascending: false }),
  ]);
  if (members.error || roleRows.error || invitations.error)
    throw new HTTPException(503, { message: "Team unavailable" });
  const enriched = await Promise.all(
    members.data.map(async (m: any) => {
      const {
        data: { user },
      } = await db.auth.admin.getUserById(m.user_id);
      return {
        ...m,
        email: user?.email || "",
        name: user?.user_metadata?.full_name || "",
      };
    }),
  );
  return c.json({
    members: enriched,
    roles: roleRows.data,
    invitations: invitations.data,
  });
});
app.post("/current/manage", async (c) => {
  const parsed = actionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    throw new HTTPException(400, { message: "Invalid organization change" });
  const { action, ...data } = parsed.data;
  if (action === "role" && "permissions" in data) {
    const permissions = new Set(data.permissions);
    for (const permission of data.permissions) {
      const [resource, operation] = permission.split(".");
      if (
        operation !== "read" &&
        [
          "products",
          "documents",
          "contacts",
          "conversations",
          "orders",
          "billing",
          "settings",
          "carts",
        ].includes(resource)
      )
        permissions.add(`${resource}.read` as (typeof PERMISSIONS)[number]);
      if (resource === "team" || resource === "roles")
        permissions.add("team.read");
      if (resource === "api_keys") permissions.add("settings.read");
    }
    data.permissions = [...permissions];
  }
  const token =
    action === "invite" ? randomBytes(32).toString("hex") : undefined;
  const result = await mutate(c.get("userId"), c.get("tenantId"), action, {
    ...data,
    ...(token ? { token_hash: hash(token) } : {}),
  });
  // A link is returned to the authorized inviter. Never claim email delivery.
  return c.json({
    ...result,
    ...(token ? { invitationToken: token, delivery: "link" } : {}),
  });
});
export default app;
