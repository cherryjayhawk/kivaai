import {
  beforeAll,
  afterAll,
  beforeEach,
  test,
  expect,
  describe,
} from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import {
  hasPermission,
  requiredPermission,
} from "../src/lib/organization-permissions";
const pg = new PGlite();
const owner = "10000000-0000-4000-8000-000000000001",
  member = "10000000-0000-4000-8000-000000000002",
  outsider = "10000000-0000-4000-8000-000000000003";
let org: string, other: string;
async function call(
  actor: string,
  id: string | null,
  action: string,
  data: unknown = {},
) {
  return (
    await pg.query<{ result: any }>(
      "select manage_organization($1,$2,$3,$4) result",
      [actor, id, action, JSON.stringify(data)],
    )
  ).rows[0].result;
}
async function role(name: string, id = org) {
  return (
    await pg.query<any>(
      "select id from organization_roles where organization_id=$1 and name=$2",
      [id, name],
    )
  ).rows[0].id;
}
async function perms(user = member, id = org) {
  return (
    await pg.query<any>("select organization_permissions($1,$2) p", [id, user])
  ).rows[0].p;
}
async function invite(user = member, roleName = "Viewer") {
  const token = (user === member ? "a" : "b").repeat(64);
  const email =
    user === member ? "member@example.test" : "outsider@example.test";
  await call(owner, org, "invite", {
    email,
    role_ids: [await role(roleName)],
    token_hash: token,
  });
  return token;
}
beforeAll(async () => {
  await pg.exec(`create role anon;create role authenticated;create role service_role;create schema auth;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
 create table tenants(id uuid primary key,name text,slug text unique,api_key_public text,api_key_secret text);
 create table chat_sessions(id uuid primary key,tenant_id uuid,status text default 'active');
 create table messages(id uuid primary key default gen_random_uuid(),tenant_id uuid,session_id uuid,role text,content text);
 `);
  await pg.exec(
    await readFile(
      new URL(
        "../../../packages/db/supabase/migrations/00007_organizations.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
});
beforeEach(async () => {
  await pg.exec(
    "truncate organization_audit_events,organization_invitations,organization_memberships,organization_roles,organizations,tenants,auth.users,messages,chat_sessions cascade",
  );
  for (const [id, email] of [
    [owner, "owner@example.test"],
    [member, "member@example.test"],
    [outsider, "outsider@example.test"],
  ])
    await pg.query("insert into auth.users values($1,$2,now())", [id, email]);
  org = (await call(owner, null, "create", { name: "Acme" })).id;
  other = (await call(outsider, null, "create", { name: "Other" })).id;
});
afterAll(() => pg.close());
describe("Organizations and membership enforcement", () => {
  test("legacy owner assignment is explicit, verified, and can happen only once", async () => {
    const id = crypto.randomUUID();
    await pg.query("insert into tenants(id,name,slug)values($1,$2,$3)", [
      id,
      "Legacy",
      "legacy",
    ]);
    await pg.query("insert into organizations(id)values($1)", [id]);
    expect(await perms(member, id)).toEqual([]);
    await pg.query(
      "update auth.users set email_confirmed_at=null where id=$1",
      [member],
    );
    await expect(
      pg.query("select assign_initial_organization_owner($1,$2)", [
        id,
        "member@example.test",
      ]),
    ).rejects.toThrow("Verified user");
    await pg.query(
      "update auth.users set email_confirmed_at=now() where id=$1",
      [member],
    );
    await pg.query("select assign_initial_organization_owner($1,$2)", [
      id,
      "member@example.test",
    ]);
    expect(await perms(member, id)).toEqual(["*"]);
    await expect(
      pg.query("select assign_initial_organization_owner($1,$2)", [
        id,
        "outsider@example.test",
      ]),
    ).rejects.toThrow("already has an owner");
  });
  test("creation atomically owns workspace and grants only creator access", async () => {
    expect(await perms(owner)).toEqual(["*"]);
    expect(await perms(member)).toEqual([]);
    expect(await perms(owner, other)).toEqual([]);
    expect(
      (await pg.query<any>("select name from tenants where id=$1", [org]))
        .rows[0].name,
    ).toBe("Acme");
  });
  test("invitation requires matching verified email and can be accepted only once", async () => {
    const token = await invite();
    await expect(
      call(outsider, null, "accept", { token_hash: token }),
    ).rejects.toThrow("Invitation invalid");
    await pg.query(
      "update auth.users set email_confirmed_at=null where id=$1",
      [member],
    );
    await expect(
      call(member, null, "accept", { token_hash: token }),
    ).rejects.toThrow("Verified");
    await pg.query(
      "update auth.users set email_confirmed_at=now() where id=$1",
      [member],
    );
    expect((await call(member, null, "accept", { token_hash: token })).id).toBe(
      org,
    );
    await expect(
      call(member, null, "accept", { token_hash: token }),
    ).rejects.toThrow("Invitation invalid");
  });
  test("expiry, revoke, and resend invalidate old invitation links", async () => {
    const token = await invite();
    await pg.exec(
      "update organization_invitations set expires_at=now()-interval '1 minute'",
    );
    await expect(
      call(member, null, "accept", { token_hash: token }),
    ).rejects.toThrow("Invitation invalid");
    const fresh = "c".repeat(64);
    const inv = await call(owner, org, "invite", {
      email: "member@example.test",
      role_ids: [await role("Viewer")],
      token_hash: fresh,
    });
    await expect(
      call(member, null, "accept", { token_hash: token }),
    ).rejects.toThrow("Invitation invalid");
    await call(owner, org, "revoke", { id: inv.id });
    await expect(
      call(member, null, "accept", { token_hash: fresh }),
    ).rejects.toThrow("Invitation invalid");
  });
  test("roles combine permissions, suspension revokes them, removal preserves organization", async () => {
    await call(member, null, "accept", { token_hash: await invite() });
    await call(owner, org, "member", {
      user_id: member,
      role_ids: [
        await role("Product manager"),
        await role("Knowledge manager"),
      ],
      status: "active",
    });
    expect(await perms()).toContain("products.delete");
    expect(await perms()).toContain("documents.create");
    expect(await perms()).not.toContain("billing.manage");
    await call(owner, org, "member", {
      user_id: member,
      role_ids: [await role("Viewer")],
      status: "suspended",
    });
    expect(await perms()).toEqual([]);
    await call(owner, org, "remove", { user_id: member });
    expect(await perms()).toEqual([]);
    expect(await perms(owner)).toEqual(["*"]);
  });
  test("members cannot modify another organization or elevate themselves", async () => {
    await call(member, null, "accept", { token_hash: await invite() });
    await expect(
      call(member, other, "rename", { name: "Hacked" }),
    ).rejects.toThrow("Permission denied");
    await expect(
      call(member, org, "member", {
        user_id: member,
        role_ids: [await role("Admin")],
        status: "active",
      }),
    ).rejects.toThrow("Permission denied");
    await expect(
      call(owner, org, "member", {
        user_id: member,
        role_ids: [await role("Admin", other)],
      }),
    ).rejects.toThrow("Invalid roles");
  });
  test("limited team managers cannot grant permissions outside their own access", async () => {
    const r = await call(owner, org, "role", {
      name: "Inviter",
      permissions: ["team.invite", "team.read"],
    });
    await call(member, null, "accept", { token_hash: await invite() });
    await call(owner, org, "member", {
      user_id: member,
      role_ids: [r.id],
      status: "active",
    });
    await expect(
      call(member, org, "invite", {
        email: "new@example.test",
        role_ids: [await role("Admin")],
        token_hash: "f".repeat(64),
      }),
    ).rejects.toThrow("Cannot grant");
  });
  test("custom roles are editable, system roles are fixed, assigned roles cannot be deleted", async () => {
    const r = await call(owner, org, "role", {
      name: "Editor",
      permissions: ["products.read"],
    });
    await call(owner, org, "role", {
      id: r.id,
      name: "Editor",
      permissions: ["products.read", "products.update"],
    });
    await call(owner, org, "invite", {
      email: "member@example.test",
      role_ids: [r.id],
      token_hash: "a".repeat(64),
    });
    await expect(call(owner, org, "delete_role", { id: r.id })).rejects.toThrow(
      "still assigned",
    );
    await expect(
      call(owner, org, "role", {
        id: await role("Admin"),
        name: "Admin",
        permissions: [],
      }),
    ).rejects.toThrow("cannot be edited");
  });
  test("only owner can transfer ownership, owner cannot be suspended or removed", async () => {
    await call(member, null, "accept", {
      token_hash: await invite(member, "Admin"),
    });
    await expect(
      call(member, org, "transfer", { user_id: member }),
    ).rejects.toThrow("Only owner");
    await expect(
      call(owner, org, "remove", { user_id: owner }),
    ).rejects.toThrow("Cannot remove");
    await expect(
      call(owner, org, "member", {
        user_id: owner,
        role_ids: [await role("Viewer")],
        status: "suspended",
      }),
    ).rejects.toThrow("Cannot edit");
    await call(owner, org, "transfer", { user_id: member });
    expect(
      (
        await pg.query<any>("select owner_id from organizations where id=$1", [
          org,
        ])
      ).rows[0].owner_id,
    ).toBe(member);
    expect(await perms(owner)).toEqual(["*"]);
  });
  test("read-only chat members cannot reply; authorized replies are scoped and pause AI", async () => {
    await call(member, null, "accept", { token_hash: await invite() });
    const sid = crypto.randomUUID();
    await pg.query("insert into chat_sessions(id,tenant_id)values($1,$2)", [
      sid,
      org,
    ]);
    const reply = () =>
      pg.query("select reply_to_conversation($1,$2,$3,$4)", [
        member,
        org,
        sid,
        "Hello",
      ]);
    await expect(reply()).rejects.toThrow("Reply permission");
    await call(owner, org, "member", {
      user_id: member,
      role_ids: [await role("Support agent")],
      status: "active",
    });
    await reply();
    expect(
      (
        await pg.query<any>("select status from chat_sessions where id=$1", [
          sid,
        ])
      ).rows[0].status,
    ).toBe("handoff");
    await expect(
      pg.query("select reply_to_conversation($1,$2,$3,$4)", [
        outsider,
        other,
        sid,
        "Cross organization",
      ]),
    ).rejects.toThrow("unavailable");
  });
  test("authenticated clients cannot bypass API through tables or RPCs", async () => {
    for (const table of [
      "tenants",
      "organizations",
      "organization_roles",
      "organization_memberships",
      "organization_invitations",
      "messages",
    ])
      expect(
        (
          await pg.query<any>(
            "select has_table_privilege('authenticated',$1,'SELECT') ok",
            [table],
          )
        ).rows[0].ok,
      ).toBe(false);
    expect(
      (
        await pg.query<any>(
          "select has_function_privilege('authenticated','manage_organization(uuid,uuid,text,jsonb)','EXECUTE') ok",
        )
      ).rows[0].ok,
    ).toBe(false);
    expect(
      (
        await pg.query<any>(
          "select has_function_privilege('service_role','manage_organization(uuid,uuid,text,jsonb)','EXECUTE') ok",
        )
      ).rows[0].ok,
    ).toBe(true);
  });
  test("HTTP permission map distinguishes CRUD, imports, reply, billing and unknown paths", () => {
    for (const [method, path, expected] of [
      ["GET", "products", "products.read"],
      ["POST", "products", "products.create"],
      ["PATCH", "products/id", "products.update"],
      ["DELETE", "products/id", "products.delete"],
      ["POST", "products/import", "products.import"],
      ["POST", "conversations/id/reply", "conversations.reply"],
      ["POST", "billing/checkout", "billing.manage"],
      ["GET", "settings/webhook-logs", "audit.read"],
    ])
      expect(requiredPermission(method, "/v1/dashboard/" + path)).toBe(
        expected,
      );
    expect(
      hasPermission(
        ["products.read"],
        requiredPermission("DELETE", "/v1/dashboard/products/id"),
      ),
    ).toBe(false);
    expect(
      hasPermission(["*"], requiredPermission("GET", "/v1/dashboard/unknown")),
    ).toBe(false);
  });
});
