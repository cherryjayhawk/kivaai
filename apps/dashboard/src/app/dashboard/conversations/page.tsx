import { getOrganizations } from '@/lib/organizations';
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { ConversationMonitor } from "./conversation-monitor";
import { PageHeading } from "@/components/dashboard/page-heading";

export default async function ConversationsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const {current}=await getOrganizations();
  const tenantId=current?.id || ''; 

  const search = ((await searchParams)?.search as string) || "";

  return (
    <div className="conversation-page flex min-h-0 flex-1 flex-col gap-6">
      <PageHeading
        eyebrow="PERCAKAPAN"
        title="Percakapan pelanggan"
        description="Lihat semua chat, lalu tangani permintaan bantuan dari antrean CS."
      />
      <ConversationMonitor tenantId={tenantId} search={search} />
    </div>
  );
}
