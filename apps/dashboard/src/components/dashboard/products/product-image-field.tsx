'use client';

import { organizationFetch } from '@/lib/organization-api-client';
import { ImagePlus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif']);

export async function uploadProductImage(
  productId: string,
  file: File,
  accessToken: string,
): Promise<{ imageUrl: string }> {
  const body = new FormData();
  body.append('file', file);

  const response = await organizationFetch(
    `${API_URL}/v1/dashboard/products/${encodeURIComponent(productId)}/image`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body,
    },
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.imageUrl !== 'string') {
    throw new Error(result.error || 'Gagal mengunggah gambar produk.');
  }
  return result;
}

export function ProductImageField({
  currentImage,
  file,
  onFileChange,
  disabled = false,
}: {
  currentImage?: string | null;
  file: File | null;
  onFileChange: (file: File | null) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setLocalPreview(null);
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    setLocalPreview(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  const preview = localPreview || currentImage;

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = '';
    if (!selectedFile) return;

    if (!ALLOWED_IMAGE_TYPES.has(selectedFile.type)) {
      onFileChange(null);
      setError('Pilih gambar berformat JPEG, PNG, atau GIF.');
      return;
    }
    if (selectedFile.size > MAX_IMAGE_SIZE) {
      onFileChange(null);
      setError('Ukuran gambar maksimal 5 MB.');
      return;
    }

    setError(null);
    onFileChange(selectedFile);
  };

  const clearSelection = () => {
    onFileChange(null);
    setError(null);
  };

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Gambar Produk</h2>
      {preview ? (
        <img
          src={preview}
          alt="Pratinjau gambar produk"
          className="aspect-[4/3] w-full rounded-lg border border-zinc-200 bg-zinc-50 object-contain dark:border-zinc-800 dark:bg-zinc-900"
        />
      ) : (
        <div className="flex aspect-[4/3] items-center justify-center rounded-lg border border-dashed border-zinc-300 bg-zinc-50 text-zinc-400 dark:border-zinc-700 dark:bg-zinc-900">
          <ImagePlus className="size-10" aria-hidden="true" />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex h-9 cursor-pointer items-center rounded-md border border-zinc-200 bg-white px-3 text-sm font-medium text-zinc-900 shadow-sm hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:hover:bg-zinc-800">
          {file ? 'Ganti gambar' : preview ? 'Pilih gambar baru' : 'Pilih gambar'}
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/gif"
            className="sr-only"
            onChange={handleFileChange}
            disabled={disabled}
          />
        </label>
        {file && (
          <button
            type="button"
            onClick={clearSelection}
            disabled={disabled}
            className="inline-flex h-9 items-center gap-1 rounded-md px-3 text-sm text-zinc-600 hover:bg-zinc-100 disabled:opacity-50 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <X className="size-4" />
            Batalkan
          </button>
        )}
      </div>
      <p className="text-xs text-zinc-500">JPEG, PNG, atau GIF. Maksimal 5 MB.</p>
      {file && <p className="text-xs text-zinc-600 dark:text-zinc-400">{file.name}</p>}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </section>
  );
}
