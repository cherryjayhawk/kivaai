package dashboardcontacts

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/dashboardauth"
	"kiva.local/api-go/internal/postgrest"
)

const contactsPath = "/v1/dashboard/contacts"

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
	if path == contactsPath {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeNotFound(w, r)
			return
		}
		h.listContacts(w, r, ctx, principal.TenantID)
		return
	}
	if path == contactsPath+"/import" {
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.importContacts(w, r, ctx, principal.TenantID)
		return
	}
	if strings.HasSuffix(path, "/export") {
		if r.Method != http.MethodGet {
			writeNotFound(w, r)
			return
		}
		contactID := strings.TrimSuffix(strings.TrimPrefix(path, contactsPath+"/"), "/export")
		if contactID == "" || strings.Contains(contactID, "/") {
			writeNotFound(w, r)
			return
		}
		if !dashboardauth.HasPermission(principal.Permissions, "orders.read") {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Akses ekspor data pesanan tidak diizinkan."})
			return
		}
		h.exportContactData(w, ctx, principal.TenantID, contactID)
		return
	}
	if !strings.HasPrefix(path, contactsPath+"/") {
		writeNotFound(w, r)
		return
	}
	contactID := strings.TrimPrefix(path, contactsPath+"/")
	if contactID == "" || strings.Contains(contactID, "/") {
		writeNotFound(w, r)
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		h.contactDetail(w, ctx, principal.TenantID, contactID)
	case http.MethodPatch:
		h.updateContact(w, r, ctx, principal.TenantID, contactID)
	case http.MethodDelete:
		h.deleteContact(w, ctx, principal.TenantID, contactID)
	default:
		writeNotFound(w, r)
	}
}

func (h *Handler) exportContactData(w http.ResponseWriter, ctx context.Context, tenantID, contactID string) {
	contactQuery := url.Values{}
	contactQuery.Set("select", "id,name,email,phone,address_line,subdistrict,district,city,province,postal_code,delivery_note,source,status,tags,metadata,first_seen,last_seen,created_at,updated_at")
	contactQuery.Set("id", "eq."+postgrestQuoted(contactID))
	contactQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	contactQuery.Set("limit", "1")
	status, contactBody, _, err := h.request(ctx, http.MethodGet, "/rest/v1/contacts?"+contactQuery.Encode(), nil, "", "")
	var contacts []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(contactBody, &contacts) != nil || len(contacts) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Kontak tidak ditemukan."})
		return
	}

	privacyCaseQuery := url.Values{}
	privacyCaseQuery.Set("select", "id,identity_verified_at")
	privacyCaseQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	privacyCaseQuery.Set("contact_id", "eq."+postgrestQuoted(contactID))
	privacyCaseQuery.Set("case_type", "eq.privacy_request")
	privacyCaseQuery.Set("status", "not.in.(resolved,closed)")
	privacyCaseQuery.Set("order", "created_at.desc")
	privacyCaseQuery.Set("limit", "1")
	caseStatus, caseBody, _, caseErr := h.request(ctx, http.MethodGet, "/rest/v1/support_cases?"+privacyCaseQuery.Encode(), nil, "", "")
	var privacyCases []map[string]any
	if caseErr != nil || caseStatus < 200 || caseStatus >= 300 || json.Unmarshal(caseBody, &privacyCases) != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Status verifikasi permintaan privasi belum dapat diperiksa."})
		return
	}
	if len(privacyCases) == 0 || privacyCases[0]["identity_verified_at"] == nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Buat tiket permintaan privasi dan verifikasi identitas pembeli sebelum mengekspor datanya."})
		return
	}

	sessionsQuery := url.Values{}
	sessionsQuery.Set("select", "id,status,created_at,ended_at")
	sessionsQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	sessionsQuery.Set("contact_id", "eq."+postgrestQuoted(contactID))
	sessionsQuery.Set("order", "created_at.asc")
	sessions, err := h.getAllRows(ctx, "/rest/v1/chat_sessions?"+sessionsQuery.Encode())
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Riwayat sesi belum dapat diekspor."})
		return
	}

	messages := make([]map[string]any, 0)
	if len(sessions) > 0 {
		sessionIDs := make([]string, 0, len(sessions))
		for _, session := range sessions {
			if id, ok := session["id"].(string); ok && id != "" {
				sessionIDs = append(sessionIDs, id)
			}
		}
		for start := 0; start < len(sessionIDs); start += 100 {
			end := start + 100
			if end > len(sessionIDs) {
				end = len(sessionIDs)
			}
			for offset := 0; ; offset += 500 {
				messageQuery := url.Values{}
				messageQuery.Set("select", "id,session_id,role,content,created_at")
				messageQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
				messageQuery.Set("session_id", "in."+postgrestInList(sessionIDs[start:end]))
				messageQuery.Set("order", "created_at.asc,id.asc")
				status, messageBody, _, err := h.request(ctx, http.MethodGet, "/rest/v1/messages?"+messageQuery.Encode(), nil, "", fmt.Sprintf("%d-%d", offset, offset+499))
				var page []map[string]any
				if err != nil || status < 200 || status >= 300 || json.Unmarshal(messageBody, &page) != nil {
					writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Riwayat pesan belum dapat diekspor."})
					return
				}
				messages = append(messages, page...)
				if len(page) < 500 {
					break
				}
			}
		}
		sort.Slice(messages, func(i, j int) bool {
			left, _ := messages[i]["created_at"].(string)
			right, _ := messages[j]["created_at"].(string)
			if left == right {
				leftID, _ := messages[i]["id"].(string)
				rightID, _ := messages[j]["id"].(string)
				return leftID < rightID
			}
			return left < right
		})
	}

	ordersQuery := url.Values{}
	ordersQuery.Set("select", "id,midtrans_order_id,midtrans_transaction_status,amount,status,payment_type,shipping_address,shipping_snapshot,items_snapshot,created_at,updated_at,shipment:shipments(id,provider,status,provider_status,courier_company,courier_type,courier_name,courier_service_name,courier_duration,tracking_id,waybill_id,tracking_url,quoted_amount,actual_amount,booked_at,picked_up_at,delivered_at,created_at,updated_at)")
	ordersQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	ordersQuery.Set("contact_id", "eq."+postgrestQuoted(contactID))
	ordersQuery.Set("order", "created_at.asc")
	orders, err := h.getAllRows(ctx, "/rest/v1/orders?"+ordersQuery.Encode())
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Riwayat pesanan belum dapat diekspor."})
		return
	}

	cartsQuery := url.Values{}
	cartsQuery.Set("select", "id,session_id,items,status,expires_at,updated_at")
	cartsQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	cartsQuery.Set("contact_id", "eq."+postgrestQuoted(contactID))
	cartsQuery.Set("order", "updated_at.asc")
	carts, err := h.getAllRows(ctx, "/rest/v1/carts?"+cartsQuery.Encode())
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Riwayat keranjang belum dapat diekspor."})
		return
	}

	casesQuery := url.Values{}
	casesQuery.Set("select", "id,session_id,case_type,reason,order_reference,status,priority,resolution_note,created_at,updated_at,resolved_at")
	casesQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	casesQuery.Set("contact_id", "eq."+postgrestQuoted(contactID))
	casesQuery.Set("order", "created_at.asc")
	cases, err := h.getAllRows(ctx, "/rest/v1/support_cases?"+casesQuery.Encode())
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Riwayat bantuan belum dapat diekspor."})
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=customer-data-%s.json", contactID))
	writeJSON(w, http.StatusOK, map[string]any{
		"exportedAt":   time.Now().UTC().Format(time.RFC3339Nano),
		"contact":      contacts[0],
		"sessions":     sessions,
		"messages":     messages,
		"carts":        carts,
		"orders":       orders,
		"supportCases": cases,
	})
}

func (h *Handler) getAllRows(ctx context.Context, path string) ([]map[string]any, error) {
	rows := make([]map[string]any, 0)
	for offset := 0; ; offset += 500 {
		status, body, _, err := h.request(ctx, http.MethodGet, path, nil, "", fmt.Sprintf("%d-%d", offset, offset+499))
		if err != nil {
			return nil, err
		}
		if status < 200 || status >= 300 {
			return nil, fmt.Errorf("row lookup returned HTTP %d", status)
		}
		var page []map[string]any
		if err := json.Unmarshal(body, &page); err != nil {
			return nil, err
		}
		rows = append(rows, page...)
		if len(page) < 500 {
			return rows, nil
		}
	}
}

func (h *Handler) listContacts(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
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
	query.Set("select", "id,name,phone,email,address_line,subdistrict,district,city,province,postal_code,status,tags,source,first_seen,last_seen,metadata")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("order", "last_seen.desc")
	if value := r.URL.Query().Get("status"); value != "" {
		query.Set("status", "eq."+postgrestQuoted(value))
	}
	if value := r.URL.Query().Get("search"); value != "" {
		pattern := postgrestQuoted("%" + value + "%")
		query.Set("or", "(name.ilike."+pattern+",email.ilike."+pattern+",phone.ilike."+pattern+")")
	}
	if value := r.URL.Query().Get("tag"); value != "" {
		query.Set("tags", "cs."+postgresArrayLiteral([]string{value}))
	}
	status, body, headers, err := h.request(ctx, http.MethodGet, "/rest/v1/contacts?"+query.Encode(), nil, "count=exact", fmt.Sprintf("%d-%d", offset, offset+limit-1))
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar kontak."})
		return
	}
	var contacts []any
	if err := json.Unmarshal(body, &contacts); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar kontak."})
		return
	}
	total := contentRangeTotal(headers.Get("Content-Range"))
	totalPages := 0
	if total > 0 {
		totalPages = int(math.Ceil(float64(total) / float64(limit)))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"contacts": contacts,
		"pagination": map[string]int{
			"page": page, "limit": limit, "total": total, "totalPages": totalPages,
		},
	})
}

func (h *Handler) contactDetail(w http.ResponseWriter, ctx context.Context, tenantID, contactID string) {
	contactQuery := url.Values{}
	contactQuery.Set("select", "*")
	contactQuery.Set("id", "eq."+postgrestQuoted(contactID))
	contactQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	contactQuery.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/contacts?"+contactQuery.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Kontak tidak ditemukan."})
		return
	}
	var contacts []any
	if json.Unmarshal(body, &contacts) != nil || len(contacts) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Kontak tidak ditemukan."})
		return
	}

	messages := make([]any, 0)
	sessionQuery := url.Values{}
	sessionQuery.Set("select", "id")
	sessionQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	sessionQuery.Set("contact_id", "eq."+postgrestQuoted(contactID))
	sessionStatus, sessionBody, _, sessionErr := h.request(ctx, http.MethodGet, "/rest/v1/chat_sessions?"+sessionQuery.Encode(), nil, "", "")
	if sessionErr == nil && sessionStatus >= 200 && sessionStatus < 300 {
		var sessions []struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(sessionBody, &sessions) == nil && len(sessions) > 0 {
			sessionIDs := make([]string, 0, len(sessions))
			for _, session := range sessions {
				sessionIDs = append(sessionIDs, session.ID)
			}
			messageQuery := url.Values{}
			messageQuery.Set("select", "id,role,content,created_at,session_id")
			messageQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
			messageQuery.Set("session_id", "in."+postgrestInList(sessionIDs))
			messageQuery.Set("order", "created_at.asc")
			messageQuery.Set("limit", "200")
			messageStatus, messageBody, _, messageErr := h.request(ctx, http.MethodGet, "/rest/v1/messages?"+messageQuery.Encode(), nil, "", "")
			if messageErr == nil && messageStatus >= 200 && messageStatus < 300 {
				_ = json.Unmarshal(messageBody, &messages)
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"contact": contacts[0], "messages": messages})
}

func (h *Handler) updateContact(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, contactID string) {
	body, ok := decodeJSONObject(w, r)
	if !ok {
		return
	}
	updates := map[string]any{"last_seen": time.Now().UTC().Format("2006-01-02T15:04:05.000Z")}
	for _, field := range []string{"status", "tags"} {
		if raw, exists := body[field]; exists && rawTruthy(raw) {
			updates[field] = raw
		}
	}
	for _, field := range []string{"name", "phone", "email", "address_line", "subdistrict", "district", "city", "province", "postal_code", "delivery_note"} {
		if raw, exists := body[field]; exists {
			updates[field] = raw
		}
	}

	query := url.Values{}
	query.Set("id", "eq."+postgrestQuoted(contactID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("select", "*")
	status, responseBody, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/contacts?"+query.Encode(), updates, "return=representation", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Kontak tidak ditemukan."})
		return
	}
	var contacts []any
	if json.Unmarshal(responseBody, &contacts) != nil || len(contacts) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Kontak tidak ditemukan."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"contact": contacts[0]})
}

func (h *Handler) deleteContact(w http.ResponseWriter, _ context.Context, _ string, _ string) {
	writeJSON(w, http.StatusConflict, map[string]string{
		"error": "Penghapusan data menyeluruh belum tersedia. Buat tiket Permintaan privasi agar identitas diverifikasi dan data terkait pesanan, percakapan, serta bukti transaksi ditinjau sebelum tindakan.",
	})
}

func (h *Handler) importContacts(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
	body, ok := decodeJSONObject(w, r)
	if !ok {
		return
	}
	contactsRaw, exists := body["contacts"]
	var rawContacts []json.RawMessage
	if !exists || json.Unmarshal(contactsRaw, &rawContacts) != nil || rawContacts == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Field \"contacts\" harus berupa array."})
		return
	}

	rows := make([]map[string]any, 0, len(rawContacts))
	for _, rawContact := range rawContacts {
		var contact map[string]json.RawMessage
		if err := json.Unmarshal(rawContact, &contact); err != nil {
			var primitive any
			if json.Unmarshal(rawContact, &primitive) != nil || primitive == nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal memproses data kontak."})
				return
			}
			contact = make(map[string]json.RawMessage)
		}
		if contact == nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal memproses data kontak."})
			return
		}
		sessionID, err := newUUID()
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal memproses data kontak."})
			return
		}

		row := map[string]any{
			"tenant_id":  tenantID,
			"session_id": "import_" + sessionID,
			"source":     "csv_import",
			"status":     "new",
			"tags":       []string{},
			"metadata":   map[string]string{"imported_at": time.Now().UTC().Format("2006-01-02T15:04:05.000Z")},
		}
		for _, field := range []string{"name", "phone", "email"} {
			row[field] = rawOrNull(contact[field])
		}
		if value, exists := contact["status"]; exists && rawTruthy(value) {
			row["status"] = value
		}
		if value, exists := contact["tags"]; exists && rawTruthy(value) {
			row["tags"] = value
		}
		rows = append(rows, row)
	}

	imported, failed := 0, 0
	for start := 0; start < len(rows); start += 100 {
		end := start + 100
		if end > len(rows) {
			end = len(rows)
		}
		status, _, _, err := h.request(ctx, http.MethodPost, "/rest/v1/contacts", rows[start:end], "return=minimal", "")
		if err != nil || status < 200 || status >= 300 {
			failed += end - start
		} else {
			imported += end - start
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"message":  fmt.Sprintf("Import selesai: %d berhasil, %d gagal.", imported, failed),
		"imported": imported,
		"failed":   failed,
		"total":    len(rows),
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

func decodeJSONObject(w http.ResponseWriter, r *http.Request) (map[string]json.RawMessage, bool) {
	contentType := r.Header.Get("Content-Type")
	contentLength := r.Header.Get("Content-Length")
	if contentLength != "" && contentLength != "0" && contentType != "" &&
		!strings.Contains(contentType, "application/json") &&
		!strings.Contains(contentType, "multipart/form-data") &&
		!strings.Contains(contentType, "application/x-www-form-urlencoded") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "Unsupported Media Type"})
		return nil, false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var body map[string]json.RawMessage
	if err := decoder.Decode(&body); err != nil || body == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request body tidak valid."})
		return nil, false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request body tidak valid."})
		return nil, false
	}
	return body, true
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

func rawOrNull(raw json.RawMessage) any {
	if len(raw) == 0 || !rawTruthy(raw) {
		return nil
	}
	return raw
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
}

func postgresArrayLiteral(values []string) string {
	quoted := make([]string, 0, len(values))
	for _, value := range values {
		escaped := strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(value)
		quoted = append(quoted, `"`+escaped+`"`)
	}
	return "{" + strings.Join(quoted, ",") + "}"
}

func postgrestInList(values []string) string {
	quoted := make([]string, 0, len(values))
	for _, value := range values {
		quoted = append(quoted, postgrestQuoted(value))
	}
	return "(" + strings.Join(quoted, ",") + ")"
}

func newUUID() (string, error) {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", err
	}
	value[6] = (value[6] & 0x0f) | 0x40
	value[8] = (value[8] & 0x3f) | 0x80
	encoded := hex.EncodeToString(value[:])
	return encoded[:8] + "-" + encoded[8:12] + "-" + encoded[12:16] + "-" + encoded[16:20] + "-" + encoded[20:], nil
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
