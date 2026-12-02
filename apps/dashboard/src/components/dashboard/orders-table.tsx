"use client";
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import Link from "next/link";
import { shipmentStatusLabel } from "@/lib/shipment-status";
export interface OrderRow {
  id: string;
  midtrans_order_id: string;
  amount: number;
  status: string;
  payment_type: string;
  created_at: string;
  contact?: { name?: string };
  shipment?: { status?: string; provider_status?: string } | null;
}
const labels: Record<string, string> = {
  pending: "Menunggu",
  paid: "Dibayar",
  shipped: "Dikirim",
  delivered: "Diterima",
  cancelled: "Dibatalkan",
  refunded: "Dikembalikan",
};
export function OrdersTable({ orders }: { orders: OrderRow[] }) {
  return (
    <Table aria-label="Daftar pesanan">
      <TableHeader>
        <TableHead isRowHeader>Pesanan</TableHead>
        <TableHead>Pelanggan</TableHead>
        <TableHead>Jumlah</TableHead>
        <TableHead>Status</TableHead>
        <TableHead>Pembayaran</TableHead>
        <TableHead>Tanggal</TableHead>
      </TableHeader>
      <TableBody>
        {orders.map((order) => (
          <TableRow
            key={order.id}
            id={order.id}
            textValue={order.midtrans_order_id || order.id}
          >
            <TableCell>
              <Link
                href={`/dashboard/payments/orders/${encodeURIComponent(order.id)}`}
                aria-label={`Kelola pesanan ${order.midtrans_order_id || order.id}`}
                className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {order.midtrans_order_id || order.id.slice(0, 8)}
              </Link>
            </TableCell>
            <TableCell>{order.contact?.name || "Pengunjung"}</TableCell>
            <TableCell>
              {new Intl.NumberFormat("id-ID", {
                style: "currency",
                currency: "IDR",
                maximumFractionDigits: 0,
              }).format(order.amount)}
            </TableCell>
            <TableCell>
              <Badge
                variant={
                  order.status === "cancelled" ? "destructive" : "secondary"
                }
              >
                {labels[order.status] || order.status}
              </Badge>
              {order.shipment && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {shipmentStatusLabel(order.shipment.status, order.shipment.provider_status)}
                </p>
              )}
            </TableCell>
            <TableCell>
              <span className="text-xs uppercase text-muted-foreground">
                {order.payment_type?.replaceAll("_", " ") || "—"}
              </span>
            </TableCell>
            <TableCell>
              <span className="text-muted-foreground">
                {new Date(order.created_at).toLocaleDateString("id-ID", {
                  timeZone: "Asia/Jakarta",
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
              </span>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
