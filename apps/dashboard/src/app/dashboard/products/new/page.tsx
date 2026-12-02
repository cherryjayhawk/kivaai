'use client';

import { organizationFetch } from '@/lib/organization-api-client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { gooeyToast } from '@/components/ui/goey-toaster';
import { ProductImageField, uploadProductImage } from '@/components/dashboard/products/product-image-field';
import { ArrowLeft, Save, Plus, X } from 'lucide-react';
import Link from 'next/link';

export default function CreateProductPage() {
  const router = useRouter();
  const supabase = createClient();
  
  const [loading, setLoading] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  
  const [formData, setFormData] = useState({
    name: '',
    sku: '',
    description: '',
    price: 0,
    compare_at_price: null as number | null,
    category: '',
    stock_quantity: 0,
    weight_grams: 0,
    length_cm: null as number | null,
    width_cm: null as number | null,
    height_cm: null as number | null,
    is_active: true,
    attributes: {} as Record<string, string>
  });
  
  const [newAttrKey, setNewAttrKey] = useState('');
  const [newAttrValue, setNewAttrValue] = useState('');

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value, type } = e.target;
    
    if (type === 'checkbox') {
      const checked = (e.target as HTMLInputElement).checked;
      setFormData(prev => ({ ...prev, [name]: checked }));
    } else if (type === 'number') {
      // For optional fields like compare_at_price, allow empty (store as null internally but render as '')
      if (['compare_at_price', 'length_cm', 'width_cm', 'height_cm'].includes(name)) {
        setFormData(prev => ({ ...prev, [name]: value === '' ? null : Number(value) }));
      } else {
        setFormData(prev => ({ ...prev, [name]: value === '' ? 0 : Number(value) }));
      }
    } else {
      setFormData(prev => ({ ...prev, [name]: value }));
    }
  };

  const handleAddAttribute = () => {
    if (!newAttrKey.trim() || !newAttrValue.trim()) return;
    
    setFormData(prev => ({
      ...prev,
      attributes: {
        ...(prev.attributes || {}),
        [newAttrKey.trim()]: newAttrValue.trim()
      }
    }));
    
    setNewAttrKey('');
    setNewAttrValue('');
  };

  const handleRemoveAttribute = (key: string) => {
    setFormData(prev => {
      const newAttrs = { ...prev.attributes };
      delete newAttrs[key];
      return { ...prev, attributes: newAttrs };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      
      const res = await organizationFetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002'}/v1/dashboard/products`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session?.access_token}`
        },
        body: JSON.stringify(formData)
      });

      if (!res.ok) throw new Error('Gagal membuat produk');
      const result = await res.json();
      const productId = result.product?.id;
      if (typeof productId !== 'string') throw new Error('Produk tersimpan, tetapi ID produk tidak diterima.');

      if (imageFile) {
        try {
          await uploadProductImage(productId, imageFile, session?.access_token ?? '');
        } catch (error) {
          console.error(error);
          gooeyToast.error('Produk berhasil dibuat, tetapi gambar gagal diunggah. Coba lagi dari halaman edit produk.');
          router.push(`/dashboard/products/${productId}`);
          return;
        }
      }
      
      gooeyToast.success('Produk berhasil ditambahkan!');
      router.push('/dashboard/products');
    } catch (error) {
      console.error(error);
      gooeyToast.error('Terjadi kesalahan saat menyimpan');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Link href="/dashboard/products" className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-900 shadow-sm hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:hover:bg-zinc-800">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">Tambah Produk Baru</h1>
        </div>
      </div>

      <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="md:col-span-2 space-y-6">
          <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 space-y-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Informasi Umum</h2>
            
            <div className="space-y-2">
              <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Nama Produk <span className="text-red-500">*</span></label>
              <input
                type="text"
                name="name"
                required
                value={formData.name}
                onChange={handleChange}
                className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Deskripsi</label>
              <textarea
                name="description"
                value={formData.description}
                onChange={handleChange}
                rows={5}
                className="flex w-full rounded-md border border-zinc-200 bg-transparent px-3 py-2 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
              />
            </div>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 space-y-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Harga & Inventaris</h2>
            
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Harga (Rp) <span className="text-red-500">*</span></label>
                <input
                  type="number"
                  name="price"
                  required
                  min="0"
                  value={formData.price}
                  onChange={handleChange}
                  className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Harga Banding (Rp)</label>
                <input
                  type="number"
                  name="compare_at_price"
                  min="0"
                  value={formData.compare_at_price || ''}
                  onChange={handleChange}
                  className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">SKU <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  name="sku"
                  required
                  value={formData.sku}
                  onChange={handleChange}
                  className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Kuantitas Stok <span className="text-red-500">*</span></label>
                <input
                  type="number"
                  name="stock_quantity"
                  required
                  min="0"
                  value={formData.stock_quantity}
                  onChange={handleChange}
                  className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
                />
              </div>
            </div>
            <div className="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Informasi Pengiriman</h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">Berat wajib agar tarif kurir bisa dihitung. Dimensi paket opsional.</p>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Berat (gram) <span className="text-red-500">*</span></label>
                  <input type="number" name="weight_grams" required min="1" max="1000000" step="1" value={formData.weight_grams || ''} onChange={handleChange} className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm dark:border-zinc-800" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Panjang (cm)</label>
                  <input type="number" name="length_cm" min="0.01" step="0.01" value={formData.length_cm ?? ''} onChange={handleChange} className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm dark:border-zinc-800" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Lebar (cm)</label>
                  <input type="number" name="width_cm" min="0.01" step="0.01" value={formData.width_cm ?? ''} onChange={handleChange} className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm dark:border-zinc-800" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Tinggi (cm)</label>
                  <input type="number" name="height_cm" min="0.01" step="0.01" value={formData.height_cm ?? ''} onChange={handleChange} className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm dark:border-zinc-800" />
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
            <ProductImageField file={imageFile} onFileChange={setImageFile} disabled={loading} />
          </div>
          <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 space-y-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Organisasi</h2>
            
            <div className="space-y-2">
              <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Status</label>
              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  name="is_active"
                  id="is_active"
                  checked={formData.is_active}
                  onChange={handleChange}
                  className="h-4 w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-950 dark:border-zinc-700 dark:bg-zinc-950 dark:checked:bg-zinc-50 dark:focus:ring-zinc-300"
                />
                <label htmlFor="is_active" className="text-sm text-zinc-900 dark:text-zinc-50">
                  Produk Aktif
                </label>
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Kategori</label>
              <input
                type="text"
                name="category"
                value={formData.category}
                onChange={handleChange}
                placeholder="mis. Pakaian, Elektronik..."
                className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
              />
            </div>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 space-y-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Atribut</h2>
            
            <div className="space-y-3">
              {Object.entries(formData.attributes).map(([key, val]) => (
                <div key={key} className="flex items-center gap-2">
                  <div className="flex-1 grid grid-cols-2 gap-2">
                    <div className="px-3 py-1.5 bg-zinc-100 dark:bg-zinc-900 rounded-md text-sm font-medium border border-zinc-200 dark:border-zinc-800 truncate">
                      {key}
                    </div>
                    <div className="px-3 py-1.5 bg-white dark:bg-zinc-950 rounded-md text-sm border border-zinc-200 dark:border-zinc-800 truncate">
                      {val}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveAttribute(key)}
                    className="p-1.5 text-zinc-500 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-md transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))}
              
              <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800">
                <div className="flex items-end gap-2">
                  <div className="flex-1 space-y-1">
                    <input
                      type="text"
                      placeholder="Nama Atribut"
                      value={newAttrKey}
                      onChange={e => setNewAttrKey(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-xs shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
                    />
                  </div>
                  <div className="flex-1 space-y-1">
                    <input
                      type="text"
                      placeholder="Nilai Atribut"
                      value={newAttrValue}
                      onChange={e => setNewAttrValue(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-zinc-200 bg-transparent px-3 py-1 text-xs shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-950 dark:border-zinc-800 dark:focus-visible:ring-zinc-300"
                      onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), handleAddAttribute())}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddAttribute}
                    disabled={!newAttrKey.trim() || !newAttrValue.trim()}
                    className="inline-flex h-9 items-center justify-center rounded-md border border-zinc-200 bg-white px-3 shadow-sm hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-800"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
          
          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-10 w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-[#e00b41] disabled:opacity-50"
          >
            {loading ? 'Menyimpan...' : <><Save className="h-4 w-4 mr-2" /> Simpan Produk</>}
          </button>
        </div>
      </form>
    </div>
  );
}
