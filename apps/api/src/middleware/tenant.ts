import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../lib/supabase';
import { getCachedTenant, cacheTenant } from '../lib/redis';

/**
 * Tenant context middleware.
 *
 * Runs after auth middleware. Loads tenant config (with Redis cache)
 * and calls set_tenant_context() RPC for RLS enforcement.
 *
 * Requires: tenantId on context (set by auth middleware)
 * Sets on context: tenant (full tenant record)
 */
export const tenantContext = createMiddleware(async (c, next) => {
  const tenantId = c.get('tenantId');

  if (!tenantId) {
    throw new HTTPException(500, {
      message: 'Tenant ID not found in context',
    });
  }

  const supabase = getAdminClient();

  // Try Redis cache first
  let tenant: Record<string, unknown> | null = null;
  try {
    tenant = await getCachedTenant(tenantId);
  } catch (e) {
    console.warn('[Tenant] Redis cache unavailable:', e);
  }

  // Cache miss — fetch from database
  if (!tenant) {
    const { data, error } = await supabase
      .from('tenants')
      .select('*')
      .eq('id', tenantId)
      .single();

    if (error || !data) {
      throw new HTTPException(404, { message: 'Tenant not found' });
    }

    tenant = data as Record<string, unknown>;

    // Cache for 60 seconds
    try {
      await cacheTenant(tenantId, tenant, 60);
    } catch (e) {
      console.warn('[Tenant] Failed to cache tenant:', e);
    }
  }

  // Set RLS context
  await supabase.rpc('set_tenant_context', { tenant_id: tenantId });

  c.set('tenant', tenant);

  await next();
});
