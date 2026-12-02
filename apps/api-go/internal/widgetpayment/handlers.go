package widgetpayment

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var uuidPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func (s *Service) handleCheckout(w http.ResponseWriter, r *http.Request) {
	claims, status, message := s.authenticator.Authenticate(r)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	setAuditTenant(w, claims.TenantID)
	if r.URL.Path == "/v1/checkout/state" && r.Method == http.MethodGet {
		w.Header().Set("Cache-Control", "no-store")
		if err := s.requireDatabase(); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 75*time.Second)
		defer cancel()
		state, err := s.latestSessionOrder(ctx, claims.TenantID, claims.SessionID)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, state)
		return
	}
	if r.URL.Path == "/v1/checkout/preview" && r.Method == http.MethodGet {
		if err := s.requireDatabase(); err != nil {
			log.Print("checkout preview requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		response, err := s.PreviewCheckout(ctx, claims.TenantID, claims.SessionID)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, response)
		return
	}
	if (r.URL.Path != "/v1/checkout" && r.URL.Path != "/v1/checkout/") || r.Method != http.MethodPost {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not Found", "message": "Route " + r.Method + " " + r.URL.Path + " not found"})
		return
	}
	quoteID, rateID, err := validateCheckoutBody(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if err := s.requireDatabase(); err != nil {
		log.Print("checkout endpoint requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 75*time.Second)
	defer cancel()
	response, err := s.ConfirmCheckout(ctx, claims.TenantID, claims.SessionID, quoteID, rateID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Service) handleQRIS(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	if strings.HasPrefix(path, "/v1/qris/status/") || strings.HasPrefix(path, "/v1/qris/receipt/") {
		w.Header().Set("Cache-Control", "no-store")
	}
	claims, status, message := s.authenticator.Authenticate(r)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	setAuditTenant(w, claims.TenantID)
	if err := s.requireDatabase(); err != nil {
		log.Print("QRIS endpoint requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 75*time.Second)
	defer cancel()

	if r.Method == http.MethodGet && strings.HasPrefix(path, "/v1/qris/receipt/") {
		orderID := strings.TrimPrefix(path, "/v1/qris/receipt/")
		if orderID == "" || strings.Contains(orderID, "/") {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Nota tidak ditemukan."})
			return
		}
		order, err := s.getOwnedOrder(ctx, claims.TenantID, claims.SessionID, orderID)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		if order.Status != "paid" && order.Status != "shipped" && order.Status != "delivered" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "Nota tersedia setelah pembayaran berhasil."})
			return
		}
		merchantName, err := s.getTenantName(ctx, claims.TenantID)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		response, err := paymentResponse(order, s.baseURL())
		if err != nil {
			writeServiceError(w, err)
			return
		}
		var buyer map[string]any
		if len(order.ShippingAddress) > 0 && string(order.ShippingAddress) != "null" {
			if err := json.Unmarshal(order.ShippingAddress, &buyer); err != nil {
				writeServiceError(w, err)
				return
			}
		}
		response["buyer"] = buyer
		response["merchant"] = map[string]string{"name": merchantName}
		response["createdAt"] = order.CreatedAt
		response["paidAt"] = order.PaymentFulfilledAt
		writeJSON(w, http.StatusOK, response)
		return
	}

	if r.Method == http.MethodGet && strings.HasPrefix(path, "/v1/qris/status/") {
		orderID := r.PathValue("orderId")
		if orderID == "" {
			orderID = strings.TrimPrefix(path, "/v1/qris/status/")
		}
		order, err := s.getOwnedOrder(ctx, claims.TenantID, claims.SessionID, orderID)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		status, body, err := s.callRPC(ctx, "claim_qris_poll", map[string]any{
			"p_tenant_id":  claims.TenantID,
			"p_session_id": claims.SessionID,
			"p_order_id":   order.MidtransOrderID,
		})
		if err != nil || status < 200 || status >= 300 {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Status sementara tidak tersedia."})
			return
		}
		var allowed bool
		if err := json.Unmarshal(body, &allowed); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Status sementara tidak tersedia."})
			return
		}
		if !allowed {
			w.Header().Set("Retry-After", "3")
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Tunggu 3 detik sebelum memeriksa lagi."})
			return
		}
		updated, err := s.reconcilePayment(ctx, order)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		response, err := paymentResponse(updated, s.baseURL())
		if err != nil {
			writeServiceError(w, err)
			return
		}
		if response["status"] == "paid" {
			delivery := s.sendReceiptEmail(ctx, updated)
			response["receiptEmailStatus"] = delivery.Status
			response["receiptEmail"] = delivery.Email
		}
		writeJSON(w, http.StatusOK, response)
		return
	}

	if r.Method == http.MethodPost && path == "/v1/qris/generate" {
		orderID, valid := parseGenerateBody(w, r)
		if !valid {
			return
		}
		order, err := s.getOwnedOrder(ctx, claims.TenantID, claims.SessionID, orderID)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		updated, err := s.ensureCharge(ctx, order)
		if err != nil {
			writeServiceError(w, err)
			return
		}
		response, err := paymentResponse(updated, s.baseURL())
		if err != nil {
			writeServiceError(w, err)
			return
		}
		response["qrImageUrl"] = response["qrUrl"]
		writeJSON(w, http.StatusOK, response)
		return
	}

	writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not Found", "message": "Route " + r.Method + " " + path + " not found"})
}

func validateCheckoutBody(w http.ResponseWriter, r *http.Request) (string, string, error) {
	payload, err := readJSONObject(w, r)
	if err != nil {
		return "", "", fmt.Errorf("Format konfirmasi checkout tidak valid.")
	}
	for key := range payload {
		if key != "paymentType" && key != "confirmed" && key != "shippingQuoteId" && key != "rateId" {
			return "", "", fmt.Errorf("Format konfirmasi checkout tidak valid.")
		}
	}
	var paymentType string
	if raw, exists := payload["paymentType"]; !exists || json.Unmarshal(raw, &paymentType) != nil || paymentType != "qris" {
		return "", "", fmt.Errorf("Metode pembayaran saat ini hanya QRIS.")
	}
	var confirmed bool
	if raw, exists := payload["confirmed"]; !exists || json.Unmarshal(raw, &confirmed) != nil || !confirmed {
		return "", "", fmt.Errorf("Konfirmasi pesanan diperlukan sebelum pembayaran.")
	}
	var quoteID, rateID string
	if raw, exists := payload["shippingQuoteId"]; !exists || json.Unmarshal(raw, &quoteID) != nil || !uuidPattern.MatchString(quoteID) {
		return "", "", fmt.Errorf("Tarif pengiriman kedaluwarsa. Hitung ulang sebelum membayar.")
	}
	if raw, exists := payload["rateId"]; !exists || json.Unmarshal(raw, &rateID) != nil || len(rateID) == 0 || len(rateID) > 250 {
		return "", "", fmt.Errorf("Pilih layanan kurir sebelum membayar.")
	}
	return quoteID, rateID, nil
}

func parseGenerateBody(w http.ResponseWriter, r *http.Request) (string, bool) {
	payload, err := readJSONObject(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "orderId tidak valid."})
		return "", false
	}
	for key := range payload {
		if key != "orderId" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "orderId tidak valid."})
			return "", false
		}
	}
	raw, exists := payload["orderId"]
	var orderID string
	if !exists || json.Unmarshal(raw, &orderID) != nil || utf8.RuneCountInString(orderID) < 1 || utf8.RuneCountInString(orderID) > 100 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "orderId tidak valid."})
		return "", false
	}
	return orderID, true
}

func readJSONObject(w http.ResponseWriter, r *http.Request) (map[string]json.RawMessage, error) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if len(body) == 0 {
		return map[string]json.RawMessage{}, nil
	}
	var payload map[string]json.RawMessage
	if err := json.Unmarshal(body, &payload); err != nil || payload == nil {
		return nil, fmt.Errorf("body must be a JSON object")
	}
	return payload, nil
}

func (s *Service) withAudit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorder := &paymentResponseRecorder{ResponseWriter: w, statusCode: http.StatusOK}
		next.ServeHTTP(recorder, r)
		if recorder.tenantID == "" {
			return
		}
		entry, err := json.Marshal(map[string]any{
			"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
			"method":    r.Method,
			"path":      r.URL.Path,
			"tenantId":  recorder.tenantID,
			"userId":    "unknown",
			"status":    recorder.statusCode,
		})
		if err == nil {
			log.Print(string(entry))
		}
	})
}

type paymentResponseRecorder struct {
	http.ResponseWriter
	statusCode int
	tenantID   string
}

func (w *paymentResponseRecorder) WriteHeader(status int) {
	w.statusCode = status
	w.ResponseWriter.WriteHeader(status)
}

func setAuditTenant(w http.ResponseWriter, tenantID string) {
	if recorder, ok := w.(*paymentResponseRecorder); ok {
		recorder.tenantID = tenantID
	}
}
