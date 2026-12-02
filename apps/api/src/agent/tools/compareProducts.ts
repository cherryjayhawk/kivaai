import { z } from 'zod';
import type { ToolDefinition } from './registry';

const CompareProductsSchema = z.object({
  products: z
    .array(z.string())
    .min(2)
    .max(3)
    .describe(
      'Array of 2-3 product names or SKUs to compare'
    ),
});

/**
 * compareProducts — structured comparison of 2-3 products.
 *
 * Looks up each product and returns a side-by-side comparison
 * of price, stock, category, and key attributes.
 */
export const compareProductsTool: ToolDefinition = {
  name: 'compareProducts',
  description:
    'Compare 2 to 3 products side by side. Returns a structured comparison of price, stock, features, and attributes. Use when users ask to compare products or want to know the differences.',
  parameters: CompareProductsSchema,
  handler: async (args, ctx) => {
    const { products: queries } = args;
    const found: any[] = [];
    const notFound: string[] = [];

    for (const query of queries) {
      // Try SKU first, then name search
      let { data: product } = await (ctx.supabase as any)
        .from('products')
        .select(
          'id, sku, name, description, price, compare_at_price, category, attributes, stock_quantity, images'
        )
        .eq('tenant_id', ctx.tenantId)
        .eq('is_active', true)
        .eq('sku', query)
        .single();

      if (!product) {
        const { data: results } = await (ctx.supabase as any)
          .from('products')
          .select(
            'id, sku, name, description, price, compare_at_price, category, attributes, stock_quantity, images'
          )
          .eq('tenant_id', ctx.tenantId)
          .eq('is_active', true)
          .ilike('name', `%${query}%`)
          .limit(1);

        product = results?.[0] || null;
      }

      if (product) {
        found.push({
          name: product.name,
          sku: product.sku,
          description: product.description?.slice(0, 150),
          price: parseFloat(product.price),
          compareAtPrice: product.compare_at_price
            ? parseFloat(product.compare_at_price)
            : null,
          category: product.category,
          stockQuantity: product.stock_quantity,
          inStock: product.stock_quantity > 0,
          attributes: product.attributes || {},
          image: product.images?.[0] || null,
        });
      } else {
        notFound.push(query);
      }
    }

    if (found.length < 2) {
      return {
        success: false,
        message: `Tidak cukup produk ditemukan untuk perbandingan. Tidak ditemukan: ${notFound.join(', ')}`,
        found: found.length,
      };
    }

    // Build comparison highlights
    const cheapest = found.reduce((a, b) =>
      a.price < b.price ? a : b
    );
    const mostStock = found.reduce((a, b) =>
      a.stockQuantity > b.stockQuantity ? a : b
    );

    // Collect all unique attribute keys
    const allAttrKeys = [
      ...new Set(found.flatMap((p) => Object.keys(p.attributes))),
    ];

    return {
      success: true,
      comparison: found,
      highlights: {
        cheapest: cheapest.name,
        cheapestPrice: cheapest.price,
        mostStock: mostStock.name,
        mostStockQuantity: mostStock.stockQuantity,
      },
      attributeKeys: allAttrKeys,
      notFound,
    };
  },
};
