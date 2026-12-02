import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';

const analytics = new Hono();

/**
 * GET /v1/dashboard/analytics/overview
 *
 * Returns key CRM metrics for the tenant dashboard.
 */
analytics.get('/overview', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  const now = new Date();
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - now.getDay());
  startOfWeek.setHours(0, 0, 0, 0);

  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);

  // Run all queries in parallel
  const [
    totalContactsRes,
    newContactsRes,
    conversationsTodayRes,
    tenantRes,
  ] = await Promise.all([
    // Total contacts
    (supabase as any)
      .from('contacts')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId),

    // New contacts this week
    (supabase as any)
      .from('contacts')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .gte('first_seen', startOfWeek.toISOString()),

    // Conversations today
    (supabase as any)
      .from('chat_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .gte('created_at', startOfDay.toISOString()),

    // Tenant quota info
    (supabase as any)
      .from('tenants')
      .select('messages_used, message_quota, plan')
      .eq('id', tenantId)
      .single(),
  ]);

  // Contact status breakdown
  const { data: statusBreakdown } = await (supabase as any)
    .rpc('get_contact_status_counts', { p_tenant_id: tenantId })
    .catch(() => ({ data: null }));

  return c.json({
    overview: {
      totalContacts: totalContactsRes.count || 0,
      newContactsThisWeek: newContactsRes.count || 0,
      conversationsToday: conversationsTodayRes.count || 0,
      messagesUsed: tenantRes.data?.messages_used || 0,
      messageQuota: tenantRes.data?.message_quota || 0,
      plan: tenantRes.data?.plan || 'free',
      statusBreakdown: statusBreakdown || [],
    },
  });
});

export default analytics;
