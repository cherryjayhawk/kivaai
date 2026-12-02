import {
  type Component,
  Show,
  createSignal,
  onMount,
  onCleanup,
} from "solid-js";
import { getGlobalApiClient } from "../api/client";
import { emitOrderCompleted } from "../lib/bridge";
import { clearCart } from "../stores/cart";
import { createReceiptPdf, type ReceiptData } from "../lib/receipt-pdf";
import {
  pollPayment,
  remainingTime,
  type QRISStatus,
  type QRISStatusResponse,
} from "../lib/payment-poller";

// Multiple chat cards/remounts must not emit duplicate purchase events.
const completedOrders = new Set<string>();
interface QRISDisplayProps {
  qrUrl: string;
  amount: number;
  orderId: string;
  status: QRISStatus;
  expiresAt?: string;
  items?: unknown[];
  shippingFee?: number;
  receiptEmailStatus?: QRISStatusResponse["receiptEmailStatus"];
  receiptEmail?: string;
  onCheckoutAgain?: () => Promise<void> | void;
}
const QRISDisplay: Component<QRISDisplayProps> = (props) => {
  const [currentStatus, setCurrentStatus] = createSignal<QRISStatus>(
    props.status,
  );
  const [timeLeft, setTimeLeft] = createSignal(remainingTime(props.expiresAt));
  const [expiry, setExpiry] = createSignal(props.expiresAt);
  const [notice, setNotice] = createSignal("");
  const [retrying, setRetrying] = createSignal(false);
  const [receiptEmailStatus, setReceiptEmailStatus] = createSignal<QRISStatusResponse["receiptEmailStatus"]>(props.receiptEmailStatus);
  const [receiptEmail, setReceiptEmail] = createSignal(props.receiptEmail || "");
  const [downloadingReceipt, setDownloadingReceipt] = createSignal(false);
  const formatIdr = (value: number) =>
    new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      maximumFractionDigits: 0,
    }).format(value);
  onMount(() => {
    const timer = setInterval(() => setTimeLeft(remainingTime(expiry())), 1000);
    const stop = pollPayment({
      orderId: props.orderId,
      request: async (path) => {
        const client = getGlobalApiClient();
        if (!client) throw new Error("No session");
        return client.request<QRISStatusResponse>(path);
      },
      onStatus: (result) => {
        setCurrentStatus(result.status);
        setNotice("");
        if (result.receiptEmailStatus) setReceiptEmailStatus(result.receiptEmailStatus);
        if (result.receiptEmail) setReceiptEmail(result.receiptEmail);
        if (result.expiresAt) setExpiry(result.expiresAt);
        if (result.status === "paid" && !completedOrders.has(props.orderId)) {
          completedOrders.add(props.orderId);
          clearCart();
          emitOrderCompleted(props.orderId, result.amount);
        }
      },
      onError: () =>
        setNotice(
          "Status belum dapat diperiksa. Kami akan mencoba lagi; jangan bayar ulang.",
        ),
    });
    onCleanup(() => {
      clearInterval(timer);
      stop();
    });
  });
  const retry = async () => {
    if (retrying() || !props.onCheckoutAgain) return;
    setRetrying(true);
    setNotice("");
    try {
      await props.onCheckoutAgain();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Checkout belum dapat dimuat. Coba lagi.");
    } finally {
      setRetrying(false);
    }
  };
  const downloadReceipt = async () => {
    const client = getGlobalApiClient();
    if (!client || downloadingReceipt()) return;
    setDownloadingReceipt(true);
    setNotice("");
    try {
      const receipt = await client.request<ReceiptData>(
        "/v1/qris/receipt/" + encodeURIComponent(props.orderId),
      );
      const objectUrl = URL.createObjectURL(createReceiptPdf(receipt));
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `nota-${props.orderId.replace(/[^a-zA-Z0-9_-]/g, "-")}.pdf`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      setNotice("Nota belum dapat diunduh. Periksa koneksi lalu coba lagi.");
    } finally {
      setDownloadingReceipt(false);
    }
  };
  const receiptEmailMessage = () => {
    const email = receiptEmail();
    switch (receiptEmailStatus()) {
      case "sent":
        return `Nota transaksi sudah dikirim ke ${email}.`;
      case "sending":
        return `Nota transaksi sedang dikirim ke ${email}.`;
      case "failed":
        return "Email nota belum berhasil dikirim. Kamu tetap bisa mengunduhnya di sini.";
      case "missing_email":
        return "Alamat email pembeli belum tersedia. Kamu tetap bisa mengunduh nota di sini.";
      case "not_configured":
        return "Nota siap diunduh. Pengiriman email belum dikonfigurasi oleh toko.";
      default:
        return email
          ? `Nota transaksi akan dikirim ke ${email}.`
          : "Nota transaksi tersedia untuk diunduh.";
    }
  };
  return (
    <div class="kiva-qris-display" aria-live="polite">
      <Show when={currentStatus() === "loading"}>
        <div class="kiva-qris-display__loading">Memuat QRIS...</div>
      </Show>
      <div class="kiva-qris-display__content">
        <div class="kiva-qris-display__header">
          {currentStatus() === "paid"
            ? "Pembayaran terkonfirmasi"
            : "Pembayaran QRIS"}
        </div>
        <div class="kiva-qris-display__amount">{formatIdr(props.amount)}</div>
        <Show when={currentStatus() === "pending"}>
          <p class="kiva-qris-display__instructions">Buka aplikasi bank atau dompet digital, pilih Scan QRIS, lalu pindai kode ini.</p>
        </Show>
        <Show when={currentStatus() === "paid"}>
          <div class="kiva-qris-display__success-panel">
            <span class="kiva-qris-display__success-icon" aria-hidden="true">✓</span>
            <strong>Pembayaran berhasil</strong>
            <p>{receiptEmailMessage()}</p>
            <button
              type="button"
              class="kiva-btn kiva-qris-display__receipt-button"
              disabled={downloadingReceipt()}
              onClick={downloadReceipt}
            >
              {downloadingReceipt() ? "Menyiapkan nota..." : "Unduh nota transaksi (PDF)"}
            </button>
          </div>
        </Show>
        <Show when={currentStatus() !== "paid"}>
          <div class="kiva-qris-display__qr-container">
            <Show
              when={
                currentStatus() === "pending" &&
                timeLeft() !== "00:00" &&
                props.qrUrl
              }
            >
              <img
                class="kiva-qris-display__image"
                src={props.qrUrl}
                alt="QRIS pembayaran pesanan"
                onError={() =>
                  setNotice(
                    "Gambar QR belum dapat dimuat. Buka tautan QR atau coba periksa koneksi.",
                  )
                }
              />
            </Show>
            <Show
              when={
                currentStatus() === "expired" || currentStatus() === "cancelled"
              }
            >
              <div class="kiva-qris-display__expired-overlay">
                {currentStatus() === "expired"
                  ? "QR sudah kedaluwarsa"
                  : "Pembayaran dibatalkan"}
              </div>
            </Show>
            <Show when={currentStatus() === "refunded"}>
              <p>Pembayaran dikembalikan.</p>
            </Show>
            <Show when={currentStatus() === "pending" && timeLeft() === "00:00"}>
              <p>Waktu QR habis. Menunggu konfirmasi status dari server...</p>
            </Show>
          </div>
        </Show>
        <Show
          when={
            currentStatus() === "pending" &&
            timeLeft() &&
            timeLeft() !== "00:00"
          }
        >
          <div class="kiva-qris-display__countdown">
            Berakhir dalam: {timeLeft()}
          </div>
        </Show>
        <div class="kiva-qris-display__actions">
          <Show
            when={
              currentStatus() === "pending" &&
              timeLeft() !== "00:00" &&
              props.qrUrl
            }
          >
            <a
              href={props.qrUrl}
              target="_blank"
              rel="noopener noreferrer"
              class="kiva-btn kiva-btn--download"
            >
              Tampilkan QR layar penuh
            </a>
          </Show>
          <Show
            when={
              currentStatus() === "expired" || currentStatus() === "cancelled"
            }
          >
            <button
              type="button"
              class="kiva-btn"
              disabled={retrying() || !props.onCheckoutAgain}
              onClick={retry}
            >
              {retrying() ? "Memproses..." : "Checkout ulang"}
            </button>
          </Show>
        </div>
        <Show when={notice()}>
          <p role="status">{notice()}</p>
        </Show>
        <Show when={currentStatus() === "error"}>
          <p>Pembayaran belum dapat dimuat. Coba lagi sebentar lagi.</p>
        </Show>
      </div>
    </div>
  );
};
export default QRISDisplay;
