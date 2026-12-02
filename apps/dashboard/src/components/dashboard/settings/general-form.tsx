'use client'

import { organizationFetch } from '@/lib/organization-api-client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { gooeyToast } from '@/components/ui/goey-toaster';
import { createClient } from '@/lib/supabase/client';

export function GeneralForm({ initialData }: { initialData: any }) {
  const [businessName, setBusinessName] = useState(initialData?.name || '');
  const [allowedOrigins, setAllowedOrigins] = useState(initialData?.allowed_origins?.join(', ') || '');
  const [privacyPolicyUrl, setPrivacyPolicyUrl] = useState(initialData?.privacy_policy_url || '');
  const [supportEmail, setSupportEmail] = useState(initialData?.customer_support_email || '');
  const [supportPhone, setSupportPhone] = useState(initialData?.customer_support_phone || '');
  const [shippingOrigin, setShippingOrigin] = useState({
    shipping_origin_contact_name: initialData?.shipping_origin_contact_name || '',
    shipping_origin_contact_phone: initialData?.shipping_origin_contact_phone || '',
    shipping_origin_address: initialData?.shipping_origin_address || '',
    shipping_origin_subdistrict: initialData?.shipping_origin_subdistrict || '',
    shipping_origin_area_id: initialData?.shipping_origin_area_id || '',
    shipping_origin_district: initialData?.shipping_origin_district || '',
    shipping_origin_city: initialData?.shipping_origin_city || '',
    shipping_origin_province: initialData?.shipping_origin_province || '',
    shipping_origin_postal_code: initialData?.shipping_origin_postal_code || '',
    shipping_origin_note: initialData?.shipping_origin_note || '',
  });
  const [areaSearch, setAreaSearch] = useState([
    initialData?.shipping_origin_district,
    initialData?.shipping_origin_city,
    initialData?.shipping_origin_province,
    initialData?.shipping_origin_postal_code,
  ].filter(Boolean).join(', '));
  const [areaOptions, setAreaOptions] = useState<any[]>([]);
  const [areaError, setAreaError] = useState('');
  const areaSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const router = useRouter();

  const embedCode = `<script src="https://widget.kivaai.site/loader.js" data-api-key="${initialData?.api_key_public || 'YOUR_KEY'}" data-api-base-url="https://api.kivaai.site" async defer></script>`;

  const handleCopy = () => {
    navigator.clipboard.writeText(embedCode);
    gooeyToast.success('Kode embed disalin!');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
      const originsArray = allowedOrigins.split(',').map((o: string) => o.trim()).filter((o: string) => o);

      const res = await organizationFetch(`${apiUrl}/v1/dashboard/settings`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          name: businessName,
          allowed_origins: originsArray,
          privacy_policy_url: privacyPolicyUrl.trim(),
          customer_support_email: supportEmail.trim(),
          customer_support_phone: supportPhone.trim(),
          ...shippingOrigin,
        })
      });

      if (!res.ok) throw new Error('Gagal menyimpan pengaturan');
      
      gooeyToast.success('Pengaturan berhasil disimpan');
      router.refresh();
    } catch (err) {
      gooeyToast.error('Gagal menyimpan pengaturan');
    } finally {
      setIsLoading(false);
    }
  };

  const searchOriginArea = (value: string) => {
    setAreaSearch(value);
    setAreaError('');
    setShippingOrigin((current) => ({ ...current, shipping_origin_area_id: '' }));
    if (areaSearchTimer.current) clearTimeout(areaSearchTimer.current);
    if (value.trim().length < 3) {
      setAreaOptions([]);
      return;
    }
    areaSearchTimer.current = setTimeout(async () => {
      try {
        const supabase = createClient();
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token) throw new Error('Sesi login berakhir. Silakan masuk kembali.');
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
        const query = new URLSearchParams({ query: value.trim() });
        const response = await organizationFetch(`${apiUrl}/v1/dashboard/settings/shipping-areas?${query}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: 'no-store',
        });
        if (!response.ok) throw new Error('Area belum dapat dicari. Coba lagi.');
        const result = await response.json();
        setAreaOptions(result.areas || []);
      } catch (error) {
        setAreaOptions([]);
        setAreaError(error instanceof Error ? error.message : 'Area belum dapat dicari.');
      }
    }, 350);
  };

  const selectOriginArea = (area: any) => {
    setAreaSearch(area.name);
    setAreaOptions([]);
    setAreaError('');
    setShippingOrigin((current) => ({
      ...current,
      shipping_origin_area_id: area.id,
      shipping_origin_district: area.administrative_division_level_3_name || '',
      shipping_origin_city: area.administrative_division_level_2_name || '',
      shipping_origin_province: area.administrative_division_level_1_name || '',
      shipping_origin_postal_code: area.postal_code ? String(area.postal_code) : '',
    }));
  };

  const updateShippingOrigin = (field: keyof typeof shippingOrigin, value: string) => {
    setShippingOrigin((current) => ({ ...current, [field]: value }));
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleSave} className="space-y-4">
        <div>
          <label className="block text-sm font-medium mb-1">Nama Bisnis</label>
          <Input 
            value={businessName} 
            onChange={(e) => setBusinessName(e.target.value)} 
            placeholder="Contoh: Toko Kiva" 
            required 
          />
        </div>
        <div>
          <label className="block text-sm font-medium mb-1">Allowed Origins (pisahkan dengan koma)</label>
          <Input 
            value={allowedOrigins} 
            onChange={(e) => setAllowedOrigins(e.target.value)} 
            placeholder="https://example.com, https://app.example.com" 
          />
        </div>
        <div className="space-y-4 border-t border-border pt-5">
          <div>
            <h2 className="text-base font-semibold">Privasi dan bantuan pelanggan</h2>
            <p className="mt-1 text-xs text-muted-foreground">Informasi ini ditampilkan kepada pembeli di widget. Isi kebijakan privasi yang menjelaskan penggunaan dan penyimpanan data pembeli.</p>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">URL kebijakan privasi</label>
            <Input type="url" inputMode="url" value={privacyPolicyUrl} onChange={(e) => setPrivacyPolicyUrl(e.target.value)} maxLength={1000} placeholder="https://tokomu.id/kebijakan-privasi" />
            <p className="mt-1 text-xs text-muted-foreground">Gunakan tautan HTTPS yang bisa dibuka pembeli.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium">Email layanan pelanggan</label>
              <Input type="email" value={supportEmail} onChange={(e) => setSupportEmail(e.target.value)} maxLength={254} placeholder="bantuan@tokomu.id" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium">Telepon / WhatsApp layanan pelanggan</label>
              <Input type="tel" value={supportPhone} onChange={(e) => setSupportPhone(e.target.value)} maxLength={30} placeholder="+62 812 3456 7890" />
            </div>
          </div>
        </div>
        <div className="space-y-4 border-t border-border pt-5">
          <div>
            <h2 className="text-base font-semibold">Asal pengiriman</h2>
            <p className="mt-1 text-xs text-muted-foreground">Alamat ini digunakan untuk menghitung tarif dan membuat pickup kurir.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium">Nama kontak pickup</label>
              <Input value={shippingOrigin.shipping_origin_contact_name} onChange={(e) => updateShippingOrigin('shipping_origin_contact_name', e.target.value)} maxLength={150} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium">Nomor telepon pickup</label>
              <Input type="tel" value={shippingOrigin.shipping_origin_contact_phone} onChange={(e) => updateShippingOrigin('shipping_origin_contact_phone', e.target.value)} maxLength={30} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">Cari kecamatan / area gudang</label>
            <Input value={areaSearch} onChange={(e) => searchOriginArea(e.target.value)} placeholder="Ketik minimal 3 karakter" autoComplete="off" />
            {areaOptions.length > 0 && (
              <div className="mt-1 max-h-52 overflow-auto rounded-md border border-border bg-background shadow-sm" role="listbox">
                {areaOptions.map((area) => (
                  <button key={area.id} type="button" onClick={() => selectOriginArea(area)} className="block w-full px-3 py-2 text-left text-sm hover:bg-muted" role="option">
                    {area.name}
                  </button>
                ))}
              </div>
            )}
            {areaError && <p className="mt-1 text-xs text-destructive" role="alert">{areaError}</p>}
            {shippingOrigin.shipping_origin_area_id && <p className="mt-1 text-xs text-emerald-700">Area asal terpilih: {[shippingOrigin.shipping_origin_district, shippingOrigin.shipping_origin_city, shippingOrigin.shipping_origin_province, shippingOrigin.shipping_origin_postal_code].filter(Boolean).join(', ')}.</p>}
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">Alamat jalan dan nomor</label>
            <Input value={shippingOrigin.shipping_origin_address} onChange={(e) => updateShippingOrigin('shipping_origin_address', e.target.value)} maxLength={300} placeholder="Nama jalan, nomor gedung, RT/RW" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium">Kelurahan / desa</label>
              <Input value={shippingOrigin.shipping_origin_subdistrict} onChange={(e) => updateShippingOrigin('shipping_origin_subdistrict', e.target.value)} maxLength={150} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium">Catatan pickup</label>
              <Input value={shippingOrigin.shipping_origin_note} onChange={(e) => updateShippingOrigin('shipping_origin_note', e.target.value)} maxLength={300} placeholder="Patokan atau instruksi kurir" />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Ongkir dihitung dari tarif kurir Biteship. Checkout tidak dilanjutkan bila tarif tidak tersedia.</p>
        </div>
        <Button type="submit" isDisabled={isLoading}>
          {isLoading ? 'Menyimpan...' : 'Simpan'}
        </Button>
      </form>

      <div className="pt-6 border-t border-border">
        <h3 className="text-lg font-medium mb-2">Kode Embed Widget</h3>
        <p className="text-sm text-muted-foreground mb-4">Tambahkan kode ini ke dalam tag &lt;head&gt; atau sebelum penutup tag &lt;body&gt; di website Anda.</p>
        <div className="relative">
          <pre className="bg-muted p-4 rounded-md overflow-x-auto text-sm">
            {embedCode}
          </pre>
          <Button 
            variant="outline" 
            size="sm" 
            className="absolute top-2 right-2"
            onClick={handleCopy}
          >
            Salin
          </Button>
        </div>
      </div>
    </div>
  );
}
