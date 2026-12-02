package biteshipwebhook

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

type Handler struct {
	secret         string
	supabaseURL    string
	serviceRoleKey string
	client         *http.Client
}

func NewHandler() *Handler {
	return &Handler{
		secret:         strings.TrimSpace(os.Getenv("BITESHIP_WEBHOOK_TOKEN")),
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		client:         &http.Client{Timeout: 12 * time.Second},
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Metode tidak didukung."})
		return
	}
	if h.secret == "" || h.supabaseURL == "" || h.serviceRoleKey == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Webhook pengiriman belum dikonfigurasi."})
		return
	}
	if !h.authorized(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Unauthorized"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Payload webhook tidak valid."})
		return
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		// Biteship sends an empty POST while validating a newly configured webhook.
		// Acknowledge the ping without creating or updating a shipment event.
		writeJSON(w, http.StatusOK, map[string]bool{"success": true})
		return
	}
	var payload map[string]any
	if json.Unmarshal(raw, &payload) != nil || payload == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Payload webhook tidak valid."})
		return
	}
	eventType := firstString(payload, "event", "event_type", "type")
	if eventType == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Jenis event webhook tidak ditemukan."})
		return
	}
	order := object(payload["order"])
	if len(order) == 0 {
		data := object(payload["data"])
		order = object(data["order"])
		if len(order) == 0 {
			order = data
		}
	}
	if len(order) == 0 {
		order = payload
	}
	biteshipOrderID := firstString(order, "id", "order_id", "biteship_order_id")
	referenceID := firstString(order, "reference_id", "referenceId")
	if biteshipOrderID == "" && referenceID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Referensi pesanan pengiriman tidak ditemukan."})
		return
	}
	providerStatus := firstString(order, "status", "order_status")
	shipmentStatus, validStatus := normalizeStatus(providerStatus)
	if strings.HasSuffix(strings.ToLower(eventType), ".status") && !validStatus {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Status pengiriman tidak dikenali."})
		return
	}
	if !strings.HasSuffix(strings.ToLower(eventType), ".status") && !strings.HasSuffix(strings.ToLower(eventType), ".price") && !strings.HasSuffix(strings.ToLower(eventType), ".waybill_id") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Jenis event pengiriman tidak didukung."})
		return
	}
	var actualAmount any
	price := order["order_price"]
	if price == nil {
		price = order["price"]
	}
	if price != nil {
		if amount, ok := parseAmount(price); ok && amount >= 0 {
			actualAmount = amount
		}
	}
	eventHash := eventHash(payload, raw)
	args := map[string]any{
		"p_event_hash":        eventHash,
		"p_biteship_order_id": nullableString(biteshipOrderID),
		"p_reference_id":      nullableString(referenceID),
		"p_event_type":        eventType,
		"p_payload":           payload,
		"p_provider_status":   nullableString(providerStatus),
		"p_shipment_status":   nullableStatus(shipmentStatus, validStatus),
		"p_tracking_id":       nullableString(firstString(order, "courier_tracking_id", "tracking_id")),
		"p_waybill_id":        nullableString(firstString(order, "courier_waybill_id", "waybill_id")),
		"p_tracking_url":      nullableString(firstString(order, "courier_link", "tracking_url", "link")),
		"p_actual_amount":     actualAmount,
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	var result map[string]any
	if err := h.callRPC(ctx, args, &result); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Event pengiriman belum dapat disimpan."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"success": true, "duplicate": result["duplicate"] == true})
}

func (h *Handler) authorized(r *http.Request) bool {
	provided := strings.TrimSpace(r.Header.Get("X-Webhook-Token"))
	if provided == "" {
		provided = strings.TrimSpace(r.Header.Get("Authorization"))
		provided = strings.TrimPrefix(provided, "Bearer ")
	}
	if provided == "" || len(provided) != len(h.secret) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(h.secret)) == 1
}

func (h *Handler) callRPC(ctx context.Context, args any, destination any) error {
	body, err := json.Marshal(args)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.supabaseURL+"/rest/v1/rpc/process_biteship_shipment_event", bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := h.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	if err != nil {
		return err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return errors.New("Biteship event RPC failed")
	}
	return json.Unmarshal(responseBody, destination)
}

func eventHash(payload map[string]any, raw []byte) string {
	uniqueID := firstString(payload, "event_id", "webhook_id")
	if uniqueID != "" {
		value := sha256.Sum256([]byte(uniqueID))
		return hex.EncodeToString(value[:])
	}
	value := sha256.Sum256(raw)
	return hex.EncodeToString(value[:])
}

func normalizeStatus(value string) (string, bool) {
	status := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(value), "-", "_"), " ", "_"))
	switch status {
	case "confirmed", "allocated", "booked", "scheduled", "picking_up", "picked_up_by_courier":
		return "booked", true
	case "picked", "picked_up", "courier_picked_up", "pickedup":
		return "picked_up", true
	case "dropping_off", "in_transit", "on_the_way", "delivering", "out_for_delivery":
		return "in_transit", true
	case "delivered", "completed":
		return "delivered", true
	case "cancelled", "canceled":
		return "cancelled", true
	case "returned", "returning", "return_in_transit", "disposed":
		return "returned", true
	case "failed", "rejected", "error":
		return "failed", true
	case "on_hold", "pending", "courier_not_found":
		return "on_hold", true
	default:
		return "", false
	}
}

func object(value any) map[string]any {
	if result, ok := value.(map[string]any); ok {
		return result
	}
	return nil
}

func firstString(values map[string]any, keys ...string) string {
	for _, key := range keys {
		if value, ok := values[key].(string); ok && strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func parseAmount(value any) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		return typed, true
	case string:
		amount, err := strconv.ParseFloat(typed, 64)
		return amount, err == nil
	default:
		return 0, false
	}
}

func nullableString(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func nullableStatus(value string, valid bool) any {
	if !valid {
		return nil
	}
	return value
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
