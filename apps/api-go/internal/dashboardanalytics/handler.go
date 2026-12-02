package dashboardanalytics

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/dashboardauth"
	"kiva.local/api-go/internal/postgrest"
)

const analyticsPath = "/v1/dashboard/analytics/overview"

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	client         *http.Client
	authenticator  *dashboardauth.Authenticator
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		client:         &http.Client{Timeout: 15 * time.Second},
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

	if strings.TrimRight(r.URL.Path, "/") != analyticsPath || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		writeNotFound(w, r)
		return
	}
	h.overview(w, ctx, principal.TenantID)
}

func (h *Handler) overview(w http.ResponseWriter, ctx context.Context, tenantID string) {
	now := time.Now()
	year, month, day := now.Date()
	startOfDay := time.Date(year, month, day, 0, 0, 0, 0, now.Location())
	startOfWeek := startOfDay.AddDate(0, 0, -int(startOfDay.Weekday()))

	type result struct {
		key       string
		count     int
		tenant    map[string]any
		breakdown []map[string]any
		err       error
	}
	results := make(chan result, 5)
	go func() {
		count, err := h.countRows(ctx, "contacts", "", tenantID, "")
		results <- result{key: "totalContacts", count: count, err: err}
	}()
	go func() {
		count, err := h.countRows(ctx, "contacts", "first_seen", tenantID, startOfWeek.UTC().Format(time.RFC3339Nano))
		results <- result{key: "newContactsThisWeek", count: count, err: err}
	}()
	go func() {
		count, err := h.countRows(ctx, "chat_sessions", "created_at", tenantID, startOfDay.UTC().Format(time.RFC3339Nano))
		results <- result{key: "conversationsToday", count: count, err: err}
	}()
	go func() {
		tenant, err := h.tenantQuota(ctx, tenantID)
		results <- result{key: "tenant", tenant: tenant, err: err}
	}()
	go func() {
		breakdown, err := h.contactStatusCounts(ctx, tenantID)
		results <- result{key: "statusBreakdown", breakdown: breakdown, err: err}
	}()

	values := make(map[string]result, 5)
	for range 5 {
		item := <-results
		if item.err != nil {
			log.Printf("dashboard overview query %s failed: %v", item.key, item.err)
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Data ringkasan belum dapat dimuat. Coba lagi sebentar."})
			return
		}
		values[item.key] = item
	}
	tenant := values["tenant"].tenant
	statusBreakdown := values["statusBreakdown"].breakdown
	writeJSON(w, http.StatusOK, map[string]any{
		"overview": map[string]any{
			"totalContacts":       values["totalContacts"].count,
			"newContactsThisWeek": values["newContactsThisWeek"].count,
			"conversationsToday":  values["conversationsToday"].count,
			"messagesUsed":        tenant["messages_used"],
			"messageQuota":        tenant["message_quota"],
			"plan":                tenant["plan"],
			"statusBreakdown":     statusBreakdown,
		},
	})
}

func (h *Handler) countRows(ctx context.Context, table, dateColumn, tenantID, createdAfter string) (int, error) {
	query := url.Values{}
	query.Set("select", "id")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	if createdAfter != "" {
		query.Set(dateColumn, "gte."+createdAfter)
	}
	status, _, headers, err := h.request(ctx, http.MethodHead, "/rest/v1/"+table+"?"+query.Encode(), nil, "count=exact", "0-0")
	if err != nil {
		return 0, fmt.Errorf("count request failed: %w", err)
	}
	if status < 200 || status >= 300 {
		return 0, fmt.Errorf("count request returned HTTP %d", status)
	}
	_, totalText, totalFound := strings.Cut(headers.Get("Content-Range"), "/")
	if !totalFound || totalText == "" || totalText == "*" {
		return 0, fmt.Errorf("count response did not include an exact total")
	}
	total, err := strconv.Atoi(totalText)
	if err != nil || total < 0 {
		return 0, fmt.Errorf("count response included an invalid total")
	}
	return total, nil
}

func (h *Handler) tenantQuota(ctx context.Context, tenantID string) (map[string]any, error) {
	query := url.Values{}
	query.Set("select", "messages_used,message_quota,plan")
	query.Set("id", "eq."+postgrestQuoted(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/tenants?"+query.Encode(), nil, "", "")
	if err != nil {
		return nil, fmt.Errorf("tenant usage request failed: %w", err)
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("tenant usage request returned HTTP %d", status)
	}
	var tenants []map[string]any
	if err := json.Unmarshal(body, &tenants); err != nil {
		return nil, fmt.Errorf("tenant usage response was invalid: %w", err)
	}
	if len(tenants) == 0 {
		return nil, fmt.Errorf("tenant usage lookup returned no valid row")
	}
	return tenants[0], nil
}

func (h *Handler) contactStatusCounts(ctx context.Context, tenantID string) ([]map[string]any, error) {
	status, body, _, err := h.request(ctx, http.MethodPost, "/rest/v1/rpc/get_contact_status_counts", map[string]string{
		"p_tenant_id": tenantID,
	}, "", "")
	if err != nil {
		return nil, fmt.Errorf("contact status breakdown request failed: %w", err)
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("contact status breakdown request returned HTTP %d", status)
	}
	var breakdown []map[string]any
	if err := json.Unmarshal(body, &breakdown); err != nil {
		return nil, fmt.Errorf("contact status breakdown response was invalid: %w", err)
	}
	if breakdown == nil {
		breakdown = []map[string]any{}
	}
	return breakdown, nil
}

func (h *Handler) request(ctx context.Context, method, path string, payload any, prefer, rangeValue string) (int, []byte, http.Header, error) {
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, nil, err
		}
		body = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, h.supabaseURL+path, body)
	if err != nil {
		return 0, nil, nil, err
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
	if rangeValue != "" {
		request.Header.Set("Range-Unit", "items")
		request.Header.Set("Range", rangeValue)
	}
	response, err := h.client.Do(request)
	if err != nil {
		return 0, nil, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	return response.StatusCode, responseBody, response.Header.Clone(), err
}

func contentRangeTotal(value string) int {
	_, total, found := strings.Cut(value, "/")
	if !found || total == "*" {
		return 0
	}
	parsed, err := strconv.Atoi(total)
	if err != nil || parsed < 0 {
		return 0
	}
	return parsed
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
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
