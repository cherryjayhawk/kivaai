"use client";
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { ArrowUpRight } from "lucide-react";
export interface ContactRow {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  address_line?: string | null;
  subdistrict?: string | null;
  district?: string | null;
  city?: string | null;
  province?: string | null;
  postal_code?: string | null;
  status: string;
  tags: string[] | null;
  last_seen: string | null;
}
const statuses: Record<string, string> = {
  new: "Baru",
  warm: "Hangat",
  hot: "Potensial",
  cold: "Dingin",
  converted: "Berhasil",
  lost: "Tidak lanjut",
};
export function ContactsTable({ contacts }: { contacts: ContactRow[] }) {
  return (
    <Table aria-label="Daftar kontak pelanggan">
      <TableHeader>
        <TableHead isRowHeader>Pelanggan</TableHead>
        <TableHead>Telepon</TableHead>
        <TableHead>Alamat pengiriman</TableHead>
        <TableHead>Status</TableHead>
        <TableHead>Label</TableHead>
        <TableHead>Terakhir aktif</TableHead>
        <TableHead>Aksi</TableHead>
      </TableHeader>
      <TableBody>
        {contacts.map((contact) => (
          <TableRow
            id={contact.id}
            key={contact.id}
            textValue={contact.name || contact.email || "Pengunjung"}
          >
            <TableCell>
              <div className="flex items-center gap-3">
                <Avatar>
                  <AvatarFallback>
                    {(contact.name || "P").slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div>
                  <p className="font-medium">{contact.name || "Pengunjung"}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {contact.email || "Email belum tersedia"}
                  </p>
                </div>
              </div>
            </TableCell>
            <TableCell>{contact.phone || "—"}</TableCell>
            <TableCell>
              {contact.address_line ? (
                <div className="max-w-56 text-xs">
                  <p className="truncate">{contact.address_line}</p>
                  <p className="mt-1 text-muted-foreground">
                    {[contact.city, contact.province, contact.postal_code].filter(Boolean).join(", ") || "Alamat belum lengkap"}
                  </p>
                </div>
              ) : "Belum diisi"}
            </TableCell>
            <TableCell>
              <Badge
                variant={
                  contact.status === "lost"
                    ? "destructive"
                    : contact.status === "hot"
                      ? "default"
                      : "secondary"
                }
              >
                {statuses[contact.status] || contact.status}
              </Badge>
            </TableCell>
            <TableCell>
              {contact.tags?.length ? (
                <div className="flex gap-1">
                  {contact.tags.slice(0, 2).map((tag) => (
                    <Badge key={tag} variant="outline">
                      {tag}
                    </Badge>
                  ))}
                  {contact.tags.length > 2 && (
                    <Badge variant="outline">+{contact.tags.length - 2}</Badge>
                  )}
                </div>
              ) : (
                "—"
              )}
            </TableCell>
            <TableCell>
              {contact.last_seen
                ? new Date(contact.last_seen).toLocaleDateString("id-ID", {
                    timeZone: "Asia/Jakarta",
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })
                : "—"}
            </TableCell>
            <TableCell>
              <LinkButton
                href={`/dashboard/contacts/${contact.id}`}
                variant="ghost"
                size="icon"
                aria-label={`Lihat ${contact.name || "kontak"}`}
              >
                <ArrowUpRight />
              </LinkButton>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
