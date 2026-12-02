import { getAdminClient } from "../src/lib/supabase";
// Usage: bun run --env-file=../../.env scripts/assign-organization-owner.ts <organization-id> <verified-email>
const [id, email] = process.argv.slice(2);
if (!id || !email)
  throw new Error("Provide an organization ID and the confirmed owner email.");
const { error } = await (getAdminClient() as any).rpc(
  "assign_initial_organization_owner",
  { p_org: id, p_email: email },
);
if (error) throw new Error(error.message);
console.log(
  "Organization owner assigned. Existing workspace and payment data preserved.",
);
