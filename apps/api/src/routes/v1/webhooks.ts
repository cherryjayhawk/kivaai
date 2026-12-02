import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { verifySignature, getTransactionStatus } from "../../lib/midtrans";
import { applyPayment, type PaymentDB } from "../../lib/payments";
import { getAdminClient } from "../../lib/supabase";
import { PLANS } from "../../lib/billing";
import { z } from "zod";

export function createClientWebhook(getDB: () => PaymentDB = getAdminClient) {
  const app = new Hono();
  app.post("/midtrans/client", async (c) => {
    const parsed = z
      .object({
        order_id: z.string().min(1).max(100),
        status_code: z.string(),
        gross_amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
        signature_key: z.string().length(128),
      })
      .passthrough()
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      throw new HTTPException(400, { message: "Invalid notification" });
    const body = parsed.data;
    if (
      !(await verifySignature(
        body.order_id,
        body.status_code,
        body.gross_amount,
        body.signature_key,
      ))
    )
      throw new HTTPException(403, { message: "Invalid signature" });
    const db = getDB();
    const { data: order, error } = await (db as any)
      .from("orders")
      .select("*")
      .eq("midtrans_order_id", body.order_id)
      .single();
    if (error || !order)
      throw new HTTPException(404, { message: "Order not found" });
    if (Number(body.gross_amount) !== Number(order.amount))
      throw new HTTPException(400, { message: "Payment amount mismatch" });
    // Signature does not cover transaction_status. Verify authoritative state with GET Status.
    // This also handles delayed and out-of-order notifications without regressing an order.
    await applyPayment(db, order, await getTransactionStatus(body.order_id));
    return c.json({ message: "OK" });
  });
  return app;
}
export function createSaasWebhook(getDB: () => PaymentDB = getAdminClient) {
  const app = new Hono();
  app.post("/midtrans/saas", async (c) => {
    const parsed = z
      .object({
        order_id: z.string().min(1).max(100),
        status_code: z.string(),
        gross_amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
        signature_key: z.string().length(128),
      })
      .passthrough()
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      throw new HTTPException(400, { message: "Invalid notification" });
    const body = parsed.data;
    if (
      !(await verifySignature(
        body.order_id,
        body.status_code,
        body.gross_amount,
        body.signature_key,
      ))
    )
      throw new HTTPException(403, { message: "Invalid signature" });
    const db = getDB();
    const { data: subscription, error } = await (db as any)
      .from("subscriptions")
      .select("*")
      .eq("midtrans_subscription_id", body.order_id)
      .single();
    if (error || !subscription)
      throw new HTTPException(404, { message: "Subscription not found" });
    if (
      !subscription.expected_amount ||
      Number(body.gross_amount) !== Number(subscription.expected_amount)
    )
      throw new HTTPException(400, {
        message:
          "Subscription amount mismatch; reconcile legacy payments manually",
      });
    const plan = PLANS[subscription.plan];
    if (!plan)
      throw new HTTPException(400, { message: "Unknown subscription plan" });
    const transaction = await getTransactionStatus(body.order_id);
    const result = await (db as any).rpc("apply_saas_payment", {
      p_order_id: body.order_id,
      p_transaction: transaction,
      p_plan: plan,
    });
    if (result.error)
      throw new Error("Subscription payment could not be applied");
    return c.json({ message: "OK" });
  });
  return app;
}
const webhooks = createClientWebhook();
webhooks.route("/", createSaasWebhook());
export default webhooks;
