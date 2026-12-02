import { getAdminClient } from "../src/lib/supabase";
const db = getAdminClient();
const url = new URL(process.env.SUPABASE_URL!);
console.log("Supabase host:", url.host);
for (const [table, columns] of [
  ["products", "id,tenant_id,price,stock_quantity"],
  ["carts", "id,tenant_id,session_id,items"],
  ["orders", "id,stock_reserved,payment_fulfilled_at,qris_expires_at"],
  ["subscriptions", "id,expected_amount,payment_applied_at"],
] as const) {
  const { error } = await (db as any).from(table).select(columns).limit(0);
  console.log(
    table,
    error
      ? "NOT READY: " + error.code + " " + error.message
      : "OK (read-only schema check)",
  );
}
console.log(
  "Midtrans environment:",
  process.env.MIDTRANS_IS_PRODUCTION === "true" ? "production" : "sandbox",
);
const schemaResponse = await fetch(new URL('/rest/v1/', url), {
  headers: {
    apikey: process.env.SUPABASE_SERVICE_ROLE_KEY!,
    Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY!}`,
    Accept: 'application/openapi+json',
  },
  signal: AbortSignal.timeout(15000),
});
if (!schemaResponse.ok) throw new Error(`RPC schema inspection failed (${schemaResponse.status})`);
const schema = await schemaResponse.json() as { paths?: Record<string, unknown> };
for (const name of ['prepare_qris_checkout', 'apply_qris_status', 'claim_qris_poll', 'release_uncreated_qris', 'mutate_widget_cart', 'apply_saas_payment']) {
  const available = Boolean(schema.paths?.[`/rpc/${name}`]);
  console.log(name, available ? 'OK (RPC schema)' : 'NOT READY: RPC missing');
  if (!available) process.exitCode = 1;
}
const key = process.env.MIDTRANS_SERVER_KEY;
console.log(
  "Midtrans server key:",
  key?.trim()
    ? "configured (environment compatibility must be verified by Midtrans)"
    : "missing",
);
