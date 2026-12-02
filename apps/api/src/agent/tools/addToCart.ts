import { z } from "zod";
import type { ToolDefinition } from "./registry";
export const addToCartTool: ToolDefinition = {
  name: "addToCart",
  description:
    "Add a product by exact name or SKU to the current cart. Validates the combined quantity and available stock.",
  parameters: z.object({
    productName: z.string().min(1),
    quantity: z.number().int().min(1).max(10000).default(1),
  }),
  handler: async (args, ctx) => {
    const { data, error } = await (ctx.supabase as any).rpc(
      "mutate_widget_cart",
      {
        p_tenant_id: ctx.tenantId,
        p_session_id: ctx.sessionId,
        p_action: "add",
        p_product: args.productName,
        p_quantity: args.quantity,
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
    return {
      success: true,
      message: "Produk ditambahkan ke keranjang.",
      cart: data,
    };
  },
};
