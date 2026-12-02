package widgetpayment

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/postgrest"
	"kiva.local/api-go/internal/widgetauth"
)

type Service struct {
	supabaseURL    string
	serviceRoleKey string
	midtransKey    string
	production     bool
	dbClient       *http.Client
	payClient      *http.Client
	authenticator  *widgetauth.Authenticator
}

type apiError struct {
	status  int
	message string
}

func (e *apiError) Error() string { return e.message }

type postgrestError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type PaymentOrder struct {
	ID                        string             `json:"id"`
	TenantID                  string             `json:"tenant_id"`
	CartID                    string             `json:"cart_id"`
	ContactID                 *string            `json:"contact_id"`
	MidtransOrderID           string             `json:"midtrans_order_id"`
	MidtransTransactionID     *string            `json:"midtrans_transaction_id"`
	MidtransTransactionStatus *string            `json:"midtrans_transaction_status"`
	Amount                    json.RawMessage    `json:"amount"`
	ShippingAmount            json.RawMessage    `json:"shipping_amount"`
	Status                    string             `json:"status"`
	PaymentType               string             `json:"payment_type"`
	CreatedAt                 string             `json:"created_at"`
	UpdatedAt                 string             `json:"updated_at"`
	QRISExpiresAt             *string            `json:"qris_expires_at"`
	PaymentFulfilledAt        *string            `json:"payment_fulfilled_at"`
	ReceiptEmailSentAt        *string            `json:"receipt_email_sent_at"`
	ReceiptEmailClaimedAt     *string            `json:"receipt_email_claimed_at"`
	PaymentDetails            *TransactionStatus `json:"payment_details"`
	ItemsSnapshot             []PaymentItem      `json:"items_snapshot"`
	ShippingAddress           json.RawMessage    `json:"shipping_address"`
}

type PaymentItem struct {
	ProductID string          `json:"product_id"`
	SKU       string          `json:"sku"`
	Name      string          `json:"name"`
	Price     json.RawMessage `json:"price"`
	Quantity  int             `json:"quantity"`
	Subtotal  json.RawMessage `json:"subtotal"`
	Image     json.RawMessage `json:"image"`
}

type TransactionStatus struct {
	StatusCode        string              `json:"status_code,omitempty"`
	StatusMessage     string              `json:"status_message,omitempty"`
	TransactionID     string              `json:"transaction_id"`
	OrderID           string              `json:"order_id"`
	GrossAmount       string              `json:"gross_amount"`
	PaymentType       string              `json:"payment_type"`
	TransactionStatus string              `json:"transaction_status"`
	FraudStatus       string              `json:"fraud_status,omitempty"`
	SettlementTime    string              `json:"settlement_time,omitempty"`
	Currency          string              `json:"currency,omitempty"`
	ExpiryTime        string              `json:"expiry_time,omitempty"`
	TransactionTime   string              `json:"transaction_time,omitempty"`
	Actions           []TransactionAction `json:"actions,omitempty"`
}

type TransactionAction struct {
	Name   string `json:"name"`
	Method string `json:"method"`
	URL    string `json:"url"`
}

func NewService() *Service {
	return &Service{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		midtransKey:    os.Getenv("MIDTRANS_SERVER_KEY"),
		production:     os.Getenv("MIDTRANS_IS_PRODUCTION") == "true",
		dbClient:       &http.Client{Timeout: 10 * time.Second},
		payClient:      &http.Client{Timeout: 15 * time.Second},
		authenticator:  widgetauth.NewAuthenticator(),
	}
}

func (s *Service) CheckoutHandler() http.Handler {
	return s.withAudit(http.HandlerFunc(s.handleCheckout))
}

func (s *Service) QRISHandler() http.Handler {
	return s.withAudit(http.HandlerFunc(s.handleQRIS))
}

func (s *Service) checkoutQRIS(ctx context.Context, tenantID, sessionID, quoteID, rateID string) (map[string]any, error) {
	if strings.TrimSpace(s.midtransKey) == "" {
		return nil, &apiError{status: http.StatusServiceUnavailable, message: "Pembayaran belum dikonfigurasi oleh toko."}
	}
	order, err := s.prepareCheckout(ctx, tenantID, sessionID, quoteID, rateID)
	if err != nil {
		return nil, err
	}
	order, err = s.ensureCharge(ctx, order)
	if err != nil {
		return nil, err
	}
	if order.Status == "cancelled" {
		order, err = s.prepareCheckout(ctx, tenantID, sessionID, quoteID, rateID)
		if err != nil {
			return nil, err
		}
		order, err = s.ensureCharge(ctx, order)
		if err != nil {
			return nil, err
		}
	}
	response, err := paymentResponse(order, s.baseURL())
	if err != nil {
		return nil, err
	}
	if response["status"] == "paid" {
		delivery := s.sendReceiptEmail(ctx, order)
		response["receiptEmailStatus"] = delivery.Status
		response["receiptEmail"] = delivery.Email
	}
	return response, nil
}

func (s *Service) Checkout(ctx context.Context, tenantID, sessionID string) (map[string]any, error) {
	return s.PreviewCheckout(ctx, tenantID, sessionID)
}

func (s *Service) PreviewCheckout(ctx context.Context, tenantID, sessionID string) (map[string]any, error) {
	status, body, err := s.callRPC(ctx, "preview_widget_checkout", map[string]any{
		"p_tenant_id":  tenantID,
		"p_session_id": sessionID,
	})
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		var rpcError postgrestError
		_ = json.Unmarshal(body, &rpcError)
		message := "Gagal menyiapkan ringkasan pesanan."
		if rpcError.Code == "P0001" && rpcError.Message != "" {
			message = rpcError.Message
		}
		return nil, &apiError{status: http.StatusBadRequest, message: message}
	}
	var preview map[string]any
	if err := json.Unmarshal(body, &preview); err != nil || preview["success"] == nil {
		return nil, fmt.Errorf("checkout preview RPC returned an invalid response")
	}
	return preview, nil
}

func (s *Service) latestSessionOrder(ctx context.Context, tenantID, sessionID string) (map[string]any, error) {
	activeCart, hasActiveCart, err := s.latestActiveSessionCart(ctx, tenantID, sessionID)
	if err != nil {
		return nil, err
	}
	query := url.Values{}
	query.Set("select", "*")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("metadata->>session_id", "eq."+sessionID)
	if hasActiveCart {
		query.Set("cart_id", "eq."+activeCart.ID)
		query.Set("created_at", "gte."+activeCart.UpdatedAt)
	}
	query.Set("order", "created_at.desc")
	query.Set("limit", "1")
	status, body, err := s.restRequest(ctx, http.MethodGet, "/rest/v1/orders?"+query.Encode(), nil, "")
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("session order lookup returned HTTP %d", status)
	}
	var orders []PaymentOrder
	if err := json.Unmarshal(body, &orders); err != nil {
		return nil, err
	}
	if len(orders) == 0 {
		return map[string]any{"found": false}, nil
	}
	order := orders[0]
	response, err := paymentResponse(order, s.baseURL())
	if err != nil {
		return nil, err
	}
	response["found"] = true
	if response["status"] == "paid" {
		delivery := s.sendReceiptEmail(ctx, order)
		response["receiptEmailStatus"] = delivery.Status
		response["receiptEmail"] = delivery.Email
	}
	return response, nil
}

type activeSessionCart struct {
	ID        string `json:"id"`
	UpdatedAt string `json:"updated_at"`
}

func (s *Service) latestActiveSessionCart(ctx context.Context, tenantID, sessionID string) (activeSessionCart, bool, error) {
	query := url.Values{}
	query.Set("select", "id,updated_at")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("session_id", "eq."+sessionID)
	query.Set("status", "eq.active")
	query.Set("order", "updated_at.desc")
	query.Set("limit", "1")
	status, body, err := s.restRequest(ctx, http.MethodGet, "/rest/v1/carts?"+query.Encode(), nil, "")
	if err != nil {
		return activeSessionCart{}, false, err
	}
	if status < 200 || status >= 300 {
		return activeSessionCart{}, false, fmt.Errorf("active session cart lookup returned HTTP %d", status)
	}
	var carts []activeSessionCart
	if err := json.Unmarshal(body, &carts); err != nil {
		return activeSessionCart{}, false, err
	}
	if len(carts) == 0 {
		return activeSessionCart{}, false, nil
	}
	return carts[0], true, nil
}

func (s *Service) ConfirmCheckout(ctx context.Context, tenantID, sessionID, quoteID, rateID string) (map[string]any, error) {
	return s.checkoutQRIS(ctx, tenantID, sessionID, quoteID, rateID)
}

func (s *Service) ReconcileOrder(ctx context.Context, order PaymentOrder) (PaymentOrder, error) {
	return s.reconcilePayment(ctx, order)
}

func (s *Service) prepareCheckout(ctx context.Context, tenantID, sessionID, quoteID, rateID string) (PaymentOrder, error) {
	status, body, err := s.callRPC(ctx, "prepare_qris_checkout_confirmed", map[string]any{
		"p_tenant_id":         tenantID,
		"p_session_id":        sessionID,
		"p_shipping_quote_id": quoteID,
		"p_rate_id":           rateID,
	})
	if err != nil {
		return PaymentOrder{}, err
	}
	if status < 200 || status >= 300 {
		var rpcError postgrestError
		_ = json.Unmarshal(body, &rpcError)
		message := "Gagal menyiapkan pesanan."
		if rpcError.Code == "P0001" && rpcError.Message != "" {
			message = rpcError.Message
		}
		return PaymentOrder{}, &apiError{status: http.StatusBadRequest, message: message}
	}
	var order PaymentOrder
	if err := json.Unmarshal(body, &order); err != nil || order.ID == "" || order.MidtransOrderID == "" {
		return PaymentOrder{}, fmt.Errorf("checkout RPC returned an invalid order")
	}
	return order, nil
}

func (s *Service) getOwnedOrder(ctx context.Context, tenantID, sessionID, orderID string) (PaymentOrder, error) {
	if !validMidtransOrderID(orderID, "ORD-") {
		return PaymentOrder{}, &apiError{status: http.StatusNotFound, message: "Pesanan tidak ditemukan."}
	}
	metadata, err := json.Marshal(map[string]string{"session_id": sessionID})
	if err != nil {
		return PaymentOrder{}, err
	}
	query := url.Values{}
	query.Set("select", "*")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("midtrans_order_id", "eq."+orderID)
	query.Set("metadata", "cs."+string(metadata))
	query.Set("limit", "1")
	status, body, err := s.restRequest(ctx, http.MethodGet, "/rest/v1/orders?"+query.Encode(), nil, "")
	if err != nil {
		return PaymentOrder{}, err
	}
	if status < 200 || status >= 300 {
		return PaymentOrder{}, fmt.Errorf("order query returned HTTP %d", status)
	}
	var orders []PaymentOrder
	if err := json.Unmarshal(body, &orders); err != nil {
		return PaymentOrder{}, err
	}
	if len(orders) == 0 {
		return PaymentOrder{}, &apiError{status: http.StatusNotFound, message: "Pesanan tidak ditemukan."}
	}
	return orders[0], nil
}

func (s *Service) getTenantName(ctx context.Context, tenantID string) (string, error) {
	query := url.Values{}
	query.Set("select", "name")
	query.Set("id", "eq."+tenantID)
	query.Set("limit", "1")
	status, body, err := s.restRequest(ctx, http.MethodGet, "/rest/v1/tenants?"+query.Encode(), nil, "")
	if err != nil {
		return "", err
	}
	if status < 200 || status >= 300 {
		return "", fmt.Errorf("merchant lookup returned HTTP %d", status)
	}
	var tenants []struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(body, &tenants); err != nil {
		return "", err
	}
	if len(tenants) == 0 || strings.TrimSpace(tenants[0].Name) == "" {
		return "", fmt.Errorf("merchant name is unavailable")
	}
	return strings.TrimSpace(tenants[0].Name), nil
}

func (s *Service) applyPayment(ctx context.Context, order PaymentOrder, tx TransactionStatus) (PaymentOrder, error) {
	if err := assertTransaction(tx, order); err != nil {
		return PaymentOrder{}, err
	}
	status, body, err := s.callRPC(ctx, "apply_qris_status", map[string]any{
		"p_order_id":    order.MidtransOrderID,
		"p_transaction": tx,
	})
	if err != nil {
		return PaymentOrder{}, err
	}
	if status < 200 || status >= 300 {
		var rpcErr postgrestError
		_ = json.Unmarshal(body, &rpcErr)
		log.Printf("[QRIS] apply_qris_status returned HTTP %d (PostgREST code %q)", status, rpcErr.Code)
		return PaymentOrder{}, fmt.Errorf("payment status RPC returned HTTP %d", status)
	}
	var updated PaymentOrder
	if err := json.Unmarshal(body, &updated); err != nil || updated.ID == "" {
		return PaymentOrder{}, fmt.Errorf("payment status RPC returned an invalid order")
	}
	return updated, nil
}

func (s *Service) reconcilePayment(ctx context.Context, order PaymentOrder) (PaymentOrder, error) {
	tx, err := s.getTransactionStatus(ctx, order.MidtransOrderID)
	if err != nil {
		var midtransErr *midtransError
		if errors.As(err, &midtransErr) && midtransErr.code == "404" && mayReleaseUncreated(order) {
			return s.releaseUncreated(ctx, order)
		}
		return PaymentOrder{}, err
	}
	return s.applyPayment(ctx, order, tx)
}

func (s *Service) releaseUncreated(ctx context.Context, order PaymentOrder) (PaymentOrder, error) {
	status, body, err := s.callRPC(ctx, "release_uncreated_qris", map[string]any{"p_order_id": order.MidtransOrderID})
	if err != nil {
		return PaymentOrder{}, err
	}
	if status < 200 || status >= 300 {
		return PaymentOrder{}, fmt.Errorf("release uncreated QRIS RPC returned HTTP %d", status)
	}
	var updated PaymentOrder
	if err := json.Unmarshal(body, &updated); err != nil || updated.ID == "" {
		return PaymentOrder{}, fmt.Errorf("release uncreated QRIS RPC returned an invalid order")
	}
	return updated, nil
}

func (s *Service) ensureCharge(ctx context.Context, order PaymentOrder) (PaymentOrder, error) {
	if order.Status != "pending" {
		return order, nil
	}
	if order.PaymentDetails != nil && len(order.PaymentDetails.Actions) > 0 && timestampAfterNow(order.QRISExpiresAt) {
		return order, nil
	}

	tx, err := s.getTransactionStatus(ctx, order.MidtransOrderID)
	if err != nil {
		var midtransErr *midtransError
		if !errors.As(err, &midtransErr) || midtransErr.code != "404" {
			return PaymentOrder{}, err
		}
		if mayReleaseUncreated(order) {
			return s.releaseUncreated(ctx, order)
		}
		if millisUntil(order.QRISExpiresAt) < 20*time.Second {
			return PaymentOrder{}, &apiError{status: http.StatusConflict, message: "Pembayaran perlu direkonsiliasi. Hubungi toko; jangan membuat pembayaran kedua."}
		}
		tx, err = s.createQRISCharge(ctx, order)
		if err != nil {
			chargeErr := err
			tx, err = s.getTransactionStatus(ctx, order.MidtransOrderID)
			if err != nil {
				return PaymentOrder{}, chargeErr
			}
		}
	}
	if err := assertTransaction(tx, order); err != nil {
		return PaymentOrder{}, err
	}
	if tx.TransactionStatus == "pending" {
		qr, err := qrURL(tx, s.baseURL())
		if err != nil {
			return PaymentOrder{}, err
		}
		if qr == "" {
			return PaymentOrder{}, fmt.Errorf("Midtrans did not return a QR image")
		}
		actionName := "generate-qr-code"
		if parsed, err := url.Parse(qr); err == nil && strings.HasPrefix(parsed.Path, "/v4/qris/") {
			actionName = "generate-qr-code-v2"
		}
		// Persist the validated/reconstructed action so later checkout attempts
		// can reuse the same pending charge without another status round trip.
		tx.Actions = []TransactionAction{{Name: actionName, Method: http.MethodGet, URL: qr}}
	}
	return s.applyPayment(ctx, order, tx)
}

func (s *Service) callRPC(ctx context.Context, function string, payload any) (int, []byte, error) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return 0, nil, err
	}
	return s.restRequest(ctx, http.MethodPost, "/rest/v1/rpc/"+url.PathEscape(function), encoded, "")
}

func (s *Service) restRequest(ctx context.Context, method, path string, payload any, prefer string) (int, []byte, error) {
	var body io.Reader
	if payload != nil {
		encoded, ok := payload.([]byte)
		if !ok {
			var err error
			encoded, err = json.Marshal(payload)
			if err != nil {
				return 0, nil, err
			}
		}
		body = strings.NewReader(string(encoded))
	}
	request, err := http.NewRequestWithContext(ctx, method, s.supabaseURL+path, body)
	if err != nil {
		return 0, nil, err
	}
	request.Header.Set("apikey", s.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+s.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if prefer != "" {
		request.Header.Set("Prefer", prefer)
	}
	response, err := s.dbClient.Do(request)
	if err != nil {
		return 0, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return response.StatusCode, nil, err
	}
	return response.StatusCode, responseBody, nil
}

func (s *Service) requireDatabase() error {
	if s.supabaseURL == "" || s.serviceRoleKey == "" {
		return fmt.Errorf("Supabase is not configured")
	}
	return nil
}

func timestampAfterNow(value *string) bool {
	parsed, err := parseTimestamp(value)
	return err == nil && parsed.After(time.Now())
}

func mayReleaseUncreated(order PaymentOrder) bool {
	if order.MidtransTransactionID != nil && *order.MidtransTransactionID != "" {
		return false
	}
	expires, err := parseTimestamp(order.QRISExpiresAt)
	return err == nil && expires.Before(time.Now().Add(-time.Minute))
}

func millisUntil(value *string) time.Duration {
	parsed, err := parseTimestamp(value)
	if err != nil {
		return -time.Second
	}
	return time.Until(parsed)
}

func parseTimestamp(value *string) (time.Time, error) {
	if value == nil || *value == "" {
		return time.Time{}, fmt.Errorf("timestamp is missing")
	}
	if parsed, err := time.Parse(time.RFC3339Nano, *value); err == nil {
		return parsed, nil
	}
	return time.ParseInLocation("2006-01-02 15:04:05", *value, time.FixedZone("WIB", 7*60*60))
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeServiceError(w http.ResponseWriter, err error) {
	var clientError *apiError
	if errors.As(err, &clientError) {
		writeJSON(w, clientError.status, map[string]string{"error": clientError.message})
		return
	}
	log.Printf("widget payment request failed: %v", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
}

func parseIntegerAmount(raw json.RawMessage) (int64, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return 0, fmt.Errorf("amount is missing")
	}
	var text string
	if raw[0] == '"' {
		if err := json.Unmarshal(raw, &text); err != nil {
			return 0, err
		}
	} else {
		text = string(raw)
	}
	value, err := strconv.ParseFloat(text, 64)
	if err != nil || value <= 0 || value > 9007199254740991 || value != float64(int64(value)) {
		return 0, fmt.Errorf("amount must be a positive whole rupiah amount")
	}
	return int64(value), nil
}
