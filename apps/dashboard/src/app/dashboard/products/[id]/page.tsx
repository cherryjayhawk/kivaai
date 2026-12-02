import { organizationFetch } from '@/lib/organization-api';
import { createClient } from '@/lib/supabase/server';
import { notFound } from 'next/navigation';
import ProductEditor from '@/components/dashboard/products/product-editor';

export default async function ProductDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const id = params.id;
  
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  
  let product = null;
  let productNotFound = false;

  try {
    const res = await organizationFetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002'}/v1/dashboard/products/${id}`, {
      headers: {
        'Authorization': `Bearer ${session?.access_token}`
      },
      cache: 'no-store'
    });

    if (res.status === 404) {
      productNotFound = true;
    } else if (res.ok) {
      const data = await res.json();
      // The Go API wraps detail responses as { product: ... }.
      // Keep compatibility with a bare product object as well.
      product = data.product ?? data;
    } else {
      throw new Error(`Unable to load product (${res.status})`);
    }
  } catch (error) {
    console.error('Failed to fetch product:', error);
  }

  // Keep Next's notFound signal outside the try/catch; it is a framework
  // control-flow exception and must not be swallowed as a fetch failure.
  if (productNotFound) notFound();

  if (!product) {
    return <div className="p-6 text-center">Gagal memuat produk</div>;
  }

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <ProductEditor initialProduct={product} />
    </div>
  );
}
