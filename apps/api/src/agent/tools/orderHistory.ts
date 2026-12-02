import { z } from 'zod';
import type { ToolDefinition } from './registry';

const OrderHistorySchema = z.object({
  limit: z.number().int().min(1).max(10).default(5).describe('Number of recent orders to return'),
});

/**
 * orderHistory — returns recent orders for the current session.
 */
export const orderHistoryTool: ToolDefinition = {
  name: 'orderHistory',
  description:
    'View recent order history for the current user session. Returns the last few orders with their status and items. Use when users ask about their past orders or purchase history.',
  parameters: OrderHistorySchema,
  handler: async (args, ctx) => {
    const { limit } = args;

    // Find orders linked to this session via metadata or cart
    const { data: orders } = await (ctx.supabase as any)
      .from('orders')
      .select('midtrans_order_id, amount, status, payment_type, items_snapshot, created_at')
      .eq('tenant_id', ctx.tenantId)
      .contains('metadata', { session_id: ctx.sessionId })
      .order('created_at', { ascending: false })
      .limit(limit);

    if (!orders || orders.length === 0) {
      return {
        found: false,
        message: 'Belum ada riwayat pesanan.',
        orders: [],
      };
    }

    const statusLabels: Record<string, string> = {
      pending: 'Menunggu Pembayaran',
      paid: 'Pembayaran Diterima',
      shipped: 'Dalam Pengiriman',
      delivered: 'Terkirim',
      cancelled: 'Dibatalkan',
      refunded: 'Dikembalikan',
    };

    return {
      found: true,
      orders: orders.map((o: any) => ({
        orderId: o.midtrans_order_id,
        status: o.status,
        statusLabel: statusLabels[o.status] || o.status,
        amount: parseFloat(o.amount),
        paymentType: o.payment_type,
        itemCount: (o.items_snapshot || []).reduce(
          (sum: number, i: any) => sum + (i.quantity || 1),
          0
        ),
        itemNames: (o.items_snapshot || []).map((i: any) => i.name).join(', '),
        createdAt: o.created_at,
      })),
    };
  },
};
