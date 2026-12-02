import { Hono } from 'hono';
import { z } from 'zod';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';
import { getMimeType, isSupportedFileType, MAX_FILE_SIZE } from '../../lib/parser';
import { processDocument } from '../../lib/pipeline';

const documents = new Hono();

/**
 * POST /v1/documents/upload
 *
 * Upload a document for RAG processing.
 * Accepts multipart/form-data with a single file field.
 * Stores in Supabase Storage, creates DB record, triggers async processing.
 */
documents.post('/upload', async (c) => {
  const tenantId = c.get('tenantId') as string;

  const body = await c.req.parseBody();
  const file = body['file'];

  if (!file || !(file instanceof File)) {
    throw new HTTPException(400, { message: 'No file provided. Use "file" field.' });
  }

  // Validate file size
  if (file.size > MAX_FILE_SIZE) {
    throw new HTTPException(400, {
      message: `File terlalu besar. Maksimal ${MAX_FILE_SIZE / 1024 / 1024}MB.`,
    });
  }

  // Validate file type
  const mimeType = getMimeType(file.name) || file.type;
  if (!isSupportedFileType(mimeType)) {
    throw new HTTPException(400, {
      message: 'Tipe file tidak didukung. Gunakan PDF, TXT, CSV, atau MD.',
    });
  }

  const supabase = getAdminClient();

  // Generate unique storage path
  const fileId = crypto.randomUUID();
  const storagePath = `${tenantId}/${fileId}_${file.name}`;

  // Upload to Supabase Storage
  const arrayBuffer = await file.arrayBuffer();
  const { error: uploadError } = await supabase.storage
    .from('documents')
    .upload(storagePath, arrayBuffer, {
      contentType: mimeType,
      upsert: false,
    });

  if (uploadError) {
    console.error('[Documents] Upload error:', uploadError);
    throw new HTTPException(500, { message: 'Gagal mengupload file.' });
  }

  // Create document record
  const { data: doc, error: docError } = await (supabase as any)
    .from('documents')
    .insert({
      tenant_id: tenantId,
      filename: file.name,
      storage_path: storagePath,
      mime_type: mimeType,
      status: 'pending',
    })
    .select('id, filename, status, created_at')
    .single();

  if (docError) {
    // Clean up uploaded file
    await supabase.storage.from('documents').remove([storagePath]);
    console.error('[Documents] DB insert error:', docError);
    throw new HTTPException(500, { message: 'Gagal menyimpan dokumen.' });
  }

  // Trigger async processing (fire-and-forget)
  processDocument(doc.id, tenantId).catch((err) => {
    console.error(`[Documents] Async processing failed for ${doc.id}:`, err);
  });

  return c.json({
    document: doc,
    message: 'Dokumen berhasil diupload dan sedang diproses.',
  }, 201);
});

/**
 * GET /v1/documents
 *
 * List all documents for the tenant.
 */
documents.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  const { data, error } = await (supabase as any)
    .from('documents')
    .select('id, filename, mime_type, chunk_count, status, is_active, created_at, updated_at')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false });

  if (error) {
    console.error('[Documents] List error:', error);
    throw new HTTPException(500, { message: 'Gagal mengambil daftar dokumen.' });
  }

  return c.json({ documents: data || [] });
});

/**
 * DELETE /v1/documents/:id
 *
 * Delete a document, its storage file, and all associated chunks.
 */
documents.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const documentId = c.req.param('id');
  const supabase = getAdminClient();

  // Get document to find storage path
  const { data: doc, error: docError } = await (supabase as any)
    .from('documents')
    .select('id, storage_path')
    .eq('id', documentId)
    .eq('tenant_id', tenantId)
    .single();

  if (docError || !doc) {
    throw new HTTPException(404, { message: 'Dokumen tidak ditemukan.' });
  }

  // Delete chunks
  await (supabase as any)
    .from('document_chunks')
    .delete()
    .eq('document_id', documentId);

  // Delete storage file
  await supabase.storage.from('documents').remove([doc.storage_path]);

  // Delete document record
  await (supabase as any)
    .from('documents')
    .delete()
    .eq('id', documentId);

  return c.json({ message: 'Dokumen berhasil dihapus.' });
});

/**
 * PATCH /v1/documents/:id
 *
 * Toggle document active status.
 */
documents.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const documentId = c.req.param('id');
  const body = await c.req.json();
  const supabase = getAdminClient();

  const updates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  if (typeof body.is_active === 'boolean') {
    updates.is_active = body.is_active;
  }

  const { data, error } = await (supabase as any)
    .from('documents')
    .update(updates)
    .eq('id', documentId)
    .eq('tenant_id', tenantId)
    .select('id, filename, is_active, status')
    .single();

  if (error || !data) {
    throw new HTTPException(404, { message: 'Dokumen tidak ditemukan.' });
  }

  return c.json({ document: data });
});

export default documents;
