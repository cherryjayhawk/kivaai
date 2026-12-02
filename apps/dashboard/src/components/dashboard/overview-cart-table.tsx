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
export interface OverviewCart {
  id: string;
  session_id: string;
  total: number;
  itemCount: number;
  contact?: { name?: string; phone?: string };
}
export function CartTable({ carts }: { carts: OverviewCart[] }) {
  return (
    <Table aria-label="Keranjang yang belum selesai">
      <TableHeader>
        <TableHead isRowHeader>Pelanggan</TableHead>
        <TableHead>Produk</TableHead>
        <TableHead>Total</TableHead>
        <TableHead>Kontak</TableHead>
      </TableHeader>
      <TableBody>
        {carts.map((cart) => (
          <TableRow
            key={cart.id}
            id={cart.id}
            textValue={cart.contact?.name || cart.session_id}
          >
            <TableCell>
              <div className="flex items-center gap-2">
                <Avatar>
                  <AvatarFallback>
                    {(cart.contact?.name || "P").slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <span>
                  {cart.contact?.name ||
                    `Pengunjung ${cart.session_id.slice(0, 6)}`}
                </span>
              </div>
            </TableCell>
            <TableCell>{cart.itemCount} item</TableCell>
            <TableCell>
              {new Intl.NumberFormat("id-ID", {
                style: "currency",
                currency: "IDR",
                maximumFractionDigits: 0,
              }).format(cart.total)}
            </TableCell>
            <TableCell>
              <Badge variant={cart.contact?.phone ? "outline" : "secondary"}>
                {cart.contact?.phone ? "Tersedia" : "Belum ada"}
              </Badge>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
