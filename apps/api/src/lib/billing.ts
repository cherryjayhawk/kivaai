/**
 * Billing utilities — plan definitions, usage tracking, quota enforcement.
 */

import { getRedis } from './redis';
import { getAdminClient } from './supabase';

// ─── Plan Definitions ───────────────────────────────────────

export interface PlanConfig {
  id: string;
  name: string;
  priceIdr: number;
  messageQuota: number;
  agentActionQuota: number;
  maxProducts: number;
  maxDocuments: number;
}

export const PLANS: Record<string, PlanConfig> = {
  free: {
    id: 'free',
    name: 'Free',
    priceIdr: 0,
    messageQuota: 100,
    agentActionQuota: 50,
    maxProducts: 20,
    maxDocuments: 5,
  },
  starter: {
    id: 'starter',
    name: 'Starter',
    priceIdr: 299000,
    messageQuota: 1000,
    agentActionQuota: 500,
    maxProducts: 100,
    maxDocuments: 25,
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    priceIdr: 899000,
    messageQuota: 5000,
    agentActionQuota: 2500,
    maxProducts: 500,
    maxDocuments: 100,
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    priceIdr: 2499000,
    messageQuota: 25000,
    agentActionQuota: 10000,
    maxProducts: 2000,
    maxDocuments: 500,
  },
};

// ─── Redis Usage Keys ───────────────────────────────────────

function usageKey(tenantId: string, type: string): string {
  const month = new Date().toISOString().slice(0, 7); // YYYY-MM
  return `usage:${tenantId}:${type}:${month}`;
}

/**
 * Atomically increment a usage counter in Redis.
 * Returns the new count.
 */
export async function incrementUsage(
  tenantId: string,
  type: 'message' | 'agent_action',
  amount: number = 1
): Promise<number> {
  try {
    const redis = getRedis();
    const key = usageKey(tenantId, type);
    const newCount = await redis.incrby(key, amount);

    // Set TTL to 35 days if this is the first increment
    if (newCount === amount) {
      await redis.expire(key, 35 * 24 * 60 * 60);
    }

    return newCount;
  } catch (e) {
    console.warn('[Billing] Redis increment failed:', e);
    // Fallback: increment in DB
    return incrementUsageDB(tenantId, type, amount);
  }
}

async function incrementUsageDB(
  tenantId: string,
  type: string,
  amount: number
): Promise<number> {
  const supabase = getAdminClient();
  const field = type === 'message' ? 'messages_used' : 'agent_actions_used';

  const { data } = await (supabase as any)
    .from('tenants')
    .select(field)
    .eq('id', tenantId)
    .single();

  const current = data?.[field] ?? 0;
  const newVal = current + amount;

  await (supabase as any)
    .from('tenants')
    .update({ [field]: newVal })
    .eq('id', tenantId);

  return newVal;
}

/**
 * Get current usage counts from Redis (with DB fallback).
 */
export async function getUsageCounts(
  tenantId: string
): Promise<{ messages: number; agentActions: number }> {
  try {
    const redis = getRedis();
    const [messages, agentActions] = await Promise.all([
      redis.get<number>(usageKey(tenantId, 'message')),
      redis.get<number>(usageKey(tenantId, 'agent_action')),
    ]);
    return {
      messages: messages ?? 0,
      agentActions: agentActions ?? 0,
    };
  } catch {
    // Fallback to DB
    const supabase = getAdminClient();
    const { data } = await (supabase as any)
      .from('tenants')
      .select('messages_used, agent_actions_used')
      .eq('id', tenantId)
      .single();
    return {
      messages: data?.messages_used ?? 0,
      agentActions: data?.agent_actions_used ?? 0,
    };
  }
}

// ─── Quota Enforcement ──────────────────────────────────────

export interface QuotaCheck {
  allowed: boolean;
  warning: boolean;
  percentage: number;
  used: number;
  quota: number;
  message?: string;
}

/**
 * Check quota with warning threshold (80%) and hard stop (100%).
 */
export async function checkQuotaWithWarning(
  tenantId: string,
  type: 'message' | 'agent_action'
): Promise<QuotaCheck> {
  const supabase = getAdminClient();

  const { data: tenant } = await (supabase as any)
    .from('tenants')
    .select('plan, message_quota, agent_action_quota')
    .eq('id', tenantId)
    .single();

  if (!tenant) {
    return { allowed: false, warning: false, percentage: 100, used: 0, quota: 0, message: 'Tenant tidak ditemukan.' };
  }

  const quota = type === 'message' ? tenant.message_quota : tenant.agent_action_quota;
  const usage = await getUsageCounts(tenantId);
  const used = type === 'message' ? usage.messages : usage.agentActions;
  const percentage = quota > 0 ? Math.round((used / quota) * 100) : 100;

  if (used >= quota) {
    const label = type === 'message' ? 'pesan' : 'aksi agent';
    return {
      allowed: false,
      warning: true,
      percentage: Math.min(percentage, 100),
      used,
      quota,
      message: `Kuota ${label} habis (${used}/${quota}). Upgrade paket Anda untuk melanjutkan.`,
    };
  }

  return {
    allowed: true,
    warning: percentage >= 80,
    percentage,
    used,
    quota,
    message: percentage >= 80
      ? `Kuota hampir habis (${percentage}%). Pertimbangkan upgrade paket.`
      : undefined,
  };
}

/**
 * Update tenant plan and quotas.
 */
export async function updateTenantPlan(
  tenantId: string,
  planId: string
): Promise<void> {
  const plan = PLANS[planId];
  if (!plan) throw new Error(`Unknown plan: ${planId}`);

  const supabase = getAdminClient();

  await (supabase as any)
    .from('tenants')
    .update({
      plan: planId,
      message_quota: plan.messageQuota,
      agent_action_quota: plan.agentActionQuota,
      updated_at: new Date().toISOString(),
    })
    .eq('id', tenantId);
}

/**
 * Get full usage stats for billing dashboard.
 */
export async function getUsageStats(tenantId: string) {
  const supabase = getAdminClient();

  const [tenantResult, usage] = await Promise.all([
    (supabase as any)
      .from('tenants')
      .select('plan, message_quota, agent_action_quota, is_active')
      .eq('id', tenantId)
      .single(),
    getUsageCounts(tenantId),
  ]);

  const tenant = tenantResult.data;
  if (!tenant) return null;

  const plan = PLANS[tenant.plan] || PLANS.free;

  return {
    plan: {
      id: plan.id,
      name: plan.name,
      priceIdr: plan.priceIdr,
    },
    messages: {
      used: usage.messages,
      quota: tenant.message_quota,
      percentage: tenant.message_quota > 0
        ? Math.round((usage.messages / tenant.message_quota) * 100)
        : 0,
    },
    agentActions: {
      used: usage.agentActions,
      quota: tenant.agent_action_quota,
      percentage: tenant.agent_action_quota > 0
        ? Math.round((usage.agentActions / tenant.agent_action_quota) * 100)
        : 0,
    },
    limits: {
      maxProducts: plan.maxProducts,
      maxDocuments: plan.maxDocuments,
    },
  };
}
