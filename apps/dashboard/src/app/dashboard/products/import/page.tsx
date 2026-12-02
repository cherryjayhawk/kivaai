'use client';

import { organizationFetch } from '@/lib/organization-api-client';
import { useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { gooeyToast } from '@/components/ui/goey-toaster';
import { ArrowLeft, Upload, FileText, AlertCircle, CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import Papa from 'papaparse';

interface ParsedProduct {
  sku: string;
  name: string;
  description?: string;
  price: number;
  category?: string;
  stock_quantity: number;
  weight_grams: number;
  length_cm?: number | null;
  width_cm?: number | null;
  height_cm?: number | null;
  [key: string]: any;
}

export default function ImportProductsPage() {
  const router = useRouter();
  const supabase = createClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<any[]>([]);
  const [parsedData, setParsedData] = useState<ParsedProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ imported: number, failed: number } | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) return;
    
    if (selectedFile.type !== 'text/csv' && !selectedFile.name.endsWith('.csv')) {
      setError('File harus berformat CSV');
      return;
    }
    
    setFile(selectedFile);
    setError(null);
    setResult(null);
    
    Papa.parse(selectedFile, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        if (results.errors.length > 0) {
          setError('Terjadi kesalahan saat membaca file CSV');
          return;
        }
        
        const data = results.data as any[];
        
        // Map and validate columns
        const mappedData = data.map(row => {
          // Attempt to find relevant columns regardless of exact casing
          const getVal = (keys: string[]) => {
            const key = Object.keys(row).find(k => keys.includes(k.toLowerCase().trim()));
            return key ? row[key] : '';
          };
          
          return {
            sku: getVal(['sku', 'id', 'kode', 'code']),
            name: getVal(['name', 'nama', 'title', 'judul']),
            description: getVal(['description', 'deskripsi', 'desc']),
            price: Number(getVal(['price', 'harga', 'rp'])) || 0,
            category: getVal(['category', 'kategori']),
            stock_quantity: Number(getVal(['stock', 'stok', 'qty', 'quantity'])) || 0,
            weight_grams: Number(getVal(['weight_grams', 'weight (g)', 'weight', 'berat (gram)', 'berat'])) || 0,
            length_cm: Number(getVal(['length_cm', 'length (cm)', 'panjang'])) || null,
            width_cm: Number(getVal(['width_cm', 'width (cm)', 'lebar'])) || null,
            height_cm: Number(getVal(['height_cm', 'height (cm)', 'tinggi'])) || null,
          };
        });
        
        const invalidCount = mappedData.filter(d => !d.sku || !d.name || d.weight_grams <= 0).length;
        if (invalidCount > 0) {
          setError(`${invalidCount} baris tidak valid. Setiap baris harus memiliki SKU, nama, dan berat_grams (gram) lebih dari 0.`);
          setPreview(mappedData.slice(0, 5));
          setParsedData([]);
          return;
        }
        const validData = mappedData;
        
        if (validData.length === 0) {
          setError('Tidak ada produk yang memenuhi kolom SKU, nama, dan berat_grams (gram).');
        }
        
        setPreview(validData.slice(0, 5));
        setParsedData(validData);
      }
    });
  };

  const handleImport = async () => {
    if (parsedData.length === 0) return;
    
    setLoading(true);
    setError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      
      const res = await organizationFetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002'}/v1/dashboard/products/import`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session?.access_token}`
        },
        body: JSON.stringify({ products: parsedData })
      });

      if (!res.ok) throw new Error('Gagal mengimpor produk');
      
      const data = await res.json();
      setResult({
        imported: data.imported || parsedData.length,
        failed: data.failed || 0
      });
      
      gooeyToast.success('Impor selesai!');
    } catch (error: any) {
      console.error(error);
      setError(error.message || 'Terjadi kesalahan saat mengimpor');
      gooeyToast.error('Gagal mengimpor');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <Link href="/dashboard/products" className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-900 shadow-sm hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:hover:bg-zinc-800">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">Impor Produk CSV</h1>
          <p className="text-zinc-500 dark:text-zinc-400">Tambahkan produk secara massal dengan file CSV.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="md:col-span-1 space-y-6">
          <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 space-y-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Unggah File</h2>
            
            <div 
              className="border-2 border-dashed border-zinc-200 dark:border-zinc-800 rounded-xl p-8 text-center cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900/50 transition-colors"
              onClick={() => fileInputRef.current?.click()}
            >
              <input 
                type="file" 
                ref={fileInputRef} 
                accept=".csv" 
                className="hidden" 
                onChange={handleFileChange}
              />
              <div className="flex flex-col items-center gap-2">
                <div className="rounded-full bg-accent p-3 text-accent-foreground">
                  <Upload className="w-6 h-6" />
                </div>
                <h3 className="font-medium text-zinc-900 dark:text-zinc-50">Klik untuk mengunggah</h3>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">Hanya file CSV yang didukung</p>
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-md bg-red-50 text-red-600 text-sm flex items-start gap-2 dark:bg-red-900/20 dark:text-red-400">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {file && !error && (
              <div className="p-3 rounded-md border border-zinc-200 dark:border-zinc-800 flex items-center gap-3">
                <FileText className="w-8 h-8 text-zinc-400" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-50 truncate">{file.name}</p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {(file.size / 1024).toFixed(1)} KB • {parsedData.length} baris valid
                  </p>
                </div>
              </div>
            )}

            {result && (
              <div className="p-4 rounded-md bg-green-50 border border-green-200 dark:bg-green-900/20 dark:border-green-900/30">
                <div className="flex items-center gap-2 text-green-700 dark:text-green-400 mb-2">
                  <CheckCircle2 className="w-5 h-5" />
                  <h3 className="font-semibold">Impor Selesai</h3>
                </div>
                <ul className="text-sm space-y-1 text-green-600 dark:text-green-300">
                  <li>• {result.imported} produk berhasil diimpor</li>
                  {result.failed > 0 && <li className="text-red-600 dark:text-red-400">• {result.failed} produk gagal</li>}
                </ul>
                <div className="mt-4">
                  <Link href="/dashboard/products" className="text-sm font-medium text-green-700 hover:underline dark:text-green-400">
                    Lihat semua produk &rarr;
                  </Link>
                </div>
              </div>
            )}

            <button
              onClick={handleImport}
              disabled={loading || parsedData.length === 0 || !!result}
              className="inline-flex h-10 w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-[#e00b41] disabled:opacity-50"
            >
              {loading ? 'Mengimpor...' : 'Mulai Impor'}
            </button>
          </div>
        </div>

        <div className="md:col-span-2">
          <div className="rounded-xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-950 overflow-hidden">
            <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50">
              <h2 className="font-semibold text-zinc-900 dark:text-zinc-50">Pratinjau Data</h2>
              <p className="text-sm text-zinc-500 dark:text-zinc-400">Menampilkan hingga 5 baris pertama dari data yang valid.</p>
            </div>
            
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-zinc-500 uppercase bg-zinc-50 dark:bg-zinc-900/50 dark:text-zinc-400 border-b border-zinc-200 dark:border-zinc-800">
                  <tr>
                    <th className="px-4 py-3 font-medium">SKU</th>
                    <th className="px-4 py-3 font-medium">Nama Produk</th>
                    <th className="px-4 py-3 font-medium">Kategori</th>
                    <th className="px-4 py-3 font-medium">Harga</th>
                    <th className="px-4 py-3 font-medium">Stok</th>
                    <th className="px-4 py-3 font-medium">Berat (g)</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.length > 0 ? (
                    preview.map((row, i) => (
                      <tr key={i} className="border-b border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                        <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">{row.sku}</td>
                        <td className="px-4 py-3">{row.name}</td>
                        <td className="px-4 py-3">{row.category || '-'}</td>
                        <td className="px-4 py-3">Rp {row.price.toLocaleString('id-ID')}</td>
                        <td className="px-4 py-3">{row.stock_quantity}</td>
                        <td className="px-4 py-3">{row.weight_grams}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-zinc-500 dark:text-zinc-400">
                        Belum ada data untuk dipratinjau
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
