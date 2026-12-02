import { createSignal, type Component } from "solid-js";

interface DemoGuideProps {
  apiConfigured: boolean;
  onLaunch?: () => void;
}

const DemoGuide: Component<DemoGuideProps> = (props) => {
  const [publicKey, setPublicKey] = createSignal("");
  const [copied, setCopied] = createSignal(false);

  const activateDemo = (event: SubmitEvent) => {
    event.preventDefault();
    const key = publicKey().trim();
    if (!key) return;
    const url = new URL(window.location.href);
    url.searchParams.set("apiKey", key);
    url.searchParams.set("apiBaseUrl", "https://api.kivaai.site");
    window.location.assign(url.toString());
  };

  const copyDemoLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <main class="kiva-demo-page">
      <header class="kiva-demo-header">
        <a class="kiva-demo-brand" href="https://kivaai.site" aria-label="Kiva beranda">
          <span class="kiva-demo-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path d="M12 2.5 14.7 9.3 21.5 12l-6.8 2.7-2.7 6.8-2.7-6.8L2.5 12l6.8-2.7L12 2.5Z" />
              <path d="m19 2 .9 2.1L22 5l-2.1.9L19 8l-.9-2.1L16 5l2.1-.9L19 2Z" />
            </svg>
          </span>
          <span>Kiva<span class="kiva-demo-brand-dot">.</span></span>
        </a>
        <a class="kiva-demo-header-link" href="https://app.kivaai.site/login" target="_blank" rel="noreferrer">
          Dashboard merchant <span aria-hidden="true">↗</span>
        </a>
      </header>

      <section class="kiva-demo-hero">
        <div class="kiva-demo-hero-copy">
          <span class="kiva-demo-eyebrow"><span /> DEMO INTERAKTIF KIVA</span>
          <h1>Dari percakapan sampai pesanan tercatat.</h1>
          <p>
            Coba pengalaman belanja dengan asisten AI: temukan produk, siapkan
            checkout, simulasi pembayaran QRIS, lalu lihat pesanan masuk ke
            dashboard merchant.
          </p>
          <div class="kiva-demo-hero-actions">
            {props.apiConfigured ? (
              <>
                <button class="kiva-demo-button kiva-demo-button--primary" type="button" onClick={props.onLaunch}>
                  Mulai demo chat <span aria-hidden="true">↗</span>
                </button>
                <button class="kiva-demo-button kiva-demo-button--quiet" type="button" onClick={copyDemoLink}>
                  {copied() ? "Link tersalin" : "Salin link demo"}
                </button>
              </>
            ) : (
              <a class="kiva-demo-button kiva-demo-button--primary" href="#hubungkan-widget">
                Siapkan widget demo <span aria-hidden="true">↓</span>
              </a>
            )}
          </div>
          <div class="kiva-demo-safe-note">
            <span class="kiva-demo-safe-icon" aria-hidden="true">✓</span>
            Pembayaran demo memakai simulator Midtrans Sandbox, bukan transaksi nyata.
          </div>
        </div>
        <div class="kiva-demo-hero-card" aria-label="Ringkasan alur demo">
          <div class="kiva-demo-preview-top">
            <span class="kiva-demo-preview-icon" aria-hidden="true">✦</span>
            <div><strong>Asisten belanja</strong><small>Siap membantu pelanggan</small></div>
            <span class="kiva-demo-online"><i /> Online</span>
          </div>
          <div class="kiva-demo-preview-chat">
            <div class="kiva-demo-preview-bubble">Aku sedang mencari produk yang cocok.</div>
            <div class="kiva-demo-preview-bubble kiva-demo-preview-bubble--agent">
              Tentu! Saya bantu carikan, lalu kita siapkan pesananmu di sini.
            </div>
            <div class="kiva-demo-preview-order">
              <span class="kiva-demo-order-icon" aria-hidden="true">▧</span>
              <span><strong>Checkout dalam chat</strong><small>Produk · Pembeli · QRIS</small></span>
              <span class="kiva-demo-order-check" aria-hidden="true">✓</span>
            </div>
          </div>
          <div class="kiva-demo-preview-footer"><span /> Percakapan dan pesanan tercatat di satu tempat</div>
        </div>
      </section>

      <section class="kiva-demo-content" aria-labelledby="kiva-demo-steps-title">
        <div class="kiva-demo-section-heading">
          <span class="kiva-demo-section-label">ALUR DEMO</span>
          <h2 id="kiva-demo-steps-title">Empat langkah singkat</h2>
          <p>Ikuti urutan ini saat mendemonstrasikan Kiva kepada calon klien.</p>
        </div>

        <div class="kiva-demo-steps">
          <article class="kiva-demo-step">
            <span class="kiva-demo-step-number">01</span>
            <div class="kiva-demo-step-icon" aria-hidden="true">⌕</div>
            <h3>Temukan produk</h3>
            <p>Buka chat dan tanyakan kebutuhan. Kiva akan mencari produk dari katalog merchant.</p>
            <code>“Ada produk untuk kulit kering?”</code>
          </article>
          <article class="kiva-demo-step">
            <span class="kiva-demo-step-number">02</span>
            <div class="kiva-demo-step-icon" aria-hidden="true">▤</div>
            <h3>Siapkan pesanan</h3>
            <p>Minta produk masuk ke keranjang, isi data pembeli, pilih tujuan dan tarif pengiriman.</p>
            <code>“Tambahkan satu ke keranjang”</code>
          </article>
          <article class="kiva-demo-step">
            <span class="kiva-demo-step-number">03</span>
            <div class="kiva-demo-step-icon" aria-hidden="true">▦</div>
            <h3>Bayar dengan QRIS</h3>
            <p>Periksa ringkasan, lanjutkan checkout, lalu simulasikan pembayaran melalui Midtrans Sandbox.</p>
            <a class="kiva-demo-text-link" href="https://simulator.sandbox.midtrans.com/v2/qris/index" target="_blank" rel="noreferrer">
              Buka Simulator QRIS <span aria-hidden="true">↗</span>
            </a>
          </article>
          <article class="kiva-demo-step">
            <span class="kiva-demo-step-number">04</span>
            <div class="kiva-demo-step-icon" aria-hidden="true">▣</div>
            <h3>Lihat pesanan di dashboard</h3>
            <p>Setelah pembayaran sukses, buka detail pesanan untuk melihat status, produk, total, dan data pembeli.</p>
            <a class="kiva-demo-text-link" href="https://app.kivaai.site/dashboard/payments/orders" target="_blank" rel="noreferrer">
              Buka Dashboard Kiva <span aria-hidden="true">↗</span>
            </a>
          </article>
        </div>

        <div class="kiva-demo-bottom-grid">
          <aside class="kiva-demo-callout kiva-demo-callout--warning">
            <span class="kiva-demo-callout-icon" aria-hidden="true">!</span>
            <div>
              <strong>Gunakan simulator, jangan aplikasi pembayaran sungguhan.</strong>
              <p>QR dari lingkungan Sandbox hanya untuk pengujian. Tempel URL gambar QR ke simulator Midtrans; jangan pindai QR itu dengan GoPay atau mobile banking.</p>
            </div>
          </aside>
          <aside class="kiva-demo-callout">
            <span class="kiva-demo-callout-icon" aria-hidden="true">i</span>
            <div>
              <strong>Demo pengiriman belum termasuk booking kurir.</strong>
              <p>Tarif checkout menggunakan Biteship. Booking dan pembaruan status kurir tetap melalui integrasi Biteship; demo ini berhenti pada pesanan berstatus sudah dibayar.</p>
            </div>
          </aside>
        </div>

        <div id="hubungkan-widget" class="kiva-demo-setup">
          <div>
            <span class="kiva-demo-section-label">PERSIAPAN MERCHANT</span>
            <h2>Hubungkan widget untuk demo</h2>
            <p>
              API key publik tersedia di Dashboard Kiva → Pengaturan → Keamanan.
              Gunakan key tenant demo, bukan secret key.
            </p>
          </div>
          {props.apiConfigured ? (
            <div class="kiva-demo-connected"><span>✓</span> Widget demo terhubung ke API Kiva</div>
          ) : (
            <form class="kiva-demo-key-form" onSubmit={activateDemo}>
              <label for="kiva-demo-api-key">API key publik</label>
              <div class="kiva-demo-key-input-row">
                <input
                  id="kiva-demo-api-key"
                  type="text"
                  value={publicKey()}
                  onInput={(event) => setPublicKey(event.currentTarget.value)}
                  placeholder="Tempel public API key tenant demo"
                  autocomplete="off"
                  spellcheck={false}
                  required
                />
                <button class="kiva-demo-button kiva-demo-button--primary" type="submit">Aktifkan widget</button>
              </div>
              <small>Key publik digunakan untuk menghubungkan demo ke katalog merchant. Jangan tempel secret key.</small>
            </form>
          )}
        </div>

        <p class="kiva-demo-fresh-note">
          Untuk demo dari awal, gunakan jendela samaran agar widget tidak memulihkan sesi dan keranjang yang pernah dipakai sebelumnya.
        </p>
      </section>

      <footer class="kiva-demo-footer">
        <span class="kiva-demo-footer-mark" aria-hidden="true">✦</span>
        Didukung oleh <strong>kiva.</strong>
      </footer>
    </main>
  );
};

export default DemoGuide;
