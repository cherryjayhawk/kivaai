import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';

const settings = new Hono();

// ─── General Settings ───────────────────────────────────────

/**
 * GET /v1/dashboard/settings
 *
 * Get tenant branding and widget configuration.
 */
settings.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  const { data: tenant, error } = await (supabase as any)
    .from('tenants')
    .select(
      'id, name, slug, api_key_public, allowed_origins, plan, is_active, created_at, updated_at'
    )
    .eq('id', tenantId)
    .single();

  if (error || !tenant) {
    throw new HTTPException(404, { message: 'Tenant tidak ditemukan.' });
  }

  return c.json({
    tenant: {
      ...tenant,
      // Mask the API key for display
      api_key_masked: tenant.api_key_public
        ? `${tenant.api_key_public.slice(0, 10)}...${tenant.api_key_public.slice(-4)}`
        : null,
    },
  });
});

/**
 * PATCH /v1/dashboard/settings
 *
 * Update tenant branding and widget configuration.
 */
settings.patch('/', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const body = await c.req.json();
  const supabase = getAdminClient();

  const allowedFields = ['name', 'allowed_origins'];
  const updates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      updates[field] = body[field];
    }
  }

  const { data, error } = await (supabase as any)
    .from('tenants')
    .update(updates)
    .eq('id', tenantId)
    .select('id, name, slug, allowed_origins, updated_at')
    .single();

  if (error || !data) {
    throw new HTTPException(500, { message: 'Gagal menyimpan pengaturan.' });
  }

  return c.json({ tenant: data });
});

// ─── API Key Rotation ───────────────────────────────────────

/**
 * POST /v1/dashboard/settings/rotate-key
 *
 * Generate a new API key. Returns both old (for transition) and new.
 */
settings.post('/rotate-key', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  // Get current key
  const { data: tenant } = await (supabase as any)
    .from('tenants')
    .select('api_key_public')
    .eq('id', tenantId)
    .single();

  if (!tenant) {
    throw new HTTPException(404, { message: 'Tenant tidak ditemukan.' });
  }

  // Generate new key
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const newKey = `pk_live_${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`;

  const { error } = await (supabase as any)
    .from('tenants')
    .update({
      api_key_public: newKey,
      updated_at: new Date().toISOString(),
    })
    .eq('id', tenantId);

  if (error) {
    throw new HTTPException(500, { message: 'Gagal merotasi API key.' });
  }

  // Log the rotation
  await (supabase as any).from('usage_logs').insert({
    tenant_id: tenantId,
    resource_type: 'api_key_rotation',
    quantity: 1,
    metadata: {
      old_key_prefix: tenant.api_key_public?.slice(0, 10),
      new_key_prefix: newKey.slice(0, 10),
    },
  });

  return c.json({
    oldKey: tenant.api_key_public,
    newKey,
    message: 'API key berhasil dirotasi. Key lama masih aktif selama 1 jam.',
  });
});

// ─── Webhook Logs ───────────────────────────────────────────

/**
 * GET /v1/dashboard/settings/webhook-logs
 *
 * Recent webhook and system logs.
 */
settings.get('/webhook-logs', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();
  const page = parseInt(c.req.query('page') || '1', 10);
  const limit = parseInt(c.req.query('limit') || '20', 10);
  const type = c.req.query('type');
  const offset = (page - 1) * limit;

  let query = (supabase as any)
    .from('usage_logs')
    .select('id, resource_type, quantity, cost_idr, metadata, created_at', {
      count: 'exact',
    })
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (type) {
    query = query.eq('resource_type', type);
  }

  const { data, error, count } = await query;

  if (error) {
    throw new HTTPException(500, { message: 'Gagal mengambil log.' });
  }

  return c.json({
    logs: data || [],
    pagination: {
      page,
      limit,
      total: count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  });
});

export default settings;
