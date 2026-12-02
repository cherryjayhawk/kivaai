"use client";

import { NavMain, type NavigationItem } from "@/components/nav-main";
import { NavUser } from "@/components/nav-user";
import {useOrganization,allowed,pagePermission} from '@/components/organizations/organization-context';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarGroup,
  SidebarGroupLabel,
} from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import { LinkButton } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { organizationFetch } from "@/lib/organization-api-client";
import {
  LayoutDashboard,
  Users,
  MessageSquare,
  Package,
  ShoppingBag,
  FileText,
  ChartNoAxesCombined,
  CreditCard,
  Settings,
  BookOpen,
  Sparkles,
  ArrowUpRight,
  Store,
} from "lucide-react";

const workspace: NavigationItem[] = [
  { title: "Ringkasan", url: "/dashboard", icon: LayoutDashboard },
  { title: "Percakapan", url: "/dashboard/conversations", icon: MessageSquare },
  { title: "Kontak", url: "/dashboard/contacts", icon: Users },
  { title: "Analitik", url: "/dashboard/analytics", icon: ChartNoAxesCombined },
];
const business: NavigationItem[] = [
  {
    title: "Produk",
    url: "/dashboard/products",
    icon: Package,
    items: [
      { title: "Semua produk", url: "/dashboard/products" },
      { title: "Impor produk", url: "/dashboard/products/import" },
    ],
  },
  {
    title: "Pesanan",
    url: "/dashboard/payments/orders",
    icon: ShoppingBag,
    items: [
      { title: "Semua pesanan", url: "/dashboard/payments/orders" },
      { title: "Keranjang ditinggalkan", url: "/dashboard/payments/abandoned" },
    ],
  },
  { title: "Knowledge base", url: "/dashboard/documents", icon: FileText },
];
const manage: NavigationItem[] = [
  { title: "Paket & tagihan", url: "/dashboard/billing", icon: CreditCard },
  {
    title: "Pengaturan",
    url: "/dashboard/settings",
    icon: Settings,
    items: [
      { title: "Umum", url: "/dashboard/settings" },
      { title: "Keamanan", url: "/dashboard/settings/security" },
      { title: "Tim", url: "/dashboard/settings/team" },
    ],
  },
];
export interface DashboardUser {
  name: string;
  email: string;
  avatar?: string;
}
export function AppSidebar({ user }: { user: DashboardUser }) {
  const organization=useOrganization();
  const [unreadSupportCount, setUnreadSupportCount] = useState(0);
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002";
  useEffect(() => {
    if (!organization?.id) {
      setUnreadSupportCount(0);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const { data: { session } } = await createClient().auth.getSession();
        const res = await organizationFetch(`${apiUrl}/v1/dashboard/conversations/support-summary`, {
          headers: { Authorization: `Bearer ${session?.access_token}` },
        });
        if (res.ok) {
          const data = await res.json();
          if (!stopped) setUnreadSupportCount(data.unread || 0);
        }
      } catch {
        // Keep the last known count if the API is temporarily unreachable.
      } finally {
        if (!stopped) timer = setTimeout(refresh, 15000);
      }
    };
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [organization?.id, apiUrl]);
  const filterItems=(items:NavigationItem[])=>items.flatMap(item=>{
    const children=item.items?.filter(child=>allowed(organization,pagePermission(child.url)));
    return allowed(organization,pagePermission(item.url)) || children?.length ? [{...item,url:allowed(organization,pagePermission(item.url))?item.url:children![0].url,items:children}] : [];
  });
  return (
    <Sidebar collapsible="icon" className="dashboard-sidebar">
      <SidebarHeader className="p-4 group-data-[collapsible=icon]:p-2">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton href="/dashboard" size="lg">
              <span className="brand-mark">
                <Sparkles />
              </span>
              <span className="dashboard-wordmark">
                kiva<span>.</span>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <div className="workspace-label group-data-[collapsible=icon]:hidden">
          <span className="workspace-icon">
            <Store className="size-4" />
          </span>
          <div className="min-w-0">
            <strong>{organization?.name}</strong>
            <LinkButton href="/organizations" variant="link" size="sm">Switch organization</LinkButton>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent className="gap-3 px-2">
        <NavMain items={filterItems(workspace).map(item => item.url === "/dashboard/conversations" ? {...item, badge: unreadSupportCount} : item)} label="WORKSPACE" />
        <NavMain items={filterItems(business)} label="BISNIS" />
        <NavMain items={filterItems(manage)} label="KELOLA" />
        <SidebarGroup className="mt-auto group-data-[collapsible=icon]:hidden">
          <SidebarGroupLabel>BUTUH BANTUAN?</SidebarGroupLabel>
          <div className="sidebar-help">
            <BookOpen className="size-5" />
            <strong>Kenalan lebih dekat.</strong>
            <p>Temukan cara terbaik menggunakan Kiva untuk bisnismu.</p>
            <LinkButton
              href="https://docs.kivaai.site"
              target="_blank"
              rel="noopener noreferrer"
              variant="outline"
              size="sm"
            >
              Buka panduan <ArrowUpRight data-icon="inline-end" />
            </LinkButton>
          </div>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="p-3 group-data-[collapsible=icon]:p-2">
        <Separator />
        <NavUser user={user} />
      </SidebarFooter>
    </Sidebar>
  );
}
