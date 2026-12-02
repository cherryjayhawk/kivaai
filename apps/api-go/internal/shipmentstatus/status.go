package shipmentstatus

import "strings"

// Label returns a customer-friendly label for the normalized Kiva shipment
// status, preferring the more specific status sent by the carrier.
func Label(status, providerStatus string) string {
	canonical := normalize(status)
	switch canonical {
	case "picked_up":
		return "Paket dijemput kurir"
	case "in_transit":
		return "Paket dalam perjalanan"
	case "delivered":
		return "Paket terkirim"
	case "failed":
		return "Pengiriman gagal"
	case "cancelled":
		return "Pengiriman dibatalkan"
	case "returned":
		return "Paket dikembalikan"
	case "on_hold":
		return "Pengiriman tertunda"
	}

	provider := normalize(providerStatus)
	switch provider {
	case "confirmed", "scheduled":
		return "Pengiriman dibuat"
	case "allocated":
		return "Kurir ditugaskan"
	case "picking_up", "picked_up_by_courier":
		return "Kurir menuju toko"
	case "picked", "picked_up", "courier_picked_up", "pickedup":
		return "Paket dijemput kurir"
	case "dropping_off", "in_transit", "on_the_way", "delivering", "out_for_delivery":
		return "Paket dalam perjalanan"
	case "delivered", "completed":
		return "Paket terkirim"
	case "failed", "rejected", "error", "courier_not_found":
		return "Pengiriman gagal"
	case "cancelled", "canceled":
		return "Pengiriman dibatalkan"
	case "returned", "returning", "return_in_transit", "disposed":
		return "Paket dikembalikan"
	case "on_hold", "pending":
		return "Pengiriman tertunda"
	}

	switch canonical {
	case "ready_to_ship":
		return "Siap dikirim"
	case "booking":
		return "Membuat pengiriman"
	case "booked":
		return "Pengiriman dibuat"
	case "picked_up":
		return "Paket dijemput kurir"
	case "in_transit":
		return "Paket dalam perjalanan"
	case "delivered":
		return "Paket terkirim"
	case "failed":
		return "Pengiriman gagal"
	case "cancelled":
		return "Pengiriman dibatalkan"
	case "returned":
		return "Paket dikembalikan"
	case "on_hold":
		return "Pengiriman tertunda"
	default:
		return ""
	}
}

func normalize(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	value = strings.ReplaceAll(value, "-", "_")
	return strings.ReplaceAll(value, " ", "_")
}
