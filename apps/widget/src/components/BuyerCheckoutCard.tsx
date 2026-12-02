import { type Component, For, Show, createSignal, onMount } from "solid-js";
import { getGlobalApiClient } from "../api/client";
import QRISDisplay from "./QRISDisplay";
import type { QRISStatus } from "../lib/payment-poller";
import { readBuyerInfo, saveBuyerInfoLocally } from "../stores/buyer-info";
import { merchantProfile } from "../stores/session";

interface BuyerInfo {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  addressLine?: string | null;
  subdistrict?: string | null;
  district?: string | null;
  city?: string | null;
  province?: string | null;
  postalCode?: string | null;
  destinationAreaId?: string | null;
  deliveryNote?: string | null;
}

interface ShippingRate {
  rateId: string;
  company: string;
  courierName: string;
  serviceCode: string;
  serviceName: string;
  description?: string;
  duration?: string;
  price: number;
  collectionMethod: string;
}

interface ShippingQuote {
  quoteId: string;
  expiresAt: string;
  rates: ShippingRate[];
}

interface ShippingArea {
  id: string;
  name: string;
  administrative_division_level_1_name: string;
  administrative_division_level_2_name: string;
  administrative_division_level_3_name: string;
  postal_code: number;
}

interface CheckoutItem {
  product_id: string;
  sku: string;
  name: string;
  price: number;
  quantity: number;
  subtotal: number;
  image?: string | null;
}

interface CheckoutPreview {
  success: boolean;
  empty?: boolean;
  message?: string;
  requiresBuyerInfo: boolean;
  missingFields: string[];
  buyer: BuyerInfo;
  pendingOrder?: boolean;
  shipping?: (ShippingRate & { quoteId?: string; expiresAt?: string }) | null;
  cart: {
    items: CheckoutItem[];
    subtotal: number;
    shippingFee: number;
    total: number;
    itemCount: number;
  };
}

interface CheckoutPayment {
  orderId: string;
  qrUrl: string;
  amount: number;
  status: string;
  expiresAt?: string;
  items: CheckoutItem[];
  shippingFee: number;
  receiptEmailStatus?: "sent" | "sending" | "failed" | "not_configured" | "missing_email" | "not_ready";
  receiptEmail?: string;
}

interface BuyerCheckoutCardProps {
  preview: CheckoutPreview;
}

const formatIdr = (value: number) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(value || 0);

function normalizeBuyer(value: unknown): BuyerInfo {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as BuyerInfo)
    : {};
}

function numericValue(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : 0;
}

function normalizePreview(value: unknown): CheckoutPreview {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? (value as Partial<CheckoutPreview>)
    : {};
  const rawCart = source.cart && typeof source.cart === "object"
    ? source.cart
    : undefined;
  const rawShipping = source.shipping;

  return {
    success: source.success === true,
    empty: source.empty === true,
    message: typeof source.message === "string" ? source.message : undefined,
    requiresBuyerInfo: source.requiresBuyerInfo === true,
    missingFields: Array.isArray(source.missingFields)
      ? source.missingFields.filter((field): field is string => typeof field === "string")
      : [],
    buyer: normalizeBuyer(source.buyer),
    pendingOrder: source.pendingOrder === true,
    shipping: rawShipping && typeof rawShipping === "object" && !Array.isArray(rawShipping)
      ? rawShipping
      : null,
    cart: {
      items: Array.isArray(rawCart?.items) ? rawCart.items : [],
      subtotal: numericValue(rawCart?.subtotal),
      shippingFee: numericValue(rawCart?.shippingFee),
      total: numericValue(rawCart?.total),
      itemCount: numericValue(rawCart?.itemCount),
    },
  };
}

const BuyerCheckoutCard: Component<BuyerCheckoutCardProps> = (props) => {
  const initialPreview = normalizePreview(props.preview);
  const [preview, setPreview] = createSignal(initialPreview);
  const [editing, setEditing] = createSignal(initialPreview.requiresBuyerInfo);
  const [form, setForm] = createSignal<BuyerInfo>({
    ...Object.fromEntries(Object.entries(initialPreview.buyer).filter(([, value]) => value != null)),
    ...(readBuyerInfo() || {}),
  });
  const [saving, setSaving] = createSignal(false);
  const [paying, setPaying] = createSignal(false);
  const [error, setError] = createSignal("");
  const [payment, setPayment] = createSignal<CheckoutPayment | null>(null);
  const initialBuyer = initialPreview.buyer;
  const [areaSearch, setAreaSearch] = createSignal([
    initialBuyer.district, initialBuyer.city, initialBuyer.province,
  ].filter(Boolean).join(", "));
  const [areaOptions, setAreaOptions] = createSignal<ShippingArea[]>([]);
  const [areaLookupError, setAreaLookupError] = createSignal("");
  const [quote, setQuote] = createSignal<ShippingQuote | null>(null);
  const [selectedRateId, setSelectedRateId] = createSignal("");
  const [loadingRates, setLoadingRates] = createSignal(false);
  let areaSearchTimer: ReturnType<typeof setTimeout> | undefined;

  const updateField = (field: keyof BuyerInfo, value: string) => {
    const next = { ...form(), [field]: value };
    setForm(next);
    setQuote(null);
    setSelectedRateId("");
    saveBuyerInfoLocally(next);
  };

  const searchDestinationArea = (value: string) => {
    setAreaSearch(value);
    setAreaLookupError("");
    setAreaOptions([]);
    updateField("destinationAreaId", "");
    if (areaSearchTimer) clearTimeout(areaSearchTimer);
    if (value.trim().length < 3) return;
    areaSearchTimer = setTimeout(async () => {
      const client = getGlobalApiClient();
      if (!client) return setAreaLookupError("Sesi percakapan belum siap. Coba lagi.");
      try {
        const result = await client.request<{ areas: ShippingArea[] }>(`/v1/shipping/areas?query=${encodeURIComponent(value.trim())}`);
        setAreaOptions(result.areas || []);
      } catch (cause) {
        setAreaLookupError(cause instanceof Error ? cause.message : "Area belum dapat dicari.");
      }
    }, 350);
  };

  const selectDestinationArea = (area: ShippingArea) => {
    const next = {
      ...form(),
      destinationAreaId: area.id,
      district: area.administrative_division_level_3_name,
      city: area.administrative_division_level_2_name,
      province: area.administrative_division_level_1_name,
      postalCode: String(area.postal_code || ""),
    };
    setForm(next);
    setAreaSearch(area.name);
    setAreaOptions([]);
    setAreaLookupError("");
    setQuote(null);
    setSelectedRateId("");
    saveBuyerInfoLocally(next);
  };

  const loadRates = async () => {
    const client = getGlobalApiClient();
    const destinationAreaId = preview().buyer.destinationAreaId;
    if (!client || !destinationAreaId) {
      setError("Pilih kecamatan tujuan dari hasil pencarian sebelum menghitung ongkir.");
      return;
    }
    setLoadingRates(true);
    setError("");
    try {
      const result = await client.request<{ quoteId: string; expiresAt: string; rates: ShippingRate[] }>("/v1/shipping/rates", {
        method: "POST",
        body: JSON.stringify({ destinationAreaId }),
      });
      if (!result.rates?.length) throw new Error("Tidak ada tarif kurir untuk alamat ini.");
      setQuote({ quoteId: result.quoteId, expiresAt: result.expiresAt, rates: result.rates });
      setSelectedRateId(result.rates[0].rateId);
    } catch (cause) {
      setQuote(null);
      setSelectedRateId("");
      setError(cause instanceof Error ? cause.message : "Tarif pengiriman belum tersedia. Coba lagi.");
    } finally {
      setLoadingRates(false);
    }
  };

  onMount(() => {
    const snapshot = props.preview.shipping;
    if (snapshot?.quoteId && snapshot.rateId) {
      setQuote({ quoteId: snapshot.quoteId, expiresAt: snapshot.expiresAt || "", rates: [snapshot] });
      setSelectedRateId(snapshot.rateId);
    } else if (!props.preview.requiresBuyerInfo && !props.preview.pendingOrder) {
      void loadRates();
    }
  });

  const loadPreview = async () => {
    const client = getGlobalApiClient();
    if (!client) throw new Error("Sesi percakapan belum siap. Coba lagi.");
    const next = normalizePreview(await client.request<unknown>("/v1/checkout/preview"));
    if (!next.success) throw new Error(next.message || "Keranjang belanja kosong.");
    setPreview(next);
    setForm({ ...next.buyer });
    setAreaSearch([next.buyer.district, next.buyer.city, next.buyer.province].filter(Boolean).join(", "));
    setEditing(next.requiresBuyerInfo);
    if (next.shipping?.quoteId && next.shipping.rateId) {
      setQuote({ quoteId: next.shipping.quoteId, expiresAt: next.shipping.expiresAt || "", rates: [next.shipping] });
      setSelectedRateId(next.shipping.rateId);
    } else {
      setQuote(null);
      setSelectedRateId("");
    }
    return next;
  };

  const saveBuyerInfo = async (event: SubmitEvent) => {
    event.preventDefault();
    if (saving()) return;
    if (!form().destinationAreaId) {
      setError("Pilih kecamatan tujuan dari hasil pencarian area.");
      return;
    }
    const client = getGlobalApiClient();
    if (!client) {
      setError("Sesi percakapan belum siap. Coba lagi.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await client.request<{ buyer?: BuyerInfo }>("/v1/buyer-info", {
        method: "POST",
        body: JSON.stringify(form()),
      });
      const savedBuyer = { ...form(), ...response.buyer };
      setForm(savedBuyer);
      saveBuyerInfoLocally(savedBuyer, true);
      const next = await loadPreview();
      if (next.requiresBuyerInfo) {
        setEditing(true);
        setError("Periksa kembali data yang masih belum lengkap.");
      } else if (!next.pendingOrder && next.cart.items.length > 0) {
        await loadRates();
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Data pembeli gagal disimpan.";
      if (message.includes("Keranjang belanja kosong")) {
        setPreview((current) => ({
          ...current,
          success: false,
          empty: true,
          message,
          buyer: form(),
          cart: { items: [], subtotal: 0, shippingFee: 0, total: 0, itemCount: 0 },
        }));
        setEditing(true);
        setError("Data pembeli tersimpan. Tambahkan produk sebelum melanjutkan ke checkout.");
      } else {
        setError(message);
      }
    } finally {
      setSaving(false);
    }
  };

  const confirmPayment = async () => {
    if (paying()) return;
    const current = preview();
    if (!quote()?.quoteId || !selectedRateId()) {
      setError("Pilih tarif pengiriman terlebih dahulu.");
      return;
    }
    const client = getGlobalApiClient();
    if (!client) {
      setError("Sesi percakapan belum siap. Coba lagi.");
      return;
    }
    setPaying(true);
    setError("");
    try {
      const result = await client.request<CheckoutPayment>("/v1/checkout", {
        method: "POST",
        body: JSON.stringify({
          paymentType: "qris",
          confirmed: true,
          shippingQuoteId: quote()?.quoteId,
          rateId: selectedRateId(),
        }),
      });
      setPayment(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Pembayaran belum bisa dibuat.");
      try {
        const next = await loadPreview();
        if (!next.requiresBuyerInfo) setEditing(false);
      } catch {
        // Keep the current review visible so the buyer can retry or edit it.
      }
    } finally {
      setPaying(false);
    }
  };

  const addressText = () => {
    const buyer = preview().buyer;
    return [
      buyer.addressLine,
      buyer.subdistrict,
      buyer.district,
      [buyer.city, buyer.province, buyer.postalCode].filter(Boolean).join(", "),
    ].filter(Boolean).join(", ");
  };

  return (
    <div class="kiva-checkout-card">
      <Show
        when={payment()}
        fallback={
          <Show
            when={editing()}
            fallback={
              <>
                <div class="kiva-checkout-card__heading">Periksa pesanan Anda</div>
                <div class="kiva-checkout-card__items">
                  <For each={preview().cart.items}>
                    {(item) => (
                      <div class="kiva-checkout-card__item">
                        <Show when={item.image} fallback={<div class="kiva-checkout-card__image-placeholder" aria-hidden="true">□</div>}>
                          <img class="kiva-checkout-card__image" src={item.image!} alt="" />
                        </Show>
                        <div class="kiva-checkout-card__item-main">
                          <strong>{item.name}</strong>
                          <span>{item.quantity} × {formatIdr(item.price)}</span>
                        </div>
                        <strong class="kiva-checkout-card__item-total">{formatIdr(item.subtotal)}</strong>
                      </div>
                    )}
                  </For>
                </div>
                <div class="kiva-checkout-card__buyer">
                  <div class="kiva-checkout-card__section-heading">Dikirim kepada</div>
                  <strong>{preview().buyer.name}</strong>
                  <span>{preview().buyer.phone} · {preview().buyer.email}</span>
                  <span>{addressText()}</span>
                  <Show when={preview().buyer.deliveryNote}>
                    <span>Catatan kurir: {preview().buyer.deliveryNote}</span>
                  </Show>
                </div>
                <section class="kiva-checkout-card__shipping" aria-label="Pilihan pengiriman">
                  <div class="kiva-checkout-card__section-heading">Pilih kurir</div>
                  <Show when={quote()?.rates.length} fallback={<p class="kiva-checkout-card__hint">Hitung tarif kurir untuk alamat tujuan Anda sebelum membayar.</p>}>
                    <For each={quote()?.rates || []}>
                      {(rate) => (
                        <label class="kiva-checkout-card__rate">
                          <input type="radio" name="shipping-rate" value={rate.rateId} checked={selectedRateId() === rate.rateId} onChange={() => setSelectedRateId(rate.rateId)} />
                          <span><strong>{rate.courierName} · {rate.serviceName}</strong><small>{rate.duration || rate.description || "Layanan reguler"}</small></span>
                          <strong>{formatIdr(rate.price)}</strong>
                        </label>
                      )}
                    </For>
                    <p class="kiva-checkout-card__hint">Tarif berlaku sampai {quote()?.expiresAt ? new Date(quote()!.expiresAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : "checkout"}.</p>
                  </Show>
                  <button type="button" class="kiva-btn" disabled={loadingRates()} onClick={() => void loadRates()}>
                    {loadingRates() ? "Menghitung tarif…" : quote() ? "Hitung ulang tarif" : "Hitung tarif pengiriman"}
                  </button>
                </section>
                <dl class="kiva-checkout-card__totals">
                  <div><dt>Subtotal barang</dt><dd>{formatIdr(preview().cart.subtotal)}</dd></div>
                  <div><dt>Ongkir</dt><dd>{selectedRateId() ? formatIdr(quote()?.rates.find((rate) => rate.rateId === selectedRateId())?.price || 0) : "Pilih kurir"}</dd></div>
                  <div class="kiva-checkout-card__grand-total"><dt>Total pembayaran</dt><dd>{formatIdr(preview().cart.subtotal + (quote()?.rates.find((rate) => rate.rateId === selectedRateId())?.price || 0))}</dd></div>
                </dl>
                <Show when={error()}><p class="kiva-checkout-card__error" role="alert">{error()}</p></Show>
                <div class="kiva-checkout-card__actions">
                  <button type="button" class="kiva-btn" onClick={() => { setForm({ ...readBuyerInfo(), ...preview().buyer }); setEditing(true); }}>
                    Ubah informasi
                  </button>
                  <button type="button" class="kiva-btn kiva-checkout-card__confirm" disabled={paying() || loadingRates() || !quote() || !selectedRateId()} onClick={confirmPayment}>
                    {paying() ? "Menyiapkan pembayaran…" : "Konfirmasi & Bayar dengan QRIS"}
                  </button>
                </div>
              </>
            }
          >
            <div class="kiva-checkout-card__heading">Lengkapi data pembeli</div>
            <p class="kiva-checkout-card__hint">Isi dengan urutan ini agar pesanan dapat dikirim dengan benar.</p>
            <form class="kiva-checkout-form" onSubmit={saveBuyerInfo}>
              <label>1. Nama lengkap<input required maxlength="150" autocomplete="name" value={form().name || ""} onInput={(event) => updateField("name", event.currentTarget.value)} /></label>
              <label>2. Email aktif<input required type="email" maxlength="254" autocomplete="email" value={form().email || ""} onInput={(event) => updateField("email", event.currentTarget.value)} /></label>
              <label>3. Nomor HP/WhatsApp<input required type="tel" inputmode="tel" autocomplete="tel" placeholder="081234567890" value={form().phone || ""} onInput={(event) => updateField("phone", event.currentTarget.value)} /></label>
              <label>4. Alamat jalan dan nomor<input required maxlength="200" autocomplete="street-address" placeholder="Nama jalan, nomor rumah, RT/RW" value={form().addressLine || ""} onInput={(event) => updateField("addressLine", event.currentTarget.value)} /></label>
              <label>5. Cari kecamatan tujuan<input required autocomplete="off" placeholder="Ketik nama kecamatan atau kota" value={areaSearch()} onInput={(event) => searchDestinationArea(event.currentTarget.value)} /></label>
              <Show when={areaOptions().length > 0}>
                <div class="kiva-checkout-form__area-options" role="listbox">
                  <For each={areaOptions()}>
                    {(area) => (
                      <button type="button" role="option" onClick={() => selectDestinationArea(area)}>
                        {area.name} · {area.administrative_division_level_2_name}, {area.administrative_division_level_1_name} {area.postal_code}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={areaLookupError()}><p class="kiva-checkout-card__error" role="alert">{areaLookupError()}</p></Show>
              <Show when={form().destinationAreaId}>
                <div class="kiva-checkout-form__area-summary">{form().district}, {form().city}, {form().province} {form().postalCode}</div>
              </Show>
              <div class="kiva-checkout-form__row">
                <label>Kelurahan/desa<input required maxlength="200" autocomplete="address-level3" value={form().subdistrict || ""} onInput={(event) => updateField("subdistrict", event.currentTarget.value)} /></label>
                <label>Kode pos<input required inputmode="numeric" pattern="[0-9]{5}" maxlength="5" autocomplete="postal-code" placeholder="12345" value={form().postalCode || ""} readonly /></label>
              </div>
              <label>Catatan untuk kurir (opsional)<textarea maxlength="300" placeholder="Patokan rumah atau instruksi pengiriman" value={form().deliveryNote || ""} onInput={(event) => updateField("deliveryNote", event.currentTarget.value)} /></label>
              <Show when={error()}><p class="kiva-checkout-card__error" role="alert">{error()}</p></Show>
              <div class="kiva-checkout-card__actions">
                <Show when={!preview().requiresBuyerInfo}>
                  <button type="button" class="kiva-btn" onClick={() => setEditing(false)}>Kembali ke ringkasan</button>
                </Show>
                <button type="submit" class="kiva-btn kiva-checkout-card__confirm" disabled={saving()}>
                  {saving() ? "Menyimpan…" : "Simpan dan lanjutkan"}
                </button>
              </div>
            </form>
            <p class="kiva-checkout-card__privacy">
              Data ini dikirim ke {merchantProfile()?.name || "merchant"} untuk memproses pesanan.
              {" "}{merchantProfile()?.privacyPolicyUrl && <a href={merchantProfile()!.privacyPolicyUrl} target="_blank" rel="noopener noreferrer">Baca kebijakan privasi merchant.</a>}
              {" "}{(merchantProfile()?.supportEmail || merchantProfile()?.supportPhone) && <>Untuk meminta koreksi atau penghapusan data, hubungi merchant: {merchantProfile()?.supportEmail && <a href={`mailto:${merchantProfile()!.supportEmail}`}>{merchantProfile()!.supportEmail}</a>}{merchantProfile()?.supportEmail && merchantProfile()?.supportPhone ? " · " : ""}{merchantProfile()?.supportPhone && <a href={`tel:${merchantProfile()!.supportPhone}`}>{merchantProfile()!.supportPhone}</a>}.</>}
            </p>
          </Show>
        }
      >
        {(result) => (
          <QRISDisplay
            qrUrl={result().qrUrl || ""}
            amount={result().amount || 0}
            orderId={result().orderId || ""}
            status={(result().status || "pending") as QRISStatus}
            expiresAt={result().expiresAt}
            items={result().items || []}
            shippingFee={result().shippingFee || 0}
            receiptEmailStatus={result().receiptEmailStatus}
            receiptEmail={result().receiptEmail}
            onCheckoutAgain={async () => {
              const next = await loadPreview();
              setPayment(null);
              setError("");
              if (next.requiresBuyerInfo) {
                setEditing(true);
                return;
              }
              setEditing(false);
              await loadRates();
            }}
          />
        )}
      </Show>
    </div>
  );
};

export default BuyerCheckoutCard;
