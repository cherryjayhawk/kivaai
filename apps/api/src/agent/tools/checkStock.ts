import { z } from 'zod';
import type { ToolDefinition } from './registry';

const CheckStockSchema = z.object({
  query: z
    .string()
    .describe('Product name or SKU to check stock for'),
});

/**
 * checkStock — real-time inventory lookup.
 *
 * Searches by name (ilike) or exact SKU match.
 */
export const checkStockTool: ToolDefinition = {
  name: 'checkStock',
  description:
    'Check the current stock/inventory level for a specific product by name or SKU. Use when users ask about product availability or stock quantity.',
  parameters: CheckStockSchema,
  handler: async (args, ctx) => {
    const { query } = args;

    // Try exact SKU match first
    let { data: product, error } = await (ctx.supabase as any)
      .from('products')
      .select('id, sku, name, stock_quantity, is_active, price')
      .eq('tenant_id', ctx.tenantId)
      .eq('sku', query)
      .single();

    // If no SKU match, search by name
    if (!product) {
      const { data: products, error: searchError } = await (
        ctx.supabase as any
      )
        .from('products')
        .select('id, sku, name, stock_quantity, is_active, price')
        .eq('tenant_id', ctx.tenantId)
        .ilike('name', `%${query}%`)
        .limit(1);

      if (searchError || !products || products.length === 0) {
        return {
          found: false,
          message: `Produk "${query}" tidak ditemukan di katalog.`,
        };
      }

      product = products[0];
    }

    const stockStatus =
      product.stock_quantity <= 0
        ? 'habis'
        : product.stock_quantity <= 10
          ? 'stok terbatas'
          : 'tersedia';

    return {
      found: true,
      product: {
        name: product.name,
        sku: product.sku,
        stockQuantity: product.stock_quantity,
        status: stockStatus,
        isActive: product.is_active,
        price: parseFloat(product.price),
      },
    };
  },
};
