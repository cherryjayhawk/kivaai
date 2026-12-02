import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';

const contacts = new Hono();

/**
 * GET /v1/dashboard/contacts
 *
 * List contacts with filtering, search, and pagination.
 * Supports: ?status=warm&search=budi&tag=vip&page=1&limit=20
 */
contacts.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  const status = c.req.query('status');
  const search = c.req.query('search');
  const tag = c.req.query('tag');
  const page = parseInt(c.req.query('page') || '1', 10);
  const limit = parseInt(c.req.query('limit') || '20', 10);
  const offset = (page - 1) * limit;

  let query = (supabase as any)
    .from('contacts')
    .select('id, name, phone, email, status, tags, source, first_seen, last_seen, metadata', { count: 'exact' })
    .eq('tenant_id', tenantId)
    .order('last_seen', { ascending: false })
    .range(offset, offset + limit - 1);

  if (status) {
    query = query.eq('status', status);
  }

  if (search) {
    query = query.or(`name.ilike.%${search}%,email.ilike.%${search}%,phone.ilike.%${search}%`);
  }

  if (tag) {
    query = query.contains('tags', [tag]);
  }

  const { data, error, count } = await query;

  if (error) {
    console.error('[Contacts] List error:', error);
    throw new HTTPException(500, { message: 'Gagal mengambil daftar kontak.' });
  }

  return c.json({
    contacts: data || [],
    pagination: {
      page,
      limit,
      total: count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  });
});

/**
 * GET /v1/dashboard/contacts/:id
 *
 * Contact detail with conversation timeline.
 */
contacts.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const contactId = c.req.param('id');
  const supabase = getAdminClient();

  // Get contact
  const { data: contact, error: contactError } = await (supabase as any)
    .from('contacts')
    .select('*')
    .eq('id', contactId)
    .eq('tenant_id', tenantId)
    .single();

  if (contactError || !contact) {
    throw new HTTPException(404, { message: 'Kontak tidak ditemukan.' });
  }

  // Get conversation messages for this contact's sessions
  const { data: sessions } = await (supabase as any)
    .from('chat_sessions')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('contact_id', contactId);

  let messages: any[] = [];
  if (sessions && sessions.length > 0) {
    const sessionIds = sessions.map((s: any) => s.id);
    const { data: msgs } = await (supabase as any)
      .from('messages')
      .select('id, role, content, created_at, session_id')
      .eq('tenant_id', tenantId)
      .in('session_id', sessionIds)
      .order('created_at', { ascending: true })
      .limit(200);
    messages = msgs || [];
  }

  return c.json({ contact, messages });
});

/**
 * PATCH /v1/dashboard/contacts/:id
 *
 * Update contact status, tags, or info.
 */
contacts.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const contactId = c.req.param('id');
  const body = await c.req.json();
  const supabase = getAdminClient();

  const updates: Record<string, any> = {
    last_seen: new Date().toISOString(),
  };

  if (body.status) updates.status = body.status;
  if (body.tags) updates.tags = body.tags;
  if (body.name !== undefined) updates.name = body.name;
  if (body.phone !== undefined) updates.phone = body.phone;
  if (body.email !== undefined) updates.email = body.email;

  const { data, error } = await (supabase as any)
    .from('contacts')
    .update(updates)
    .eq('id', contactId)
    .eq('tenant_id', tenantId)
    .select('*')
    .single();

  if (error || !data) {
    throw new HTTPException(404, { message: 'Kontak tidak ditemukan.' });
  }

  return c.json({ contact: data });
});

/**
 * DELETE /v1/dashboard/contacts/:id
 */
contacts.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const contactId = c.req.param('id');
  const supabase = getAdminClient();

  const { error } = await (supabase as any)
    .from('contacts')
    .delete()
    .eq('id', contactId)
    .eq('tenant_id', tenantId);

  if (error) {
    throw new HTTPException(500, { message: 'Gagal menghapus kontak.' });
  }

  return c.json({ message: 'Kontak berhasil dihapus.' });
});

/**
 * POST /v1/dashboard/contacts/import
 *
 * CSV bulk import. Expects JSON body with array of contact objects.
 * The dashboard parses CSV client-side and sends structured data.
 */
contacts.post('/import', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const body = await c.req.json();
  const supabase = getAdminClient();

  if (!body.contacts || !Array.isArray(body.contacts)) {
    throw new HTTPException(400, { message: 'Field "contacts" harus berupa array.' });
  }

  const rows = body.contacts.map((contact: any) => ({
    tenant_id: tenantId,
    session_id: `import_${crypto.randomUUID()}`,
    name: contact.name || null,
    phone: contact.phone || null,
    email: contact.email || null,
    source: 'csv_import',
    status: contact.status || 'new',
    tags: contact.tags || [],
    metadata: { imported_at: new Date().toISOString() },
  }));

  // Insert in batches of 100
  let imported = 0;
  let failed = 0;
  const batchSize = 100;

  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const { error } = await (supabase as any)
      .from('contacts')
      .insert(batch);

    if (error) {
      console.error('[Contacts] Import batch error:', error);
      failed += batch.length;
    } else {
      imported += batch.length;
    }
  }

  return c.json({
    message: `Import selesai: ${imported} berhasil, ${failed} gagal.`,
    imported,
    failed,
    total: rows.length,
  });
});

export default contacts;
