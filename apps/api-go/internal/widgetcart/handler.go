package widgetcart

import (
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

	"kiva.local/api-go/internal/widgetauth"
)

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	httpClient     *http.Client
	authenticator  *widgetauth.Authenticator
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		httpClient:     &http.Client{Timeout: 10 * time.Second},
		authenticator:  widgetauth.NewAuthenticator(),
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path != "/v1/cart" && r.URL.Path != "/v1/cart/" {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPatch {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
		return
	}

	claims, status, message := h.authenticator.Authenticate(r)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}

	if h.supabaseURL == "" || h.serviceRoleKey == "" {
		log.Print("widget cart endpoint requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	if r.Method == http.MethodGet {
		cart, err := h.loadCart(r.Context(), claims.TenantID, claims.SessionID)
		if err != nil {
			log.Print("widget cart lookup failed")
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Keranjang sementara tidak tersedia."})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"cart": cart})
		return
	}
	sku, quantity, valid := parseRequest(w, r)
	if !valid {
		return
	}

	result, rpcError, err := h.mutateCart(r, claims, sku, quantity)
	if err != nil {
		log.Print("widget cart database request failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	if rpcError != nil {
		message := "Gagal memperbarui keranjang."
		if rpcError.Code == "P0001" && rpcError.Message != "" {
			message = rpcError.Message
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": message})
		return
	}

	writeJSON(w, http.StatusOK, map[string]json.RawMessage{"cart": result})
}

func (h *Handler) loadCart(ctx context.Context, tenantID, sessionID string) (map[string]any, error) {
	query := url.Values{}
	query.Set("select", "items")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("session_id", "eq."+sessionID)
	query.Set("status", "eq.active")
	query.Set("order", "updated_at.desc")
	query.Set("limit", "1")
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, h.supabaseURL+"/rest/v1/carts?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
	response, err := h.httpClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("cart query returned HTTP %d", response.StatusCode)
	}
	var rows []struct {
		Items json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(body, &rows); err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0)
	if len(rows) > 0 {
		if err := json.Unmarshal(rows[0].Items, &items); err != nil {
			return nil, err
		}
	}
	total := float64(0)
	itemCount := 0
	for _, item := range items {
		quantity := int(numberValue(item["quantity"]))
		itemCount += quantity
		if subtotal, ok := item["subtotal"]; ok {
			total += numberValue(subtotal)
		} else {
			total += numberValue(item["price"]) * float64(quantity)
		}
	}
	return map[string]any{"items": items, "subtotal": total, "total": total, "itemCount": itemCount}, nil
}

func numberValue(value any) float64 {
	switch number := value.(type) {
	case float64:
		return number
	case json.Number:
		parsed, _ := number.Float64()
		return parsed
	default:
		return 0
	}
}

func parseRequest(w http.ResponseWriter, r *http.Request) (string, int, bool) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var payload map[string]json.RawMessage
	if err := decoder.Decode(&payload); err != nil || payload == nil {
		writeInvalidRequest(w)
		return "", 0, false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeInvalidRequest(w)
		return "", 0, false
	}
	for key := range payload {
		if key != "sku" && key != "quantity" {
			writeInvalidRequest(w)
			return "", 0, false
		}
	}

	var sku string
	if raw, ok := payload["sku"]; !ok || json.Unmarshal(raw, &sku) != nil || sku == "" {
		writeInvalidRequest(w)
		return "", 0, false
	}
	rawQuantity, ok := payload["quantity"]
	if !ok {
		writeInvalidRequest(w)
		return "", 0, false
	}
	var number json.Number
	if err := json.Unmarshal(rawQuantity, &number); err != nil {
		writeInvalidRequest(w)
		return "", 0, false
	}
	parsedQuantity, err := strconv.ParseFloat(number.String(), 64)
	if err != nil || math.IsNaN(parsedQuantity) || math.IsInf(parsedQuantity, 0) ||
		math.Trunc(parsedQuantity) != parsedQuantity || parsedQuantity < 0 || parsedQuantity > 10000 {
		writeInvalidRequest(w)
		return "", 0, false
	}

	return sku, int(parsedQuantity), true
}

func (h *Handler) mutateCart(r *http.Request, claims widgetauth.Claims, sku string, quantity int) (json.RawMessage, *postgrestError, error) {
	body, err := json.Marshal(map[string]any{
		"p_tenant_id":  claims.TenantID,
		"p_session_id": claims.SessionID,
		"p_action":     cartMutationAction(quantity),
		"p_product":    sku,
		"p_quantity":   quantity,
	})
	if err != nil {
		return nil, nil, err
	}
	request, err := http.NewRequestWithContext(r.Context(), http.MethodPost,
		h.supabaseURL+"/rest/v1/rpc/mutate_widget_cart", strings.NewReader(string(body)))
	if err != nil {
		return nil, nil, err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Content-Type", "application/json")

	response, err := h.httpClient.Do(request)
	if err != nil {
		return nil, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return nil, nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var rpcError postgrestError
		if json.Unmarshal(responseBody, &rpcError) != nil {
			return nil, &postgrestError{}, nil
		}
		return nil, &rpcError, nil
	}
	if !json.Valid(responseBody) {
		return nil, nil, io.ErrUnexpectedEOF
	}
	return json.RawMessage(responseBody), nil, nil
}

func cartMutationAction(quantity int) string {
	if quantity == 0 {
		return "remove"
	}
	return "set"
}

type postgrestError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeInvalidRequest(w http.ResponseWriter) {
	writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Jumlah produk tidak valid."})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
