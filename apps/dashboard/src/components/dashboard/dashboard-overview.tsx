import {
  Banknote,
  ShoppingBag,
  Users,
  MessageSquare,
  ArrowUpRight,
  ArrowRight,
  Package,
  FileText,
  Code,
  Sparkles,
  CircleAlert,
  CalendarDays,
} from "lucide-react";
import Link from "next/link";
import { PageHeading } from "@/components/dashboard/page-heading";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardAction,
  CardFooter,
} from "@/components/ui/card";
import { LinkButton } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty";
import {
  CartTable,
  type OverviewCart,
} from "@/components/dashboard/overview-cart-table";
export interface Sales {
  revenueToday: number;
  ordersToday: number;
  ordersThisWeek: number;
  totalOrders: number;
  conversionRate: number;
  conversationsToday: number;
}
export interface Overview {
  totalContacts: number;
  newContactsThisWeek: number;
  conversationsToday: number;
  messagesUsed: number;
  messageQuota: number;
  plan: string;
}
const idr = (value: number) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(value);
const actions = [
  {
    icon: Package,
    title: "Lengkapi katalog produk",
    text: "Bantu Kiva menemukan produk yang tepat.",
    href: "/dashboard/products",
  },
  {
    icon: FileText,
    title: "Tambahkan pengetahuan bisnis",
    text: "Unggah FAQ, panduan, dan informasi produk.",
    href: "/dashboard/documents",
  },
  {
    icon: Code,
    title: "Pasang widget di website",
    text: "Hubungkan Kiva dengan pelangganmu.",
    href: "/dashboard/onboarding",
  },
];
export function DashboardOverview({
  sales,
  crm,
  cartsData,
  name,
  date,
}: {
  sales?: Sales;
  crm?: Overview;
  cartsData: { carts: OverviewCart[] } | null;
  name: string;
  date: string;
}) {
  const metrics = [
    {
      title: "Penjualan hari ini",
      value: sales ? idr(sales.revenueToday) : "—",
      icon: Banknote,
      note: "Dari pesanan yang sudah dibayar",
    },
    {
      title: "Pesanan hari ini",
      value: sales ? String(sales.ordersToday) : "—",
      icon: ShoppingBag,
      note: sales
        ? `${sales.ordersThisWeek} pesanan minggu ini`
        : "Data belum tersedia",
    },
    {
      title: "Total kontak",
      value: crm ? String(crm.totalContacts) : "—",
      icon: Users,
      note: crm
        ? `${crm.newContactsThisWeek} kontak baru minggu ini`
        : "Data belum tersedia",
    },
    {
      title: "Percakapan hari ini",
      value: crm ? String(crm.conversationsToday) : "—",
      icon: MessageSquare,
      note: "Setiap percakapan, sebuah peluang",
    },
  ];
  return (
    <>
      <PageHeading
        eyebrow="RINGKASAN WORKSPACE"
        title={`Halo, ${name} 👋`}
        description="Lihat perkembangan bisnismu. Temukan peluang berikutnya."
      >
        <LinkButton href="/dashboard/products/new">
          <Package data-icon="inline-start" /> Tambah produk
        </LinkButton>
      </PageHeading>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <CalendarDays className="size-3.5" />
        {date}
        <span className="ml-auto hidden sm:inline">Zona waktu Jakarta</span>
      </div>
      {(!sales || !crm || !cartsData) && (
        <Alert>
          <CircleAlert />
          <AlertTitle>Sebagian data belum tersedia</AlertTitle>
          <AlertDescription>
            Data yang gagal dimuat ditandai — dan tidak dihitung sebagai nol.
          </AlertDescription>
          <LinkButton href="/dashboard" variant="outline" size="sm">
            Coba muat ulang
          </LinkButton>
        </Alert>
      )}
      <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 xl:grid-cols-4">
        {metrics.map(({ title, value, icon: Icon, note }) => (
          <Card key={title}>
            <CardHeader>
              <CardDescription>{title}</CardDescription>
              <CardAction>
                <span className="metric-icon">
                  <Icon className="size-4" />
                </span>
              </CardAction>
            </CardHeader>
            <CardContent>
              <p className="metric-value">{value}</p>
              <p className="metric-context">{note}</p>
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="overview-welcome">
        <Sparkles className="size-8" />
        <div>
          <h2>Bisnismu bertumbuh. Kiva siap membantu.</h2>
          <p>
            Kelola percakapan, kenali pelanggan, dan tindak lanjuti peluang dari
            satu tempat.
          </p>
        </div>
        <LinkButton href="/dashboard/conversations" variant="outline">
          Buka percakapan <ArrowRight data-icon="inline-end" />
        </LinkButton>
      </div>
      <div className="overview-grid">
        <Card>
          <CardHeader>
            <CardTitle>Keranjang yang menunggu</CardTitle>
            <CardDescription>
              Pelanggan sudah tertarik. Bantu mereka melanjutkan.
            </CardDescription>
            <CardAction>
              <LinkButton
                href="/dashboard/payments/abandoned"
                variant="ghost"
                size="icon"
                aria-label="Lihat semua keranjang"
              >
                <ArrowUpRight />
              </LinkButton>
            </CardAction>
          </CardHeader>
          <CardContent>
            {!cartsData ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <CircleAlert />
                  </EmptyMedia>
                  <EmptyTitle>Keranjang belum dapat dimuat</EmptyTitle>
                  <EmptyDescription>
                    Coba muat ulang untuk melihat peluang terbaru.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : cartsData.carts.length ? (
              <CartTable carts={cartsData.carts} />
            ) : (
              <Empty className="py-12">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ShoppingBag />
                  </EmptyMedia>
                  <EmptyTitle>Belum ada keranjang ditinggalkan</EmptyTitle>
                  <EmptyDescription>
                    Keranjang pelanggan yang belum selesai akan muncul di sini.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </CardContent>
          <CardFooter>
            <LinkButton
              href="/dashboard/payments/orders"
              variant="link"
              size="sm"
            >
              Lihat semua pesanan <ArrowRight data-icon="inline-end" />
            </LinkButton>
          </CardFooter>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Langkah untuk bertumbuh</CardTitle>
            <CardDescription>
              Siapkan pengalaman terbaik untuk pelanggan.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {actions.map(({ icon: Icon, title, text, href }, index) => (
              <div key={href}>
                {index > 0 && <Separator />}
                <Link className="quick-action" href={href}>
                  <span>
                    <Icon className="size-4" />
                  </span>
                  <div className="flex-1">
                    <h3>{title}</h3>
                    <p>{text}</p>
                  </div>
                  <ArrowUpRight className="size-4" />
                </Link>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Penggunaan workspace</CardTitle>
          <CardDescription>
            Pantau kapasitas asisten untuk kebutuhan bisnismu.
          </CardDescription>
          <CardAction>
            <Badge variant="secondary">
              {crm?.plan ? `Paket ${crm.plan}` : "Paket belum tersedia"}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:gap-10">
            <div className="flex-1">
              <div className="mb-3 flex justify-between text-xs">
                <span>Pesan digunakan</span>
                <span className="text-muted-foreground">
                  {crm
                    ? `${crm.messagesUsed.toLocaleString("id-ID")} / ${crm.messageQuota.toLocaleString("id-ID")}`
                    : "—"}
                </span>
              </div>
              {crm ? (
                <div
                  className="usage-track"
                  role="meter"
                  aria-label="Kuota pesan digunakan"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.max(
                    0,
                    Math.min(
                      100,
                      (crm.messagesUsed / Math.max(1, crm.messageQuota)) * 100,
                    ),
                  )}
                >
                  <div
                    style={{
                      width: `${Math.max(0, Math.min(100, (crm.messagesUsed / Math.max(1, crm.messageQuota)) * 100))}%`,
                    }}
                  />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Penggunaan belum dapat dimuat.
                </p>
              )}
            </div>
            <LinkButton href="/dashboard/billing" variant="outline">
              Kelola paket <ArrowUpRight data-icon="inline-end" />
            </LinkButton>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
