import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';
import { checkQuota, incrementMessageUsage, logUsage } from '../../lib/usage';
import { runAgent } from '../../agent/index';
import { chatRateLimiter } from '../../middleware/ratelimit';

const chat = new Hono();

chat.get('/team-messages',async c=>{
  const db=getAdminClient() as any;
  const {data,error}=await db.from('messages').select('id,content,created_at').eq('tenant_id',c.get('tenantId')).eq('session_id',c.get('sessionId')).not('author_user_id','is',null).order('created_at',{ascending:false}).limit(100);
  if(error)throw new HTTPException(503,{message:'Messages unavailable'});
  return c.json({messages:(data||[]).reverse()});
});

const ChatMessageSchema = z.object({
  message: z.string().min(1, 'Message is required').max(4000, 'Message too long'),
});

/**
 * POST /v1/chat
 *
 * Authenticated widget chat endpoint.
 * Validates input, checks quota, runs the ReAct agent,
 * persists messages, and tracks usage.
 *
 * Requires: widgetAuth + tenantContext middleware upstream.
 */
chat.post(
  '/',
  chatRateLimiter(),
  zValidator('json', ChatMessageSchema, (result, c) => {
    if (!result.success) {
      return c.json(
        { error: 'Validation failed', details: result.error.issues },
        400
      );
    }
  }),
  async (c) => {
    const tenantId = c.get('tenantId') as string;
    const sessionId = c.get('sessionId') as string;
    const tenant = c.get('tenant') as Record<string, any>;
    const { message } = c.req.valid('json');

    // 1. Quota check
    const quota = await checkQuota(tenantId);
    if (!quota.allowed) {
      throw new HTTPException(403, {
        message: 'Kuota pesan habis. Hubungi admin untuk upgrade paket.',
      });
    }

    const supabase = getAdminClient();

    // 2. Resolve the chat_session DB ID
    const { data: chatSession } = await (supabase as any)
      .from('chat_sessions')
      .select('id, contact_id, status')
      .eq('tenant_id', tenantId)
      .or(`id.eq.${sessionId},session_token_hash.eq.${sessionId}`)
      .single();

    const dbSessionId: string = chatSession?.id || sessionId;
    const contactId: string | undefined = chatSession?.contact_id || undefined;

    // 3. Persist user message
    await supabase.from('messages').insert({
      tenant_id: tenantId,
      session_id: dbSessionId,
      role: 'user' as const,
      content: message,
    });

    if(chatSession?.status==='handoff') return c.json({message:'',toolCalls:[],sessionId:dbSessionId,handoff:true});

    // 4. Run the agent
    const result = await runAgent({
      tenantId,
      sessionId: dbSessionId,
      contactId,
      tenantName: (tenant.name as string) || 'Kiva',
      tenantPlan: (tenant.plan as string) || 'free',
      userMessage: message,
    });

    // 5. Persist assistant message
    await supabase.from('messages').insert({
      tenant_id: tenantId,
      session_id: dbSessionId,
      role: 'assistant' as const,
      content: result.message,
      tool_calls: result.toolCalls.length > 0
        ? JSON.parse(JSON.stringify(result.toolCalls))
        : null,
      tokens_input: result.tokensInput,
      tokens_output: result.tokensOutput,
    });

    // 6. Usage tracking
    await incrementMessageUsage(tenantId);
    await logUsage(tenantId, 'chat_message', 1);
    if (result.tokensInput > 0) {
      await logUsage(tenantId, 'token_input', result.tokensInput);
    }
    if (result.tokensOutput > 0) {
      await logUsage(tenantId, 'token_output', result.tokensOutput);
    }

    return c.json({
      message: result.message,
      toolCalls: result.toolCalls,
      sessionId: dbSessionId,
    });
  }
);

export default chat;
