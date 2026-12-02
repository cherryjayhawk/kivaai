import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';
import { generateEmbedding } from '../../lib/embeddings';

const products = new Hono();

/**
 * GET /v1/dashboard/products
 *
 * List products with filtering, search, and pagination.
 * Supports: ?search=X&category=X&stock=low&page=1&limit=20
 */
products.get('/', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const supabase = getAdminClient();

  const search = c.req.query('search');
  const category = c.req.query('category');
  const stock = c.req.query('stock'); // 'low', 'out', 'all'
  const page = parseInt(c.req.query('page') || '1', 10);
  const limit = parseInt(c.req.query('limit') || '20', 10);
  const offset = (page - 1) * limit;

  let query = (supabase as any)
    .from('products')
    .select(
      'id, sku, name, description, price, compare_at_price, category, attributes, stock_quantity, images, is_active, created_at, updated_at',
      { count: 'exact' }
    )
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (search) {
    query = query.or(
      `name.ilike.%${search}%,sku.ilike.%${search}%,description.ilike.%${search}%`
    );
  }

  if (category) {
    query = query.eq('category', category);
  }

  if (stock === 'low') {
    query = query.lte('stock_quantity', 10).gt('stock_quantity', 0);
  } else if (stock === 'out') {
    query = query.lte('stock_quantity', 0);
  }

  const { data, error, count } = await query;

  if (error) {
    console.error('[Products] List error:', error);
    throw new HTTPException(500, { message: 'Gagal mengambil daftar produk.' });
  }

  // Get distinct categories for filter dropdown
  const { data: categories } = await (supabase as any)
    .from('products')
    .select('category')
    .eq('tenant_id', tenantId)
    .not('category', 'is', null)
    .order('category');

  const uniqueCategories = [
    ...new Set((categories || []).map((c: any) => c.category).filter(Boolean)),
  ];

  return c.json({
    products: data || [],
    categories: uniqueCategories,
    pagination: {
      page,
      limit,
      total: count || 0,
      totalPages: Math.ceil((count || 0) / limit),
    },
  });
});

/**
 * GET /v1/dashboard/products/:id
 */
products.get('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const productId = c.req.param('id');
  const supabase = getAdminClient();

  const { data, error } = await (supabase as any)
    .from('products')
    .select('*')
    .eq('id', productId)
    .eq('tenant_id', tenantId)
    .single();

  if (error || !data) {
    throw new HTTPException(404, { message: 'Produk tidak ditemukan.' });
  }

  return c.json({ product: data });
});

/**
 * POST /v1/dashboard/products
 *
 * Create a new product. Generates embedding from name + description.
 */
products.post('/', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const body = await c.req.json();
  const supabase = getAdminClient();

  const record: Record<string, any> = {
    tenant_id: tenantId,
    sku: body.sku,
    name: body.name,
    description: body.description || null,
    price: body.price,
    compare_at_price: body.compare_at_price || null,
    category: body.category || null,
    attributes: body.attributes || {},
    stock_quantity: body.stock_quantity ?? 0,
    images: body.images || [],
    is_active: body.is_active ?? true,
  };

  // Generate embedding from name + description
  try {
    const textForEmbedding = `${record.name} ${record.description || ''} ${record.category || ''}`.trim();
    const embedding = await generateEmbedding(textForEmbedding);
    record.embedding = JSON.stringify(embedding);
  } catch (e) {
    console.warn('[Products] Embedding generation failed:', e);
  }

  const { data, error } = await (supabase as any)
    .from('products')
    .insert(record)
    .select('id, sku, name, price, stock_quantity, created_at')
    .single();

  if (error) {
    console.error('[Products] Create error:', error);
    if (error.code === '23505') {
      throw new HTTPException(409, {
        message: 'SKU sudah digunakan untuk produk lain.',
      });
    }
    throw new HTTPException(500, { message: 'Gagal membuat produk.' });
  }

  return c.json({ product: data }, 201);
});

/**
 * PATCH /v1/dashboard/products/:id
 */
products.patch('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const productId = c.req.param('id');
  const body = await c.req.json();
  const supabase = getAdminClient();

  const updates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  const allowedFields = [
    'sku', 'name', 'description', 'price', 'compare_at_price',
    'category', 'attributes', 'stock_quantity', 'images', 'is_active',
  ];

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      updates[field] = body[field];
    }
  }

  // Re-generate embedding if name/description/category changed
  if (updates.name || updates.description || updates.category) {
    try {
      // Fetch current product to merge fields
      const { data: current } = await (supabase as any)
        .from('products')
        .select('name, description, category')
        .eq('id', productId)
        .eq('tenant_id', tenantId)
        .single();

      if (current) {
        const name = updates.name || current.name;
        const desc = updates.description || current.description || '';
        const cat = updates.category || current.category || '';
        const embedding = await generateEmbedding(`${name} ${desc} ${cat}`.trim());
        updates.embedding = JSON.stringify(embedding);
      }
    } catch (e) {
      console.warn('[Products] Embedding re-generation failed:', e);
    }
  }

  const { data, error } = await (supabase as any)
    .from('products')
    .update(updates)
    .eq('id', productId)
    .eq('tenant_id', tenantId)
    .select('*')
    .single();

  if (error || !data) {
    throw new HTTPException(404, { message: 'Produk tidak ditemukan.' });
  }

  return c.json({ product: data });
});

/**
 * DELETE /v1/dashboard/products/:id
 */
products.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const productId = c.req.param('id');
  const supabase = getAdminClient();

  const { error } = await (supabase as any)
    .from('products')
    .delete()
    .eq('id', productId)
    .eq('tenant_id', tenantId);

  if (error) {
    throw new HTTPException(500, { message: 'Gagal menghapus produk.' });
  }

  return c.json({ message: 'Produk berhasil dihapus.' });
});

/**
 * POST /v1/dashboard/products/import
 *
 * Bulk import products from parsed CSV data.
 */
products.post('/import', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const body = await c.req.json();
  const supabase = getAdminClient();

  if (!body.products || !Array.isArray(body.products)) {
    throw new HTTPException(400, {
      message: 'Field "products" harus berupa array.',
    });
  }

  const rows = body.products.map((p: any) => ({
    tenant_id: tenantId,
    sku: p.sku || `SKU-${crypto.randomUUID().slice(0, 8)}`,
    name: p.name,
    description: p.description || null,
    price: parseFloat(p.price) || 0,
    compare_at_price: p.compare_at_price
      ? parseFloat(p.compare_at_price)
      : null,
    category: p.category || null,
    attributes: p.attributes || {},
    stock_quantity: parseInt(p.stock_quantity || '0', 10),
    images: p.images || [],
    is_active: true,
  }));

  let imported = 0;
  let failed = 0;
  const batchSize = 50;

  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const { error } = await (supabase as any)
      .from('products')
      .insert(batch);

    if (error) {
      console.error('[Products] Import batch error:', error);
      failed += batch.length;
    } else {
      imported += batch.length;
    }
  }

  // Generate embeddings async for imported products
  if (imported > 0) {
    generateProductEmbeddings(tenantId).catch((e) =>
      console.error('[Products] Bulk embedding failed:', e)
    );
  }

  return c.json({
    message: `Import selesai: ${imported} berhasil, ${failed} gagal.`,
    imported,
    failed,
    total: rows.length,
  });
});

/**
 * POST /v1/dashboard/products/:id/embed
 *
 * Regenerate embedding for a single product.
 */
products.post('/:id/embed', async (c) => {
  const tenantId = c.get('tenantId') as string;
  const productId = c.req.param('id');
  const supabase = getAdminClient();

  const { data: product, error } = await (supabase as any)
    .from('products')
    .select('name, description, category')
    .eq('id', productId)
    .eq('tenant_id', tenantId)
    .single();

  if (error || !product) {
    throw new HTTPException(404, { message: 'Produk tidak ditemukan.' });
  }

  const text = `${product.name} ${product.description || ''} ${product.category || ''}`.trim();
  const embedding = await generateEmbedding(text);

  await (supabase as any)
    .from('products')
    .update({ embedding: JSON.stringify(embedding), updated_at: new Date().toISOString() })
    .eq('id', productId);

  return c.json({ message: 'Embedding berhasil di-generate.' });
});

/**
 * Generate embeddings for all products without one (fire-and-forget).
 */
async function generateProductEmbeddings(tenantId: string) {
  const supabase = getAdminClient();

  const { data: products } = await (supabase as any)
    .from('products')
    .select('id, name, description, category')
    .eq('tenant_id', tenantId)
    .is('embedding', null)
    .limit(100);

  if (!products || products.length === 0) return;

  for (const product of products) {
    try {
      const text = `${product.name} ${product.description || ''} ${product.category || ''}`.trim();
      const embedding = await generateEmbedding(text);
      await (supabase as any)
        .from('products')
        .update({ embedding: JSON.stringify(embedding) })
        .eq('id', product.id);
    } catch (e) {
      console.warn(`[Products] Embedding failed for ${product.id}:`, e);
    }
  }

  console.log(`[Products] Generated embeddings for ${products.length} products`);
}

export default products;
