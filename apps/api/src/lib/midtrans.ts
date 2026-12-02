/**
 * Midtrans Core API client.
 *
 * Direct HTTP calls — no SDK dependency.
 * Supports Sandbox and Production environments.
 */

import { timingSafeEqual } from "node:crypto";
const SANDBOX_BASE = "https://api.sandbox.midtrans.com";
const PRODUCTION_BASE = "https://api.midtrans.com";

export function getBaseUrl(): string {
  return process.env.MIDTRANS_IS_PRODUCTION === "true"
    ? PRODUCTION_BASE
    : SANDBOX_BASE;
}

export function assertMidtransConfigured(): void {
  // Key prefixes are not an environment contract; Midtrans verifies credentials.
  getServerKey();
}

function getServerKey(): string {
  const key = process.env.MIDTRANS_SERVER_KEY;
  if (!key?.trim()) throw new Error("MIDTRANS_SERVER_KEY is required");
  return key;
}

function getAuthHeader(): string {
  return `Basic ${btoa(getServerKey() + ":")}`;
}

export interface QRISChargeResult {
  status_code: string;
  transaction_id: string;
  order_id: string;
  gross_amount: string;
  payment_type: string;
  transaction_status: string;
  actions?: Array<{
    name: string;
    method: string;
    url: string;
  }>;
  expiry_time?: string;
}

export interface TransactionStatus {
  status_code: string;
  transaction_id: string;
  order_id: string;
  gross_amount: string;
  payment_type: string;
  transaction_status: string;
  fraud_status?: string;
  settlement_time?: string;
  currency?: string;
  expiry_time?: string;
  transaction_time?: string;
  actions?: Array<{ name: string; method: string; url: string }>;
}

/**
 * Create a QRIS charge via Midtrans Core API v2.
 */
export async function createQRISCharge(
  orderId: string,
  grossAmount: number,
  items: Array<{ id: string; name: string; price: number; quantity: number }>,
  customerDetails?: {
    first_name?: string;
    email?: string;
    phone?: string;
  },
  createdAt = new Date().toISOString(),
): Promise<QRISChargeResult> {
  if (
    !Number.isSafeInteger(grossAmount) ||
    grossAmount <= 0 ||
    grossAmount > 10000000 ||
    !items.length ||
    items.some(
      (i) =>
        !Number.isSafeInteger(i.price) ||
        i.price <= 0 ||
        !Number.isSafeInteger(i.quantity) ||
        i.quantity <= 0,
    ) ||
    items.reduce((sum, i) => sum + i.price * i.quantity, 0) !== grossAmount
  )
    throw new Error("Invalid QRIS amount or items");
  const body = {
    payment_type: "qris",
    transaction_details: {
      order_id: orderId,
      gross_amount: grossAmount,
    },
    item_details: items.map((item) => ({
      id: item.id,
      name: item.name.slice(0, 50),
      price: item.price,
      quantity: item.quantity,
    })),
    ...(customerDetails && {
      customer_details: customerDetails,
    }),
    qris: {
      acquirer: "gopay",
    },
    custom_expiry: {
      order_time:
        new Date(new Date(createdAt).getTime() + 7 * 3600000)
          .toISOString()
          .slice(0, 19)
          .replace("T", " ") + " +0700",
      expiry_duration: 15,
      unit: "minute",
    },
  };

  const res = await fetch(`${getBaseUrl()}/v2/charge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: getAuthHeader(),
      Accept: "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const error = await res.text();
    console.error("[Midtrans] Charge failed:", res.status, error);
    throw new Error(`Midtrans charge failed: ${res.status}`);
  }

  const result = (await res.json()) as QRISChargeResult;
  if (!["200", "201", "202"].includes(result.status_code))
    throw new MidtransError(result.status_code);
  return result;
}

/**
 * Get transaction status from Midtrans.
 */
export async function getTransactionStatus(
  orderId: string,
): Promise<TransactionStatus> {
  const res = await fetch(
    `${getBaseUrl()}/v2/${encodeURIComponent(orderId)}/status`,
    {
      method: "GET",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: getAuthHeader(),
        Accept: "application/json",
      },
    },
  );

  if (!res.ok) {
    const error = await res.text();
    console.error("[Midtrans] Status check failed:", res.status, error);
    throw new MidtransError(String(res.status));
  }

  const result = (await res.json()) as TransactionStatus;
  if (!["200", "201", "202"].includes(result.status_code))
    throw new MidtransError(result.status_code);
  return result;
}

/**
 * Verify Midtrans webhook signature.
 *
 * Signature = SHA512(order_id + status_code + gross_amount + server_key)
 */
export async function verifySignature(
  orderId: string,
  statusCode: string,
  grossAmount: string,
  signatureKey: string,
): Promise<boolean> {
  if (
    ![orderId, statusCode, grossAmount, signatureKey].every(
      (v) => typeof v === "string",
    ) ||
    !/^[a-f0-9]{128}$/i.test(signatureKey)
  )
    return false;
  const raw = orderId + statusCode + grossAmount + getServerKey();
  const encoder = new TextEncoder();
  const data = encoder.encode(raw);
  const hashBuffer = await crypto.subtle.digest("SHA-512", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const computed = hashArray
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return timingSafeEqual(
    Buffer.from(computed, "hex"),
    Buffer.from(signatureKey, "hex"),
  );
}

export class MidtransError extends Error {
  constructor(public code: string) {
    super(`Midtrans request failed (${code})`);
  }
}
