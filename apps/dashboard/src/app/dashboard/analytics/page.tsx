import { organizationFetch } from '@/lib/organization-api';
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { CircleAlert, ArrowUpRight } from "lucide-react";
import { PageHeading } from "@/components/dashboard/page-heading";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { LinkButton } from "@/components/ui/button";

interface Overview {
  totalContacts: number;
  newContactsThisWeek: number;
  conversationsToday: number;
  messagesUsed: number;
  messageQuota: number;
}
interface Sales {
  revenueToday: number;
  ordersToday: number;
  ordersThisWeek: number;
  totalOrders: number;
  conversionRate: number;
}
async function getMetrics<T>(path: string, token: string): Promise<T | null> {
  try {
    const response = await organizationFetch(
      `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/dashboard/${path}`,
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
    );
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}
export default async function AnalyticsPage() {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) redirect("/login");
  const [crmData, salesData] = await Promise.all([
    getMetrics<{ overview: Overview }>(
      "analytics/overview",
      session.access_token,
    ),
    getMetrics<{ analytics: Sales }>("orders/analytics", session.access_token),
  ]);
  const crmCandidate = crmData?.overview;
  const crm = crmCandidate && [
    crmCandidate.totalContacts,
    crmCandidate.newContactsThisWeek,
    crmCandidate.conversationsToday,
    crmCandidate.messagesUsed,
    crmCandidate.messageQuota,
  ].every(Number.isFinite) && crmCandidate.messageQuota > 0 ? crmCandidate : undefined;
  const salesCandidate = salesData?.analytics;
  const sales = salesCandidate && [
    salesCandidate.revenueToday,
    salesCandidate.ordersToday,
    salesCandidate.ordersThisWeek,
    salesCandidate.totalOrders,
    salesCandidate.conversionRate,
  ].every(Number.isFinite) ? salesCandidate : undefined;
  const number = (value?: number) =>
    value === undefined ? "—" : value.toLocaleString("id-ID");
  const metrics = [
    [
      "Total kontak",
      number(crm?.totalContacts),
      "Seluruh pelanggan di workspace",
    ],
    ["Kontak baru", number(crm?.newContactsThisWeek), "Bergabung minggu ini"],
    [
      "Percakapan hari ini",
      number(crm?.conversationsToday),
      "Peluang untuk mengenal pelanggan",
    ],
    [
      "Konversi",
      sales ? `${sales.conversionRate}%` : "—",
      "Rasio pesanan terhadap percakapan",
    ],
  ];
  const orderMetrics: [string, number | undefined][] = [
    ["Pesanan hari ini", sales?.ordersToday],
    ["Pesanan minggu ini", sales?.ordersThisWeek],
    ["Total pesanan", sales?.totalOrders],
  ];
  return (
    <>
      <PageHeading
        eyebrow="ANALITIK"
        title="Pahami pertumbuhan bisnismu."
        description="Pantau pelanggan, percakapan, dan hasil penjualan dalam satu tampilan."
      />
      {(!crm || !sales) && (
        <Alert>
          <CircleAlert />
          <AlertTitle>Analitik belum dapat dimuat sepenuhnya</AlertTitle>
          <AlertDescription>
            Metrik yang tidak tersedia ditandai — dan tidak dianggap sebagai
            nol.
          </AlertDescription>
          <LinkButton href="/dashboard/analytics" variant="outline" size="sm">
            Coba muat ulang
          </LinkButton>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map(([title, value, note]) => (
          <Card key={title}>
            <CardHeader>
              <CardDescription>{title}</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="metric-value">{value}</p>
              <p className="metric-context">{note}</p>
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Hasil penjualan</CardTitle>
            <CardDescription>
              Pesanan dan pendapatan dari pelangganmu.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="rounded-xl bg-accent p-5">
              <p className="text-xs text-accent-foreground">
                Pendapatan hari ini
              </p>
              <p className="mt-3 text-3xl font-semibold tracking-tight">
                {sales
                  ? new Intl.NumberFormat("id-ID", {
                      style: "currency",
                      currency: "IDR",
                      maximumFractionDigits: 0,
                    }).format(sales.revenueToday)
                  : "—"}
              </p>
            </div>
            <dl className="divide-y divide-border">
              {orderMetrics.map(([label, value]) => (
                <div key={label} className="flex justify-between py-4 text-sm">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-medium tabular-nums">{number(value)}</dd>
                </div>
              ))}
            </dl>
            <LinkButton href="/dashboard/payments/orders" variant="outline">
              Lihat pesanan <ArrowUpRight />
            </LinkButton>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Aktivitas asisten</CardTitle>
            <CardDescription>
              Penggunaan pesan pada periode paket saat ini.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="rounded-xl bg-muted p-5">
              <p className="text-xs text-muted-foreground">Pesan digunakan</p>
              <p className="mt-3 text-3xl font-semibold tracking-tight">
                {number(crm?.messagesUsed)}{" "}
                <span className="text-base font-normal text-muted-foreground">
                  / {number(crm?.messageQuota)}
                </span>
              </p>
            </div>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Pantau kapasitas pesan agar Kiva selalu siap menjawab pelanggan.
              Kelola paket untuk menyesuaikan kapasitas dengan kebutuhan
              bisnismu.
            </p>
            <LinkButton href="/dashboard/billing" variant="outline">
              Kelola penggunaan <ArrowUpRight />
            </LinkButton>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
