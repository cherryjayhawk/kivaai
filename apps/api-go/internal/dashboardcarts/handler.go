package dashboardcarts

import (
	"bytes"
	"context"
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

const cartsPath = "/v1/dashboard/carts"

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

	path := strings.TrimRight(r.URL.Path, "/")
	if path == cartsPath+"/abandoned" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		h.listAbandoned(w, r, ctx, principal.TenantID)
		return
	}
	if !strings.HasPrefix(path, cartsPath+"/") {
		writeNotFound(w, r)
		return
	}
	parts := strings.Split(strings.TrimPrefix(path, cartsPath+"/"), "/")
	if len(parts) != 2 || parts[0] == "" || parts[1] != "remind" || r.Method != http.MethodPost {
		writeNotFound(w, r)
		return
	}
	h.remind(w, ctx, principal.TenantID, parts[0])
}

func (h *Handler) listAbandoned(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
	page, err := parseQueryInt(r.URL.Query().Get("page"), 1)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter halaman tidak valid."})
		return
	}
	limit, err := parseQueryInt(r.URL.Query().Get("limit"), 20)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter limit tidak valid."})
		return
	}
	if page < 1 || limit < 1 || page > 100000000 || limit > 10000 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter pagination tidak valid."})
		return
	}
	maxInt := int(^uint(0) >> 1)
	if page-1 > maxInt/limit {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter pagination tidak valid."})
		return
	}
	offset := (page - 1) * limit
	if offset > maxInt-(limit-1) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter pagination tidak valid."})
		return
	}

	query := url.Values{}
	query.Set("select", "id,session_id,items,updated_at,status,contact:contacts(id,name,email,phone)")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("status", "eq.active")
	query.Set("updated_at", "lt."+time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano))
	query.Set("items", "not.eq.[]")
	query.Set("order", "updated_at.desc")
	status, body, headers, err := h.request(ctx, http.MethodGet, "/rest/v1/carts?"+query.Encode(), nil, "count=exact", fmt.Sprintf("%d-%d", offset, offset+limit-1))
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil keranjang."})
		return
	}
	var carts []map[string]any
	if json.Unmarshal(body, &carts) != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil keranjang."})
		return
	}
	for _, cart := range carts {
		items, _ := cart["items"].([]any)
		total, itemCount := 0.0, 0.0
		for _, value := range items {
			item, _ := value.(map[string]any)
			price := 0.0
			if value, ok := item["price"]; ok && jsTruthy(value) {
				price = jsNumber(value)
			}
			quantity := 1.0
			if value, ok := item["quantity"]; ok && jsTruthy(value) {
				quantity = jsNumber(value)
			}
			total += price * quantity
			itemCount += quantity
		}
		contact, _ := cart["contact"].(map[string]any)
		cart["total"] = jsonNumberOrNull(total)
		cart["itemCount"] = jsonNumberOrNull(itemCount)
		cart["hasPhone"] = jsTruthy(contact["phone"])
	}
	totalCount := contentRangeTotal(headers.Get("Content-Range"))
	totalPages := 0
	if totalCount > 0 {
		totalPages = int(math.Ceil(float64(totalCount) / float64(limit)))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"carts": carts,
		"pagination": map[string]int{
			"page": page, "limit": limit, "total": totalCount, "totalPages": totalPages,
		},
	})
}

func (h *Handler) remind(w http.ResponseWriter, ctx context.Context, tenantID, cartID string) {
	query := url.Values{}
	query.Set("select", "id,session_id,items,contact:contacts(id,name,phone)")
	query.Set("id", "eq."+postgrestQuoted(cartID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/carts?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Keranjang tidak ditemukan."})
		return
	}
	var carts []map[string]any
	if json.Unmarshal(body, &carts) != nil || len(carts) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Keranjang tidak ditemukan."})
		return
	}
	cart := carts[0]
	contact, _ := cart["contact"].(map[string]any)
	phone := contact["phone"]
	if !jsTruthy(phone) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Kontak tidak memiliki nomor telepon."})
		return
	}
	phoneText := fmt.Sprint(phone)
	items, _ := cart["items"].([]any)
	metadata := map[string]any{
		"cart_id":       cartID,
		"contact_phone": phone,
		"contact_name":  contact["name"],
		"item_count":    len(items),
		"triggered_at":  time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
	}
	payload := map[string]any{
		"tenant_id":     tenantID,
		"session_id":    cart["session_id"],
		"resource_type": "cart_reminder",
		"quantity":      1,
		"metadata":      metadata,
	}
	// The current endpoint only records reminder intent; logging failures do not block the response.
	_, _, _, _ = h.request(ctx, http.MethodPost, "/rest/v1/usage_logs", payload, "return=minimal", "")
	log.Printf("[CartReminder] reminder triggered cart=%s", cartID)
	writeJSON(w, http.StatusOK, map[string]any{
		"message":     "Reminder dijadwalkan ke " + phoneText + ".",
		"phone":       phone,
		"contactName": contact["name"],
	})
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

func parseQueryInt(value string, fallback int) (int, error) {
	if value == "" {
		return fallback, nil
	}
	return strconv.Atoi(value)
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

func jsTruthy(value any) bool {
	if value == nil {
		return false
	}
	switch typed := value.(type) {
	case bool:
		return typed
	case float64:
		return typed != 0 && !math.IsNaN(typed)
	case string:
		return typed != ""
	default:
		return true
	}
}

func jsNumber(value any) float64 {
	switch typed := value.(type) {
	case float64:
		return typed
	case json.Number:
		parsed, err := typed.Float64()
		if err != nil {
			return math.NaN()
		}
		return parsed
	case string:
		parsed, err := strconv.ParseFloat(typed, 64)
		if err != nil {
			return math.NaN()
		}
		return parsed
	case bool:
		if typed {
			return 1
		}
	}
	return math.NaN()
}

func jsonNumberOrNull(value float64) any {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return nil
	}
	return value
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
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
