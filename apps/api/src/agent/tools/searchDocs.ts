import { z } from 'zod';
import type { ToolDefinition } from './registry';
import { generateEmbedding } from '../../lib/embeddings';

const SearchDocsSchema = z.object({
  query: z.string().describe('Search query in natural language or keywords'),
});

/**
 * searchDocs — searches the tenant's document knowledge base
 * using pgvector cosine similarity.
 *
 * Flow: embed query → call match_document_chunks RPC → return top 3 results.
 * Only searches documents where is_active = true.
 */
export const searchDocsTool: ToolDefinition = {
  name: 'searchDocs',
  description:
    'Search the knowledge base for relevant documents and FAQ answers. Use this when the user asks about products, policies, how-to questions, or anything that might be in the documentation.',
  parameters: SearchDocsSchema,
  handler: async (args, ctx) => {
    const { query } = args;

    try {
      // Generate embedding for the search query
      const queryEmbedding = await generateEmbedding(query);

      // Call the pgvector similarity search function
      const { data: chunks, error } = await (ctx.supabase as any).rpc(
        'match_document_chunks',
        {
          query_embedding: JSON.stringify(queryEmbedding),
          match_tenant_id: ctx.tenantId,
          match_count: 3,
          match_threshold: 0.3,
        }
      );

      if (error) {
        console.error('[searchDocs] RPC error:', error);
        // Fallback to text search if vector search fails
        return fallbackTextSearch(ctx, query);
      }

      if (!chunks || chunks.length === 0) {
        return {
          found: false,
          message:
            'Tidak ditemukan informasi yang relevan dalam knowledge base.',
        };
      }

      return {
        found: true,
        results: chunks.map((chunk: any) => ({
          content: chunk.content,
          similarity: chunk.similarity,
          metadata: chunk.metadata,
        })),
      };
    } catch (error) {
      console.error('[searchDocs] Error:', error);
      // Fallback to text search
      return fallbackTextSearch(ctx, query);
    }
  },
};

/**
 * Fallback text search when vector search is unavailable.
 */
async function fallbackTextSearch(ctx: any, query: string) {
  const { data: chunks, error } = await (ctx.supabase as any)
    .from('document_chunks')
    .select('content, metadata')
    .eq('tenant_id', ctx.tenantId)
    .ilike('content', `%${query}%`)
    .limit(3);

  if (error || !chunks || chunks.length === 0) {
    return {
      found: false,
      message:
        'Tidak ditemukan informasi yang relevan dalam knowledge base.',
    };
  }

  return {
    found: true,
    results: chunks.map((chunk: any) => ({
      content: chunk.content,
      metadata: chunk.metadata,
    })),
  };
}
