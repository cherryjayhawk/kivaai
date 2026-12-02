import { z } from "zod";
import type { ToolDefinition } from "./registry";
import { reconcilePayment } from "../../lib/payments";

const TrackOrderSchema = z.object({
  orderId: z
    .string()
    .describe(
      'Order ID or partial order ID to look up (e.g. "ORD-xxx" or just the last few characters)',
    ),
});

/**
 * trackOrder — check order status and timeline.
 */
export const trackOrderTool: ToolDefinition = {
  name: "trackOrder",
  description:
    "Check the status of an order by order ID. Returns the current status, payment info, items, and timeline. Use when users ask about their order status or tracking.",
  parameters: TrackOrderSchema,
  handler: async (args, ctx) => {
    const { orderId } = args;

    // Try exact match first, then partial
    let { data: order } = await (ctx.supabase as any)
      .from("orders")
      .select("*")
      .eq("tenant_id", ctx.tenantId)
      .contains("metadata", { session_id: ctx.sessionId })
      .eq("midtrans_order_id", orderId)
      .single();

    if (!order) {
      // Partial match
      const { data: orders } = await (ctx.supabase as any)
        .from("orders")
        .select("*")
        .eq("tenant_id", ctx.tenantId)
        .contains("metadata", { session_id: ctx.sessionId })
        .ilike("midtrans_order_id", `%${orderId}%`)
        .limit(1);

      order = orders?.[0] || null;
    }

    if (!order) {
      return {
        found: false,
        message: `Pesanan dengan ID "${orderId}" tidak ditemukan.`,
      };
    }

    if (order.payment_type === "qris" && order.status === "pending") {
      try {
        order = await reconcilePayment(ctx.supabase, order);
      } catch {
        return {
          found: true,
          message:
            "Status pembayaran belum dapat diverifikasi. Coba lagi; jangan bayar ulang.",
        };
      }
    }

    const statusLabels: Record<string, string> = {
      pending: "Menunggu Pembayaran",
      paid: "Pembayaran Diterima",
      shipped: "Dalam Pengiriman",
      delivered: "Terkirim",
      cancelled: "Dibatalkan",
      refunded: "Dikembalikan",
    };

    const items = (order.items_snapshot || []).map((i: any) => ({
      name: i.name,
      quantity: i.quantity,
      price: i.price,
      subtotal: i.subtotal || i.price * i.quantity,
    }));

    // Issue fresh links only to the owning buyer after verified payment.
    const downloadLinks: Array<{ name: string; url: string }> = [];
    if (["paid", "shipped", "delivered"].includes(order.status)) {
      const { data: products } = await (ctx.supabase as any)
        .from("products")
        .select("name, attributes")
        .eq("tenant_id", ctx.tenantId)
        .in(
          "id",
          (order.items_snapshot || []).map((i: any) => i.product_id),
        );
      for (const product of products || []) {
        if (!product.attributes?.digital_file_path) continue;
        const { data } = await ctx.supabase.storage
          .from("product-images")
          .createSignedUrl(product.attributes.digital_file_path, 3600);
        if (data?.signedUrl)
          downloadLinks.push({ name: product.name, url: data.signedUrl });
      }
    }

    return {
      found: true,
      order: {
        orderId: order.midtrans_order_id,
        status: order.status,
        statusLabel: statusLabels[order.status] || order.status,
        amount: parseFloat(order.amount),
        paymentType: order.payment_type,
        items,
        createdAt: order.created_at,
        updatedAt: order.updated_at,
        downloadLinks: downloadLinks.length > 0 ? downloadLinks : undefined,
      },
    };
  },
};
