import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';

const carts = new Hono();

/**
 * GET /v1/dashboard/carts/abandoned
 *
 * List abandoned carts (active for > 1 hour, with items).
 */
carts.get('/abandoned', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();
  const page = parseInt(c.req.query('page') || '1', 10);
  const limit = parseInt(c.req.query('limit') || '20', 10);
  const offset = (page - 1) * limit;

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  const { data, error, count } = await (supabase as any)
    .from('carts')
    .select(
      `id, session_id, items, updated_at, status,
       contact:contacts(id, name, email, phone)`,
      { count: 'exact' }
    )
    .eq('tenant_id', tenantId)
    .eq('status', 'active')
    .lt('updated_at', oneHourAgo)
    .not('items', 'eq', '[]')
    .order('updated_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    console.error('[Carts] Abandoned list error:', error);
    throw new HTTPException(500, { message: 'Gagal mengambil keranjang.' });
  }

  // Calculate totals for each cart
  const cartsWithTotals = (data || []).map((cart: any) => {
    const items = cart.items || [];
    const total = items.reduce(
      (sum: number, i: any) => sum + (i.price || 0) * (i.quantity || 1),
      0
    );
    const itemCount = items.reduce(
      (sum: number, i: any) => sum + (i.quantity || 1),
      0
    );
    return {
      ...cart,
      total,
      itemCount,
      hasPhone: !!cart.contact?.phone,
    };
  });

  return c.json({
    carts: cartsWithTotals,
    pagination: {
      page,
      limit,
      total: count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  });
});

/**
 * POST /v1/dashboard/carts/:id/remind
 *
 * Trigger a reminder for an abandoned cart.
 * Placeholder: logs the intent for WhatsApp API integration later.
 */
carts.post('/:id/remind', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const cartId = c.req.param('id');
  const supabase = getAdminClient();

  const { data: cart, error } = await (supabase as any)
    .from('carts')
    .select('id, session_id, items, contact:contacts(id, name, phone)')
    .eq('id', cartId)
    .eq('tenant_id', tenantId)
    .single();

  if (error || !cart) {
    throw new HTTPException(404, { message: 'Keranjang tidak ditemukan.' });
  }

  const contact = cart.contact;
  if (!contact?.phone) {
    throw new HTTPException(400, {
      message: 'Kontak tidak memiliki nomor telepon.',
    });
  }

  // Log the reminder intent (WhatsApp integration placeholder)
  await (supabase as any).from('usage_logs').insert({
    tenant_id: tenantId,
    session_id: cart.session_id,
    resource_type: 'cart_reminder',
    quantity: 1,
    metadata: {
      cart_id: cartId,
      contact_phone: contact.phone,
      contact_name: contact.name,
      item_count: (cart.items || []).length,
      triggered_at: new Date().toISOString(),
    },
  });

  console.log(
    `[CartReminder] Reminder triggered for cart ${cartId}, phone: ${contact.phone}`
  );

  return c.json({
    message: `Reminder dijadwalkan ke ${contact.phone}.`,
    phone: contact.phone,
    contactName: contact.name,
  });
});

export default carts;
