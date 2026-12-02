import { getAdminClient } from './supabase';
import { parseDocument } from './parser';
import { chunkText } from './chunker';
import { generateEmbeddings } from './embeddings';

/**
 * Process a document through the full RAG pipeline:
 * 1. Download file from Supabase Storage
 * 2. Parse → extract text
 * 3. Chunk → split into ~500-token segments
 * 4. Embed → generate OpenAI embeddings
 * 5. Upsert chunks to document_chunks
 * 6. Update document status
 */
export async function processDocument(
  documentId: string,
  tenantId: string
): Promise<void> {
  const supabase = getAdminClient();

  try {
    // 1. Update status to processing
    await (supabase as any)
      .from('documents')
      .update({ status: 'processing', updated_at: new Date().toISOString() })
      .eq('id', documentId);

    // 2. Get document record
    const { data: doc, error: docError } = await (supabase as any)
      .from('documents')
      .select('*')
      .eq('id', documentId)
      .single();

    if (docError || !doc) {
      throw new Error(`Document not found: ${documentId}`);
    }

    // 3. Download file from storage
    const { data: fileData, error: downloadError } = await supabase.storage
      .from('documents')
      .download(doc.storage_path);

    if (downloadError || !fileData) {
      throw new Error(`Failed to download file: ${downloadError?.message}`);
    }

    // 4. Parse document → extract text
    const arrayBuffer = await fileData.arrayBuffer();
    const text = await parseDocument(arrayBuffer, doc.mime_type);

    if (!text || text.trim().length === 0) {
      throw new Error('Document contains no extractable text');
    }

    console.log(
      `[Pipeline] Document ${documentId}: extracted ${text.length} chars`
    );

    // 5. Chunk the text
    const chunks = chunkText(text, { maxTokens: 500, overlapTokens: 50 });

    console.log(
      `[Pipeline] Document ${documentId}: created ${chunks.length} chunks`
    );

    // 6. Generate embeddings for all chunks
    const chunkTexts = chunks.map((c) => c.content);
    const embeddings = await generateEmbeddings(chunkTexts);

    console.log(
      `[Pipeline] Document ${documentId}: generated ${embeddings.length} embeddings`
    );

    // 7. Delete any existing chunks for this document (re-processing)
    await (supabase as any)
      .from('document_chunks')
      .delete()
      .eq('document_id', documentId);

    // 8. Insert chunks with embeddings
    const chunkRecords = chunks.map((chunk, i) => ({
      tenant_id: tenantId,
      document_id: documentId,
      content: chunk.content,
      embedding: JSON.stringify(embeddings[i]),
      metadata: {
        filename: doc.filename,
        chunk_index: chunk.index,
        token_estimate: chunk.tokenEstimate,
      },
      chunk_index: chunk.index,
    }));

    // Insert in batches of 50
    const batchSize = 50;
    for (let i = 0; i < chunkRecords.length; i += batchSize) {
      const batch = chunkRecords.slice(i, i + batchSize);
      const { error: insertError } = await (supabase as any)
        .from('document_chunks')
        .insert(batch);

      if (insertError) {
        throw new Error(`Failed to insert chunks: ${insertError.message}`);
      }
    }

    // 9. Update document status to processed
    await (supabase as any)
      .from('documents')
      .update({
        status: 'processed',
        chunk_count: chunks.length,
        updated_at: new Date().toISOString(),
      })
      .eq('id', documentId);

    console.log(
      `[Pipeline] Document ${documentId}: processed successfully (${chunks.length} chunks)`
    );
  } catch (error) {
    console.error(`[Pipeline] Document ${documentId} failed:`, error);

    // Update status to failed
    await (supabase as any)
      .from('documents')
      .update({
        status: 'failed',
        updated_at: new Date().toISOString(),
      })
      .eq('id', documentId);

    throw error;
  }
}
