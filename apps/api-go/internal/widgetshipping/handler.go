package widgetshipping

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
	"strings"
	"time"

	"kiva.local/api-go/internal/biteship"
	"kiva.local/api-go/internal/postgrest"
	"kiva.local/api-go/internal/ratelimit"
	"kiva.local/api-go/internal/widgetauth"
)

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	client         *http.Client
	authenticator  *widgetauth.Authenticator
	biteship       *biteship.Client
	rateLimiter    *ratelimit.Limiter
}

type cartRow struct {
	ID string `json:"id"`
}

type tenantOrigin struct {
	AreaID       string `json:"shipping_origin_area_id"`
	PostalCode   string `json:"shipping_origin_postal_code"`
	ContactName  string `json:"shipping_origin_contact_name"`
	ContactPhone string `json:"shipping_origin_contact_phone"`
	Address      string `json:"shipping_origin_address"`
	Subdistrict  string `json:"shipping_origin_subdistrict"`
	District     string `json:"shipping_origin_district"`
	City         string `json:"shipping_origin_city"`
	Province     string `json:"shipping_origin_province"`
	Note         string `json:"shipping_origin_note"`
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		client:         &http.Client{Timeout: 12 * time.Second},
		authenticator:  widgetauth.NewAuthenticator(),
		biteship:       biteship.NewClient(),
		rateLimiter:    ratelimit.New(os.Getenv("UPSTASH_REDIS_REST_URL"), os.Getenv("UPSTASH_REDIS_REST_TOKEN")),
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	claims, status, message := h.authenticator.Authenticate(r)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	if h.supabaseURL == "" || h.serviceRoleKey == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Layanan pengiriman sementara tidak tersedia."})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
	defer cancel()
	switch {
	case r.URL.Path == "/v1/shipping/areas" && r.Method == http.MethodGet:
		h.searchAreas(w, r, ctx, claims.TenantID, claims.SessionID)
	case r.URL.Path == "/v1/shipping/rates" && r.Method == http.MethodPost:
		h.createRates(w, r, ctx, claims.TenantID, claims.SessionID)
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not Found"})
	}
}

func (h *Handler) searchAreas(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, sessionID string) {
	query := strings.TrimSpace(r.URL.Query().Get("query"))
	if len([]rune(query)) < 3 || len([]rune(query)) > 100 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Masukkan minimal 3 karakter untuk mencari area."})
		return
	}
	if !h.allowRateLimitedRequest(w, r, "shipping-areas:"+tenantID+":"+sessionID, 60) {
		return
	}
	areas, err := h.biteship.SearchAreas(ctx, query)
	if err != nil {
		log.Printf("Biteship area search failed: %v", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Area tujuan belum dapat dicari. Coba lagi."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"areas": areas})
}

func (h *Handler) createRates(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, sessionID string) {
	var body struct {
		DestinationAreaID string `json:"destinationAreaId"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || !validAreaID(body.DestinationAreaID) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Pilih area tujuan dari daftar yang tersedia."})
		return
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request body tidak valid."})
		return
	}
	if !h.allowRateLimitedRequest(w, r, "shipping-rates:"+tenantID+":"+sessionID, 10) {
		return
	}
	if !h.biteship.Configured() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Tarif pengiriman belum tersedia. Silakan coba lagi nanti."})
		return
	}

	preview, err := h.callRPC(ctx, "preview_widget_checkout", map[string]any{
		"p_tenant_id": tenantID, "p_session_id": sessionID,
	})
	if err != nil || preview["success"] != true {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Tambahkan produk ke keranjang sebelum menghitung ongkir."})
		return
	}
	if preview["requiresBuyerInfo"] == true {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Lengkapi data pembeli sebelum menghitung ongkir."})
		return
	}
	if preview["pendingOrder"] == true {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Pesanan sebelumnya masih menunggu pembayaran."})
		return
	}
	buyer, ok := preview["buyer"].(map[string]any)
	if !ok || buyer["destinationAreaId"] != body.DestinationAreaID {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Alamat pembeli berubah. Simpan kembali alamat lalu hitung ongkir."})
		return
	}
	cartData, ok := preview["cart"].(map[string]any)
	if !ok {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Keranjang belum dapat diproses."})
		return
	}
	items, err := h.shippingItems(cartData["items"])
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	origin, err := h.loadOrigin(ctx, tenantID)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Alamat asal toko belum lengkap di Pengaturan."})
		return
	}
	cartID, err := h.activeCartID(ctx, tenantID, sessionID)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Keranjang belum dapat diproses."})
		return
	}

	options, err := h.biteship.Rates(ctx, origin.AreaID, body.DestinationAreaID, items)
	if err != nil || len(options) == 0 {
		log.Printf("Biteship rate lookup failed: %v", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Tarif kurir tidak tersedia untuk alamat dan produk ini. Periksa alamat atau coba lagi nanti."})
		return
	}

	areaJSON, _ := json.Marshal(buyer)
	itemsJSON, _ := json.Marshal(cartData["items"])
	ratesJSON, _ := json.Marshal(options)
	expiresAt := time.Now().UTC().Add(10 * time.Minute)
	payload := map[string]any{
		"tenant_id":            tenantID,
		"session_id":           sessionID,
		"cart_id":              cartID,
		"origin_area_id":       origin.AreaID,
		"destination_area_id":  body.DestinationAreaID,
		"destination_snapshot": json.RawMessage(areaJSON),
		"items_snapshot":       json.RawMessage(itemsJSON),
		"rates":                json.RawMessage(ratesJSON),
		"expires_at":           expiresAt.Format(time.RFC3339Nano),
	}
	var rows []struct {
		ID        string `json:"id"`
		ExpiresAt string `json:"expires_at"`
	}
	status, responseBody, err := h.restRequest(ctx, http.MethodPost, "/rest/v1/shipping_quotes?select=id,expires_at", payload, "return=representation")
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(responseBody, &rows) != nil || len(rows) == 0 {
		log.Printf("shipping quote persistence failed (status %d): %v", status, err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Tarif pengiriman belum dapat disimpan. Silakan coba lagi."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"quoteId":   rows[0].ID,
		"expiresAt": rows[0].ExpiresAt,
		"rates":     options,
		"subtotal":  cartData["subtotal"],
	})
}

func (h *Handler) allowRateLimitedRequest(w http.ResponseWriter, r *http.Request, scope string, limit int64) bool {
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	decision, err := h.rateLimiter.Allow(ctx, scope, limit, time.Minute)
	if err != nil {
		log.Print("shipping rate limiter unavailable; rejecting request")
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
			"error": "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.",
		})
		return false
	}
	return true
}

func (h *Handler) shippingItems(raw any) ([]biteship.Item, error) {
	encoded, err := json.Marshal(raw)
	if err != nil {
		return nil, fmt.Errorf("Rincian produk belum dapat diproses.")
	}
	var rows []struct {
		Name     string `json:"name"`
		SKU      string `json:"sku"`
		Price    any    `json:"price"`
		Quantity any    `json:"quantity"`
		Weight   any    `json:"weight_grams"`
		Length   any    `json:"length_cm"`
		Width    any    `json:"width_cm"`
		Height   any    `json:"height_cm"`
	}
	if json.Unmarshal(encoded, &rows) != nil || len(rows) == 0 {
		return nil, fmt.Errorf("Keranjang belum memiliki produk yang dapat dikirim.")
	}
	items := make([]biteship.Item, 0, len(rows))
	for _, row := range rows {
		weight := integer(row.Weight)
		quantity := integer(row.Quantity)
		price := integer(row.Price)
		if weight <= 0 || weight > 1000000 {
			return nil, fmt.Errorf("Berat produk %q belum diisi oleh toko.", row.Name)
		}
		if quantity < 1 || quantity > 10000 || price < 0 {
			return nil, fmt.Errorf("Rincian produk %q tidak valid.", row.Name)
		}
		items = append(items, biteship.Item{
			Name: row.Name, SKU: row.SKU, Value: price, Quantity: int(quantity), Weight: int(weight),
			Length: decimal(row.Length), Width: decimal(row.Width), Height: decimal(row.Height),
		})
	}
	return items, nil
}

func (h *Handler) loadOrigin(ctx context.Context, tenantID string) (tenantOrigin, error) {
	query := url.Values{}
	query.Set("select", "shipping_origin_area_id,shipping_origin_postal_code,shipping_origin_contact_name,shipping_origin_contact_phone,shipping_origin_address,shipping_origin_subdistrict,shipping_origin_district,shipping_origin_city,shipping_origin_province,shipping_origin_note")
	query.Set("id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("limit", "1")
	status, body, err := h.restRequest(ctx, http.MethodGet, "/rest/v1/tenants?"+query.Encode(), nil, "")
	if err != nil || status < 200 || status >= 300 {
		return tenantOrigin{}, fmt.Errorf("tenant shipping origin query failed")
	}
	var rows []tenantOrigin
	if json.Unmarshal(body, &rows) != nil || len(rows) == 0 {
		return tenantOrigin{}, fmt.Errorf("tenant shipping origin is not set")
	}
	origin := rows[0]
	if !validAreaID(origin.AreaID) || origin.PostalCode == "" || origin.ContactName == "" || origin.ContactPhone == "" || origin.Address == "" || origin.District == "" || origin.City == "" || origin.Province == "" {
		return tenantOrigin{}, fmt.Errorf("tenant shipping origin is incomplete")
	}
	return origin, nil
}

func (h *Handler) activeCartID(ctx context.Context, tenantID, sessionID string) (string, error) {
	query := url.Values{}
	query.Set("select", "id")
	query.Set("tenant_id", "eq."+postgrest.FilterValue(tenantID))
	query.Set("session_id", "eq."+postgrest.FilterValue(sessionID))
	query.Set("status", "eq.active")
	query.Set("order", "updated_at.desc")
	query.Set("limit", "1")
	status, body, err := h.restRequest(ctx, http.MethodGet, "/rest/v1/carts?"+query.Encode(), nil, "")
	if err != nil || status < 200 || status >= 300 {
		return "", fmt.Errorf("active cart query failed")
	}
	var rows []cartRow
	if json.Unmarshal(body, &rows) != nil || len(rows) == 0 || rows[0].ID == "" {
		return "", fmt.Errorf("active cart was not found")
	}
	return rows[0].ID, nil
}

func (h *Handler) callRPC(ctx context.Context, function string, payload any) (map[string]any, error) {
	status, body, err := h.restRequest(ctx, http.MethodPost, "/rest/v1/rpc/"+url.PathEscape(function), payload, "")
	if err != nil || status < 200 || status >= 300 {
		return nil, fmt.Errorf("RPC %s failed", function)
	}
	var result map[string]any
	if json.Unmarshal(body, &result) != nil {
		return nil, fmt.Errorf("RPC %s returned invalid data", function)
	}
	return result, nil
}

func (h *Handler) restRequest(ctx context.Context, method, path string, payload any, prefer string) (int, []byte, error) {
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
	response, err := h.client.Do(request)
	if err != nil {
		return 0, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	return response.StatusCode, responseBody, err
}

func validAreaID(value string) bool {
	return biteship.ValidAreaID(value)
}

func integer(value any) int64 {
	switch typed := value.(type) {
	case float64:
		return int64(typed)
	case json.Number:
		parsed, _ := typed.Int64()
		return parsed
	case string:
		var parsed int64
		_, _ = fmt.Sscan(typed, &parsed)
		return parsed
	default:
		return 0
	}
}

func decimal(value any) float64 {
	switch typed := value.(type) {
	case float64:
		return typed
	case json.Number:
		parsed, _ := typed.Float64()
		return parsed
	case string:
		var parsed float64
		_, _ = fmt.Sscan(typed, &parsed)
		return parsed
	default:
		return 0
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
