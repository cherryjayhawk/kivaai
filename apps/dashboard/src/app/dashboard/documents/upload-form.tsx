"use client";

import { organizationFetch } from '@/lib/organization-api-client';
import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Upload } from "lucide-react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002";

const SUPPORTED_TYPES = [".pdf", ".txt", ".csv", ".md"];
const MAX_SIZE_MB = 10;
const MAX_SIZE_BYTES = MAX_SIZE_MB * 1024 * 1024;

export function UploadForm() {
  const [dragActive, setDragActive] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  function validateFile(f: File): string | null {
    const ext = "." + f.name.split(".").pop()?.toLowerCase();
    if (!SUPPORTED_TYPES.includes(ext)) {
      return `Tipe file tidak didukung. Gunakan: ${SUPPORTED_TYPES.join(", ")}`;
    }
    if (f.size > MAX_SIZE_BYTES) {
      return `File terlalu besar. Maksimal ${MAX_SIZE_MB}MB.`;
    }
    return null;
  }

  function handleDrag(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    setError(null);

    const droppedFile = e.dataTransfer.files?.[0];
    if (droppedFile) {
      const err = validateFile(droppedFile);
      if (err) {
        setError(err);
        return;
      }
      setFile(droppedFile);
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    setError(null);
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      const err = validateFile(selectedFile);
      if (err) {
        setError(err);
        return;
      }
      setFile(selectedFile);
    }
  }

  async function handleUpload() {
    if (!file) return;
    setUploading(true);
    setError(null);

    try {
      // Get fresh token from client-side Supabase
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setError("Sesi login telah berakhir. Silakan refresh halaman.");
        setUploading(false);
        return;
      }

      const formData = new FormData();
      formData.append("file", file);

      const res = await organizationFetch(`${API_URL}/v1/dashboard/documents/upload`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
        body: formData,
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || "Upload gagal");
      }

      setSuccess(true);
      setFile(null);
      // Refresh the page to show new document
      setTimeout(() => {
        setSuccess(false);
        router.refresh();
      }, 2000);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Upload gagal");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Drop zone */}
      <div
        onDragEnter={handleDrag}
        onDragLeave={handleDrag}
        onDragOver={handleDrag}
        onDrop={handleDrop}

        className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 transition-colors ${
          dragActive ? "border-primary bg-accent" : "border-border bg-muted/30"
        }`}
      >
        <svg
          className="mb-3 h-10 w-10 text-muted-foreground"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
          />
        </svg>
        <p className="text-sm font-medium text-foreground">
          {file ? file.name : "Tarik dokumen ke sini, atau pilih file"}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          PDF, TXT, CSV, MD — Maks {MAX_SIZE_MB}MB
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-4"
          onPress={() => inputRef.current?.click()}
          isDisabled={uploading}
        >
          <Upload /> Pilih file
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept={SUPPORTED_TYPES.join(",")}
          onChange={handleChange}
          className="hidden"
        />
      </div>

      {/* File info */}
      {file && (
        <div className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3">
          <div>
            <p className="text-sm font-medium text-foreground">{file.name}</p>
            <p className="text-xs text-muted-foreground">
              {(file.size / 1024).toFixed(1)} KB
            </p>
          </div>
          <Button onPress={handleUpload} isDisabled={uploading}>
            {uploading ? "Mengupload..." : "Upload"}
          </Button>
        </div>
      )}

      {/* Error */}
      {error && (
        <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
      )}

      {/* Success */}
      {success && (
        <p className="text-sm text-green-600 dark:text-green-400">
          ✅ Dokumen berhasil diupload dan sedang diproses.
        </p>
      )}
    </div>
  );
}
