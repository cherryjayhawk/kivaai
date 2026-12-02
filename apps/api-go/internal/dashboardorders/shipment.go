package dashboardorders

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/biteship"
	"kiva.local/api-go/internal/postgrest"
	"kiva.local/api-go/internal/shipmentstatus"
)

var shipmentOrderIDPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

type shipmentOrder struct {
	ID               string          `json:"id"`
	TenantID         string          `json:"tenant_id"`
	MidtransOrderID  string          `json:"midtrans_order_id"`
	Status           string          `json:"status"`
	Amount           json.RawMessage `json:"amount"`
	ShippingSnapshot json.RawMessage `json:"shipping_snapshot"`
	ShippingAddress  json.RawMessage `json:"shipping_address"`
	ItemsSnapshot    json.RawMessage `json:"items_snapshot"`
}

type shipmentRecord struct {
	ID              string          `json:"id"`
	OrderID         string          `json:"order_id"`
	ReferenceID     string          `json:"reference_id"`
	BiteshipOrderID string          `json:"biteship_order_id"`
	Status          string          `json:"status"`
	ProviderStatus  string          `json:"provider_status"`
	CourierCompany  string          `json:"courier_company"`
	CourierType     string          `json:"courier_type"`
	CourierName     string          `json:"courier_name"`
	ServiceName     string          `json:"courier_service_name"`
	Duration        string          `json:"courier_duration"`
	TrackingID      string          `json:"tracking_id"`
	WaybillID       string          `json:"waybill_id"`
	TrackingURL     string          `json:"tracking_url"`
	QuotedAmount    json.RawMessage `json:"quoted_amount"`
	ActualAmount    json.RawMessage `json:"actual_amount"`
	BookingError    string          `json:"booking_error"`
	StatusLabel     string          `json:"statusLabel,omitempty"`
	Events          []shipmentEvent `json:"events,omitempty"`
}

type shipmentEvent struct {
	ProviderStatus string `json:"providerStatus"`
	StatusLabel    string `json:"statusLabel"`
	ReceivedAt     string `json:"receivedAt"`
}

type shipmentWebhookEventRow struct {
	Payload    json.RawMessage `json:"payload"`
	ReceivedAt string          `json:"received_at"`
}

type shippingOrigin struct {
	AreaID       string `json:"shipping_origin_area_id"`
	PostalCode   string `json:"shipping_origin_postal_code"`
	ContactName  string `json:"shipping_origin_contact_name"`
	ContactPhone string `json:"shipping_origin_contact_phone"`
	Address      string `json:"shipping_origin_address"`
	Subdistrict  string `json:"shipping_origin_subdistrict"`
	District     string `json:"shipping_origin_district"`
	City         string `json:"shipping_origin_city"`
	Province     string `json:"shipping_origin_province"`
	Note         string `json:"shipping_origin_note"`
}

func (h *Handler) createShipment(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, orderID string) {
	if !shipmentOrderIDPattern.MatchString(orderID) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Pesanan tidak ditemukan."})
		return
	}
	if !h.biteship.Configured() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Biteship belum dikonfigurasi di server."})
		return
	}
	order, err := h.loadShipmentOrder(ctx, tenantID, orderID)
	if err != nil || order.Status != "paid" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Pengiriman hanya dapat dibuat setelah pembayaran terverifikasi."})
		return
	}
	var snapshot map[string]any
	var destination map[string]any
	if json.Unmarshal(order.ShippingSnapshot, &snapshot) != nil || json.Unmarshal(order.ShippingAddress, &destination) != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Snapshot tarif atau alamat pesanan tidak lengkap."})
		return
	}
	company := mapString(snapshot, "company")
	courierType := mapString(snapshot, "courierType")
	if courierType == "" {
		courierType = mapString(snapshot, "serviceCode")
	}
	serviceName := mapString(snapshot, "serviceName")
	if company == "" || courierType == "" || mapString(snapshot, "collectionMethod") != "pickup" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Pilihan kurir pesanan tidak mendukung pickup."})
		return
	}
	origin, err := h.loadShippingOrigin(ctx, tenantID)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Lengkapi alamat asal dan kontak pickup di Pengaturan."})
		return
	}
	items, err := shipmentItems(order.ItemsSnapshot)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Rincian berat produk tidak lengkap. Perbarui data produk sebelum membuat pengiriman."})
		return
	}
	quotedAmount, err := parseAmount(json.RawMessage(fmt.Sprint(snapshot["price"])))
	if err != nil || quotedAmount < 0 {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Tarif pesanan tidak valid."})
		return
	}
	referenceID := "KIVA-" + order.MidtransOrderID
	shipment, found, err := h.findShipment(ctx, tenantID, order.ID)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Status pengiriman belum dapat dimuat."})
		return
	}
	if found && shipment.Status != "failed" {
		writeJSON(w, http.StatusOK, map[string]any{"shipment": shipment, "alreadyCreated": shipment.Status != "booking"})
		return
	}
	if found {
		shipment, found, err = h.retryFailedShipment(ctx, tenantID, shipment.ID)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "Pengiriman sedang dibuat atau statusnya baru saja berubah. Muat ulang pesanan."})
			return
		}
	} else {
		shipment, err = h.createBookingRecord(ctx, tenantID, order.ID, referenceID, company, courierType, mapString(snapshot, "courierName"), serviceName, mapString(snapshot, "duration"), quotedAmount)
		if err != nil {
			// A simultaneous click may have won the unique order/reference constraint.
			shipment, found, err = h.findShipment(ctx, tenantID, order.ID)
			if err != nil || !found {
				writeJSON(w, http.StatusConflict, map[string]string{"error": "Pengiriman sudah sedang diproses. Muat ulang pesanan."})
				return
			}
			if shipment.Status != "failed" {
				writeJSON(w, http.StatusOK, map[string]any{"shipment": shipment, "alreadyCreated": shipment.Status != "booking"})
				return
			}
			shipment, _, err = h.retryFailedShipment(ctx, tenantID, shipment.ID)
			if err != nil {
				writeJSON(w, http.StatusConflict, map[string]string{"error": "Pengiriman sedang dibuat. Muat ulang pesanan."})
				return
			}
		}
	}

	destinationAddress := addressLines(
		mapString(destination, "addressLine"), mapString(destination, "subdistrict"),
		mapString(destination, "district"), mapString(destination, "city"),
		mapString(destination, "province"), mapString(destination, "postalCode"),
	)
	originAddress := addressLines(origin.Address, origin.Subdistrict, origin.District, origin.City, origin.Province, origin.PostalCode)
	payload := map[string]any{
		"reference_id":              referenceID,
		"shipper_contact_name":      origin.ContactName,
		"shipper_contact_phone":     origin.ContactPhone,
		"origin_contact_name":       origin.ContactName,
		"origin_contact_phone":      origin.ContactPhone,
		"origin_address":            originAddress,
		"origin_area_id":            origin.AreaID,
		"origin_postal_code":        numericPostalCode(origin.PostalCode),
		"origin_note":               origin.Note,
		"destination_contact_name":  mapString(destination, "name"),
		"destination_contact_phone": mapString(destination, "phone"),
		"destination_contact_email": mapString(destination, "email"),
		"destination_address":       destinationAddress,
		"destination_area_id":       mapString(destination, "destinationAreaId"),
		"destination_postal_code":   numericPostalCode(mapString(destination, "postalCode")),
		"destination_note":          mapString(destination, "deliveryNote"),
		"courier_company":           company,
		"courier_type":              courierType,
		"delivery_type":             "now",
		"order_note":                "Pesanan Kiva " + order.MidtransOrderID,
		"metadata":                  map[string]string{"kiva_order_id": order.ID},
		"items":                     items,
	}
	result, err := h.biteship.CreateOrder(ctx, payload)
	if err != nil {
		if duplicate, ok := biteship.DuplicateReferenceResult(err); ok {
			result = duplicate
		} else {
			_ = h.markShipmentFailed(ctx, tenantID, shipment.ID)
			log.Printf("Biteship shipment booking failed for order %s", order.ID)
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Kurir belum menerima pengiriman. Anda dapat mencoba booking lagi."})
			return
		}
	}
	if result.Price > 0 {
		shipment.ActualAmount = json.RawMessage(strconv.FormatInt(result.Price, 10))
	}
	shipment.BiteshipOrderID = result.ID
	shipment.ProviderStatus = result.Status
	shipment.Status = "booked"
	shipment.TrackingID = result.CourierTracking
	shipment.WaybillID = result.CourierWaybill
	shipment.TrackingURL = result.CourierLink
	if err := h.saveBookedShipment(ctx, tenantID, shipment); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Kurir merespons, tetapi status belum tersimpan. Muat ulang sebelum mencoba lagi."})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"shipment": shipment})
}

func (h *Handler) loadShipmentOrder(ctx context.Context, tenantID, orderID string) (shipmentOrder, error) {
	query := url.Values{}
	query.Set("select", "id,tenant_id,midtrans_order_id,status,amount,shipping_snapshot,shipping_address,items_snapshot")
	query.Set("id", "eq."+postgrest.FilterValue(orderID))
	query.Set("tenant_id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/orders?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		return shipmentOrder{}, fmt.Errorf("order load failed")
	}
	var rows []shipmentOrder
	if json.Unmarshal(body, &rows) != nil || len(rows) == 0 {
		return shipmentOrder{}, fmt.Errorf("order not found")
	}
	return rows[0], nil
}

func (h *Handler) loadShippingOrigin(ctx context.Context, tenantID string) (shippingOrigin, error) {
	query := url.Values{}
	query.Set("select", "shipping_origin_area_id,shipping_origin_postal_code,shipping_origin_contact_name,shipping_origin_contact_phone,shipping_origin_address,shipping_origin_subdistrict,shipping_origin_district,shipping_origin_city,shipping_origin_province,shipping_origin_note")
	query.Set("id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/tenants?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		return shippingOrigin{}, fmt.Errorf("origin lookup failed")
	}
	var rows []shippingOrigin
	if json.Unmarshal(body, &rows) != nil || len(rows) == 0 {
		return shippingOrigin{}, fmt.Errorf("origin not found")
	}
	origin := rows[0]
	if !biteship.ValidAreaID(origin.AreaID) || origin.PostalCode == "" || origin.ContactName == "" || origin.ContactPhone == "" || origin.Address == "" || origin.District == "" || origin.City == "" || origin.Province == "" {
		return shippingOrigin{}, fmt.Errorf("origin fields are incomplete")
	}
	return origin, nil
}

func shipmentItems(raw json.RawMessage) ([]biteship.Item, error) {
	var rows []struct {
		SKU      string          `json:"sku"`
		Name     string          `json:"name"`
		Price    json.RawMessage `json:"price"`
		Quantity int             `json:"quantity"`
		Weight   int             `json:"weight_grams"`
		Length   float64         `json:"length_cm"`
		Width    float64         `json:"width_cm"`
		Height   float64         `json:"height_cm"`
	}
	if json.Unmarshal(raw, &rows) != nil || len(rows) == 0 {
		return nil, fmt.Errorf("invalid order item snapshot")
	}
	items := make([]biteship.Item, 0, len(rows))
	for _, row := range rows {
		value, err := parseAmount(row.Price)
		if err != nil || value < 0 || math.Trunc(value) != value || row.Name == "" || row.Quantity < 1 || row.Weight < 1 {
			return nil, fmt.Errorf("invalid shipment item")
		}
		items = append(items, biteship.Item{
			Name: row.Name, SKU: row.SKU, Value: int64(value), Quantity: row.Quantity,
			Weight: row.Weight, Length: row.Length, Width: row.Width, Height: row.Height,
		})
	}
	return items, nil
}

func (h *Handler) findShipment(ctx context.Context, tenantID, orderID string) (shipmentRecord, bool, error) {
	query := url.Values{}
	query.Set("select", "*")
	query.Set("tenant_id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("order_id", "eq."+postgrest.FilterValue(orderID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/shipments?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		return shipmentRecord{}, false, fmt.Errorf("shipment lookup failed")
	}
	var rows []shipmentRecord
	if json.Unmarshal(body, &rows) != nil {
		return shipmentRecord{}, false, fmt.Errorf("shipment lookup response invalid")
	}
	if len(rows) == 0 {
		return shipmentRecord{}, false, nil
	}
	return rows[0], true, nil
}

func (h *Handler) findShipmentEvents(ctx context.Context, tenantID, shipmentID string) ([]shipmentEvent, error) {
	query := url.Values{}
	query.Set("select", "payload,received_at")
	query.Set("tenant_id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("shipment_id", "eq."+postgrest.FilterValue(shipmentID))
	query.Set("event_type", "like.*.status")
	query.Set("order", "received_at.asc")
	query.Set("limit", "50")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/shipment_webhook_events?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		return nil, fmt.Errorf("shipment event lookup failed")
	}
	var rows []shipmentWebhookEventRow
	if json.Unmarshal(body, &rows) != nil {
		return nil, fmt.Errorf("shipment event response invalid")
	}
	events := make([]shipmentEvent, 0, len(rows))
	for _, row := range rows {
		providerStatus := eventProviderStatus(row.Payload)
		if providerStatus == "" {
			continue
		}
		label := shipmentstatus.Label("", providerStatus)
		if label == "" {
			continue
		}
		events = append(events, shipmentEvent{
			ProviderStatus: providerStatus, StatusLabel: label, ReceivedAt: row.ReceivedAt,
		})
	}
	return events, nil
}

func eventProviderStatus(raw json.RawMessage) string {
	var payload map[string]any
	if json.Unmarshal(raw, &payload) != nil {
		return ""
	}
	order, _ := payload["order"].(map[string]any)
	data, _ := payload["data"].(map[string]any)
	if len(order) == 0 {
		order, _ = data["order"].(map[string]any)
	}
	if len(order) == 0 {
		order = data
	}
	for _, source := range []map[string]any{order, payload} {
		for _, key := range []string{"status", "order_status"} {
			if value, ok := source[key].(string); ok && strings.TrimSpace(value) != "" {
				return strings.TrimSpace(value)
			}
		}
	}
	return ""
}

func (h *Handler) createBookingRecord(ctx context.Context, tenantID, orderID, referenceID, company, courierType, courierName, serviceName, duration string, quotedAmount float64) (shipmentRecord, error) {
	payload := map[string]any{
		"tenant_id": tenantID, "order_id": orderID, "reference_id": referenceID,
		"status": "booking", "courier_company": company, "courier_type": courierType,
		"courier_name": courierName, "courier_service_name": serviceName,
		"courier_duration": duration, "quoted_amount": quotedAmount, "ready_at": time.Now().UTC().Format(time.RFC3339Nano),
	}
	status, body, _, err := h.request(ctx, http.MethodPost, "/rest/v1/shipments?select=*", payload, "return=representation", "")
	if err != nil || status < 200 || status >= 300 {
		return shipmentRecord{}, fmt.Errorf("shipment record could not be created")
	}
	var rows []shipmentRecord
	if json.Unmarshal(body, &rows) != nil || len(rows) == 0 {
		return shipmentRecord{}, fmt.Errorf("shipment response invalid")
	}
	return rows[0], nil
}

func (h *Handler) retryFailedShipment(ctx context.Context, tenantID, shipmentID string) (shipmentRecord, bool, error) {
	query := url.Values{}
	query.Set("id", "eq."+postgrest.FilterValue(shipmentID))
	query.Set("tenant_id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("status", "eq.failed")
	query.Set("select", "*")
	status, body, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/shipments?"+query.Encode(), map[string]any{
		"status": "booking", "booking_error": nil, "ready_at": time.Now().UTC().Format(time.RFC3339Nano), "updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	}, "return=representation", "")
	if err != nil || status < 200 || status >= 300 {
		return shipmentRecord{}, false, fmt.Errorf("failed shipment claim failed")
	}
	var rows []shipmentRecord
	if json.Unmarshal(body, &rows) != nil || len(rows) == 0 {
		return shipmentRecord{}, false, fmt.Errorf("failed shipment was already claimed")
	}
	return rows[0], true, nil
}

func (h *Handler) markShipmentFailed(ctx context.Context, tenantID, shipmentID string) error {
	query := url.Values{}
	query.Set("id", "eq."+postgrest.FilterValue(shipmentID))
	query.Set("tenant_id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("status", "eq.booking")
	status, _, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/shipments?"+query.Encode(), map[string]any{
		"status": "failed", "booking_error": "Biteship tidak menerima booking.", "updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	}, "return=minimal", "")
	if err != nil || status < 200 || status >= 300 {
		return fmt.Errorf("shipment failure save failed")
	}
	return nil
}

func (h *Handler) saveBookedShipment(ctx context.Context, tenantID string, shipment shipmentRecord) error {
	query := url.Values{}
	query.Set("id", "eq."+postgrest.FilterValue(shipment.ID))
	query.Set("tenant_id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("status", "eq.booking")
	updates := map[string]any{
		"status": "booked", "provider_status": shipment.ProviderStatus,
		"biteship_order_id": shipment.BiteshipOrderID, "tracking_id": emptyAsNull(shipment.TrackingID),
		"waybill_id": emptyAsNull(shipment.WaybillID), "tracking_url": emptyAsNull(shipment.TrackingURL),
		"booked_at": time.Now().UTC().Format(time.RFC3339Nano), "updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	}
	if len(shipment.ActualAmount) > 0 && string(shipment.ActualAmount) != "null" {
		updates["actual_amount"] = json.RawMessage(shipment.ActualAmount)
	}
	status, body, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/shipments?"+query.Encode()+"&select=id", updates, "return=representation", "")
	if err != nil || status < 200 || status >= 300 {
		return fmt.Errorf("shipment persistence failed")
	}
	var rows []map[string]any
	if json.Unmarshal(body, &rows) != nil || len(rows) == 0 {
		return fmt.Errorf("shipment was updated by a webhook before persistence")
	}
	return nil
}

func mapString(values map[string]any, key string) string {
	value, _ := values[key].(string)
	return strings.TrimSpace(value)
}

func addressLines(values ...string) string {
	parts := make([]string, 0, len(values))
	for _, value := range values {
		if clean := strings.TrimSpace(value); clean != "" {
			parts = append(parts, clean)
		}
	}
	return strings.Join(parts, ", ")
}

func numericPostalCode(value string) any {
	value = strings.TrimSpace(value)
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return nil
	}
	return parsed
}

func emptyAsNull(value string) any {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return value
}
