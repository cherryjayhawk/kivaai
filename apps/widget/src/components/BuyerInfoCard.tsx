import { type Component, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { getGlobalApiClient } from '../api/client';
import { hasCompleteBuyerInfo, readBuyerInfo, readBuyerInfoSnapshot, saveBuyerInfoLocally, type BuyerInfo } from '../stores/buyer-info';
import { merchantProfile } from '../stores/session';

const emptyBuyer: BuyerInfo = {
  name: '', email: '', phone: '', addressLine: '', subdistrict: '',
  destinationAreaId: '', district: '', city: '', province: '', postalCode: '', deliveryNote: '',
};

interface ShippingArea {
  id: string;
  name: string;
  administrative_division_level_1_name: string;
  administrative_division_level_2_name: string;
  administrative_division_level_3_name: string;
  postal_code: number;
}

interface BuyerInfoCardProps {
  onClose?: () => void;
  onSaved?: () => void;
}

const BuyerInfoCard: Component<BuyerInfoCardProps> = (props) => {
  const localBuyer = readBuyerInfo();
  const [form, setForm] = createSignal<BuyerInfo>({ ...emptyBuyer, ...localBuyer });
  const [areaSearch, setAreaSearch] = createSignal(
    localBuyer?.destinationAreaId
      ? [localBuyer.district, localBuyer.city, localBuyer.province].filter(Boolean).join(', ')
      : '',
  );
  const [areaOptions, setAreaOptions] = createSignal<ShippingArea[]>([]);
  const [areaLookupError, setAreaLookupError] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [saved, setSaved] = createSignal(false);
  const [error, setError] = createSignal('');

  onMount(async () => {
    const client = getGlobalApiClient();
    if (!client) {
      setLoading(false);
      return;
    }
    try {
      const response = await client.request<{ buyer: BuyerInfo }>('/v1/buyer-info');
      if (response.buyer && (response.buyer.contactId || response.buyer.name)) {
        const localSnapshot = readBuyerInfoSnapshot();
        if (!localSnapshot || localSnapshot.serverSaved) {
          const serverBuyer = { ...emptyBuyer, ...response.buyer };
          setForm(serverBuyer);
          setAreaSearch(serverBuyer.destinationAreaId
            ? [serverBuyer.district, serverBuyer.city, serverBuyer.province].filter(Boolean).join(', ')
            : '');
          const complete = hasCompleteBuyerInfo(serverBuyer);
          saveBuyerInfoLocally(serverBuyer, complete);
          setSaved(complete);
          if (complete) props.onSaved?.();
        } else {
          setForm({ ...emptyBuyer, ...localSnapshot.buyer });
          const draft = localSnapshot.buyer;
          setAreaSearch(draft.destinationAreaId
            ? [draft.district, draft.city, draft.province].filter(Boolean).join(', ')
            : '');
        }
      }
    } catch {
      // Keep the locally saved draft available if the API is temporarily offline.
    } finally {
      setLoading(false);
    }
  });

  const updateField = (field: keyof BuyerInfo, value: string) => {
    const next = { ...form(), [field]: value };
    setForm(next);
    saveBuyerInfoLocally(next);
    setSaved(false);
    setError('');
  };

  const searchDestinationArea = (value: string) => {
    setAreaSearch(value);
    setAreaLookupError('');
    setAreaOptions([]);
    updateField('destinationAreaId', '');
    if (areaSearchTimer) clearTimeout(areaSearchTimer);
    if (value.trim().length < 3) return;
    areaSearchTimer = setTimeout(async () => {
      const client = getGlobalApiClient();
      if (!client) {
        setAreaLookupError('Sesi percakapan belum siap. Coba lagi.');
        return;
      }
      try {
        const result = await client.request<{ areas: ShippingArea[] }>(
          `/v1/shipping/areas?query=${encodeURIComponent(value.trim())}`,
        );
        setAreaOptions(result.areas || []);
      } catch (cause) {
        setAreaLookupError(cause instanceof Error ? cause.message : 'Area belum dapat dicari.');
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
      postalCode: String(area.postal_code || ''),
    };
    setForm(next);
    setAreaSearch(area.name);
    setAreaOptions([]);
    setAreaLookupError('');
    saveBuyerInfoLocally(next);
    setSaved(false);
    setError('');
  };

  let areaSearchTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    if (areaSearchTimer) clearTimeout(areaSearchTimer);
  });

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!form().destinationAreaId) {
      setError('Pilih kecamatan tujuan dari hasil pencarian area.');
      return;
    }
    const client = getGlobalApiClient();
    if (!client || saving()) {
      setError('Sesi belum siap. Coba lagi sebentar.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const response = await client.request<{ buyer: BuyerInfo }>('/v1/buyer-info', {
        method: 'POST',
        body: JSON.stringify(form()),
      });
      const buyer = { ...form(), ...response.buyer };
      setForm(buyer);
      saveBuyerInfoLocally(buyer, true);
      setSaved(true);
      props.onSaved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Data belum tersimpan di toko. Draft tetap tersimpan di perangkat ini.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section class="kiva-checkout-card kiva-buyer-info-panel" aria-label="Data pembeli">
      <div class="kiva-buyer-info-panel__header">
        <div>
          <div class="kiva-checkout-card__heading">Data pembeli</div>
          <p class="kiva-checkout-card__hint">Bisa diisi kapan saja, tanpa perlu produk di keranjang.</p>
        </div>
        <Show when={props.onClose}>
          <button type="button" class="kiva-buyer-info-panel__close" onClick={() => props.onClose?.()} aria-label="Tutup data pembeli">×</button>
        </Show>
      </div>
      <form class="kiva-checkout-form" onSubmit={submit}>
        <label>1. Nama lengkap<input required maxlength="150" autocomplete="name" value={form().name || ''} onInput={(event) => updateField('name', event.currentTarget.value)} /></label>
        <label>2. Email aktif<input required type="email" maxlength="254" autocomplete="email" value={form().email || ''} onInput={(event) => updateField('email', event.currentTarget.value)} /></label>
        <label>3. Nomor HP/WhatsApp<input required type="tel" inputmode="tel" autocomplete="tel" placeholder="081234567890" value={form().phone || ''} onInput={(event) => updateField('phone', event.currentTarget.value)} /></label>
        <label>4. Alamat jalan dan nomor<input required maxlength="200" autocomplete="street-address" placeholder="Nama jalan, nomor rumah, RT/RW" value={form().addressLine || ''} onInput={(event) => updateField('addressLine', event.currentTarget.value)} /></label>
        <label>5. Cari kecamatan tujuan<input required autocomplete="off" placeholder="Ketik nama kecamatan atau kota" value={areaSearch()} onInput={(event) => searchDestinationArea(event.currentTarget.value)} /></label>
        <Show when={areaOptions().length > 0}>
          <div class="kiva-checkout-form__area-options" role="listbox">
            {areaOptions().map((area) => (
              <button type="button" role="option" onClick={() => selectDestinationArea(area)}>
                {area.name} · {area.administrative_division_level_2_name}, {area.administrative_division_level_1_name} {area.postal_code}
              </button>
            ))}
          </div>
        </Show>
        <Show when={areaLookupError()}><p class="kiva-checkout-card__error" role="alert">{areaLookupError()}</p></Show>
        <Show when={form().destinationAreaId}>
          <div class="kiva-checkout-form__area-summary">{form().district}, {form().city}, {form().province} {form().postalCode}</div>
        </Show>
        <div class="kiva-checkout-form__row">
          <label>Kelurahan/desa<input required maxlength="200" autocomplete="address-level3" value={form().subdistrict || ''} onInput={(event) => updateField('subdistrict', event.currentTarget.value)} /></label>
          <label>Kode pos<input required inputmode="numeric" pattern="[0-9]{5}" maxlength="5" autocomplete="postal-code" placeholder="12345" value={form().postalCode || ''} readonly /></label>
        </div>
        <label>Catatan untuk kurir (opsional)<textarea maxlength="300" placeholder="Patokan rumah atau instruksi pengiriman" value={form().deliveryNote || ''} onInput={(event) => updateField('deliveryNote', event.currentTarget.value)} /></label>
        <Show when={error()}><p class="kiva-checkout-card__error" role="alert">{error()}</p></Show>
        <Show when={saved()}><p class="kiva-buyer-info-panel__saved" role="status">Data tersimpan dan akan digunakan saat checkout.</p></Show>
        <div class="kiva-checkout-card__actions">
          <button type="submit" class="kiva-btn kiva-checkout-card__confirm" disabled={saving() || loading()}>
            {saving() ? 'Menyimpan…' : loading() ? 'Memuat data…' : saved() ? 'Perbarui data' : 'Simpan data pembeli'}
          </button>
        </div>
      </form>
      <p class="kiva-checkout-card__privacy">
        Data ini dikirim ke {merchantProfile()?.name || 'merchant'} untuk menyiapkan pesanan dan membantu layanan pelanggan.
        {' '}{merchantProfile()?.privacyPolicyUrl && <a href={merchantProfile()!.privacyPolicyUrl} target="_blank" rel="noopener noreferrer">Baca kebijakan privasi merchant.</a>}
        {' '}{(merchantProfile()?.supportEmail || merchantProfile()?.supportPhone) && <>Untuk meminta koreksi atau penghapusan data, hubungi merchant: {merchantProfile()?.supportEmail && <a href={`mailto:${merchantProfile()!.supportEmail}`}>{merchantProfile()!.supportEmail}</a>}{merchantProfile()?.supportEmail && merchantProfile()?.supportPhone ? ' · ' : ''}{merchantProfile()?.supportPhone && <a href={`tel:${merchantProfile()!.supportPhone}`}>{merchantProfile()!.supportPhone}</a>}.</>}
      </p>
    </section>
  );
};

export default BuyerInfoCard;
