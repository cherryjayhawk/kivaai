package widgetpayment

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type saasSubscription struct {
	Plan           string          `json:"plan"`
	ExpectedAmount json.RawMessage `json:"expected_amount"`
}

type saasPlan struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	PriceIDR         int64  `json:"priceIdr"`
	MessageQuota     int    `json:"messageQuota"`
	AgentActionQuota int    `json:"agentActionQuota"`
	MaxProducts      int    `json:"maxProducts"`
	MaxDocuments     int    `json:"maxDocuments"`
}

var saasPlans = map[string]saasPlan{
	"free":       {ID: "free", Name: "Free", PriceIDR: 0, MessageQuota: 100, AgentActionQuota: 50, MaxProducts: 20, MaxDocuments: 5},
	"starter":    {ID: "starter", Name: "Starter", PriceIDR: 299000, MessageQuota: 1000, AgentActionQuota: 500, MaxProducts: 100, MaxDocuments: 25},
	"pro":        {ID: "pro", Name: "Pro", PriceIDR: 899000, MessageQuota: 5000, AgentActionQuota: 2500, MaxProducts: 500, MaxDocuments: 100},
	"enterprise": {ID: "enterprise", Name: "Enterprise", PriceIDR: 2499000, MessageQuota: 25000, AgentActionQuota: 10000, MaxProducts: 2000, MaxDocuments: 500},
}

func (s *Service) SaaSWebhookHandler() http.Handler {
	return http.HandlerFunc(s.handleSaaSWebhook)
}

func (s *Service) handleSaaSWebhook(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/v1/webhooks/midtrans/saas" {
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
		log.Print("Midtrans SaaS webhook requires MIDTRANS_SERVER_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	if !verifyMidtransNotification(*notification.OrderID, *notification.StatusCode, *notification.GrossAmount, *notification.Signature, s.midtransKey) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Invalid signature"})
		return
	}
	if err := s.requireDatabase(); err != nil {
		log.Print("Midtrans SaaS webhook requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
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
	subscription, err := s.getSaaSSubscription(ctx, *notification.OrderID)
	if err != nil {
		var clientError *apiError
		if errors.As(err, &clientError) && clientError.status == http.StatusNotFound {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Subscription not found"})
			return
		}
		log.Printf("Midtrans SaaS webhook subscription lookup failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	expectedAmount, err := parseOrderAmount(subscription.ExpectedAmount)
	if err != nil || expectedAmount <= 0 || notifiedAmount != expectedAmount {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "Subscription amount mismatch; reconcile legacy payments manually",
		})
		return
	}
	plan, ok := saasPlans[subscription.Plan]
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Unknown subscription plan"})
		return
	}

	// The notification signature omits transaction state; use Midtrans status as the source of truth.
	transaction, err := s.getTransactionStatus(ctx, *notification.OrderID)
	if err != nil {
		log.Printf("Midtrans SaaS webhook status lookup failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	transactionAmount, err := strconv.ParseFloat(transaction.GrossAmount, 64)
	if err != nil || transaction.OrderID != *notification.OrderID || transactionAmount != expectedAmount ||
		(transaction.Currency != "" && transaction.Currency != "IDR") {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Subscription amount mismatch"})
		return
	}
	status, _, err := s.callRPC(ctx, "apply_saas_payment", map[string]any{
		"p_order_id":    *notification.OrderID,
		"p_transaction": transaction,
		"p_plan":        plan,
	})
	if err != nil || status < 200 || status >= 300 {
		log.Printf("Midtrans SaaS webhook payment update failed: %v (HTTP %d)", err, status)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Subscription payment could not be applied"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"message": "OK"})
}

func (s *Service) getSaaSSubscription(ctx context.Context, orderID string) (saasSubscription, error) {
	if !validMidtransOrderID(orderID, "SUB-") {
		return saasSubscription{}, &apiError{status: http.StatusNotFound, message: "Subscription not found"}
	}
	query := url.Values{}
	query.Set("select", "plan,expected_amount")
	query.Set("midtrans_subscription_id", "eq."+orderID)
	query.Set("limit", "1")
	status, body, err := s.restRequest(ctx, http.MethodGet, "/rest/v1/subscriptions?"+query.Encode(), nil, "")
	if err != nil {
		return saasSubscription{}, err
	}
	if status < 200 || status >= 300 {
		return saasSubscription{}, fmt.Errorf("subscription query returned HTTP %d", status)
	}
	var subscriptions []saasSubscription
	if err := json.Unmarshal(body, &subscriptions); err != nil {
		return saasSubscription{}, err
	}
	if len(subscriptions) == 0 {
		return saasSubscription{}, &apiError{status: http.StatusNotFound, message: "Subscription not found"}
	}
	return subscriptions[0], nil
}
