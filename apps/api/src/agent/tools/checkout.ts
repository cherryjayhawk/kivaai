import { z } from "zod";
import { checkoutQRIS } from "../../lib/payments";
import type { ToolDefinition } from "./registry";
export const checkoutTool: ToolDefinition = {
  name: "checkout",
  description:
    "Create or resume a dynamic QRIS payment for the current cart. Call only when the customer asks to checkout. QRIS is the only supported method.",
  parameters: z.object({
    paymentMethod: z.literal("qris").default("qris").describe("Use QRIS"),
  }),
  handler: async (args, ctx) => {
    if (args.paymentMethod && args.paymentMethod !== "qris")
      return { success: false, message: "Saat ini hanya QRIS yang tersedia." };
    return checkoutQRIS(ctx.supabase, ctx.tenantId, ctx.sessionId);
  },
};
