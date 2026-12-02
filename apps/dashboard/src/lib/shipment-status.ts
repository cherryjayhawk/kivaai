const providerLabels: Record<string, string> = {
  confirmed: "Pengiriman dibuat",
  scheduled: "Pengiriman dibuat",
  allocated: "Kurir ditugaskan",
  picking_up: "Kurir menuju toko",
  picked_up_by_courier: "Kurir menuju toko",
  picked: "Paket dijemput kurir",
  picked_up: "Paket dijemput kurir",
  courier_picked_up: "Paket dijemput kurir",
  pickedup: "Paket dijemput kurir",
  dropping_off: "Paket dalam perjalanan",
  in_transit: "Paket dalam perjalanan",
  on_the_way: "Paket dalam perjalanan",
  delivering: "Paket dalam perjalanan",
  out_for_delivery: "Paket dalam perjalanan",
  delivered: "Paket terkirim",
  completed: "Paket terkirim",
  failed: "Pengiriman gagal",
  rejected: "Pengiriman gagal",
  error: "Pengiriman gagal",
  courier_not_found: "Pengiriman gagal",
  cancelled: "Pengiriman dibatalkan",
  canceled: "Pengiriman dibatalkan",
  returned: "Paket dikembalikan",
  returning: "Paket dikembalikan",
  return_in_transit: "Paket dikembalikan",
  disposed: "Paket dikembalikan",
  on_hold: "Pengiriman tertunda",
  pending: "Pengiriman tertunda",
};

const statusLabels: Record<string, string> = {
  ready_to_ship: "Siap dikirim",
  booking: "Membuat pengiriman",
  booked: "Pengiriman dibuat",
  picked_up: "Paket dijemput kurir",
  in_transit: "Paket dalam perjalanan",
  delivered: "Paket terkirim",
  failed: "Pengiriman gagal",
  cancelled: "Pengiriman dibatalkan",
  returned: "Paket dikembalikan",
  on_hold: "Pengiriman tertunda",
};

function normalize(value?: string) {
  return value?.trim().toLowerCase().replaceAll("-", "_").replaceAll(" ", "_") || "";
}

export function shipmentStatusLabel(status?: string, providerStatus?: string) {
  const canonical = normalize(status);
  const stableLabels: Record<string, string> = {
    picked_up: "Paket dijemput kurir",
    in_transit: "Paket dalam perjalanan",
    delivered: "Paket terkirim",
    failed: "Pengiriman gagal",
    cancelled: "Pengiriman dibatalkan",
    returned: "Paket dikembalikan",
    on_hold: "Pengiriman tertunda",
  };
  if (stableLabels[canonical]) return stableLabels[canonical];
  const provider = normalize(providerStatus);
  return providerLabels[provider] || statusLabels[canonical] || status || "Status belum tersedia";
}
