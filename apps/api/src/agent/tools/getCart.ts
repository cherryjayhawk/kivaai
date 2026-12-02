import { z } from 'zod';
import type { ToolDefinition } from './registry';

const GetCartSchema = z.object({});

/**
 * getCart — returns the current cart contents.
 */
export const getCartTool: ToolDefinition = {
  name: 'getCart',
  description:
    'View the current shopping cart contents, including items, quantities, prices, and total. Use when users ask to see their cart or want to review before checkout.',
  parameters: GetCartSchema,
  handler: async (_args, ctx) => {
    const { data: cart } = await (ctx.supabase as any)
      .from('carts')
      .select('id, items, updated_at')
      .eq('tenant_id', ctx.tenantId)
      .eq('session_id', ctx.sessionId)
      .eq('status', 'active')
      .single();

    if (!cart || !cart.items || cart.items.length === 0) {
      return {
        empty: true,
        message: 'Keranjang belanja kosong.',
        cart: { items: [], total: 0, itemCount: 0 },
      };
    }

    const items = cart.items;
    const total = items.reduce(
      (sum: number, i: any) => sum + i.price * i.quantity,
      0
    );

    return {
      empty: false,
      cart: {
        items: items.map((i: any) => ({
          name: i.name,
          sku: i.sku,
          quantity: i.quantity,
          price: i.price,
          subtotal: i.price * i.quantity,
          image: i.image,
        })),
        total,
        itemCount: items.reduce((sum: number, i: any) => sum + i.quantity, 0),
      },
    };
  },
};
