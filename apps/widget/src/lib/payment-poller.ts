export type QRISStatus =
  | "idle"
  | "loading"
  | "pending"
  | "paid"
  | "expired"
  | "cancelled"
  | "refunded"
  | "error";
export interface QRISStatusResponse {
  status: QRISStatus;
  amount: number;
  orderId: string;
  expiresAt?: string | null;
  receiptEmailStatus?: "sent" | "sending" | "failed" | "not_configured" | "missing_email" | "not_ready";
  receiptEmail?: string;
}
export function remainingTime(expiresAt?: string, now = Date.now()): string {
  if (!expiresAt || !Number.isFinite(Date.parse(expiresAt))) return "";
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return (
    Math.floor(seconds / 60)
      .toString()
      .padStart(2, "0") +
    ":" +
    (seconds % 60).toString().padStart(2, "0")
  );
}
export function pollPayment(options: {
  orderId: string;
  request: (path: string) => Promise<QRISStatusResponse>;
  onStatus: (result: QRISStatusResponse) => void;
  onError: () => void;
  intervalMs?: number;
}) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = async () => {
    try {
      const result = await options.request(
        "/v1/qris/status/" + encodeURIComponent(options.orderId),
      );
      if (stopped) return;
      if (result.orderId !== options.orderId)
        throw new Error("Unexpected payment order");
      options.onStatus(result);
      if (
        ["expired", "cancelled", "refunded"].includes(result.status) ||
        (result.status === "paid" &&
          result.receiptEmailStatus !== "sending")
      ) {
        stopped = true;
        return;
      }
    } catch {
      if (!stopped) options.onError();
    }
    if (!stopped) timer = setTimeout(check, options.intervalMs ?? 3000);
  };
  timer = setTimeout(check, options.intervalMs ?? 3000);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
