import { z } from 'zod';
import type { ToolDefinition } from './registry';
import { generateEmbedding } from '../../lib/embeddings';

const SearchProductsSchema = z.object({
  query: z.string().describe('Keyword or natural language search query'),
  category: z.string().optional().describe('Product category filter'),
  maxPrice: z.number().optional().describe('Maximum price in IDR'),
  minPrice: z.number().optional().describe('Minimum price in IDR'),
  inStock: z.boolean().default(true).describe('Only show in-stock products'),
});

/**
 * searchProducts — searches the tenant product catalog.
 *
 * Hybrid search:
 * 1. Try pgvector semantic search on product embeddings
 * 2. Fall back to keyword (ilike) search on name/description
 * 3. Apply category, price range, and stock filters
 */
export const searchProductsTool: ToolDefinition = {
  name: 'searchProducts',
  description:
    'Search the product catalog for items matching a query. Supports keyword search, category filtering, price range, and stock availability. Use when users ask about products, prices, or want recommendations.',
  parameters: SearchProductsSchema,
  handler: async (args, ctx) => {
    const { query, category, maxPrice, minPrice, inStock } = args;

    // Try semantic search first
    try {
      const queryEmbedding = await generateEmbedding(query);

      const { data: semanticResults, error: rpcError } = await (
        ctx.supabase as any
      ).rpc('match_products', {
        query_embedding: JSON.stringify(queryEmbedding),
        match_tenant_id: ctx.tenantId,
        match_count: 5,
        match_threshold: 0.3,
      });

      if (!rpcError && semanticResults && semanticResults.length > 0) {
        // Apply additional filters to semantic results
        let filtered = semanticResults;
        if (category) {
          filtered = filtered.filter(
            (p: any) =>
              p.category?.toLowerCase() === category.toLowerCase()
          );
        }
        if (maxPrice) {
          filtered = filtered.filter(
            (p: any) => parseFloat(p.price) <= maxPrice
          );
        }
        if (minPrice) {
          filtered = filtered.filter(
            (p: any) => parseFloat(p.price) >= minPrice
          );
        }
        if (inStock) {
          filtered = filtered.filter(
            (p: any) => p.stock_quantity > 0
          );
        }

        if (filtered.length > 0) {
          return {
            found: true,
            searchType: 'semantic',
            products: filtered.map(formatProduct),
          };
        }
      }
    } catch (e) {
      console.warn('[searchProducts] Semantic search failed, falling back:', e);
    }

    // Fallback: keyword search
    let dbQuery = (ctx.supabase as any)
      .from('products')
      .select(
        'id, sku, name, description, price, compare_at_price, category, attributes, stock_quantity, images, is_active'
      )
      .eq('tenant_id', ctx.tenantId)
      .eq('is_active', true)
      .or(
        `name.ilike.%${query}%,description.ilike.%${query}%,category.ilike.%${query}%`
      );

    if (category) {
      dbQuery = dbQuery.ilike('category', `%${category}%`);
    }
    if (maxPrice) {
      dbQuery = dbQuery.lte('price', maxPrice);
    }
    if (minPrice) {
      dbQuery = dbQuery.gte('price', minPrice);
    }
    if (inStock) {
      dbQuery = dbQuery.gt('stock_quantity', 0);
    }

    const { data, error } = await dbQuery.limit(5);

    if (error) {
      console.error('[searchProducts] DB error:', error);
      return {
        found: false,
        message: 'Terjadi kesalahan saat mencari produk.',
      };
    }

    if (!data || data.length === 0) {
      return {
        found: false,
        message: 'Tidak ada produk yang cocok dengan pencarian Anda.',
      };
    }

    return {
      found: true,
      searchType: 'keyword',
      products: data.map(formatProduct),
    };
  },
};

function formatProduct(p: any) {
  return {
    id: p.id,
    sku: p.sku,
    name: p.name,
    description: p.description?.slice(0, 200),
    price: parseFloat(p.price),
    compareAtPrice: p.compare_at_price
      ? parseFloat(p.compare_at_price)
      : null,
    category: p.category,
    stockQuantity: p.stock_quantity,
    inStock: p.stock_quantity > 0,
    attributes: p.attributes,
    image: p.images?.[0] || null,
  };
}
