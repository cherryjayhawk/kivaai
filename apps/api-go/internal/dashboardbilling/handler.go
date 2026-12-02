package dashboardbilling

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/dashboardauth"
	"kiva.local/api-go/internal/postgrest"
)

const billingPath = "/v1/dashboard/billing"

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	midtransKey    string
	production     bool
	dashboardURL   string
	redisURL       string
	redisToken     string
	dbClient       *http.Client
	paymentClient  *http.Client
	authenticator  *dashboardauth.Authenticator
}

type planConfig struct {
	ID               string
	Name             string
	PriceIDR         int
	MessageQuota     int
	AgentActionQuota int
	MaxProducts      int
	MaxDocuments     int
}

var plans = map[string]planConfig{
	"free":       {ID: "free", Name: "Free", PriceIDR: 0, MessageQuota: 100, AgentActionQuota: 50, MaxProducts: 20, MaxDocuments: 5},
	"starter":    {ID: "starter", Name: "Starter", PriceIDR: 299000, MessageQuota: 1000, AgentActionQuota: 500, MaxProducts: 100, MaxDocuments: 25},
	"pro":        {ID: "pro", Name: "Pro", PriceIDR: 899000, MessageQuota: 5000, AgentActionQuota: 2500, MaxProducts: 500, MaxDocuments: 100},
	"enterprise": {ID: "enterprise", Name: "Enterprise", PriceIDR: 2499000, MessageQuota: 25000, AgentActionQuota: 10000, MaxProducts: 2000, MaxDocuments: 500},
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		midtransKey:    os.Getenv("MIDTRANS_SERVER_KEY"),
		production:     os.Getenv("MIDTRANS_IS_PRODUCTION") == "true",
		dashboardURL:   envOrDefault("DASHBOARD_URL", "http://localhost:3000"),
		redisURL:       strings.TrimRight(os.Getenv("UPSTASH_REDIS_REST_URL"), "/"),
		redisToken:     os.Getenv("UPSTASH_REDIS_REST_TOKEN"),
		dbClient:       &http.Client{Timeout: 10 * time.Second},
		paymentClient:  &http.Client{Timeout: 15 * time.Second},
		authenticator:  dashboardauth.NewAuthenticator(),
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()

	principal, status, message := h.authenticator.Authenticate(ctx, r, dashboardauth.RequiredPermission(r.Method, r.URL.Path))
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	recorder := &responseRecorder{ResponseWriter: w, statusCode: http.StatusOK}
	w = recorder
	defer func() {
		entry, err := json.Marshal(map[string]any{
			"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
			"method":    r.Method,
			"path":      r.URL.Path,
			"tenantId":  principal.TenantID,
			"userId":    principal.UserID,
			"status":    recorder.statusCode,
		})
		if err == nil {
			log.Print(string(entry))
		}
	}()

	path := strings.TrimRight(r.URL.Path, "/")
	if path == billingPath {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			h.getBilling(w, ctx, principal.TenantID)
			return
		}
		writeNotFound(w, r)
		return
	}
	switch path {
	case billingPath + "/checkout":
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.checkout(w, r, ctx, principal.TenantID)
	case billingPath + "/cancel":
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.cancel(w, ctx, principal.TenantID)
	case billingPath + "/reactivate":
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.reactivate(w, ctx, principal.TenantID)
	default:
		writeNotFound(w, r)
	}
}

func (h *Handler) getBilling(w http.ResponseWriter, ctx context.Context, tenantID string) {
	query := url.Values{}
	query.Set("select", "plan,message_quota,agent_action_quota,messages_used,agent_actions_used,is_active")
	query.Set("id", "eq."+postgrestQuoted(tenantID))
	query.Set("limit", "1")
	status, body, err := h.request(ctx, http.MethodGet, "/rest/v1/tenants?"+query.Encode(), nil, "")
	var tenants []struct {
		Plan             string `json:"plan"`
		MessageQuota     int    `json:"message_quota"`
		AgentActionQuota int    `json:"agent_action_quota"`
		MessagesUsed     int    `json:"messages_used"`
		AgentActionsUsed int    `json:"agent_actions_used"`
		IsActive         bool   `json:"is_active"`
	}
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Informasi paket belum dapat dimuat. Coba lagi sebentar."})
		return
	}
	if json.Unmarshal(body, &tenants) != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Informasi paket belum dapat dimuat. Coba lagi sebentar."})
		return
	}
	if len(tenants) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Tenant tidak ditemukan."})
		return
	}
	tenant := tenants[0]
	if tenant.MessageQuota <= 0 || tenant.AgentActionQuota <= 0 {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Kuota paket belum tersedia. Coba lagi sebentar."})
		return
	}
	usage := h.usageCounts(ctx, tenantID, tenant.MessagesUsed, tenant.AgentActionsUsed)
	currentPlan, ok := plans[tenant.Plan]
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Konfigurasi paket tenant tidak valid."})
		return
	}

	var subscription any
	subscriptionQuery := url.Values{}
	subscriptionQuery.Set("select", "*")
	subscriptionQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	subscriptionQuery.Set("status", "eq.active")
	subscriptionQuery.Set("order", "created_at.desc")
	subscriptionQuery.Set("limit", "1")
	subStatus, subBody, subErr := h.request(ctx, http.MethodGet, "/rest/v1/subscriptions?"+subscriptionQuery.Encode(), nil, "")
	if subErr != nil || subStatus < 200 || subStatus >= 300 {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Status langganan belum dapat dimuat. Coba lagi sebentar."})
		return
	}
	var subscriptionRows []map[string]any
	if json.Unmarshal(subBody, &subscriptionRows) != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Status langganan belum dapat dimuat. Coba lagi sebentar."})
		return
	}
	if len(subscriptionRows) > 0 {
		subscription = subscriptionRows[0]
	}
	availablePlans := h.availablePlans()

	writeJSON(w, http.StatusOK, map[string]any{
		"plan": map[string]any{
			"id": currentPlan.ID, "name": currentPlan.Name, "priceIdr": currentPlan.PriceIDR,
		},
		"messages": map[string]int{
			"used": usage.messages, "quota": tenant.MessageQuota,
			"percentage": percent(usage.messages, tenant.MessageQuota),
		},
		"agentActions": map[string]int{
			"used": usage.agentActions, "quota": tenant.AgentActionQuota,
			"percentage": percent(usage.agentActions, tenant.AgentActionQuota),
		},
		"usageDegraded":  usage.degraded,
		"limits":         map[string]int{"maxProducts": currentPlan.MaxProducts, "maxDocuments": currentPlan.MaxDocuments},
		"subscription":   subscription,
		"availablePlans": availablePlans,
	})
}

func (h *Handler) availablePlans() []map[string]any {
	available := make([]map[string]any, 0, len(plans))
	for _, id := range []string{"free", "starter", "pro", "enterprise"} {
		plan := plans[id]
		available = append(available, map[string]any{
			"id": id, "name": plan.Name, "priceIdr": plan.PriceIDR,
			"messageQuota": plan.MessageQuota, "agentActionQuota": plan.AgentActionQuota,
			"maxProducts": plan.MaxProducts, "maxDocuments": plan.MaxDocuments,
			"features": []string{},
		})
	}
	return available
}

type usageCounts struct {
	messages     int
	agentActions int
	degraded     bool
}

func (h *Handler) usageCounts(ctx context.Context, tenantID string, dbMessages, dbAgentActions int) usageCounts {
	if h.redisURL != "" && h.redisToken != "" {
		month := time.Now().UTC().Format("2006-01")
		messageKey := "usage:" + tenantID + ":message:" + month
		actionKey := "usage:" + tenantID + ":agent_action:" + month
		messageCount, messageErr := h.redisCount(ctx, messageKey)
		actionCount, actionErr := h.redisCount(ctx, actionKey)
		if messageErr == nil && actionErr == nil {
			return usageCounts{messages: messageCount, agentActions: actionCount}
		}
	}
	return usageCounts{messages: dbMessages, agentActions: dbAgentActions, degraded: true}
}

func (h *Handler) redisCount(ctx context.Context, key string) (int, error) {
	result, err := h.redisCommand(ctx, []any{"GET", key})
	if err != nil || len(result) == 0 || string(result) == "null" {
		return 0, err
	}
	var number json.Number
	if json.Unmarshal(result, &number) == nil {
		value, err := number.Int64()
		return int(value), err
	}
	var text string
	if err := json.Unmarshal(result, &text); err != nil {
		return 0, err
	}
	value, err := strconv.Atoi(text)
	return value, err
}

func (h *Handler) redisCommand(ctx context.Context, command []any) (json.RawMessage, error) {
	encoded, err := json.Marshal(command)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.redisURL, bytes.NewReader(encoded))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+h.redisToken)
	request.Header.Set("Content-Type", "application/json")
	response, err := h.dbClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("Upstash returned HTTP %d", response.StatusCode)
	}
	var envelope struct {
		Result json.RawMessage `json:"result"`
		Error  string          `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&envelope); err != nil {
		return nil, err
	}
	if envelope.Error != "" {
		return nil, fmt.Errorf("Upstash command failed")
	}
	return envelope.Result, nil
}

func (h *Handler) checkout(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
	if strings.TrimSpace(h.midtransKey) == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Pembayaran belum dikonfigurasi."})
		return
	}
	body, err := decodeJSONObject(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request body tidak valid."})
		return
	}
	var planID string
	if raw, exists := body["plan"]; exists {
		_ = json.Unmarshal(raw, &planID)
	}
	plan, ok := plans[planID]
	if !ok || plan.PriceIDR <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Paket tidak valid atau gratis."})
		return
	}

	tenantQuery := url.Values{}
	tenantQuery.Set("select", "id,name,slug,plan")
	tenantQuery.Set("id", "eq."+postgrestQuoted(tenantID))
	tenantQuery.Set("limit", "1")
	status, bodyBytes, err := h.request(ctx, http.MethodGet, "/rest/v1/tenants?"+tenantQuery.Encode(), nil, "")
	var tenants []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		Slug string `json:"slug"`
		Plan string `json:"plan"`
	}
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(bodyBytes, &tenants) != nil || len(tenants) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Tenant tidak ditemukan."})
		return
	}
	tenant := tenants[0]
	if tenant.Plan == planID {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Anda sudah menggunakan paket ini."})
		return
	}
	orderID, err := newOrderID()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal menyiapkan langganan."})
		return
	}
	status, _, err = h.request(ctx, http.MethodPost, "/rest/v1/subscriptions", map[string]any{
		"tenant_id": tenantID, "plan": planID, "midtrans_subscription_id": orderID,
		"status": "pending", "expected_amount": plan.PriceIDR,
	}, "return=minimal")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal menyiapkan langganan."})
		return
	}

	snapURL := "https://app.sandbox.midtrans.com/snap/v1/transactions"
	if h.production {
		snapURL = "https://app.midtrans.com/snap/v1/transactions"
	}
	// Leave enabled_payments and payment_type unset so Snap uses its default
	// payment methods for subscriptions. Widget buyer checkout handles QRIS
	// explicitly through the Core API.
	snapBody := map[string]any{
		"transaction_details": map[string]any{"order_id": orderID, "gross_amount": plan.PriceIDR},
		"item_details": []map[string]any{{
			"id": plan.ID, "name": "Kiva " + plan.Name + " - Bulanan", "price": plan.PriceIDR, "quantity": 1,
		}},
		"customer_details": map[string]string{"first_name": tenant.Name},
		"callbacks":        map[string]string{"finish": h.dashboardURL + "/dashboard/billing?status=success"},
	}
	encoded, err := json.Marshal(snapBody)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Gagal membuat pembayaran."})
		return
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, snapURL, bytes.NewReader(encoded))
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Gagal membuat pembayaran."})
		return
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(h.midtransKey+":")))
	request.Header.Set("Accept", "application/json")
	response, err := h.paymentClient.Do(request)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Gagal membuat pembayaran."})
		return
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil || response.StatusCode < 200 || response.StatusCode >= 300 {
		log.Printf("[Billing] Midtrans Snap token request failed (HTTP %d)", response.StatusCode)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Gagal membuat pembayaran."})
		return
	}
	var snapResult struct {
		Token       string `json:"token"`
		RedirectURL string `json:"redirect_url"`
	}
	if json.Unmarshal(responseBody, &snapResult) != nil || snapResult.Token == "" || snapResult.RedirectURL == "" {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Respons pembayaran tidak valid."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"snapToken": snapResult.Token, "redirectUrl": snapResult.RedirectURL, "orderId": orderID,
	})
}

func (h *Handler) cancel(w http.ResponseWriter, ctx context.Context, tenantID string) {
	query := url.Values{}
	query.Set("select", "id,current_period_end")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("status", "eq.active")
	query.Set("order", "created_at.desc")
	query.Set("limit", "1")
	status, body, err := h.request(ctx, http.MethodGet, "/rest/v1/subscriptions?"+query.Encode(), nil, "")
	var rows []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &rows) != nil || len(rows) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Tidak ada langganan aktif."})
		return
	}
	updateQuery := url.Values{}
	updateQuery.Set("id", "eq."+postgrestQuoted(fmt.Sprint(rows[0]["id"])))
	_, _, _ = h.request(ctx, http.MethodPatch, "/rest/v1/subscriptions?"+updateQuery.Encode(), map[string]bool{"cancel_at_period_end": true}, "return=minimal")
	writeJSON(w, http.StatusOK, map[string]any{
		"message":   "Langganan akan dibatalkan pada akhir periode.",
		"periodEnd": rows[0]["current_period_end"],
	})
}

func (h *Handler) reactivate(w http.ResponseWriter, ctx context.Context, tenantID string) {
	query := url.Values{}
	query.Set("select", "id")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("cancel_at_period_end", "eq.true")
	query.Set("order", "created_at.desc")
	query.Set("limit", "1")
	status, body, err := h.request(ctx, http.MethodGet, "/rest/v1/subscriptions?"+query.Encode(), nil, "")
	var rows []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &rows) != nil || len(rows) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Tidak ada langganan yang dibatalkan."})
		return
	}
	updateQuery := url.Values{}
	updateQuery.Set("id", "eq."+postgrestQuoted(fmt.Sprint(rows[0]["id"])))
	_, _, _ = h.request(ctx, http.MethodPatch, "/rest/v1/subscriptions?"+updateQuery.Encode(), map[string]bool{"cancel_at_period_end": false}, "return=minimal")
	writeJSON(w, http.StatusOK, map[string]string{"message": "Langganan berhasil diaktifkan kembali."})
}

func (h *Handler) request(ctx context.Context, method, path string, payload any, prefer string) (int, []byte, error) {
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, err
		}
		body = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, h.supabaseURL+path, body)
	if err != nil {
		return 0, nil, err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if prefer != "" {
		request.Header.Set("Prefer", prefer)
	}
	response, err := h.dbClient.Do(request)
	if err != nil {
		return 0, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	return response.StatusCode, responseBody, err
}

func decodeJSONObject(w http.ResponseWriter, r *http.Request) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var body map[string]json.RawMessage
	if err := decoder.Decode(&body); err != nil || body == nil {
		return nil, fmt.Errorf("invalid JSON object")
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return nil, fmt.Errorf("invalid trailing JSON")
	}
	return body, nil
}

func percent(used, quota int) int {
	if quota <= 0 {
		return 0
	}
	return int(math.Round(float64(used) / float64(quota) * 100))
}

func newOrderID() (string, error) {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", err
	}
	value[6] = (value[6] & 0x0f) | 0x40
	value[8] = (value[8] & 0x3f) | 0x80
	encoded := hex.EncodeToString(value[:])
	return "SUB-" + encoded[:8] + "-" + encoded[8:12] + "-" + encoded[12:16] + "-" + encoded[16:20] + "-" + encoded[20:], nil
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
}

func envOrDefault(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

type responseRecorder struct {
	http.ResponseWriter
	statusCode int
}

func (w *responseRecorder) WriteHeader(status int) {
	w.statusCode = status
	w.ResponseWriter.WriteHeader(status)
}

func (w *responseRecorder) Write(body []byte) (int, error) {
	return w.ResponseWriter.Write(body)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeNotFound(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusNotFound, map[string]string{
		"error":   "Not Found",
		"message": "Route " + r.Method + " " + r.URL.Path + " not found",
	})
}
