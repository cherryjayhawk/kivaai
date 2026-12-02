import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';

const conversations = new Hono();

/**
 * GET /v1/dashboard/conversations
 *
 * List active chat sessions with latest message preview.
 * Supports: ?status=active&page=1&limit=20
 */
conversations.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  const status = c.req.query('status') || 'active';
  const page = parseInt(c.req.query('page') || '1', 10);
  const limit = parseInt(c.req.query('limit') || '20', 10);
  const offset = (page - 1) * limit;

  // Get sessions with contact info
  let query = (supabase as any)
    .from('chat_sessions')
    .select(`
      id, status, created_at, ended_at, origin, fingerprint,
      contact:contacts(id, name, email, phone)
    `, { count: 'exact' })
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (status !== 'all') {
    query = query.eq('status', status);
  }

  const { data: sessions, error, count } = await query;

  if (error) {
    console.error('[Conversations] List error:', error);
    throw new HTTPException(500, { message: 'Gagal mengambil daftar percakapan.' });
  }

  // Get latest message for each session
  const sessionsWithPreview = await Promise.all(
    (sessions || []).map(async (session: any) => {
      const { data: latestMsg } = await (supabase as any)
        .from('messages')
        .select('content, role, created_at')
        .eq('session_id', session.id)
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(1)
        .single();

      return {
        ...session,
        latestMessage: latestMsg || null,
      };
    })
  );

  return c.json({
    conversations: sessionsWithPreview,
    pagination: {
      page,
      limit,
      total: count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  });
});

/**
 * GET /v1/dashboard/conversations/:sessionId/messages
 *
 * Full message history for a session.
 */
conversations.get('/:sessionId/messages', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const sessionId = c.req.param('sessionId');
  const supabase = getAdminClient();

  // Verify session belongs to tenant
  const { data: session, error: sessionError } = await (supabase as any)
    .from('chat_sessions')
    .select('id, status, created_at, ended_at, contact_id')
    .eq('id', sessionId)
    .eq('tenant_id', tenantId)
    .single();

  if (sessionError || !session) {
    throw new HTTPException(404, { message: 'Percakapan tidak ditemukan.' });
  }

  const { data: messages, error } = await (supabase as any)
    .from('messages')
    .select('id, role, content, created_at')
    .eq('session_id', sessionId)
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('[Conversations] Messages error:', error);
    throw new HTTPException(500, { message: 'Gagal mengambil pesan.' });
  }

  return c.json({ session, messages: messages || [] });
});

/**
 * POST /v1/dashboard/conversations/:sessionId/export
 *
 * Export conversation transcript as JSON.
 */
conversations.post('/:sessionId/export', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const sessionId = c.req.param('sessionId');
  const supabase = getAdminClient();

  // Get session with contact
  const { data: session } = await (supabase as any)
    .from('chat_sessions')
    .select('id, status, created_at, ended_at, contact:contacts(name, email, phone)')
    .eq('id', sessionId)
    .eq('tenant_id', tenantId)
    .single();

  if (!session) {
    throw new HTTPException(404, { message: 'Percakapan tidak ditemukan.' });
  }

  const { data: messages } = await (supabase as any)
    .from('messages')
    .select('role, content, created_at')
    .eq('session_id', sessionId)
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: true });

  return c.json({
    export: {
      session: {
        id: session.id,
        status: session.status,
        startedAt: session.created_at,
        endedAt: session.ended_at,
        contact: session.contact,
      },
      messages: (messages || []).map((m: any) => ({
        role: m.role,
        content: m.content,
        timestamp: m.created_at,
      })),
      exportedAt: new Date().toISOString(),
    },
  });
});

conversations.post('/:sessionId/reply', async c => {
  const body=await c.req.json().catch(()=>null);
  if(typeof body?.content!=='string'||!body.content.trim()||body.content.length>4000) throw new HTTPException(400,{message:'Enter a message up to 4000 characters'});
  const {data,error}=await (getAdminClient() as any).rpc('reply_to_conversation',{p_actor:c.get('userId'),p_org:c.get('tenantId'),p_session:c.req.param('sessionId'),p_content:body.content});
  if(error)throw new HTTPException(error.code==='42501'?403:400,{message:error.message});
  return c.json(data,201);
});
export default conversations;
