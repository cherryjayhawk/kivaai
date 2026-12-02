import { render } from "solid-js/web";
import { createSignal, Show } from "solid-js";
import QRISDisplay from "../src/components/QRISDisplay";
import { createApiClient } from "../src/api/client";
import "../src/styles.css";
if (!import.meta.env.DEV) throw new Error("Simulation is development-only");
type Scenario = "pending" | "paid" | "expired" | "cancelled" | "offline";
let scenario: Scenario = "pending";
let reads = 0;
const client = createApiClient("http://127.0.0.1:0");
client.request = async <T,>(path: string): Promise<T> => {
  if (!path.startsWith("/v1/qris/status/"))
    throw new Error("Simulation only supports status polling");
  reads++;
  if (scenario === "offline") throw new Error("Simulated network failure");
  return { orderId: "SIMULATION-ONLY", amount: 150000, status: scenario } as T;
};
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="230" height="230"><rect width="230" height="230" fill="#fff4d8"/><rect x="18" y="18" width="194" height="194" rx="12" fill="none" stroke="#c49a32" stroke-dasharray="5 5"/><text x="115" y="107" text-anchor="middle" font-family="sans-serif" font-size="17">SIMULASI</text><text x="115" y="133" text-anchor="middle" font-family="sans-serif" font-size="12">Bukan QR pembayaran</text></svg>';
function Preview() {
  const [version, setVersion] = createSignal(1);
  const [label, setLabel] = createSignal<Scenario>("pending");
  const choose = (value: Scenario) => {
    scenario = value;
    setLabel(value);
  };
  return (
    <main
      style={{
        "max-width": "780px",
        margin: "40px auto",
        padding: "24px",
        "font-family": "system-ui",
      }}
    >
      <h1>Simulasi status QRIS</h1>
      <p>
        Komponen widget asli dengan respons API lokal. Tidak ada transaksi atau
        QR yang dapat dibayar.
      </p>
      <div
        style={{
          display: "flex",
          gap: "8px",
          "flex-wrap": "wrap",
          "margin-bottom": "20px",
        }}
      >
        <button onClick={() => choose("paid")}>Simulasikan settlement</button>
        <button onClick={() => choose("expired")}>Simulasikan expire</button>
        <button onClick={() => choose("offline")}>
          Simulasikan gangguan jaringan
        </button>
        <button
          onClick={() => {
            choose("pending");
            setVersion((v) => v + 1);
          }}
        >
          Mulai ulang
        </button>
      </div>
      <p>Status server simulasi: {label()}. Widget memeriksa setiap 3 detik.</p>
      <div class="kiva-widget" style={{ width: "100%", "max-width": "360px" }}>
        <Show when={version()} keyed>
          {(_version) => (
            <QRISDisplay
              qrUrl={"data:image/svg+xml," + encodeURIComponent(svg)}
              amount={150000}
              orderId="SIMULATION-ONLY"
              status="pending"
              expiresAt={new Date(Date.now() + 30000).toISOString()}
            />
          )}
        </Show>
      </div>
    </main>
  );
}
render(() => <Preview />, document.getElementById("root")!);
