import { z } from 'zod';
import type { ToolDefinition } from './registry';

const HandoffSchema = z.object({
  reason: z
    .string()
    .optional()
    .describe('Reason for escalation to human agent'),
});

/**
 * handoff — escalates conversation to a human agent.
 *
 * Marks the chat session status as 'handoff' so the dashboard
 * can surface it in the live conversations queue.
 */
export const handoffTool: ToolDefinition = {
  name: 'handoff',
  description:
    'Escalate the conversation to a human customer service agent. Use this when the customer explicitly asks to speak with a human, when you cannot resolve their issue, or when the topic requires human judgment (e.g., refunds, complaints).',
  parameters: HandoffSchema,
  handler: async (args, ctx) => {
    const { reason } = args;

    // Update session status to 'handoff'
    const { error } = await ctx.supabase
      .from('chat_sessions')
      .update({
        status: 'handoff',
        ended_at: new Date().toISOString(),
      })
      .eq('id', ctx.sessionId)
      .eq('tenant_id', ctx.tenantId);

    if (error) {
      console.error('[handoff] Error:', error);
      return {
        success: false,
        message: 'Gagal menghubungkan ke agen manusia.',
      };
    }

    return {
      success: true,
      reason: reason || 'Customer requested human agent',
      message:
        'Percakapan ini telah dialihkan ke tim customer service kami. Mereka akan segera menghubungi Anda.',
    };
  },
};
