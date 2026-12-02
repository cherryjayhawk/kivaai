package dashboardsettings

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"math"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/biteship"
	"kiva.local/api-go/internal/dashboardauth"
	"kiva.local/api-go/internal/postgrest"
)

const settingsPath = "/v1/dashboard/settings"

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	client         *http.Client
	authenticator  *dashboardauth.Authenticator
	biteship       *biteship.Client
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		client:         &http.Client{Timeout: 15 * time.Second},
		authenticator:  dashboardauth.NewAuthenticator(),
		biteship:       biteship.NewClient(),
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
	if path == settingsPath {
		switch r.Method {
		case http.MethodGet, http.MethodHead:
			h.getSettings(w, ctx, principal.TenantID)
		case http.MethodPatch:
			h.updateSettings(w, r, ctx, principal.TenantID)
		default:
			writeNotFound(w, r)
		}
		return
	}
	if path == settingsPath+"/shipping-areas" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeNotFound(w, r)
			return
		}
		h.searchShippingAreas(w, r, ctx)
		return
	}

	switch path {
	case settingsPath + "/rotate-key":
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.rotateAPIKey(w, ctx, principal.TenantID)
	case settingsPath + "/webhook-logs":
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeNotFound(w, r)
			return
		}
		h.webhookLogs(w, r, ctx, principal.TenantID)
	default:
		writeNotFound(w, r)
	}
}

func (h *Handler) getSettings(w http.ResponseWriter, ctx context.Context, tenantID string) {
	query := url.Values{}
	query.Set("select", "id,name,slug,api_key_public,allowed_origins,privacy_policy_url,customer_support_email,customer_support_phone,shipping_origin_contact_name,shipping_origin_contact_phone,shipping_origin_address,shipping_origin_subdistrict,shipping_origin_area_id,shipping_origin_district,shipping_origin_city,shipping_origin_province,shipping_origin_postal_code,shipping_origin_note,plan,is_active,created_at,updated_at")
	query.Set("id", "eq."+postgrestQuoted(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/tenants?"+query.Encode(), nil, "", "")
	var tenants []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &tenants) != nil || len(tenants) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Tenant tidak ditemukan."})
		return
	}

	tenant := tenants[0]
	apiKey, _ := tenant["api_key_public"].(string)
	if apiKey == "" {
		tenant["api_key_masked"] = nil
	} else {
		prefix := apiKey
		if len(prefix) > 10 {
			prefix = prefix[:10]
		}
		suffix := apiKey
		if len(suffix) > 4 {
			suffix = suffix[len(suffix)-4:]
		}
		tenant["api_key_masked"] = prefix + "..." + suffix
	}
	writeJSON(w, http.StatusOK, map[string]any{"tenant": tenant})
}

func (h *Handler) updateSettings(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
	body, err := decodeJSONObject(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request body tidak valid."})
		return
	}

	updates := map[string]any{"updated_at": time.Now().UTC().Format("2006-01-02T15:04:05.000Z")}
	for _, field := range []string{
		"name", "allowed_origins", "shipping_origin_contact_name", "shipping_origin_contact_phone",
		"shipping_origin_address", "shipping_origin_subdistrict", "shipping_origin_area_id",
		"shipping_origin_district", "shipping_origin_city", "shipping_origin_province",
		"shipping_origin_postal_code", "shipping_origin_note", "privacy_policy_url",
		"customer_support_email", "customer_support_phone",
	} {
		if raw, exists := body[field]; exists {
			if strings.HasPrefix(field, "shipping_origin_") || field == "privacy_policy_url" || field == "customer_support_email" || field == "customer_support_phone" {
				value, err := decodeOptionalString(raw)
				if err != nil || len([]rune(value)) > 500 {
					message := "Data alamat asal toko tidak valid."
					if field == "privacy_policy_url" {
						message = "Tautan kebijakan privasi tidak valid."
					} else if field == "customer_support_email" {
						message = "Email layanan pelanggan tidak valid."
					} else if field == "customer_support_phone" {
						message = "Nomor layanan pelanggan tidak valid."
					}
					writeJSON(w, http.StatusBadRequest, map[string]string{"error": message})
					return
				}
				if value == "" {
					updates[field] = nil
				} else {
					updates[field] = value
				}
			} else {
				updates[field] = raw
			}
		}
	}
	if raw, exists := body["privacy_policy_url"]; exists {
		value, _ := decodeOptionalString(raw)
		if value != "" {
			parsed, err := url.ParseRequestURI(value)
			if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Tautan kebijakan privasi harus berupa URL HTTPS yang valid."})
				return
			}
			updates["privacy_policy_url"] = parsed.String()
		}
	}
	if raw, exists := body["customer_support_email"]; exists {
		value, _ := decodeOptionalString(raw)
		if value != "" {
			address, err := mail.ParseAddress(value)
			if err != nil || address.Address != value {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Email layanan pelanggan tidak valid."})
				return
			}
		}
	}
	if raw, exists := body["customer_support_phone"]; exists {
		value, _ := decodeOptionalString(raw)
		if value != "" && !validSupportPhone(value) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Nomor layanan pelanggan tidak valid."})
			return
		}
	}
	if raw, exists := body["shipping_origin_area_id"]; exists {
		value, _ := decodeOptionalString(raw)
		if value != "" && !biteship.ValidAreaID(value) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Pilih area asal dari hasil pencarian Biteship."})
			return
		}
	}
	if raw, exists := body["shipping_origin_postal_code"]; exists {
		value, err := decodeOptionalString(raw)
		if err != nil || (value != "" && (len(value) != 5 || !allDigits(value))) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Kode pos asal harus terdiri dari 5 angka."})
			return
		}
		updates["shipping_origin_postal_code"] = value
	}
	if raw, exists := body["shipping_flat_rate_idr"]; exists {
		var amount json.Number
		if json.Unmarshal(raw, &amount) != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Ongkir harus berupa angka Rupiah bulat."})
			return
		}
		fee, err := strconv.ParseInt(amount.String(), 10, 64)
		if err != nil || fee < 0 || fee > 10000000 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Ongkir harus antara Rp0 dan Rp10.000.000."})
			return
		}
		updates["shipping_flat_rate_idr"] = fee
	}
	query := url.Values{}
	query.Set("id", "eq."+postgrestQuoted(tenantID))
	query.Set("select", "id,name,slug,allowed_origins,privacy_policy_url,customer_support_email,customer_support_phone,shipping_origin_contact_name,shipping_origin_contact_phone,shipping_origin_address,shipping_origin_subdistrict,shipping_origin_area_id,shipping_origin_district,shipping_origin_city,shipping_origin_province,shipping_origin_postal_code,shipping_origin_note,updated_at")
	status, responseBody, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/tenants?"+query.Encode(), updates, "return=representation", "")
	var tenants []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(responseBody, &tenants) != nil || len(tenants) == 0 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal menyimpan pengaturan."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tenant": tenants[0]})
}

func (h *Handler) searchShippingAreas(w http.ResponseWriter, r *http.Request, ctx context.Context) {
	query := strings.TrimSpace(r.URL.Query().Get("query"))
	if len([]rune(query)) < 3 || len([]rune(query)) > 100 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Masukkan minimal 3 karakter untuk mencari area."})
		return
	}
	areas, err := h.biteship.SearchAreas(ctx, query)
	if err != nil {
		log.Printf("Biteship dashboard area search failed: %v", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Area asal belum dapat dicari. Coba lagi."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"areas": areas})
}

func decodeOptionalString(raw json.RawMessage) (string, error) {
	if string(raw) == "null" {
		return "", nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", err
	}
	return strings.TrimSpace(value), nil
}

func allDigits(value string) bool {
	for _, r := range value {
		if r < '0' || r > '9' {
			return false
		}
	}
	return value != ""
}

func (h *Handler) rotateAPIKey(w http.ResponseWriter, ctx context.Context, tenantID string) {
	lookup := url.Values{}
	lookup.Set("select", "api_key_public")
	lookup.Set("id", "eq."+postgrestQuoted(tenantID))
	lookup.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/tenants?"+lookup.Encode(), nil, "", "")
	var tenants []struct {
		APIKeyPublic *string `json:"api_key_public"`
	}
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &tenants) != nil || len(tenants) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Tenant tidak ditemukan."})
		return
	}
	var randomBytes [24]byte
	if _, err := rand.Read(randomBytes[:]); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal merotasi API key."})
		return
	}
	newKey := "pk_live_" + hex.EncodeToString(randomBytes[:])
	query := url.Values{}
	query.Set("id", "eq."+postgrestQuoted(tenantID))
	updateStatus, _, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/tenants?"+query.Encode(), map[string]string{
		"api_key_public": newKey,
		"updated_at":     time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
	}, "return=minimal", "")
	if err != nil || updateStatus < 200 || updateStatus >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal merotasi API key."})
		return
	}
	// The original endpoint treats audit logging as best effort.
	oldPrefix := ""
	if tenants[0].APIKeyPublic != nil {
		oldPrefix = keyPrefix(*tenants[0].APIKeyPublic)
	}
	_, _, _, _ = h.request(ctx, http.MethodPost, "/rest/v1/usage_logs", map[string]any{
		"tenant_id":     tenantID,
		"resource_type": "api_key_rotation",
		"quantity":      1,
		"metadata": map[string]string{
			"old_key_prefix": oldPrefix,
			"new_key_prefix": keyPrefix(newKey),
		},
	}, "return=minimal", "")
	writeJSON(w, http.StatusOK, map[string]any{
		"oldKey":  tenants[0].APIKeyPublic,
		"newKey":  newKey,
		"message": "API key berhasil dirotasi. Key lama masih aktif selama 1 jam.",
	})
}

func (h *Handler) webhookLogs(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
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
	query.Set("select", "id,resource_type,quantity,cost_idr,metadata,created_at")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("order", "created_at.desc")
	if logType := r.URL.Query().Get("type"); logType != "" {
		query.Set("resource_type", "eq."+postgrestQuoted(logType))
	}
	status, body, headers, err := h.request(ctx, http.MethodGet, "/rest/v1/usage_logs?"+query.Encode(), nil, "count=exact", strconv.Itoa(offset)+"-"+strconv.Itoa(offset+limit-1))
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil log."})
		return
	}
	var logs []any
	if json.Unmarshal(body, &logs) != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil log."})
		return
	}
	total := contentRangeTotal(headers.Get("Content-Range"))
	totalPages := 0
	if total > 0 {
		totalPages = int(math.Ceil(float64(total) / float64(limit)))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"logs": logs,
		"pagination": map[string]int{
			"page": page, "limit": limit, "total": total, "totalPages": totalPages,
		},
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

func decodeJSONObject(w http.ResponseWriter, r *http.Request) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var body map[string]json.RawMessage
	if err := decoder.Decode(&body); err != nil || body == nil {
		return nil, io.ErrUnexpectedEOF
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return nil, io.ErrUnexpectedEOF
	}
	return body, nil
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

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
}

func keyPrefix(value string) string {
	if len(value) > 10 {
		return value[:10]
	}
	return value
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

func validSupportPhone(value string) bool {
	digits := 0
	for _, char := range value {
		switch {
		case char >= '0' && char <= '9':
			digits++
		case char == '+' || char == '-' || char == '(' || char == ')' || char == ' ':
		default:
			return false
		}
	}
	return digits >= 7 && len([]rune(value)) <= 30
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
