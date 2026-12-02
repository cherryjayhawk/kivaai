package dashboardorders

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
	"unicode"
	"unicode/utf8"

	"kiva.local/api-go/internal/biteship"
	"kiva.local/api-go/internal/dashboardauth"
	"kiva.local/api-go/internal/postgrest"
	"kiva.local/api-go/internal/shipmentstatus"
)

const ordersPath = "/v1/dashboard/orders"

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
	if path == ordersPath {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeNotFound(w, r)
			return
		}
		h.listOrders(w, r, ctx, principal.TenantID)
		return
	}
	if path == ordersPath+"/analytics" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeNotFound(w, r)
			return
		}
		h.orderAnalytics(w, ctx, principal.TenantID)
		return
	}
	if !strings.HasPrefix(path, ordersPath+"/") {
		writeNotFound(w, r)
		return
	}
	orderID := strings.TrimPrefix(path, ordersPath+"/")
	if orderID == "" {
		writeNotFound(w, r)
		return
	}
	parts := strings.Split(orderID, "/")
	if len(parts) == 2 && parts[0] != "" && parts[1] == "shipment" {
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.createShipment(w, r, ctx, principal.TenantID, parts[0])
		return
	}
	if len(parts) != 1 {
		writeNotFound(w, r)
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		h.orderDetail(w, ctx, principal.TenantID, orderID)
	case http.MethodPatch:
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Status pengiriman diperbarui oleh webhook kurir. Gunakan Buat Pengiriman setelah pesanan siap."})
	default:
		writeNotFound(w, r)
	}
}

func (h *Handler) listOrders(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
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
	query.Set("select", "id,midtrans_order_id,amount,original_amount,discount_amount,status,payment_type,items_snapshot,created_at,updated_at,contact:contacts(id,name,email,phone),shipment:shipments(status,provider_status)")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("order", "created_at.desc")
	if message := addOrderListFilters(query, tenantID, r.URL.Query()); message != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": message})
		return
	}
	status, body, headers, err := h.request(ctx, http.MethodGet, "/rest/v1/orders?"+query.Encode(), nil, "count=exact", fmt.Sprintf("%d-%d", offset, offset+limit-1))
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar pesanan."})
		return
	}
	var orders []any
	if err := json.Unmarshal(body, &orders); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar pesanan."})
		return
	}
	for _, value := range orders {
		order, ok := value.(map[string]any)
		if !ok {
			continue
		}
		shipment, ok := order["shipment"].(map[string]any)
		if !ok {
			continue
		}
		shipment["statusLabel"] = shipmentstatus.Label(stringValue(shipment["status"]), stringValue(shipment["provider_status"]))
	}
	total := contentRangeTotal(headers.Get("Content-Range"))
	totalPages := 0
	if total > 0 {
		totalPages = int(math.Ceil(float64(total) / float64(limit)))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"orders": orders,
		"pagination": map[string]int{
			"page": page, "limit": limit, "total": total, "totalPages": totalPages,
		},
	})
}

func addOrderListFilters(query url.Values, tenantID string, params url.Values) string {
	if value := params.Get("status"); value != "" {
		value = strings.TrimSpace(strings.ToLower(value))
		if !validOrderStatus(value) {
			return "Filter status tidak valid."
		}
		query.Set("status", "eq."+value)
	}
	if value := params.Get("payment_type"); value != "" {
		value = strings.TrimSpace(strings.ToLower(value))
		if !validPaymentType(value) {
			return "Filter pembayaran tidak valid."
		}
		query.Set("payment_type", "eq."+value)
	}
	if value := strings.TrimSpace(params.Get("q")); value != "" {
		if utf8.RuneCountInString(value) > 120 {
			return "Kata pencarian maksimal 120 karakter."
		}
		searchTerm := normalizeOrderSearchTerm(value)
		if searchTerm == "" {
			return "Kata pencarian tidak valid."
		}
		// Keep PostgREST's * wildcards outside quoted values. Quoting the entire
		// pattern makes the asterisks literal, so partial matches never succeed.
		pattern := "*" + searchTerm + "*"
		query.Set("select", query.Get("select")+",customer_search:contacts()")
		query.Set("customer_search.tenant_id", "eq."+postgrestQuoted(tenantID))
		query.Set("customer_search.name", "ilike."+pattern)
		filters := []string{
			"midtrans_order_id.ilike." + pattern,
			"customer_search.not.is.null",
		}
		if postgrestQuoted(value) == value {
			filters = append(filters, "id.eq."+value)
		}
		query.Set("or", "("+strings.Join(filters, ",")+")")
	}
	return ""
}

func normalizeOrderSearchTerm(value string) string {
	var normalized strings.Builder
	for _, character := range value {
		if unicode.IsLetter(character) || unicode.IsDigit(character) || unicode.IsSpace(character) || character == '-' || character == '\'' {
			normalized.WriteRune(character)
		} else {
			normalized.WriteByte(' ')
		}
	}
	return strings.Join(strings.Fields(normalized.String()), " ")
}

func validOrderStatus(value string) bool {
	switch value {
	case "pending", "paid", "shipped", "delivered", "cancelled", "refunded", "disputed":
		return true
	default:
		return false
	}
}

func validPaymentType(value string) bool {
	if value == "" || len(value) > 50 {
		return false
	}
	for _, character := range value {
		if (character < 'a' || character > 'z') && (character < '0' || character > '9') && character != '_' {
			return false
		}
	}
	return true
}

func (h *Handler) orderAnalytics(w http.ResponseWriter, ctx context.Context, tenantID string) {
	now := time.Now()
	year, month, day := now.Date()
	startOfDay := time.Date(year, month, day, 0, 0, 0, 0, now.Location())
	startOfWeek := startOfDay.AddDate(0, 0, -int(startOfDay.Weekday()))
	dayFilter := startOfDay.UTC().Format(time.RFC3339Nano)
	weekFilter := startOfWeek.UTC().Format(time.RFC3339Nano)

	type result struct {
		key     string
		count   int
		revenue float64
		err     error
	}
	results := make(chan result, 5)
	go func() {
		count, err := h.countRows(ctx, "orders", tenantID, dayFilter)
		results <- result{key: "today", count: count, err: err}
	}()
	go func() {
		value, err := h.paidRevenue(ctx, tenantID, dayFilter)
		results <- result{key: "revenue", revenue: value, err: err}
	}()
	go func() {
		count, err := h.countRows(ctx, "orders", tenantID, weekFilter)
		results <- result{key: "week", count: count, err: err}
	}()
	go func() {
		count, err := h.countRows(ctx, "orders", tenantID, "")
		results <- result{key: "total", count: count, err: err}
	}()
	go func() {
		count, err := h.countRows(ctx, "chat_sessions", tenantID, dayFilter)
		results <- result{key: "conversations", count: count, err: err}
	}()

	values := make(map[string]result, 5)
	for range 5 {
		item := <-results
		if item.err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil analitik pesanan."})
			return
		}
		values[item.key] = item
	}
	ordersToday := values["today"].count
	conversationsToday := values["conversations"].count
	conversionRate := 0
	if conversationsToday > 0 {
		conversionRate = int(math.Round(float64(ordersToday) / float64(conversationsToday) * 100))
	}
	writeJSON(w, http.StatusOK, map[string]any{"analytics": map[string]any{
		"revenueToday":       values["revenue"].revenue,
		"ordersToday":        ordersToday,
		"ordersThisWeek":     values["week"].count,
		"totalOrders":        values["total"].count,
		"conversionRate":     conversionRate,
		"conversationsToday": conversationsToday,
	}})
}

func (h *Handler) countRows(ctx context.Context, table, tenantID, createdAfter string) (int, error) {
	query := url.Values{}
	query.Set("select", "id")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	if createdAfter != "" {
		query.Set("created_at", "gte."+createdAfter)
	}
	status, _, headers, err := h.request(ctx, http.MethodHead, "/rest/v1/"+table+"?"+query.Encode(), nil, "count=exact", "0-0")
	if err != nil || status < 200 || status >= 300 {
		return 0, fmt.Errorf("count query failed")
	}
	return contentRangeTotal(headers.Get("Content-Range")), nil
}

func (h *Handler) paidRevenue(ctx context.Context, tenantID, createdAfter string) (float64, error) {
	query := url.Values{}
	query.Set("select", "amount")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("status", "in.(paid,shipped,delivered)")
	query.Set("created_at", "gte."+createdAfter)
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/orders?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		return 0, fmt.Errorf("revenue query failed")
	}
	var orders []struct {
		Amount json.RawMessage `json:"amount"`
	}
	if err := json.Unmarshal(body, &orders); err != nil {
		return 0, err
	}
	var revenue float64
	for _, order := range orders {
		amount, err := parseAmount(order.Amount)
		if err != nil {
			return 0, err
		}
		revenue += amount
	}
	return revenue, nil
}

func (h *Handler) orderDetail(w http.ResponseWriter, ctx context.Context, tenantID, orderID string) {
	query := url.Values{}
	query.Set("select", "*,contact:contacts(id,name,email,phone)")
	query.Set("id", "eq."+postgrestQuoted(orderID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/orders?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Pesanan tidak ditemukan."})
		return
	}
	var orders []map[string]any
	if err := json.Unmarshal(body, &orders); err != nil || len(orders) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Pesanan tidak ditemukan."})
		return
	}
	shipment, found, _ := h.findShipment(ctx, tenantID, orderID)
	if found {
		shipment.StatusLabel = shipmentstatus.Label(shipment.Status, shipment.ProviderStatus)
		events, eventErr := h.findShipmentEvents(ctx, tenantID, shipment.ID)
		if eventErr != nil {
			log.Printf("shipment event history lookup failed for order %s", orderID)
		} else {
			shipment.Events = events
		}
		orders[0]["shipment"] = shipment
	} else {
		orders[0]["shipment"] = nil
	}
	writeJSON(w, http.StatusOK, map[string]any{"order": orders[0]})
}

func (h *Handler) updateOrder(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, orderID string) {
	contentType := r.Header.Get("Content-Type")
	contentLength := r.Header.Get("Content-Length")
	if contentLength != "" && contentLength != "0" && contentType != "" &&
		!strings.Contains(contentType, "application/json") &&
		!strings.Contains(contentType, "multipart/form-data") &&
		!strings.Contains(contentType, "application/x-www-form-urlencoded") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Unsupported Media Type"})
		return
	}
	var body map[string]json.RawMessage
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.UseNumber()
	if err := decoder.Decode(&body); err != nil || body == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request body tidak valid."})
		return
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request body tidak valid."})
		return
	}

	var requestedStatus string
	if raw, exists := body["status"]; exists && rawTruthy(raw) {
		if err := json.Unmarshal(raw, &requestedStatus); err != nil || (requestedStatus != "shipped" && requestedStatus != "delivered") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Status tidak valid."})
			return
		}
	}

	currentQuery := url.Values{}
	currentQuery.Set("select", "status")
	currentQuery.Set("id", "eq."+postgrestQuoted(orderID))
	currentQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	currentQuery.Set("limit", "1")
	status, currentBody, _, err := h.request(ctx, http.MethodGet, "/rest/v1/orders?"+currentQuery.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Pesanan tidak ditemukan."})
		return
	}
	var currentRows []struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(currentBody, &currentRows) != nil || len(currentRows) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Pesanan tidak ditemukan."})
		return
	}
	currentStatus := currentRows[0].Status
	if requestedStatus != "" && !((currentStatus == "paid" && requestedStatus == "shipped") || (currentStatus == "shipped" && requestedStatus == "delivered")) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Transisi pengiriman tidak valid. Pembayaran harus terverifikasi terlebih dahulu."})
		return
	}

	updates := map[string]any{"updated_at": time.Now().UTC().Format(time.RFC3339Nano)}
	if requestedStatus != "" {
		updates["status"] = requestedStatus
	}
	if raw, exists := body["shipping_address"]; exists && rawTruthy(raw) {
		updates["shipping_address"] = raw
	}
	updateQuery := url.Values{}
	updateQuery.Set("id", "eq."+postgrestQuoted(orderID))
	updateQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	updateQuery.Set("status", "eq."+postgrestQuoted(currentStatus))
	updateQuery.Set("select", "id,midtrans_order_id,status,updated_at")
	status, updatedBody, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/orders?"+updateQuery.Encode(), updates, "return=representation", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Pesanan tidak ditemukan."})
		return
	}
	var updatedRows []any
	if json.Unmarshal(updatedBody, &updatedRows) != nil || len(updatedRows) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Pesanan tidak ditemukan."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"order": updatedRows[0]})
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
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return 0, err
	}
	return parsed, nil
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

func parseAmount(raw json.RawMessage) (float64, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return 0, nil
	}
	value := string(raw)
	if raw[0] == '"' {
		if err := json.Unmarshal(raw, &value); err != nil {
			return 0, err
		}
	}
	return strconv.ParseFloat(value, 64)
}

func rawTruthy(raw json.RawMessage) bool {
	var value any
	if json.Unmarshal(raw, &value) != nil || value == nil {
		return false
	}
	switch typed := value.(type) {
	case bool:
		return typed
	case float64:
		return typed != 0
	case string:
		return typed != ""
	default:
		return true
	}
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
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

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
