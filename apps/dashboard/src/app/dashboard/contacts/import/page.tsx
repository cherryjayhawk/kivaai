'use client';

import { organizationFetch } from '@/lib/organization-api-client';
import { useState } from 'react';
import Papa from 'papaparse';
import { createClient } from '@/lib/supabase/client';
import Link from 'next/link';

export default function ImportContactsPage() {
  const [data, setData] = useState<any[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [isImporting, setIsImporting] = useState(false);
  const [result, setResult] = useState<{ imported: number, failed: number } | null>(null);
  
  const supabase = createClient();

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        if (results.data.length > 0) {
          setHeaders(Object.keys(results.data[0] as any));
          setData(results.data);
        }
      }
    });
  };

  const handleImport = async () => {
    setIsImporting(true);
    setResult(null);
    try {
      // Map detected headers
      const contactsToImport = data.map(row => {
        // Auto detect columns (case insensitive, find matching keys)
        const getVal = (possibleKeys: string[]) => {
          for (const k of Object.keys(row)) {
            if (possibleKeys.some(pk => k.toLowerCase().includes(pk))) {
              return row[k];
            }
          }
          return null;
        };
        
        return {
          name: getVal(['name', 'nama']),
          email: getVal(['email', 'surel']),
          phone: getVal(['phone', 'telp', 'wa', 'nomor'])
        };
      }).filter(c => c.name || c.email || c.phone);

      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
      
      const res = await organizationFetch(`${apiUrl}/v1/dashboard/contacts/import`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ contacts: contactsToImport })
      });
      
      const responseData = await res.json();
      if (!res.ok) throw new Error(responseData.message || 'Import failed');
      
      setResult({
        imported: responseData.imported || 0,
        failed: responseData.failed || 0
      });
    } catch (err: any) {
      console.error(err);
      alert(`Gagal mengimpor: ${err.message}`);
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <div className="mb-6">
        <Link href="/dashboard/contacts" className="text-primary hover:underline">
          &larr; Kembali ke Daftar Kontak
        </Link>
      </div>

      <h1 className="text-3xl font-bold text-gray-900 dark:text-white mb-6">Impor Kontak (CSV)</h1>

      <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 mb-6">
        <div className="border-2 border-dashed border-gray-300 dark:border-gray-600 rounded-lg p-10 text-center">
          <input 
            type="file" 
            accept=".csv" 
            onChange={handleFileUpload}
            className="hidden" 
            id="csv-upload"
          />
          <label 
            htmlFor="csv-upload"
            className="cursor-pointer font-medium text-primary hover:underline"
          >
            Pilih File CSV
          </label>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
            File harus memiliki baris header (mis: nama, email, no_hp)
          </p>
        </div>
      </div>

      {result && (
        <div className="bg-green-50 dark:bg-green-900/30 text-green-800 dark:text-green-300 p-4 rounded-md mb-6 border border-green-200 dark:border-green-800">
          <h3 className="font-bold">Impor Selesai</h3>
          <p>Berhasil diimpor: {result.imported}</p>
          <p>Gagal: {result.failed}</p>
        </div>
      )}

      {data.length > 0 && (
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Pratinjau Data ({data.length} baris)
            </h2>
            <button 
              onClick={handleImport}
              disabled={isImporting}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-[#e00b41] disabled:opacity-50"
            >
              {isImporting ? 'Mengimpor...' : 'Mulai Impor'}
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
              <thead>
                <tr>
                  {headers.map(h => (
                    <th key={h} className="px-4 py-2 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {data.slice(0, 5).map((row, i) => (
                  <tr key={i}>
                    {headers.map(h => (
                      <td key={h} className="px-4 py-2 whitespace-nowrap text-sm text-gray-500 dark:text-gray-300">
                        {row[h]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {data.length > 5 && (
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-2 text-center italic">
                Menampilkan 5 dari {data.length} baris
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
