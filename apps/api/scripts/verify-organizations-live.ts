import { getAdminClient } from "../src/lib/supabase";
import { createClient } from "@supabase/supabase-js";
const db = getAdminClient() as any;
const base = process.env.VERIFY_API_URL || "http://localhost:3002";
const users: string[] = [];
const orgs: string[] = [];
const run = crypto.randomUUID();
function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
  console.log("PASS " + message);
}
async function account(name: string) {
  const email = `kiva-${name}-${run}@example.invalid`,
    password = crypto.randomUUID() + "Aa1!";
  const { data, error } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  users.push(data.user.id);
  const client = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error) throw signed.error;
  return { id: data.user.id, email, token: signed.data.session!.access_token };
}
async function request(
  token: string,
  path: string,
  org?: string,
  body?: unknown,
  method = body ? "POST" : "GET",
) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(org ? { "X-Organization-ID": org } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  return { status: response.status, data: await response.json() };
}
try {
  const owner = await account("owner"),
    member = await account("member");
  for (const name of ["A", "B"]) {
    const res = await request(owner.token, "/v1/organizations", undefined, {
      name: `Verification ${run} ${name}`,
    });
    assert(res.status === 201, "create isolated organization " + name);
    orgs.push(res.data.id);
  }
  const [org, other] = orgs;
  const team = await request(
    owner.token,
    "/v1/organizations/current/team",
    org,
  );
  assert(team.status === 200, "owner can list team");
  const viewer = team.data.roles.find((r: any) => r.name === "Viewer").id;
  const support = team.data.roles.find(
    (r: any) => r.name === "Support agent",
  ).id;
  const change = (body: unknown) =>
    request(owner.token, "/v1/organizations/current/manage", org, body);
  const invite = await change({
    action: "invite",
    email: member.email,
    role_ids: [viewer],
  });
  assert(
    invite.status === 200 && invite.data.invitationToken,
    "create email-bound invitation link",
  );
  const accepted = await request(
    member.token,
    "/v1/organizations/accept",
    undefined,
    { token: invite.data.invitationToken },
  );
  assert(
    accepted.status === 200,
    "accept invitation with verified matching account",
  );
  assert(
    (
      await request(member.token, "/v1/organizations/accept", undefined, {
        token: invite.data.invitationToken,
      })
    ).status === 403,
    "invitation cannot be replayed",
  );
  assert(
    (await request(member.token, "/v1/dashboard/products", org)).status === 200,
    "viewer can read products",
  );
  assert(
    (
      await request(member.token, "/v1/dashboard/products", org, {
        name: "Forbidden",
      })
    ).status === 403,
    "viewer cannot create products",
  );
  assert(
    (await request(member.token, "/v1/dashboard/documents", org, {}, "DELETE"))
      .status === 403,
    "viewer cannot delete documents",
  );
  assert(
    (await request(member.token, "/v1/dashboard/billing", org)).status === 403,
    "viewer cannot read billing",
  );
  assert(
    (await request(member.token, "/v1/dashboard/products", other)).status ===
      403,
    "membership cannot cross organization boundary",
  );
  assert(
    (await request(owner.token, "/v1/organizations/current/team", other))
      .status === 200,
    "owner can select second organization independently",
  );
  assert(
    (
      await change({
        action: "member",
        user_id: member.id,
        role_ids: [viewer],
        status: "suspended",
      })
    ).status === 200,
    "suspend member",
  );
  assert(
    (await request(member.token, "/v1/dashboard/products", org)).status === 403,
    "suspension immediately revokes existing JWT access",
  );
  assert(
    (
      await change({
        action: "member",
        user_id: member.id,
        role_ids: [support],
        status: "active",
      })
    ).status === 200,
    "reactivate with support permissions",
  );
  const tenant = await db
    .from("tenants")
    .select("api_key_public")
    .eq("id", org)
    .single();
  if (tenant.error) throw tenant.error;
  const fingerprint = "organization-verification-" + run;
  const sessionRes = await fetch(base + "/v1/session", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ apiKey: tenant.data.api_key_public, fingerprint }),
    signal: AbortSignal.timeout(20000),
  });
  const session = await sessionRes.json();
  assert(
    sessionRes.status === 201 || sessionRes.status === 200,
    "create isolated widget session",
  );
  const reply = await request(
    member.token,
    `/v1/dashboard/conversations/${session.sessionId}/reply`,
    org,
    { content: "Live organization reply verification" },
  );
  assert(reply.status === 201, "support member can reply");
  const widgetRes = await fetch(base + "/v1/chat/team-messages", {
    headers: {
      Authorization: `Bearer ${session.token}`,
      "X-Fingerprint": fingerprint,
    },
    signal: AbortSignal.timeout(20000),
  });
  const widget = await widgetRes.json();
  assert(
    widgetRes.ok && widget.messages.some((m: any) => m.id === reply.data.id),
    "widget receives authorized team reply",
  );
  const chat = await db
    .from("chat_sessions")
    .select("status")
    .eq("id", session.sessionId)
    .single();
  assert(chat.data?.status === "handoff", "human reply pauses AI");
  assert(
    (
      await change({
        action: "member",
        user_id: member.id,
        role_ids: [viewer],
        status: "active",
      })
    ).status === 200,
    "restore viewer permissions",
  );
  assert(
    (
      await request(
        member.token,
        `/v1/dashboard/conversations/${session.sessionId}/reply`,
        org,
        { content: "Forbidden" },
      )
    ).status === 403,
    "read-only member cannot reply",
  );
  assert(
    (await change({ action: "remove", user_id: member.id })).status === 200,
    "remove member",
  );
  assert(
    (await request(member.token, "/v1/dashboard/products", org)).status === 403,
    "removed member loses access",
  );
  console.log(
    "Live organization verification complete. No invitations were emailed or payments initiated.",
  );
} finally {
  // Only IDs created by this invocation are eligible for fixture cleanup.
  for (const id of orgs) {
    for (const table of [
      "organization_audit_events",
      "organization_invitations",
      "organization_memberships",
      "organization_roles",
    ]) {
      const { error } = await db.from(table).delete().eq("organization_id", id);
      if (error) throw error;
    }
    const { error: orgError } = await db
      .from("organizations")
      .delete()
      .eq("id", id);
    if (orgError) throw orgError;
    const { error: tenantError } = await db
      .from("tenants")
      .delete()
      .eq("id", id);
    if (tenantError) throw tenantError;
  }
  for (const id of users) {
    const { error } = await db.auth.admin.deleteUser(id);
    if (error) throw error;
  }
  console.log("Temporary organizations and test accounts removed.");
}
