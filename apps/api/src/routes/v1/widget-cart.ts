import { Hono } from "hono";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import { getAdminClient } from "../../lib/supabase";
import type { PaymentDB } from "../../lib/payments";
export function createWidgetCartRoutes(
  getDB: () => PaymentDB = getAdminClient,
) {
  const app = new Hono();
  app.patch("/", async (c) => {
    const body = z
      .object({
        sku: z.string().min(1),
        quantity: z.number().int().min(0).max(10000),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success)
      throw new HTTPException(400, { message: "Jumlah produk tidak valid." });
    const { data, error } = await (getDB() as any).rpc("mutate_widget_cart", {
      p_tenant_id: c.get("tenantId"),
      p_session_id: c.get("sessionId"),
      p_action: body.data.quantity === 0 ? "remove" : "set",
      p_product: body.data.sku,
      p_quantity: body.data.quantity,
    });
    if (error)
      throw new HTTPException(400, {
        message:
          error.code === "P0001"
            ? error.message
            : "Gagal memperbarui keranjang.",
      });
    return c.json({ cart: data });
  });
  return app;
}
export default createWidgetCartRoutes();
