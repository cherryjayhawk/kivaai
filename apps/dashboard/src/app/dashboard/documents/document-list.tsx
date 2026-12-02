"use client";

import { useOrganization, allowed } from '@/components/organizations/organization-context';
import { organizationFetch } from '@/lib/organization-api-client';
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { FileText, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002";

export interface Document {
  id: string;
  filename: string;
  mime_type: string;
  chunk_count: number;
  status: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export function DocumentList({ documents }: { documents: Document[] }) {
  const router = useRouter();
  const organization=useOrganization();
  const [deleting, setDeleting] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  async function getToken() {
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    return session?.access_token;
  }

  async function handleDelete(id: string, filename: string) {
    if (
      !confirm(`Hapus dokumen "${filename}"? Semua data chunks akan dihapus.`)
    )
      return;

    setDeleting(id);
    try {
      const token = await getToken();
      const res = await organizationFetch(`${API_URL}/v1/dashboard/documents/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Delete failed");
      router.refresh();
    } catch {
      alert("Gagal menghapus dokumen.");
    } finally {
      setDeleting(null);
    }
  }

  async function handleToggle(id: string, currentActive: boolean) {
    setToggling(id);
    try {
      const token = await getToken();
      const res = await organizationFetch(`${API_URL}/v1/dashboard/documents/${id}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ is_active: !currentActive }),
      });
      if (!res.ok) throw new Error("Toggle failed");
      router.refresh();
    } catch {
      alert("Gagal mengubah status dokumen.");
    } finally {
      setToggling(null);
    }
  }

  const labels: Record<string, string> = {
    pending: "Menunggu",
    processing: "Memproses",
    processed: "Selesai",
    failed: "Gagal",
  };
  if (documents.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileText />
          </EmptyMedia>
          <EmptyTitle>Pengetahuan dimulai di sini</EmptyTitle>
          <EmptyDescription>
            Unggah dokumen pertamamu agar Kiva dapat membantu menjawab
            pertanyaan pelanggan.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div className="divide-y divide-border">
      {documents.map((doc) => (
        <div
          key={doc.id}
          className="flex flex-col gap-4 py-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <FileText className="size-5" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{doc.filename}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge
                  variant={
                    doc.status === "failed" ? "destructive" : "secondary"
                  }
                >
                  {labels[doc.status] || doc.status || "Menunggu"}
                </Badge>
                {!doc.is_active && <Badge variant="outline">Nonaktif</Badge>}
                <span>
                  {new Date(doc.created_at).toLocaleDateString("id-ID", {
                    timeZone: "Asia/Jakarta",
                  })}
                </span>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onPress={() => handleToggle(doc.id, doc.is_active)}
              isDisabled={toggling === doc.id || !allowed(organization,'documents.update')}
            >
              {toggling === doc.id
                ? "Memperbarui…"
                : doc.is_active
                  ? "Nonaktifkan"
                  : "Aktifkan"}
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Hapus ${doc.filename}`}
              onPress={() => handleDelete(doc.id, doc.filename)}
              isDisabled={deleting === doc.id || !allowed(organization,'documents.delete')}
            >
              <Trash2 className="text-destructive" />
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
