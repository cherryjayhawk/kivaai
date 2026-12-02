import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';

const orders = new Hono();

/**
 * GET /v1/dashboard/orders
 *
 * List orders with filtering and pagination.
 * Supports: ?status=paid&payment_type=qris&page=1&limit=20
 */
orders.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  const status = c.req.query('status');
  const paymentType = c.req.query('payment_type');
  const page = parseInt(c.req.query('page') || '1', 10);
  const limit = parseInt(c.req.query('limit') || '20', 10);
  const offset = (page - 1) * limit;

  let query = (supabase as any)
    .from('orders')
    .select(
      `id, midtrans_order_id, amount, original_amount, discount_amount,
       status, payment_type, items_snapshot, created_at, updated_at,
       contact:contacts(id, name, email, phone)`,
      { count: 'exact' }
    )
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (status) {
    query = query.eq('status', status);
  }

  if (paymentType) {
    query = query.eq('payment_type', paymentType);
  }

  const { data, error, count } = await query;

  if (error) {
    console.error('[Orders] List error:', error);
    throw new HTTPException(500, { message: 'Gagal mengambil daftar pesanan.' });
  }

  return c.json({
    orders: data || [],
    pagination: {
      page,
      limit,
      total: count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  });
});

/**
 * GET /v1/dashboard/orders/analytics
 *
 * Order analytics: revenue today, orders today, conversion rate.
 * MUST be before /:id to avoid matching "analytics" as an ID.
 */
orders.get('/analytics', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const startOfWeek = new Date();
  startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
  startOfWeek.setHours(0, 0, 0, 0);

  // Run queries in parallel
  const [
    ordersToday,
    revenueToday,
    ordersThisWeek,
    totalOrders,
    conversationsToday,
  ] = await Promise.all([
    (supabase as any)
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .gte('created_at', startOfDay.toISOString()),

    (supabase as any)
      .from('orders')
      .select('amount')
      .eq('tenant_id', tenantId)
      .eq('status', 'paid')
      .gte('created_at', startOfDay.toISOString()),

    (supabase as any)
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .gte('created_at', startOfWeek.toISOString()),

    (supabase as any)
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId),

    (supabase as any)
      .from('chat_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .gte('created_at', startOfDay.toISOString()),
  ]);

  const revenueTodayTotal = (revenueToday.data || []).reduce(
    (sum: number, o: any) => sum + parseFloat(o.amount || '0'),
    0
  );

  const ordersTodayCount = ordersToday.count || 0;
  const convTodayCount = conversationsToday.count || 0;
  const conversionRate =
    convTodayCount > 0
      ? Math.round((ordersTodayCount / convTodayCount) * 100)
      : 0;

  return c.json({
    analytics: {
      revenueToday: revenueTodayTotal,
      ordersToday: ordersTodayCount,
      ordersThisWeek: ordersThisWeek.count || 0,
      totalOrders: totalOrders.count || 0,
      conversionRate,
      conversationsToday: convTodayCount,
    },
  });
});

/**
 * GET /v1/dashboard/orders/:id
 *
 * Order detail.
 */
orders.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const orderId = c.req.param('id');
  const supabase = getAdminClient();

  const { data, error } = await (supabase as any)
    .from('orders')
    .select(
      `*, contact:contacts(id, name, email, phone)`
    )
    .eq('id', orderId)
    .eq('tenant_id', tenantId)
    .single();

  if (error || !data) {
    throw new HTTPException(404, { message: 'Pesanan tidak ditemukan.' });
  }

  return c.json({ order: data });
});

/**
 * PATCH /v1/dashboard/orders/:id
 *
 * Manual status update (shipped, delivered, cancelled).
 */
orders.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const orderId = c.req.param('id');
  const body = await c.req.json();
  const supabase = getAdminClient();

  // Payment status is authoritative from the payment provider, never a team edit.
  const allowedStatuses = ['shipped', 'delivered'];
  if (body.status && !allowedStatuses.includes(body.status)) {
    throw new HTTPException(400, { message: 'Status tidak valid.' });
  }

  const updates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  const { data: current } = await (supabase as any).from('orders').select('status').eq('id',orderId).eq('tenant_id',tenantId).single();
  if(!current)throw new HTTPException(404,{message:'Pesanan tidak ditemukan.'});
  if(body.status && !(current.status==='paid'&&body.status==='shipped' || current.status==='shipped'&&body.status==='delivered'))throw new HTTPException(409,{message:'Transisi pengiriman tidak valid. Pembayaran harus terverifikasi terlebih dahulu.'});
  if (body.status) updates.status = body.status;
  if (body.shipping_address) updates.shipping_address = body.shipping_address;
  // Session ownership in metadata cannot be changed through dashboard updates.

  const { data, error } = await (supabase as any)
    .from('orders')
    .update(updates)
    .eq('id', orderId)
    .eq('tenant_id', tenantId)
    .eq('status', current.status)
    .select('id, midtrans_order_id, status, updated_at')
    .single();

  if (error || !data) {
    throw new HTTPException(404, { message: 'Pesanan tidak ditemukan.' });
  }

  return c.json({ order: data });
});

export default orders;
