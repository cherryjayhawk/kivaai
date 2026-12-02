import { organizationFetch } from '@/lib/organization-api';
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { ShoppingBag, CircleAlert, Search, Filter } from "lucide-react";
import { PageHeading } from "@/components/dashboard/page-heading";
import {
  OrdersTable,
  type OrderRow,
} from "@/components/dashboard/orders-table";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Button, LinkButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    payment_type?: string;
    q?: string;
    page?: string;
  }>;
}) {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) redirect("/login");
  const params = await searchParams;
  const page = Math.max(1, Number.parseInt(params.page || "1", 10) || 1);
  const query = new URLSearchParams({ page: String(page) });
  if (params.status && params.status !== "all")
    query.set("status", params.status);
  if (params.payment_type && params.payment_type !== "all")
    query.set("payment_type", params.payment_type);
  if (params.q?.trim()) query.set("q", params.q.trim());
  let orders: OrderRow[] = [];
  let total = 0;
  let totalPages = 1;
  let failed = false;
  try {
    const response = await organizationFetch(
      `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/dashboard/orders?${query}`,
      {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      },
    );
    if (!response.ok) throw new Error("Orders unavailable");
    const data = await response.json();
    if (!Array.isArray(data?.orders) || !Number.isFinite(data?.pagination?.total) || !Number.isFinite(data?.pagination?.totalPages)) {
      throw new Error("Orders response is incomplete");
    }
    orders = data.orders;
    total = data.pagination.total;
    totalPages = Math.max(1, data.pagination.totalPages);
  } catch {
    failed = true;
  }
  const pageHref = (value: number) => {
    const next = new URLSearchParams(query);
    next.set("page", String(value));
    return `?${next}`;
  };
  const hasFilters =
    (params.status && params.status !== "all") ||
    (params.payment_type && params.payment_type !== "all") ||
    Boolean(params.q?.trim());
  return (
    <>
      <PageHeading
        eyebrow="PESANAN"
        title="Setiap pesanan, selangkah lebih dekat."
        description="Pantau pembayaran dan status pesanan pelangganmu."
      />
      {failed && (
        <Alert>
          <CircleAlert />
          <AlertTitle>Pesanan belum dapat dimuat</AlertTitle>
          <AlertDescription>
            Gunakan tombol muat ulang untuk mencoba lagi.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardContent>
          <form>
            <div className="grid gap-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <Field className="min-w-0 flex-1">
                  <FieldLabel htmlFor="order-search">
                    ID pesanan atau nama pelanggan
                  </FieldLabel>
                  <Input
                    id="order-search"
                    name="q"
                    type="search"
                    placeholder="Cari ORD-… atau nama pelanggan"
                    defaultValue={params.q || ""}
                    maxLength={120}
                  />
                </Field>
                <Button type="submit" className="sm:shrink-0">
                  <Search /> Cari pesanan
                </Button>
              </div>
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] sm:items-end">
                <Field className="min-w-0">
                  <FieldLabel htmlFor="order-status">Status pesanan</FieldLabel>
                  <NativeSelect
                    id="order-status"
                    name="status"
                    defaultValue={params.status || "all"}
                  >
                    <NativeSelectOption value="all">
                      Semua status
                    </NativeSelectOption>
                    {[
                      ["pending", "Menunggu"],
                      ["paid", "Dibayar"],
                      ["shipped", "Dikirim"],
                      ["delivered", "Diterima"],
                      ["cancelled", "Dibatalkan"],
                      ["refunded", "Dikembalikan"],
                    ].map(([value, label]) => (
                      <NativeSelectOption key={value} value={value}>
                        {label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field className="min-w-0">
                  <FieldLabel htmlFor="payment-type">
                    Metode pembayaran
                  </FieldLabel>
                  <NativeSelect
                    id="payment-type"
                    name="payment_type"
                    defaultValue={params.payment_type || "all"}
                  >
                    <NativeSelectOption value="all">
                      Semua pembayaran
                    </NativeSelectOption>
                    <NativeSelectOption value="qris">QRIS</NativeSelectOption>
                    <NativeSelectOption value="bank_transfer">
                      Transfer bank
                    </NativeSelectOption>
                    <NativeSelectOption value="credit_card">
                      Kartu kredit
                    </NativeSelectOption>
                  </NativeSelect>
                </Field>
                <Button type="submit" variant="outline">
                  <Filter /> Terapkan filter
                </Button>
                {hasFilters && (
                  <LinkButton
                    href="/dashboard/payments/orders"
                    variant="ghost"
                  >
                    Hapus filter
                  </LinkButton>
                )}
              </div>
            </div>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Daftar pesanan</CardTitle>
          <CardDescription>
            {failed
              ? "Data belum tersedia"
              : `${total.toLocaleString("id-ID")} pesanan ditemukan`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {orders.length ? (
            <OrdersTable orders={orders} />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ShoppingBag />
                </EmptyMedia>
                <EmptyTitle>
                  {failed ? "Data belum tersedia" : "Belum ada pesanan"}
                </EmptyTitle>
                <EmptyDescription>
                  {hasFilters
                    ? "Coba ubah filter untuk menemukan pesanan."
                    : "Pesanan pelanggan akan muncul di sini setelah checkout."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </CardContent>
        {totalPages > 1 && (
          <CardFooter className="flex flex-wrap justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              Halaman {page} dari {totalPages}
            </p>
            <div className="flex gap-2">
              <LinkButton
                variant="outline"
                size="sm"
                href={pageHref(page - 1)}
                isDisabled={page <= 1}
              >
                Sebelumnya
              </LinkButton>
              <LinkButton
                variant="outline"
                size="sm"
                href={pageHref(page + 1)}
                isDisabled={page >= totalPages}
              >
                Berikutnya
              </LinkButton>
            </div>
          </CardFooter>
        )}
      </Card>
    </>
  );
}
