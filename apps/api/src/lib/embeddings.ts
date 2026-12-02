import { getOpenAIClient } from './openai';

/**
 * Generate a single embedding using OpenAI text-embedding-3-small.
 * Returns a 1536-dimensional vector.
 */
export async function generateEmbedding(text: string): Promise<number[]> {
  const openai = getOpenAIClient();

  // Truncate to ~8000 tokens (~32000 chars) to stay within model limits
  const truncated = text.slice(0, 32000);

  const response = await openai.embeddings.create({
    model: 'text-embedding-3-small',
    input: truncated,
  });

  return response.data[0].embedding;
}

/**
 * Generate embeddings for multiple texts in a single API call.
 * OpenAI supports batching up to 2048 inputs.
 */
export async function generateEmbeddings(
  texts: string[]
): Promise<number[][]> {
  if (texts.length === 0) return [];

  const openai = getOpenAIClient();

  // Truncate each text
  const truncated = texts.map((t) => t.slice(0, 32000));

  // Batch in groups of 100 to avoid rate limits
  const batchSize = 100;
  const allEmbeddings: number[][] = [];

  for (let i = 0; i < truncated.length; i += batchSize) {
    const batch = truncated.slice(i, i + batchSize);
    const response = await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: batch,
    });

    allEmbeddings.push(...response.data.map((d) => d.embedding));
  }

  return allEmbeddings;
}
