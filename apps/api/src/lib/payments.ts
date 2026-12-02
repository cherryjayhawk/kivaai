import { HTTPException } from "hono/http-exception";
import {
  createQRISCharge,
  getTransactionStatus,
  getBaseUrl,
  MidtransError,
  assertMidtransConfigured,
  type TransactionStatus,
} from "./midtrans";
import { getAdminClient } from "./supabase";

export type PaymentDB = ReturnType<typeof getAdminClient>;
export interface PaymentOrder {
  id: string;
  tenant_id: string;
  cart_id: string;
  contact_id: string | null;
  midtrans_order_id: string;
  midtrans_transaction_id: string | null;
  midtrans_transaction_status: string | null;
  amount: number | string;
  status: string;
  created_at: string;
  qris_expires_at: string | null;
  payment_fulfilled_at: string | null;
  payment_details: TransactionStatus | null;
  items_snapshot: Array<{
    product_id: string;
    sku: string;
    name: string;
    price: number;
    quantity: number;
    subtotal: number;
  }>;
}
export function midtransTime(value: string): string {
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)
    ? value.replace(" ", "T") + "+07:00"
    : value;
  const date = new Date(normalized);
  if (!Number.isFinite(date.getTime()))
    throw new Error("Invalid Midtrans timestamp");
  return date.toISOString();
}
export function getQRUrl(tx: TransactionStatus): string | null {
  const action =
    tx.actions?.find((a) => a.name === "generate-qr-code-v2") ||
    tx.actions?.find((a) => a.name === "generate-qr-code");
  if (!action) return null;
  const url = new URL(action.url);
  if (
    action.method !== "GET" ||
    url.origin !== getBaseUrl() ||
    url.username ||
    url.password
  )
    throw new Error("Unexpected Midtrans QR URL");
  return url.href;
}
export function assertTransaction(
  tx: TransactionStatus,
  order: PaymentOrder,
): void {
  if (
    tx.order_id !== order.midtrans_order_id ||
    tx.payment_type !== "qris" ||
    !tx.transaction_id ||
    !/^\d+(\.\d{1,2})?$/.test(tx.gross_amount) ||
    Number(tx.gross_amount) !== Number(order.amount) ||
    (order.midtrans_transaction_id &&
      tx.transaction_id !== order.midtrans_transaction_id) ||
    (tx.currency && tx.currency !== "IDR") ||
    ![
      "pending",
      "settlement",
      "expire",
      "deny",
      "cancel",
      "refund",
      "partial_refund",
    ].includes(tx.transaction_status) ||
    (tx.transaction_status === "settlement" &&
      tx.fraud_status &&
      tx.fraud_status !== "accept")
  ) {
    throw new Error("Payment identity, amount or status mismatch");
  }
}
export async function getOwnedOrder(
  db: PaymentDB,
  tenantId: string,
  sessionId: string,
  orderId: string,
): Promise<PaymentOrder> {
  const { data, error } = await (db as any)
    .from("orders")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("midtrans_order_id", orderId)
    .contains("metadata", { session_id: sessionId })
    .single();
  if (error || !data)
    throw new HTTPException(404, { message: "Pesanan tidak ditemukan." });
  return data;
}
export async function applyPayment(
  db: PaymentDB,
  order: PaymentOrder,
  tx: TransactionStatus,
): Promise<PaymentOrder> {
  assertTransaction(tx, order);
  const { data, error } = await (db as any).rpc("apply_qris_status", {
    p_order_id: order.midtrans_order_id,
    p_transaction: tx,
  });
  if (error || !data)
    throw new Error("Gagal menyimpan status pembayaran; perlu dicoba kembali.");
  return data;
}
export async function reconcilePayment(
  db: PaymentDB,
  order: PaymentOrder,
): Promise<PaymentOrder> {
  try {
    return await applyPayment(
      db,
      order,
      await getTransactionStatus(order.midtrans_order_id),
    );
  } catch (error) {
    if (
      error instanceof MidtransError &&
      error.code === "404" &&
      mayReleaseUncreated(order)
    ) {
      return releaseUncreated(db, order);
    }
    throw error;
  }
}
function mayReleaseUncreated(order: PaymentOrder): boolean {
  return (
    !order.midtrans_transaction_id &&
    Date.parse(order.qris_expires_at || "") < Date.now() - 60000
  );
}
async function releaseUncreated(
  db: PaymentDB,
  order: PaymentOrder,
): Promise<PaymentOrder> {
  const { data, error } = await (db as any).rpc("release_uncreated_qris", {
    p_order_id: order.midtrans_order_id,
  });
  if (error || !data)
    throw new Error("Gagal merekonsiliasi order tanpa charge.");
  return data;
}
export function paymentResponse(order: PaymentOrder) {
  const tx = order.payment_details;
  const status = ["paid", "shipped", "delivered"].includes(order.status)
    ? "paid"
    : order.status === "cancelled"
      ? order.midtrans_transaction_status === "expire"
        ? "expired"
        : "cancelled"
      : order.status;
  return {
    success: true,
    orderId: order.midtrans_order_id,
    orderDbId: order.id,
    paymentType: "qris",
    status,
    transactionStatus: order.midtrans_transaction_status,
    amount: Number(order.amount),
    qrUrl: status === "pending" && tx ? getQRUrl(tx) : null,
    expiresAt: tx?.expiry_time
      ? midtransTime(tx.expiry_time)
      : order.qris_expires_at,
    paidAt: order.payment_fulfilled_at,
    transactionId: order.midtrans_transaction_id,
    items: order.items_snapshot.map((i) => ({
      name: i.name,
      quantity: i.quantity,
      price: i.price,
      subtotal: i.subtotal,
    })),
  };
}
export async function ensureCharge(
  db: PaymentDB,
  order: PaymentOrder,
): Promise<PaymentOrder> {
  if (order.status !== "pending") return order;
  if (
    order.payment_details?.actions?.length &&
    Date.parse(order.qris_expires_at || "") > Date.now()
  )
    return order;
  // Recovery uses the same merchant order ID: a timeout must never create a second payment.
  let transaction: TransactionStatus;
  try {
    transaction = await getTransactionStatus(order.midtrans_order_id);
  } catch (error) {
    if (!(error instanceof MidtransError) || error.code !== "404") throw error;
    if (mayReleaseUncreated(order)) return releaseUncreated(db, order);
    // Keep unresolved orders for reconciliation. Never extend their original expiry.
    if (Date.parse(order.qris_expires_at || "") - Date.now() < 20000) {
      throw new HTTPException(409, {
        message:
          "Pembayaran perlu direkonsiliasi. Hubungi toko; jangan membuat pembayaran kedua.",
      });
    }
    try {
      transaction = await createQRISCharge(
        order.midtrans_order_id,
        Number(order.amount),
        order.items_snapshot.map((i) => ({
          id: i.sku,
          name: i.name,
          price: i.price,
          quantity: i.quantity,
        })),
        undefined,
        new Date(Date.parse(order.qris_expires_at!) - 15 * 60000).toISOString(),
      );
    } catch (chargeError) {
      // A parallel request or a lost response can still have created the charge.
      try {
        transaction = await getTransactionStatus(order.midtrans_order_id);
      } catch {
        throw chargeError;
      }
    }
  }
  assertTransaction(transaction, order);
  if (transaction.transaction_status === "pending" && !getQRUrl(transaction)) {
    throw new Error(
      "Midtrans did not return a QR image; retry to reconcile this order.",
    );
  }
  return applyPayment(db, order, transaction);
}
export async function checkoutQRIS(
  db: PaymentDB,
  tenantId: string,
  sessionId: string,
) {
  try {
    assertMidtransConfigured();
  } catch {
    throw new HTTPException(503, {
      message: "Pembayaran belum dikonfigurasi oleh toko.",
    });
  }
  const prepare = async (): Promise<PaymentOrder> => {
    const { data, error } = await (db as any).rpc("prepare_qris_checkout", {
      p_tenant_id: tenantId,
      p_session_id: sessionId,
    });
    if (error || !data)
      throw new HTTPException(400, {
        message:
          error?.code === "P0001" ? error.message : "Gagal menyiapkan pesanan.",
      });
    return data;
  };
  let order = await ensureCharge(db, await prepare());
  // Retry may create a new QR only after Midtrans confirms terminal failure.
  if (order.status === "cancelled")
    order = await ensureCharge(db, await prepare());
  return paymentResponse(order);
}
