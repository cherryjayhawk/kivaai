import { organizationFetch } from '@/lib/organization-api';
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { Upload, Users, CircleAlert, Search } from "lucide-react";
import { PageHeading } from "@/components/dashboard/page-heading";
import {
  ContactsTable,
  type ContactRow,
} from "@/components/dashboard/contacts-table";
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
export default async function ContactsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" ? params.status : "";
  const search = typeof params.search === "string" ? params.search : "";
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
  const query = new URLSearchParams({ status, search, page: String(page) });
  let contacts: ContactRow[] = [];
  let total = 0,
    totalPages = 1,
    failed = false;
  try {
    const res = await organizationFetch(
      `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/dashboard/contacts?${query}`,
      {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      },
    );
    if (!res.ok) throw new Error("Unable to load contacts");
    const data = await res.json();
    if (!Array.isArray(data?.contacts) || !Number.isFinite(data?.pagination?.total) || !Number.isFinite(data?.pagination?.totalPages)) {
      throw new Error("Contacts response is incomplete");
    }
    contacts = data.contacts;
    total = data.pagination.total;
    totalPages = Math.max(1, data.pagination.totalPages);
  } catch {
    failed = true;
  }
  const pageUrl = (value: number) =>
    `/dashboard/contacts?${new URLSearchParams({ status, search, page: String(value) })}`;
  return (
    <>
      <PageHeading
        eyebrow="CONVERSATIONAL CRM"
        title="Kenali pelangganmu."
        description="Setiap percakapan punya cerita. Simpan dan tindak lanjuti di sini."
      >
        <LinkButton href="/dashboard/contacts/import">
          <Upload data-icon="inline-start" /> Impor kontak
        </LinkButton>
      </PageHeading>
      {failed && (
        <Alert>
          <CircleAlert />
          <AlertTitle>Kontak belum dapat dimuat</AlertTitle>
          <AlertDescription>
            Coba muat ulang halaman untuk mendapatkan data terbaru.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Semua kontak</CardTitle>
          <CardDescription>
            {failed
              ? "Data belum tersedia"
              : `${total.toLocaleString("id-ID")} kontak dalam workspace`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action="/dashboard/contacts">
            <FieldGroup className="mb-6 flex-col sm:flex-row sm:items-end">
              <Field className="flex-1">
                <FieldLabel htmlFor="contact-search">Cari pelanggan</FieldLabel>
                <Input
                  id="contact-search"
                  name="search"
                  defaultValue={search}
                  placeholder="Nama, email, atau nomor telepon"
                />
              </Field>
              <Field className="sm:w-44">
                <FieldLabel htmlFor="contact-status">Status</FieldLabel>
                <NativeSelect
                  id="contact-status"
                  name="status"
                  defaultValue={status}
                >
                  <NativeSelectOption value="">Semua status</NativeSelectOption>
                  {Object.entries({
                    new: "Baru",
                    warm: "Hangat",
                    hot: "Potensial",
                    cold: "Dingin",
                    converted: "Berhasil",
                    lost: "Tidak lanjut",
                  }).map(([value, label]) => (
                    <NativeSelectOption key={value} value={value}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Button type="submit" variant="outline">
                <Search data-icon="inline-start" /> Cari
              </Button>
            </FieldGroup>
          </form>
          {contacts.length ? (
            <ContactsTable contacts={contacts} />
          ) : (
            <Empty className="py-14">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Users />
                </EmptyMedia>
                <EmptyTitle>
                  {failed
                    ? "Menunggu data kontak"
                    : search || status
                      ? "Tidak ada kontak yang cocok"
                      : "Pelanggan pertamamu dimulai dari percakapan"}
                </EmptyTitle>
                <EmptyDescription>
                  {failed
                    ? "Muat ulang saat layanan tersedia."
                    : search || status
                      ? "Coba kata kunci atau status lain."
                      : "Kontak dari percakapan akan muncul di sini. Kamu juga bisa mengimpor kontak yang sudah ada."}
                </EmptyDescription>
              </EmptyHeader>
              {(search || status) && (
                <LinkButton
                  href="/dashboard/contacts"
                  variant="outline"
                  size="sm"
                >
                  Reset filter
                </LinkButton>
              )}
            </Empty>
          )}
        </CardContent>
        <CardFooter className="flex-wrap justify-between gap-3">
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
        </CardFooter>
      </Card>
    </>
  );
}
