import { z } from "zod";
import type { ToolDefinition } from "./registry";
export const removeFromCartTool: ToolDefinition = {
  name: "removeFromCart",
  description:
    "Remove a product by exact name or SKU, or clear the cart when productName is omitted.",
  parameters: z.object({ productName: z.string().min(1).optional() }),
  handler: async (args, ctx) => {
    const { data, error } = await (ctx.supabase as any).rpc(
      "mutate_widget_cart",
      {
        p_tenant_id: ctx.tenantId,
        p_session_id: ctx.sessionId,
        p_action: args.productName ? "remove" : "clear",
        p_product: args.productName || null,
      },
    );
    if (error)
      return {
        success: false,
        message:
          error.code === "P0001"
            ? error.message
            : "Gagal memperbarui keranjang.",
      };
    return { success: true, message: "Keranjang diperbarui.", cart: data };
  },
};
