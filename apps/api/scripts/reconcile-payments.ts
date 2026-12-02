import { getAdminClient } from "../src/lib/supabase";
import { assertMidtransConfigured } from "../src/lib/midtrans";
import { reconcilePayment } from "../src/lib/payments";

// Read-only by default. --apply only synchronizes already-existing merchant payments.
const apply = process.argv.includes("--apply");
assertMidtransConfigured();
const db = getAdminClient();
const { data, error } = await (db as any)
  .from("orders")
  .select("*")
  .eq("payment_type", "qris")
  .eq("status", "pending")
  .order("created_at", { ascending: true })
  .limit(100);
if (error) throw error;
console.log(
  "Pending orders:",
  data.length,
  "mode:",
  apply ? "reconcile" : "read-only",
);
if (apply) {
  let updated = 0,
    failed = 0;
  for (const order of data) {
    try {
      const result = await reconcilePayment(db, order);
      if (result.status !== order.status) updated++;
    } catch {
      failed++;
    }
  }
  console.log({ updated, failed });
  if (failed) process.exitCode = 1;
}
