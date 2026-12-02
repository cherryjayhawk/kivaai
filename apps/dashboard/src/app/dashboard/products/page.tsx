import { RequirePermission } from '@/components/organizations/organization-context';
import { organizationFetch } from '@/lib/organization-api';
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { Plus, Upload, Package, Search, CircleAlert } from "lucide-react";
import { PageHeading } from "@/components/dashboard/page-heading";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Button, LinkButton } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { FieldGroup, Field, FieldLabel } from "@/components/ui/field";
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
interface Product {
  id: string;
  name: string;
  sku: string;
  price: number;
  stock_quantity: number;
  category: string;
  images?: string[];
  thumbnail_url?: string;
  is_active: boolean;
}
export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const search = typeof params.search === "string" ? params.search : "";
  const category = typeof params.category === "string" ? params.category : "";
  const stock = typeof params.stock === "string" ? params.stock : "";
  const page = Math.max(
    1,
    Number.parseInt(typeof params.page === "string" ? params.page : "1", 10) ||
      1,
  );
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) redirect("/login");
  let products: Product[] = [],
    categories: string[] = [],
    total = 0,
    totalPages = 1,
    failed = false;
  try {
    const res = await organizationFetch(
      `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/dashboard/products?${new URLSearchParams({ search, category, stock, page: String(page) })}`,
      {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      },
    );
    if (!res.ok) throw new Error("Unable to load products");
    const data = await res.json();
    if (!Array.isArray(data?.products) || !Array.isArray(data?.categories) || !Number.isFinite(data?.pagination?.total) || !Number.isFinite(data?.pagination?.totalPages)) {
      throw new Error("Products response is incomplete");
    }
    products = data.products;
    categories = data.categories;
    total = data.pagination.total;
    totalPages = Math.max(1, data.pagination.totalPages);
  } catch {
    failed = true;
  }
  const pageUrl = (value: number) =>
    `/dashboard/products?${new URLSearchParams({ search, category, stock, page: String(value) })}`;
  return (
    <>
      <PageHeading
        eyebrow="KATALOG BISNIS"
        title="Produk pilihan. Siap ditemukan."
        description="Kelola produk yang bisa direkomendasikan Kiva kepada pelanggan."
      >
        <RequirePermission permission="products.import"><LinkButton href="/dashboard/products/import" variant="outline">
          <Upload data-icon="inline-start" /> Impor CSV
        </LinkButton></RequirePermission>
        <RequirePermission permission="products.create"><LinkButton href="/dashboard/products/new">
          <Plus data-icon="inline-start" /> Tambah produk
        </LinkButton></RequirePermission>
      </PageHeading>
      {failed && (
        <Alert>
          <CircleAlert />
          <AlertTitle>Katalog belum dapat dimuat</AlertTitle>
          <AlertDescription>
            Muat ulang untuk mencoba mengambil data produk lagi.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Katalog produk</CardTitle>
          <CardDescription>
            {failed
              ? "Data belum tersedia"
              : `${total.toLocaleString("id-ID")} produk dalam katalog`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action="/dashboard/products">
            <FieldGroup className="flex-col md:flex-row md:items-end">
              <Field className="flex-1">
                <FieldLabel htmlFor="product-search">Cari produk</FieldLabel>
                <Input
                  id="product-search"
                  name="search"
                  defaultValue={search}
                  placeholder="Nama atau SKU produk"
                />
              </Field>
              <Field className="md:w-40">
                <FieldLabel htmlFor="category">Kategori</FieldLabel>
                <NativeSelect
                  id="category"
                  name="category"
                  defaultValue={category}
                >
                  <NativeSelectOption value="">
                    Semua kategori
                  </NativeSelectOption>
                  {categories.map((cat) => (
                    <NativeSelectOption key={cat} value={cat}>
                      {cat}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field className="md:w-36">
                <FieldLabel htmlFor="stock">Stok</FieldLabel>
                <NativeSelect id="stock" name="stock" defaultValue={stock}>
                  <NativeSelectOption value="">Semua stok</NativeSelectOption>
                  <NativeSelectOption value="low">
                    Stok sedikit
                  </NativeSelectOption>
                  <NativeSelectOption value="out">
                    Stok habis
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
              <Button type="submit" variant="outline">
                <Search data-icon="inline-start" /> Terapkan filter
              </Button>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
      {products.length ? (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {products.map((product) => (
            <Card key={product.id}>
              <CardHeader>
                <CardDescription>
                  {product.category || "Tanpa kategori"}
                </CardDescription>
                <CardTitle>
                  <Link
                    href={`/dashboard/products/${product.id}`}
                    className="hover:underline"
                  >
                    {product.name}
                  </Link>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Link
                  href={`/dashboard/products/${product.id}`}
                  className="mb-4 flex aspect-[4/3] items-center justify-center overflow-hidden rounded-lg bg-muted"
                  aria-label={`Lihat ${product.name}`}
                >
                  {product.images?.[0] || product.thumbnail_url ? (
                    <Image
                      unoptimized
                      width={640}
                      height={480}
                      src={product.images?.[0] || product.thumbnail_url || ""}
                      alt={product.name}
                      className="size-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <Package className="size-12 text-muted-foreground/40" />
                  )}
                </Link>
                <p className="text-xs text-muted-foreground">
                  SKU: {product.sku}
                </p>
                <p className="mt-2 text-lg font-semibold tracking-tight">
                  {new Intl.NumberFormat("id-ID", {
                    style: "currency",
                    currency: "IDR",
                    maximumFractionDigits: 0,
                  }).format(product.price)}
                </p>
              </CardContent>
              <CardFooter className="justify-between">
                <Badge
                  variant={
                    !product.is_active
                      ? "secondary"
                      : product.stock_quantity <= 0
                        ? "destructive"
                        : "outline"
                  }
                >
                  {!product.is_active
                    ? "Nonaktif"
                    : product.stock_quantity <= 0
                      ? "Habis"
                      : `Stok ${product.stock_quantity}`}
                </Badge>
                <LinkButton
                  href={`/dashboard/products/${product.id}`}
                  variant="ghost"
                  size="sm"
                >
                  Kelola →
                </LinkButton>
              </CardFooter>
            </Card>
          ))}
        </div>
      ) : (
        <Card>
          <CardContent>
            <Empty className="py-14">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Package />
                </EmptyMedia>
                <EmptyTitle>
                  {failed
                    ? "Menunggu katalog produk"
                    : search || category || stock
                      ? "Produk tidak ditemukan"
                      : "Saatnya mengenalkan produkmu"}
                </EmptyTitle>
                <EmptyDescription>
                  {search || category || stock
                    ? "Coba ubah filter atau kata kunci pencarian."
                    : "Tambahkan katalog agar Kiva bisa membantu pelanggan menemukan produk yang tepat."}
                </EmptyDescription>
              </EmptyHeader>
              <LinkButton
                href={
                  search || category || stock
                    ? "/dashboard/products"
                    : "/dashboard/products/new"
                }
                variant="outline"
              >
                {search || category || stock
                  ? "Reset filter"
                  : "Tambah produk pertama"}
              </LinkButton>
            </Empty>
          </CardContent>
        </Card>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">
          {failed ? "Halaman belum tersedia" : `Halaman ${page} dari ${totalPages}`}
        </span>
        <div className="flex gap-2">
          <LinkButton
            href={pageUrl(page - 1)}
            isDisabled={failed || page <= 1}
            variant="outline"
            size="sm"
          >
            Sebelumnya
          </LinkButton>
          <LinkButton
            href={pageUrl(page + 1)}
            isDisabled={failed || page >= totalPages}
            variant="outline"
            size="sm"
          >
            Selanjutnya
          </LinkButton>
        </div>
      </div>
    </>
  );
}
