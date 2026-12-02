package session

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"time"

	"kiva.local/api-go/internal/ratelimit"
	"kiva.local/api-go/internal/widgetauth"
)

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	jwtSecret      string
	redisURL       string
	redisToken     string
	rateLimiter    *ratelimit.Limiter
	trustedProxies []netip.Prefix
	httpClient     *http.Client
}

func NewHandler() *Handler {
	trustedProxies, invalidCIDRs := ratelimit.ParseTrustedProxyCIDRs(os.Getenv("TRUSTED_PROXY_CIDRS"))
	for _, cidr := range invalidCIDRs {
		log.Printf("ignoring invalid TRUSTED_PROXY_CIDRS entry %q", cidr)
	}
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		jwtSecret:      os.Getenv("JWT_SECRET"),
		redisURL:       strings.TrimRight(os.Getenv("UPSTASH_REDIS_REST_URL"), "/"),
		redisToken:     os.Getenv("UPSTASH_REDIS_REST_TOKEN"),
		rateLimiter:    ratelimit.New(os.Getenv("UPSTASH_REDIS_REST_URL"), os.Getenv("UPSTASH_REDIS_REST_TOKEN")),
		trustedProxies: trustedProxies,
		httpClient:     &http.Client{Timeout: 10 * time.Second},
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path == "/v1/session/renew" && r.Method == http.MethodPost {
		h.renewSession(w, r)
		return
	}
	if r.URL.Path != "/v1/session" && r.URL.Path != "/v1/session/" {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
		return
	}

	if !h.applyRateLimit(w, r) {
		return
	}

	apiKey, fingerprint, resumeToken, resumeOnly, valid := parseSessionRequest(w, r)
	if !valid {
		return
	}

	if h.jwtSecret == "" || h.supabaseURL == "" || h.serviceRoleKey == "" {
		log.Print("session endpoint requires JWT_SECRET, SUPABASE_URL, and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}

	origin := r.Header.Get("Origin")
	if origin == "" {
		origin = r.Header.Get("Referer")
	}

	tenant, found, err := h.lookupTenant(r.Context(), apiKey)
	if err != nil {
		log.Print("session tenant lookup failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	if !found {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid API key"})
		return
	}
	if tenant.IsActive == nil || !*tenant.IsActive {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Tenant is deactivated"})
		return
	}

	if len(tenant.AllowedOrigins) > 0 && origin != "" {
		originHost := strings.TrimSuffix(origin, "/")
		allowed := false
		for _, allowedOrigin := range tenant.AllowedOrigins {
			if originHost == strings.TrimSuffix(allowedOrigin, "/") {
				allowed = true
				break
			}
		}
		if !allowed {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Origin not allowed for this API key"})
			return
		}
	}

	blocked, err := h.isFingerprintBlocked(r.Context(), fingerprint)
	if err != nil {
		log.Print("session fingerprint blocklist unavailable; allowing request")
	} else if blocked {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Access denied"})
		return
	}

	if resumeToken != "" {
		resumed, found, err := h.lookupResumeSession(r.Context(), tenant.ID, sha256Hex(resumeToken))
		if err != nil {
			log.Print("session resume lookup failed")
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
			return
		}
		if found && resumed.Status != "closed" && resumed.Fingerprint == fingerprint && sameOrigin(resumed.Origin, origin) {
			h.writeSessionToken(w, tenant, resumed.ID, fingerprint, resumeToken)
			return
		}
	}
	if resumeOnly {
		writeJSON(w, http.StatusGone, map[string]string{"error": "Session could not be resumed"})
		return
	}

	sessionIDBytes := make([]byte, 32)
	if _, err := rand.Read(sessionIDBytes); err != nil {
		log.Printf("session id generation failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	sessionToken := hex.EncodeToString(sessionIDBytes)
	sessionTokenHash := sha256Hex(sessionToken)

	createdID, err := h.createSession(r.Context(), tenant.ID, sessionTokenHash, origin, r.UserAgent(), fingerprint)
	if err != nil {
		log.Print("session insert failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Failed to create session"})
		return
	}
	if createdID == "" {
		createdID = sessionTokenHash
	}

	h.writeSessionToken(w, tenant, createdID, fingerprint, sessionToken)
}

func (h *Handler) renewSession(w http.ResponseWriter, r *http.Request) {
	if !h.applyRateLimit(w, r) {
		return
	}
	if h.jwtSecret == "" || h.supabaseURL == "" || h.serviceRoleKey == "" {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	claims, status, message := widgetauth.NewAuthenticator().Authenticate(r)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	resumeTokenBytes := make([]byte, 32)
	if _, err := rand.Read(resumeTokenBytes); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	resumeToken := hex.EncodeToString(resumeTokenBytes)
	query := url.Values{}
	query.Set("id", "eq."+claims.SessionID)
	query.Set("tenant_id", "eq."+claims.TenantID)
	query.Set("fingerprint", "eq."+claims.Fingerprint)
	query.Set("status", "neq.closed")
	request, err := http.NewRequestWithContext(r.Context(), http.MethodPatch,
		h.supabaseURL+"/rest/v1/chat_sessions?"+query.Encode(),
		strings.NewReader(`{"session_token_hash":"`+sha256Hex(resumeToken)+`"}`))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	h.setSupabaseHeaders(request)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Prefer", "return=representation")
	response, err := h.httpClient.Do(request)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Sesi belum dapat diperpanjang."})
		return
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Sesi belum dapat diperpanjang."})
		return
	}
	var updated []struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&updated); err != nil || len(updated) == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Sesi tidak ditemukan."})
		return
	}
	tenant, found, err := h.lookupTenantByID(r.Context(), claims.TenantID)
	if err != nil || !found {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Profil merchant belum dapat dimuat."})
		return
	}
	h.writeSessionToken(w, tenant, claims.SessionID, claims.Fingerprint, resumeToken)
}

func (h *Handler) writeSessionToken(w http.ResponseWriter, tenant tenant, sessionID, fingerprint, resumeToken string) {
	jti, err := generateUUID()
	if err != nil {
		log.Printf("session JWT identifier generation failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	now := time.Now().UTC().Truncate(time.Second)
	expiresAt := now.Add(time.Hour)
	token, err := signJWT(jwtClaims{
		JTI:         jti,
		TenantID:    tenant.ID,
		SessionID:   sessionID,
		Fingerprint: fingerprint,
		IssuedAt:    now.Unix(),
		ExpiresAt:   expiresAt.Unix(),
	}, h.jwtSecret)
	if err != nil {
		log.Printf("session JWT signing failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"token":       token,
		"sessionId":   sessionID,
		"expiresAt":   expiresAt.Format("2006-01-02T15:04:05.000Z"),
		"resumeToken": resumeToken,
		"merchantProfile": map[string]string{
			"name":             tenant.Name,
			"privacyPolicyUrl": tenant.PrivacyPolicyURL,
			"supportEmail":     tenant.CustomerSupportEmail,
			"supportPhone":     tenant.CustomerSupportPhone,
		},
	})
}

func parseSessionRequest(w http.ResponseWriter, r *http.Request) (string, string, string, bool, bool) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var payload map[string]json.RawMessage
	if err := decoder.Decode(&payload); err != nil || payload == nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": []map[string]any{{"code": "invalid_json", "path": []string{}, "message": "Invalid JSON body"}},
		})
		return "", "", "", false, false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": []map[string]any{{"code": "invalid_json", "path": []string{}, "message": "Invalid JSON body"}},
		})
		return "", "", "", false, false
	}

	var details []map[string]any
	apiKey := parseRequiredString(payload, "apiKey", "API key is required", &details)
	fingerprint := parseRequiredString(payload, "fingerprint", "Fingerprint is required", &details)
	if len(details) > 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": details,
		})
		return "", "", "", false, false
	}
	var resumeToken string
	if raw, exists := payload["resumeToken"]; exists {
		if json.Unmarshal(raw, &resumeToken) != nil || (resumeToken != "" && (len(resumeToken) != 64 || !isHex(resumeToken))) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Resume token tidak valid."})
			return "", "", "", false, false
		}
	}
	var resumeOnly bool
	if raw, exists := payload["resumeOnly"]; exists {
		if json.Unmarshal(raw, &resumeOnly) != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter pemulihan sesi tidak valid."})
			return "", "", "", false, false
		}
	}
	return apiKey, fingerprint, resumeToken, resumeOnly, true
}

func isHex(value string) bool {
	for _, char := range value {
		if !((char >= '0' && char <= '9') || (char >= 'a' && char <= 'f')) {
			return false
		}
	}
	return true
}

func sameOrigin(stored, current string) bool {
	if stored == "" || current == "" {
		return stored == current
	}
	return strings.TrimSuffix(stored, "/") == strings.TrimSuffix(current, "/")
}

type resumableSession struct {
	ID          string `json:"id"`
	Fingerprint string `json:"fingerprint"`
	Origin      string `json:"origin"`
	Status      string `json:"status"`
}

func (h *Handler) lookupResumeSession(ctx context.Context, tenantID, tokenHash string) (resumableSession, bool, error) {
	query := url.Values{}
	query.Set("select", "id,fingerprint,origin,status")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("session_token_hash", "eq."+tokenHash)
	query.Set("limit", "1")
	endpoint := h.supabaseURL + "/rest/v1/chat_sessions?" + query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return resumableSession{}, false, err
	}
	h.setSupabaseHeaders(request)
	response, err := h.httpClient.Do(request)
	if err != nil {
		return resumableSession{}, false, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return resumableSession{}, false, fmt.Errorf("Supabase returned HTTP %d", response.StatusCode)
	}
	var sessions []resumableSession
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&sessions); err != nil {
		return resumableSession{}, false, err
	}
	if len(sessions) == 0 {
		return resumableSession{}, false, nil
	}
	return sessions[0], true, nil
}

func parseRequiredString(payload map[string]json.RawMessage, key, emptyMessage string, details *[]map[string]any) string {
	raw, ok := payload[key]
	if !ok {
		*details = append(*details, map[string]any{
			"code": "invalid_type", "expected": "string", "received": "undefined",
			"path": []string{key}, "message": "Required",
		})
		return ""
	}

	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		*details = append(*details, map[string]any{
			"code": "invalid_type", "expected": "string", "received": jsonType(raw),
			"path": []string{key}, "message": "Expected string, received " + jsonType(raw),
		})
		return ""
	}
	if value == "" {
		*details = append(*details, map[string]any{
			"code": "too_small", "minimum": 1, "type": "string", "inclusive": true,
			"exact": false, "path": []string{key}, "message": emptyMessage,
		})
	}
	return value
}

func jsonType(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "null" {
		return "null"
	}
	if strings.HasPrefix(trimmed, "\"") {
		return "string"
	}
	if strings.HasPrefix(trimmed, "{") {
		return "object"
	}
	if strings.HasPrefix(trimmed, "[") {
		return "array"
	}
	if trimmed == "true" || trimmed == "false" {
		return "boolean"
	}
	return "number"
}

func (h *Handler) applyRateLimit(w http.ResponseWriter, r *http.Request) bool {
	const limit = int64(5)
	const window = time.Minute
	scope := "session:" + ratelimit.ClientIP(r, h.trustedProxies)
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	decision, err := h.rateLimiter.Allow(ctx, scope, limit, window)
	if err != nil {
		log.Print("session rate limiter unavailable; rejecting request")
		w.Header().Set("Retry-After", "5")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "Layanan sementara tidak tersedia. Coba lagi sebentar.",
		})
		return false
	}
	ratelimit.SetHeaders(w, decision, limit)
	if !decision.Allowed {
		w.Header().Set("Retry-After", fmt.Sprintf("%d", ratelimit.RetryAfterSeconds(decision.ResetAt)))
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error": "Terlalu banyak permintaan. Tunggu sebentar.",
		})
		return false
	}
	return true
}

type tenant struct {
	ID                   string   `json:"id"`
	IsActive             *bool    `json:"is_active"`
	AllowedOrigins       []string `json:"allowed_origins"`
	Name                 string   `json:"name"`
	PrivacyPolicyURL     string   `json:"privacy_policy_url"`
	CustomerSupportEmail string   `json:"customer_support_email"`
	CustomerSupportPhone string   `json:"customer_support_phone"`
}

func (h *Handler) lookupTenant(ctx context.Context, apiKey string) (tenant, bool, error) {
	query := url.Values{}
	query.Set("select", "id,is_active,allowed_origins,name,privacy_policy_url,customer_support_email,customer_support_phone")
	query.Set("api_key_public", "eq."+apiKey)
	endpoint := h.supabaseURL + "/rest/v1/tenants?" + query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return tenant{}, false, err
	}
	h.setSupabaseHeaders(request)

	response, err := h.httpClient.Do(request)
	if err != nil {
		return tenant{}, false, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.StatusCode >= 400 && response.StatusCode < 500 {
			return tenant{}, false, nil
		}
		return tenant{}, false, fmt.Errorf("Supabase returned HTTP %d", response.StatusCode)
	}

	var tenants []tenant
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&tenants); err != nil {
		return tenant{}, false, err
	}
	if len(tenants) == 0 {
		return tenant{}, false, nil
	}
	return tenants[0], true, nil
}

func (h *Handler) lookupTenantByID(ctx context.Context, tenantID string) (tenant, bool, error) {
	query := url.Values{}
	query.Set("select", "id,is_active,allowed_origins,name,privacy_policy_url,customer_support_email,customer_support_phone")
	query.Set("id", "eq."+tenantID)
	endpoint := h.supabaseURL + "/rest/v1/tenants?" + query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return tenant{}, false, err
	}
	h.setSupabaseHeaders(request)
	response, err := h.httpClient.Do(request)
	if err != nil {
		return tenant{}, false, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return tenant{}, false, fmt.Errorf("Supabase returned HTTP %d", response.StatusCode)
	}
	var tenants []tenant
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&tenants); err != nil {
		return tenant{}, false, err
	}
	if len(tenants) == 0 {
		return tenant{}, false, nil
	}
	return tenants[0], true, nil
}

func (h *Handler) createSession(ctx context.Context, tenantID, tokenHash, origin, userAgent, fingerprint string) (string, error) {
	query := url.Values{}
	query.Set("select", "id")
	endpoint := h.supabaseURL + "/rest/v1/chat_sessions?" + query.Encode()
	payload := map[string]any{
		"tenant_id":          tenantID,
		"session_token_hash": tokenHash,
		"origin":             nullableString(origin),
		"user_agent":         nullableString(userAgent),
		"fingerprint":        fingerprint,
		"status":             "active",
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(string(body)))
	if err != nil {
		return "", err
	}
	h.setSupabaseHeaders(request)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Prefer", "return=representation")

	response, err := h.httpClient.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", fmt.Errorf("Supabase returned HTTP %d", response.StatusCode)
	}

	var created []struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&created); err != nil {
		return "", err
	}
	if len(created) == 0 {
		return "", fmt.Errorf("Supabase did not return the created session id")
	}
	return created[0].ID, nil
}

func nullableString(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func (h *Handler) setSupabaseHeaders(request *http.Request) {
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
}

func (h *Handler) isFingerprintBlocked(ctx context.Context, fingerprint string) (bool, error) {
	if h.redisURL == "" || h.redisToken == "" {
		return false, fmt.Errorf("Upstash credentials are not configured")
	}
	result, err := h.redisCommand(ctx, []any{"GET", "blocked:fp:" + fingerprint})
	if err != nil {
		return false, err
	}
	return string(result) != "null" && len(result) > 0, nil
}

func (h *Handler) redisCommand(ctx context.Context, command []any) (json.RawMessage, error) {
	body, err := json.Marshal(command)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.redisURL, strings.NewReader(string(body)))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+h.redisToken)
	request.Header.Set("Content-Type", "application/json")

	response, err := h.httpClient.Do(request)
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
		return nil, errors.New("Upstash command failed")
	}
	return envelope.Result, nil
}

type jwtClaims struct {
	JTI         string `json:"jti"`
	TenantID    string `json:"tenant_id"`
	SessionID   string `json:"session_id"`
	Fingerprint string `json:"fingerprint"`
	IssuedAt    int64  `json:"iat"`
	ExpiresAt   int64  `json:"exp"`
}

func signJWT(claims jwtClaims, secret string) (string, error) {
	header, err := json.Marshal(map[string]string{"alg": "HS256", "typ": "JWT"})
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	encodedHeader := base64.RawURLEncoding.EncodeToString(header)
	encodedPayload := base64.RawURLEncoding.EncodeToString(payload)
	unsigned := encodedHeader + "." + encodedPayload
	signature := hmac.New(sha256.New, []byte(secret))
	if _, err := signature.Write([]byte(unsigned)); err != nil {
		return "", err
	}
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(signature.Sum(nil)), nil
}

func sha256Hex(value string) string {
	hash := sha256.Sum256([]byte(value))
	return hex.EncodeToString(hash[:])
}

func generateUUID() (string, error) {
	bytes := make([]byte, 16)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	bytes[6] = (bytes[6] & 0x0f) | 0x40
	bytes[8] = (bytes[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		bytes[0:4], bytes[4:6], bytes[6:8], bytes[8:10], bytes[10:16]), nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
