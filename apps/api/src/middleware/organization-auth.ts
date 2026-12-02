import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { getAdminClient } from "../lib/supabase";
import {
  hasPermission,
  requiredPermission,
} from "../lib/organization-permissions";

export function createAccountAuth(getDB = getAdminClient) {
  return createMiddleware(async (c, next) => {
    const token = c.req.header("Authorization")?.match(/^Bearer (.+)$/)?.[1];
    if (!token) throw new HTTPException(401, { message: "Sign in required" });
    const {
      data: { user },
      error,
    } = await getDB().auth.getUser(token);
    if (error || !user)
      throw new HTTPException(401, { message: "Session expired" });
    if (!user.email_confirmed_at)
      throw new HTTPException(403, {
        message: "Verify your email before continuing",
      });
    c.set("userId", user.id);
    await next();
  });
}
export const accountAuth = createAccountAuth();

export function createOrganizationAuth(getDB = getAdminClient) {
  return createMiddleware(async (c, next) => {
    const organizationId = c.req.header("X-Organization-ID");
    if (!organizationId || !/^[0-9a-f-]{36}$/i.test(organizationId))
      throw new HTTPException(400, { message: "Select an organization" });
    const db = getDB() as any;
    const { data: member, error } = await db
      .from("organization_memberships")
      .select("status")
      .eq("organization_id", organizationId)
      .eq("user_id", c.get("userId"))
      .maybeSingle();
    if (error)
      throw new HTTPException(503, {
        message: "Organization access could not be verified",
      });
    if (member?.status !== "active")
      throw new HTTPException(403, {
        message: "You do not have access to this organization",
      });
    const { data: permissions, error: permissionError } = await db.rpc(
      "organization_permissions",
      { p_org: organizationId, p_user: c.get("userId") },
    );
    if (permissionError)
      throw new HTTPException(503, { message: "Permissions unavailable" });
    c.set("tenantId", organizationId);
    c.set("permissions", permissions || []);
    await next();
  });
}
export const organizationAuth = createOrganizationAuth();

export const dashboardPermission = createMiddleware(async (c, next) => {
  if (
    !hasPermission(
      c.get("permissions"),
      requiredPermission(c.req.method, c.req.path),
    )
  )
    throw new HTTPException(403, {
      message: "Your role does not allow this action",
    });
  await next();
});
