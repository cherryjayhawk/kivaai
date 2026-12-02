"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
} from "@/components/ui/breadcrumb";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import { Button, LinkButton } from "@/components/ui/button";
const labels: Record<string, string> = {
  contacts: "Kontak",
  conversations: "Percakapan",
  products: "Produk",
  documents: "Knowledge base",
  analytics: "Analitik",
  billing: "Paket & tagihan",
  settings: "Pengaturan",
  payments: "Penjualan",
  orders: "Pesanan",
  abandoned: "Keranjang ditinggalkan",
  import: "Impor",
  new: "Tambah produk",
  security: "Keamanan",
  team: "Tim",
  onboarding: "Persiapan",
};
export function DashboardHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const segments = pathname.split("/").filter(Boolean).slice(1);
  return (
    <header className="dashboard-header">
      <div className="flex min-w-0 items-center gap-3">
        <SidebarTrigger aria-label="Buka atau tutup sidebar" />
        <Separator orientation="vertical" className="h-4" />
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem>
              {segments.length ? (
                <BreadcrumbLink href="/dashboard">Workspace</BreadcrumbLink>
              ) : (
                <BreadcrumbPage>Workspace / Ringkasan</BreadcrumbPage>
              )}
            </BreadcrumbItem>
            {segments.length > 0 && (
              <BreadcrumbItem>
                <BreadcrumbPage>
                  {labels[segments.at(-1) || ""] || "Detail"}
                </BreadcrumbPage>
              </BreadcrumbItem>
            )}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Muat ulang data"
          isDisabled={pending}
          onPress={() => startTransition(() => router.refresh())}
        >
          <RefreshCw
            data-icon="inline-start"
            className={pending ? "animate-spin" : undefined}
          />
        </Button>
        <LinkButton
          href="https://docs.kivaai.site"
          variant="outline"
          size="sm"
          target="_blank"
          rel="noopener noreferrer"
          className="hidden sm:inline-flex"
        >
          Panduan <ArrowUpRight data-icon="inline-end" />
        </LinkButton>
      </div>
    </header>
  );
}
