package widgetpayment

import (
	"context"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type midtransNotification struct {
	OrderID     *string `json:"order_id"`
	StatusCode  *string `json:"status_code"`
	GrossAmount *string `json:"gross_amount"`
	Signature   *string `json:"signature_key"`
}

func (s *Service) ClientWebhookHandler() http.Handler {
	return http.HandlerFunc(s.handleClientWebhook)
}

func (s *Service) handleClientWebhook(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/v1/webhooks/midtrans/client" {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
		return
	}

	notification, valid := parseMidtransNotification(w, r)
	if !valid {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid notification"})
		return
	}
	if strings.TrimSpace(s.midtransKey) == "" {
		log.Print("Midtrans webhook requires MIDTRANS_SERVER_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	if !verifyMidtransNotification(*notification.OrderID, *notification.StatusCode, *notification.GrossAmount, *notification.Signature, s.midtransKey) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Invalid signature"})
		return
	}
	if err := s.requireDatabase(); err != nil {
		log.Print("Midtrans webhook requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}

	notifiedAmount, err := strconv.ParseFloat(*notification.GrossAmount, 64)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid notification"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	order, err := s.getWebhookOrder(ctx, *notification.OrderID)
	if err != nil {
		var clientError *apiError
		if errors.As(err, &clientError) && clientError.status == http.StatusNotFound {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Order not found"})
			return
		}
		log.Printf("Midtrans webhook order lookup failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	orderAmount, err := parseOrderAmount(order.Amount)
	if err != nil || notifiedAmount != orderAmount {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Payment amount mismatch"})
		return
	}

	// Notification signatures do not cover transaction_status; fetch the authoritative state.
	transaction, err := s.getTransactionStatus(ctx, *notification.OrderID)
	if err != nil {
		log.Printf("Midtrans webhook status lookup failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	updated, err := s.applyPayment(ctx, order, transaction)
	if err != nil {
		log.Printf("Midtrans webhook payment update failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	go func(order PaymentOrder) {
		emailCtx, emailCancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer emailCancel()
		s.sendReceiptEmail(emailCtx, order)
	}(updated)
	writeJSON(w, http.StatusOK, map[string]string{"message": "OK"})
}

func parseMidtransNotification(w http.ResponseWriter, r *http.Request) (midtransNotification, bool) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var notification midtransNotification
	if err := decoder.Decode(&notification); err != nil {
		return midtransNotification{}, false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return midtransNotification{}, false
	}
	if notification.OrderID == nil || notification.StatusCode == nil || notification.GrossAmount == nil || notification.Signature == nil {
		return midtransNotification{}, false
	}
	if utf8.RuneCountInString(*notification.OrderID) < 1 || utf8.RuneCountInString(*notification.OrderID) > 100 ||
		!midtransAmountPattern.MatchString(*notification.GrossAmount) ||
		len(*notification.Signature) != 128 || !isHexSignature(*notification.Signature) {
		return midtransNotification{}, false
	}
	return notification, true
}

func verifyMidtransNotification(orderID, statusCode, grossAmount, signature, serverKey string) bool {
	provided, err := hex.DecodeString(signature)
	if err != nil || len(provided) != sha512.Size {
		return false
	}
	computed := sha512.Sum512([]byte(orderID + statusCode + grossAmount + serverKey))
	return subtle.ConstantTimeCompare(provided, computed[:]) == 1
}

func isHexSignature(value string) bool {
	_, err := hex.DecodeString(value)
	return err == nil
}

func (s *Service) getWebhookOrder(ctx context.Context, orderID string) (PaymentOrder, error) {
	if !validMidtransOrderID(orderID, "ORD-") {
		return PaymentOrder{}, &apiError{status: http.StatusNotFound, message: "Order not found"}
	}
	query := url.Values{}
	query.Set("select", "*")
	query.Set("midtrans_order_id", "eq."+orderID)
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
		return PaymentOrder{}, &apiError{status: http.StatusNotFound, message: "Order not found"}
	}
	return orders[0], nil
}

func parseOrderAmount(raw json.RawMessage) (float64, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return 0, fmt.Errorf("order amount is missing")
	}
	value := string(raw)
	if raw[0] == '"' {
		if err := json.Unmarshal(raw, &value); err != nil {
			return 0, err
		}
	}
	amount, err := strconv.ParseFloat(value, 64)
	if err != nil {
		return 0, err
	}
	return amount, nil
}
