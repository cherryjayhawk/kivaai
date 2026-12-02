/**
 * Semantic text chunking strategy.
 *
 * Splits text into chunks of approximately `maxTokens` tokens,
 * respecting paragraph and sentence boundaries.
 * Each chunk overlaps with the next by `overlapTokens` tokens.
 */

// Rough approximation: 1 token ≈ 4 characters for English/Indonesian
const CHARS_PER_TOKEN = 4;

export interface ChunkOptions {
  maxTokens?: number;
  overlapTokens?: number;
}

export interface TextChunk {
  content: string;
  index: number;
  tokenEstimate: number;
}

/**
 * Estimate the number of tokens in a string.
 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Split text into paragraphs, preserving structure.
 */
function splitParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * Split a paragraph into sentences.
 */
function splitSentences(text: string): string[] {
  // Split on sentence-ending punctuation followed by space or newline
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Chunk text into segments of approximately maxTokens,
 * respecting paragraph and sentence boundaries.
 */
export function chunkText(
  text: string,
  options: ChunkOptions = {}
): TextChunk[] {
  const { maxTokens = 500, overlapTokens = 50 } = options;
  const maxChars = maxTokens * CHARS_PER_TOKEN;
  const overlapChars = overlapTokens * CHARS_PER_TOKEN;

  // If the entire text fits in one chunk, return it directly
  if (estimateTokens(text) <= maxTokens) {
    return [
      {
        content: text.trim(),
        index: 0,
        tokenEstimate: estimateTokens(text),
      },
    ];
  }

  const paragraphs = splitParagraphs(text);
  const chunks: TextChunk[] = [];
  let currentChunk = '';
  let chunkIndex = 0;

  for (const paragraph of paragraphs) {
    // If adding this paragraph would exceed the limit
    if (
      currentChunk.length > 0 &&
      currentChunk.length + paragraph.length + 2 > maxChars
    ) {
      // Save current chunk
      if (currentChunk.trim().length > 0) {
        chunks.push({
          content: currentChunk.trim(),
          index: chunkIndex++,
          tokenEstimate: estimateTokens(currentChunk),
        });
      }

      // Start new chunk with overlap from end of previous chunk
      if (overlapChars > 0 && currentChunk.length > overlapChars) {
        // Take last overlapChars from previous chunk
        const overlapText = currentChunk.slice(-overlapChars);
        // Find sentence boundary in overlap
        const sentences = splitSentences(overlapText);
        currentChunk =
          sentences.length > 1
            ? sentences.slice(-1).join(' ') + '\n\n'
            : '';
      } else {
        currentChunk = '';
      }
    }

    // If single paragraph is too long, split by sentences
    if (paragraph.length > maxChars) {
      const sentences = splitSentences(paragraph);
      for (const sentence of sentences) {
        if (
          currentChunk.length > 0 &&
          currentChunk.length + sentence.length + 1 > maxChars
        ) {
          if (currentChunk.trim().length > 0) {
            chunks.push({
              content: currentChunk.trim(),
              index: chunkIndex++,
              tokenEstimate: estimateTokens(currentChunk),
            });
          }
          currentChunk = '';
        }
        currentChunk += (currentChunk.length > 0 ? ' ' : '') + sentence;
      }
    } else {
      currentChunk +=
        (currentChunk.length > 0 ? '\n\n' : '') + paragraph;
    }
  }

  // Don't forget the last chunk
  if (currentChunk.trim().length > 0) {
    chunks.push({
      content: currentChunk.trim(),
      index: chunkIndex,
      tokenEstimate: estimateTokens(currentChunk),
    });
  }

  return chunks;
}
