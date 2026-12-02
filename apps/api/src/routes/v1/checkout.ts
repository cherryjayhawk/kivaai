import { Hono } from "hono";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import { getAdminClient } from "../../lib/supabase";
import { checkoutQRIS, type PaymentDB } from "../../lib/payments";
export function createCheckoutRoutes(getDB: () => PaymentDB = getAdminClient) {
  const app = new Hono();
  app.post("/", async (c) => {
    const raw = await c.req.text();
    let body;
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      throw new HTTPException(400, { message: "JSON tidak valid." });
    }
    const parsed = z
      .object({ paymentType: z.literal("qris").optional() })
      .strict()
      .safeParse(body);
    if (!parsed.success)
      throw new HTTPException(400, {
        message: "Checkout saat ini mendukung QRIS saja.",
      });
    return c.json(
      await checkoutQRIS(getDB(), c.get("tenantId"), c.get("sessionId")),
    );
  });
  return app;
}
export default createCheckoutRoutes();
