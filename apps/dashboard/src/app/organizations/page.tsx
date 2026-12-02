import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrganizations } from "@/lib/organizations";
import { OrganizationPicker } from "@/components/organizations/organization-picker";

export default async function OrganizationsPage() {
  const client = await createClient();
  const {
    data: { user },
  } = await client.auth.getUser();
  if (!user) redirect("/login");
  const { organizations } = await getOrganizations();
  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-16">
      <div>
        <p className="text-sm text-muted-foreground">KIVA ORGANIZATIONS</p>
        <h1 className="text-3xl font-semibold tracking-tight">
          A home for your business.
        </h1>
        <p className="mt-2 text-muted-foreground">
          Each organization has its own workspace, team, products, and billing.
        </p>
      </div>
      <OrganizationPicker organizations={organizations} />
    </main>
  );
}
