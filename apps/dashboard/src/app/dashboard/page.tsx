import { organizationFetch } from '@/lib/organization-api';
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import {
  DashboardOverview,
  type Sales,
  type Overview,
} from "@/components/dashboard/dashboard-overview";
import type { OverviewCart } from "@/components/dashboard/overview-cart-table";
async function fetchDashboard<T>(
  path: string,
  token: string,
): Promise<T | null> {
  try {
    const res = await organizationFetch(
      `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/dashboard/${path}`,
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
    );
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}
export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) redirect("/login");
  const [salesData, crmData, cartsData] = await Promise.all([
    fetchDashboard<{ analytics: Sales }>(
      "orders/analytics",
      session.access_token,
    ),
    fetchDashboard<{ overview: Overview }>(
      "analytics/overview",
      session.access_token,
    ),
    fetchDashboard<{ carts: OverviewCart[] }>(
      "carts/abandoned?limit=5",
      session.access_token,
    ),
  ]);
  const salesCandidate = salesData?.analytics;
  const sales = salesCandidate && [
    salesCandidate.revenueToday,
    salesCandidate.ordersToday,
    salesCandidate.ordersThisWeek,
    salesCandidate.totalOrders,
    salesCandidate.conversionRate,
  ].every(Number.isFinite) ? salesCandidate : undefined;
  const crmCandidate = crmData?.overview;
  const crm = crmCandidate && [
    crmCandidate.totalContacts,
    crmCandidate.newContactsThisWeek,
    crmCandidate.conversationsToday,
    crmCandidate.messagesUsed,
    crmCandidate.messageQuota,
  ].every(Number.isFinite) && crmCandidate.messageQuota > 0 ? crmCandidate : undefined;
  const validCartsData = cartsData && Array.isArray(cartsData.carts) ? cartsData : null;
  const name = (
    session.user.user_metadata?.full_name ||
    session.user.email?.split("@")[0] ||
    "selamat datang"
  ).split(" ")[0];
  const date = new Date().toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  return (
    <DashboardOverview
      sales={sales}
      crm={crm}
      cartsData={validCartsData}
      name={name}
      date={date}
    />
  );
}
