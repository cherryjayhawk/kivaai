import { getAdminClient } from "../src/lib/supabase";
const db = getAdminClient() as any;
const { data, error } = await db
  .from("tenants")
  .select("id,name")
  .order("created_at");
if (error) throw new Error(error.message);
console.log(JSON.stringify({ workspaces: data }));
if (process.argv[2]) {
  let page = 1;
  let found = false;
  while (true) {
    const { data, error } = await db.auth.admin.listUsers({
      page,
      perPage: 100,
    });
    if (error) throw new Error(error.message);
    const user = data.users.find(
      (u: any) => u.email?.toLowerCase() === process.argv[2].toLowerCase(),
    );
    if (user) {
      console.log(
        JSON.stringify({
          ownerAccountFound: true,
          emailVerified: Boolean(user.email_confirmed_at),
          legacyWorkspaceId: user.user_metadata?.tenant_id || null,
        }),
      );
      found = true;
      break;
    }
    if (data.users.length < 100) break;
    page++;
  }
  if (!found) throw new Error("Requested owner account not found");
}
