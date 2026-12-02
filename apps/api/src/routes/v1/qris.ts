import { Hono } from "hono";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import { getAdminClient } from "../../lib/supabase";
import {
  getOwnedOrder,
  ensureCharge,
  reconcilePayment,
  paymentResponse,
  type PaymentDB,
} from "../../lib/payments";
export function createQRISRoutes(getDB: () => PaymentDB = getAdminClient) {
  const app = new Hono();
  app.get("/status/:orderId", async (c) => {
    c.header("Cache-Control", "no-store");
    const db = getDB();
    const order = await getOwnedOrder(
      db,
      c.get("tenantId"),
      c.get("sessionId"),
      c.req.param("orderId"),
    );
    const { data: allowed, error } = await (db as any).rpc("claim_qris_poll", {
      p_tenant_id: c.get("tenantId"),
      p_session_id: c.get("sessionId"),
      p_order_id: order.midtrans_order_id,
    });
    if (error)
      throw new HTTPException(503, {
        message: "Status sementara tidak tersedia.",
      });
    if (!allowed) {
      c.header("Retry-After", "3");
      throw new HTTPException(429, {
        message: "Tunggu 3 detik sebelum memeriksa lagi.",
      });
    }
    return c.json(paymentResponse(await reconcilePayment(db, order)));
  });
  app.post("/generate", async (c) => {
    const parsed = z
      .object({ orderId: z.string().min(1).max(100) })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      throw new HTTPException(400, { message: "orderId tidak valid." });
    const db = getDB();
    const order = await getOwnedOrder(
      db,
      c.get("tenantId"),
      c.get("sessionId"),
      parsed.data.orderId,
    );
    const result = paymentResponse(await ensureCharge(db, order));
    return c.json({ ...result, qrImageUrl: result.qrUrl });
  });
  return app;
}
export default createQRISRoutes();
