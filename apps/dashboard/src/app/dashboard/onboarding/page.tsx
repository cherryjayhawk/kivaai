'use client'

import { organizationFetch } from '@/lib/organization-api-client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { gooeyToast } from '@/components/ui/goey-toaster';
import { createClient } from '@/lib/supabase/client';

export default function OnboardingPage() {
  const [step, setStep] = useState(1);
  const router = useRouter();

  // Step 1 state
  const [businessName, setBusinessName] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);

  // Step 2 state
  const [product, setProduct] = useState({ name: '', sku: '', price: '', stock: '' });
  const [isSavingProduct, setIsSavingProduct] = useState(false);

  const handleSaveBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingName(true);
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

      await organizationFetch(`${apiUrl}/v1/dashboard/settings`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ name: businessName })
      });
      setStep(2);
    } catch (err) {
      gooeyToast.error('Gagal menyimpan nama bisnis');
    } finally {
      setIsSavingName(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingProduct(true);
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

      const res = await organizationFetch(`${apiUrl}/v1/dashboard/products`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          name: product.name,
          sku: product.sku,
          price: parseFloat(product.price),
          stock_quantity: parseInt(product.stock, 10)
        })
      });
      
      if (!res.ok) throw new Error('Gagal menyimpan produk');
      setStep(3);
    } catch (err) {
      gooeyToast.error('Gagal menyimpan produk');
    } finally {
      setIsSavingProduct(false);
    }
  };

  const handleCopyWidget = () => {
    const embedCode = `<script src="https://cdn.kiva.id/widget/v1/widget.js" data-api-key="YOUR_KEY" async defer></script>`;
    navigator.clipboard.writeText(embedCode);
    gooeyToast.success('Kode embed disalin!');
    setStep(4);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/30 p-4">
      <div className="w-full max-w-lg bg-card text-card-foreground border rounded-lg shadow-sm">
        <div className="p-6">
          <div className="flex gap-2 mb-8">
            {[1, 2, 3, 4].map(i => (
              <div 
                key={i} 
                className={`h-2 flex-1 rounded-full ${step >= i ? 'bg-primary' : 'bg-muted'}`}
              />
            ))}
          </div>

          {step === 1 && (
            <div className="animate-in fade-in slide-in-from-bottom-4">
              <h2 className="text-2xl font-bold mb-2">Selamat datang di Kiva!</h2>
              <p className="text-muted-foreground mb-6">Mari mulai dengan mengatur nama bisnis Anda.</p>
              <form onSubmit={handleSaveBusiness} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium mb-1">Nama Bisnis</label>
                  <Input 
                    value={businessName}
                    onChange={e => setBusinessName(e.target.value)}
                    placeholder="Contoh: Toko Kiva"
                    required
                  />
                </div>
                <Button type="submit" className="w-full" isDisabled={isSavingName}>
                  {isSavingName ? 'Menyimpan...' : 'Lanjutkan'}
                </Button>
              </form>
            </div>
          )}

          {step === 2 && (
            <div className="animate-in fade-in slide-in-from-bottom-4">
              <h2 className="text-2xl font-bold mb-2">Tambahkan produk pertama Anda</h2>
              <p className="text-muted-foreground mb-6">Anda dapat menambahkan lebih banyak produk nanti di dashboard.</p>
              <form onSubmit={handleSaveProduct} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium mb-1">Nama Produk</label>
                  <Input 
                    value={product.name}
                    onChange={e => setProduct({ ...product, name: e.target.value })}
                    placeholder="Contoh: Kemeja Polos"
                    required
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium mb-1">SKU</label>
                    <Input 
                      value={product.sku}
                      onChange={e => setProduct({ ...product, sku: e.target.value })}
                      placeholder="KEM-01"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Stok</label>
                    <Input 
                      type="number"
                      value={product.stock}
                      onChange={e => setProduct({ ...product, stock: e.target.value })}
                      placeholder="100"
                      required
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Harga (Rp)</label>
                  <Input 
                    type="number"
                    value={product.price}
                    onChange={e => setProduct({ ...product, price: e.target.value })}
                    placeholder="150000"
                    required
                  />
                </div>
                <div className="flex gap-2 pt-2">
                  <Button type="button" variant="outline" className="w-full" onClick={() => setStep(3)}>
                    Lewati
                  </Button>
                  <Button type="submit" className="w-full" isDisabled={isSavingProduct}>
                    {isSavingProduct ? 'Menyimpan...' : 'Simpan & Lanjutkan'}
                  </Button>
                </div>
              </form>
            </div>
          )}

          {step === 3 && (
            <div className="animate-in fade-in slide-in-from-bottom-4">
              <h2 className="text-2xl font-bold mb-2">Pasang widget di situs Anda</h2>
              <p className="text-muted-foreground mb-6">Salin kode di bawah ini dan tempelkan di HTML website Anda.</p>
              
              <div className="relative mb-6">
                <pre className="bg-muted p-4 rounded-md overflow-x-auto text-sm">
                  {`<script src="https://cdn.kiva.id/widget/v1/widget.js" data-api-key="YOUR_KEY" async defer></script>`}
                </pre>
              </div>
              
              <div className="flex gap-2">
                <Button type="button" variant="outline" className="w-full" onClick={() => setStep(4)}>
                  Lewati
                </Button>
                <Button onClick={handleCopyWidget} className="w-full">
                  Salin Kode
                </Button>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="animate-in fade-in slide-in-from-bottom-4 text-center py-6">
              <div className="w-16 h-16 bg-primary/10 text-primary rounded-full flex items-center justify-center mx-auto mb-6 text-3xl">
                🎉
              </div>
              <h2 className="text-2xl font-bold mb-2">Kiva siap digunakan!</h2>
              <p className="text-muted-foreground mb-8">Pengaturan awal telah selesai. Sekarang Anda bisa mulai melayani pelanggan.</p>
              <Button onClick={() => router.push('/dashboard')} className="w-full">
                Buka Dashboard
              </Button>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
