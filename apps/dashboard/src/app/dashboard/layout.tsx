import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AppSidebar } from "@/components/app-sidebar";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { createClient } from "@/lib/supabase/server";
import { getOrganizations } from '@/lib/organizations';
import { OrganizationProvider, WorkspaceAccess } from '@/components/organizations/organization-context';

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const {current}=await getOrganizations();
  if(!current) redirect('/organizations');
  const cookieStore = await cookies();
  const profile = {
    name:
      user.user_metadata?.full_name || user.email?.split("@")[0] || "Pengguna",
    email: user.email || "",
    avatar: user.user_metadata?.avatar_url,
  };
  return (
    <OrganizationProvider organization={current}><SidebarProvider
      defaultOpen={cookieStore.get("sidebar_state")?.value !== "false"}
      className="dashboard-shell"
    >
      <AppSidebar user={profile} />
      <SidebarInset className="min-w-0">
        <DashboardHeader />
        <div id="dashboard-content" className="dashboard-content">
          <WorkspaceAccess>{children}</WorkspaceAccess>
        </div>
      </SidebarInset>
    </SidebarProvider></OrganizationProvider>
  );
}
