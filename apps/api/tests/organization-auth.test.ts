import { test, expect } from "bun:test";
import { Hono } from "hono";
import {
  createAccountAuth,
  createOrganizationAuth,
  dashboardPermission,
} from "../src/middleware/organization-auth";
import { errorHandler } from "../src/middleware/error";
const org = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
function fixture() {
  const state = {
    active: true,
    permissions: ["products.read"],
    dbFailed: false,
  };
  const db: any = {
    auth: {
      getUser: async (token: string) => ({
        data: {
          user:
            token === "valid"
              ? {
                  id: "user",
                  email_confirmed_at: "2026-09-16",
                  user_metadata: { tenant_id: other },
                }
              : null,
        },
        error: null,
      }),
    },
    from: () => {
      const filters: Record<string, string> = {};
      const q: any = {
        select: () => q,
        eq: (k: string, v: string) => {
          filters[k] = v;
          return q;
        },
        maybeSingle: async () => ({
          data:
            filters.organization_id === org
              ? { status: state.active ? "active" : "suspended" }
              : null,
          error: state.dbFailed ? { message: "Unavailable" } : null,
        }),
      };
      return q;
    },
    rpc: async () => ({ data: state.permissions, error: null }),
  };
  const app = new Hono();
  app.use(
    "*",
    createAccountAuth(() => db),
  );
  app.use(
    "*",
    createOrganizationAuth(() => db),
  );
  app.use("*", dashboardPermission);
  app.get("/v1/dashboard/products", (c) =>
    c.json({ organizationId: c.get("tenantId") }),
  );
  app.patch("/v1/dashboard/products/:id", (c) => c.json({ updated: true }));
  app.onError(errorHandler);
  return { app, state };
}
const headers = (id = org) => ({
  Authorization: "Bearer valid",
  "X-Organization-ID": id,
});
test("metadata cannot select an organization; explicit membership determines access", async () => {
  const { app } = fixture();
  const response = await app.request("/v1/dashboard/products", {
    headers: headers(),
  });
  expect(response.status).toBe(200);
  expect((await response.json()).organizationId).toBe(org);
  expect(
    (await app.request("/v1/dashboard/products", { headers: headers(other) }))
      .status,
  ).toBe(403);
  expect(
    (
      await app.request("/v1/dashboard/products", {
        headers: { Authorization: "Bearer valid" },
      })
    ).status,
  ).toBe(400);
});
test("direct mutation is forbidden even with a valid session and membership", async () => {
  const { app, state } = fixture();
  expect(
    (
      await app.request("/v1/dashboard/products/item", {
        method: "PATCH",
        headers: headers(),
      })
    ).status,
  ).toBe(403);
  state.permissions.push("products.update");
  expect(
    (
      await app.request("/v1/dashboard/products/item", {
        method: "PATCH",
        headers: headers(),
      })
    ).status,
  ).toBe(200);
});
test("suspension takes effect on next request and database failures fail closed", async () => {
  const { app, state } = fixture();
  expect(
    (await app.request("/v1/dashboard/products", { headers: headers() }))
      .status,
  ).toBe(200);
  state.active = false;
  expect(
    (await app.request("/v1/dashboard/products", { headers: headers() }))
      .status,
  ).toBe(403);
  state.dbFailed = true;
  expect(
    (await app.request("/v1/dashboard/products", { headers: headers() }))
      .status,
  ).toBe(503);
});
test("missing and invalid sessions are rejected before any resource access", async () => {
  const { app } = fixture();
  expect((await app.request("/v1/dashboard/products")).status).toBe(401);
  expect(
    (
      await app.request("/v1/dashboard/products", {
        headers: { ...headers(), Authorization: "Bearer invalid" },
      })
    ).status,
  ).toBe(401);
});
