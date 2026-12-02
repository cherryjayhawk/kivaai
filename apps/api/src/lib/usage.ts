import { getAdminClient } from './supabase';
import { incrementUsage as redisIncrement, getUsageCounts } from './billing';

/**
 * Increment tenant message usage counter.
 * Uses Redis for real-time atomic counting, with DB sync.
 */
export async function incrementMessageUsage(tenantId: string): Promise<void> {
  try {
    const newCount = await redisIncrement(tenantId, 'message');

    // Sync to DB every 10 messages
    if (newCount % 10 === 0) {
      const supabase = getAdminClient();
      await (supabase as any)
        .from('tenants')
        .update({ messages_used: newCount })
        .eq('id', tenantId);
    }
  } catch (e) {
    // Usage tracking should not block requests
    console.warn('[Usage] Failed to increment message usage:', e);
  }
}

/**
 * Increment tenant agent action usage counter.
 */
export async function incrementAgentActionUsage(tenantId: string): Promise<void> {
  try {
    const newCount = await redisIncrement(tenantId, 'agent_action');

    // Sync to DB every 10 actions
    if (newCount % 10 === 0) {
      const supabase = getAdminClient();
      await (supabase as any)
        .from('tenants')
        .update({ agent_actions_used: newCount })
        .eq('id', tenantId);
    }
  } catch (e) {
    console.warn('[Usage] Failed to increment agent action usage:', e);
  }
}

/**
 * Log a usage event for billing and audit.
 */
export async function logUsage(
  tenantId: string,
  resourceType: string,
  quantity: number = 1,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  const supabase = getAdminClient();

  try {
    await supabase.rpc('set_tenant_context' as any, { tenant_id: tenantId });
    const { error } = await (supabase as any)
      .from('usage_logs')
      .insert({
        tenant_id: tenantId,
        resource_type: resourceType,
        quantity,
        metadata,
      });

    if (error) console.warn('[Usage] Failed to log usage:', error);
  } catch (e) {
    console.warn('[Usage] Failed to log usage:', e);
  }
}

/**
 * Check if tenant has remaining message quota.
 */
export async function checkQuota(
  tenantId: string
): Promise<{ allowed: boolean; remaining: number; quota: number }> {
  const supabase = getAdminClient();
  const { data, error } = await supabase
    .from('tenants')
    .select('message_quota, messages_used')
    .eq('id', tenantId)
    .single();

  if (error || !data) {
    return { allowed: false, remaining: 0, quota: 0 };
  }

  // Also check Redis for real-time count
  try {
    const usage = await getUsageCounts(tenantId);
    const used = Math.max(usage.messages, data.messages_used);
    const remaining = data.message_quota - used;
    return {
      allowed: remaining > 0,
      remaining: Math.max(0, remaining),
      quota: data.message_quota,
    };
  } catch {
    const remaining = data.message_quota - data.messages_used;
    return {
      allowed: remaining > 0,
      remaining: Math.max(0, remaining),
      quota: data.message_quota,
    };
  }
}
