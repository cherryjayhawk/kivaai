import { RequirePermission } from '@/components/organizations/organization-context';
import { organizationFetch } from '@/lib/organization-api';
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { UploadForm } from "./upload-form";
import { DocumentList } from "./document-list";
import type { Document } from "./document-list";
import { PageHeading } from "@/components/dashboard/page-heading";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { CircleAlert } from "lucide-react";

export default async function DocumentsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002";

  // Fetch documents server-side using service-level fetch
  // Use getSession for the token to pass to API
  const {
    data: { session },
  } = await supabase.auth.getSession();
  let documents: Document[] = [];
  let failed = false;
  try {
    const res = await organizationFetch(`${apiUrl}/v1/dashboard/documents`, {
      headers: { Authorization: `Bearer ${session?.access_token}` },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Documents API returned ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.documents)) throw new Error("Documents response is incomplete");
    documents = data.documents;
  } catch (e) {
    console.error("[Documents] Failed to fetch:", e);
    failed = true;
  }

  return (
    <>
      <PageHeading
        eyebrow="KNOWLEDGE BASE"
        title="Jawaban yang lebih memahami bisnismu."
        description="Bekali Kiva dengan FAQ, panduan, dan informasi produk untuk menjawab pelanggan dengan tepat."
      />
      <RequirePermission permission="documents.create"><Card>
        <CardHeader>
          <CardTitle>Tambahkan pengetahuan</CardTitle>
          <CardDescription>
            Unggah dokumen. Kiva akan memprosesnya menjadi referensi jawaban.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <UploadForm />
        </CardContent>
      </Card></RequirePermission>
      <Card>
        <CardHeader>
          <CardTitle>
            Dokumen workspace{!failed && ` (${documents.length})`}
          </CardTitle>
          <CardDescription>
            Kelola sumber informasi yang digunakan asistenmu.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {failed ? (
            <Alert>
              <CircleAlert />
              <AlertTitle>Dokumen belum dapat dimuat</AlertTitle>
              <AlertDescription>
                Coba muat ulang untuk melihat dokumenmu.
              </AlertDescription>
            </Alert>
          ) : (
            <DocumentList documents={documents} />
          )}
        </CardContent>
      </Card>
    </>
  );
}
