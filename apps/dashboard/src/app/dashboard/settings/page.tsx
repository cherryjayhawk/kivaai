import { organizationFetch } from '@/lib/organization-api';
import { createClient } from "@/lib/supabase/server";
import { GeneralForm } from "@/components/dashboard/settings/general-form";
import { redirect } from "next/navigation";
import { PageHeading } from "@/components/dashboard/page-heading";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { LinkButton } from "@/components/ui/button";
import { CircleAlert } from "lucide-react";

export default async function SettingsPage() {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session?.access_token;

  if (!token) redirect("/login");

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002";
  let initialData = null;
  let settingsFailed = false;

  try {
    const res = await organizationFetch(`${apiUrl}/v1/dashboard/settings`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Settings API returned ${res.status}`);
    const data = await res.json();
    const tenant = data?.tenant ?? data;
    if (!tenant || typeof tenant !== "object" || typeof tenant.name !== "string" || typeof tenant.api_key_public !== "string" || !Array.isArray(tenant.allowed_origins)) {
      throw new Error("Settings response is incomplete");
    }
    initialData = tenant;
  } catch (err) {
    console.error("Error fetching settings:", err);
    settingsFailed = true;
  }

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeading
        eyebrow="PENGATURAN"
        title="Workspace sesuai bisnismu."
        description="Kelola identitas bisnis dan preferensi asisten Kiva."
      />
      {settingsFailed ? (
        <Alert>
          <CircleAlert />
          <AlertTitle>Pengaturan belum dapat dimuat</AlertTitle>
          <AlertDescription>
            Formulir disembunyikan agar data kosong tidak tertimpa saat penyimpanan.
          </AlertDescription>
          <LinkButton href="/dashboard/settings" variant="outline" size="sm">
            Coba muat ulang
          </LinkButton>
        </Alert>
      ) : initialData ? (
        <GeneralForm initialData={initialData} />
      ) : null}
    </div>
  );
}
