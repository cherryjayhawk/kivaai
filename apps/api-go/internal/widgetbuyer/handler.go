package widgetbuyer

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"strings"
	"time"
	"unicode"

	"kiva.local/api-go/internal/biteship"
	"kiva.local/api-go/internal/widgetauth"
)

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	client         *http.Client
	authenticator  *widgetauth.Authenticator
}

type buyerInfo struct {
	// ContactID is included in widget responses; the authenticated session, not
	// this client-provided value, remains the source of contact identity.
	ContactID         string `json:"contactId,omitempty"`
	Name              string `json:"name"`
	Email             string `json:"email"`
	Phone             string `json:"phone"`
	AddressLine       string `json:"addressLine"`
	Subdistrict       string `json:"subdistrict"`
	District          string `json:"district"`
	City              string `json:"city"`
	Province          string `json:"province"`
	PostalCode        string `json:"postalCode"`
	DestinationAreaID string `json:"destinationAreaId"`
	DeliveryNote      string `json:"deliveryNote"`
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		client:         &http.Client{Timeout: 10 * time.Second},
		authenticator:  widgetauth.NewAuthenticator(),
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path != "/v1/buyer-info" && r.URL.Path != "/v1/buyer-info/" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not Found"})
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Metode tidak didukung."})
		return
	}
	claims, status, message := h.authenticator.Authenticate(r)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	if h.supabaseURL == "" || h.serviceRoleKey == "" {
		log.Print("buyer information endpoint requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Data pembeli sementara tidak tersedia."})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	if r.Method == http.MethodGet {
		var result map[string]any
		if err := h.callRPC(ctx, "get_widget_buyer_info", map[string]any{
			"p_tenant_id": claims.TenantID, "p_session_id": claims.SessionID,
		}, &result); err != nil {
			log.Print("buyer information lookup failed")
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Data pembeli sementara tidak tersedia."})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"buyer": result})
		return
	}

	var buyer buyerInfo
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&buyer); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Format data pembeli tidak valid."})
		return
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Format data pembeli tidak valid."})
		return
	}
	buyer, err := normalizeBuyer(buyer)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	var result map[string]any
	if err := h.callRPC(ctx, "save_widget_buyer_info", map[string]any{
		"p_tenant_id": claims.TenantID, "p_session_id": claims.SessionID,
		"p_name": buyer.Name, "p_email": buyer.Email, "p_phone": buyer.Phone,
		"p_address_line": buyer.AddressLine, "p_subdistrict": buyer.Subdistrict,
		"p_district": buyer.District, "p_city": buyer.City, "p_province": buyer.Province,
		"p_postal_code": buyer.PostalCode, "p_destination_area_id": buyer.DestinationAreaID,
		"p_delivery_note": buyer.DeliveryNote,
	}, &result); err != nil {
		var rpcErr *rpcError
		if errors.As(err, &rpcErr) && rpcErr.Code == "P0001" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": rpcErr.Message})
			return
		}
		log.Print("buyer information save failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Data pembeli gagal disimpan. Coba lagi."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"buyer": result, "message": "Informasi pembeli tersimpan."})
}

func normalizeBuyer(value buyerInfo) (buyerInfo, error) {
	value.Name = strings.TrimSpace(value.Name)
	value.Email = strings.ToLower(strings.TrimSpace(value.Email))
	value.AddressLine = strings.TrimSpace(value.AddressLine)
	value.Subdistrict = strings.TrimSpace(value.Subdistrict)
	value.District = strings.TrimSpace(value.District)
	value.City = strings.TrimSpace(value.City)
	value.Province = strings.TrimSpace(value.Province)
	value.PostalCode = strings.TrimSpace(value.PostalCode)
	value.DestinationAreaID = strings.TrimSpace(value.DestinationAreaID)
	value.DeliveryNote = strings.TrimSpace(value.DeliveryNote)
	if value.Name == "" || len([]rune(value.Name)) > 150 {
		return buyerInfo{}, errors.New("Nama lengkap wajib diisi (maksimal 150 karakter).")
	}
	parsedEmail, err := mail.ParseAddress(value.Email)
	if err != nil || parsedEmail.Address != value.Email || len(value.Email) > 254 {
		return buyerInfo{}, errors.New("Masukkan alamat email yang valid.")
	}
	phone, err := normalizePhone(value.Phone)
	if err != nil {
		return buyerInfo{}, err
	}
	value.Phone = phone
	fields := []struct{ label, value string }{
		{"Alamat jalan", value.AddressLine},
		{"Kelurahan/desa", value.Subdistrict},
		{"Kecamatan", value.District},
		{"Kota/kabupaten", value.City},
		{"Provinsi", value.Province},
	}
	for _, field := range fields {
		if field.value == "" || len([]rune(field.value)) > 200 {
			return buyerInfo{}, errors.New(field.label + " wajib diisi (maksimal 200 karakter).")
		}
	}
	if len(value.PostalCode) != 5 || !allDigits(value.PostalCode) {
		return buyerInfo{}, errors.New("Kode pos harus terdiri dari 5 angka.")
	}
	if !biteship.ValidAreaID(value.DestinationAreaID) {
		return buyerInfo{}, errors.New("Pilih kecamatan dari hasil pencarian area.")
	}
	if len([]rune(value.DeliveryNote)) > 300 {
		return buyerInfo{}, errors.New("Catatan kurir maksimal 300 karakter.")
	}
	return value, nil
}

func normalizePhone(value string) (string, error) {
	value = strings.TrimSpace(value)
	var digits strings.Builder
	plus := false
	for index, r := range value {
		switch {
		case r >= '0' && r <= '9':
			digits.WriteRune(r)
		case r == '+' && index == 0 && !plus:
			plus = true
		case unicode.IsSpace(r) || r == '-' || r == '(' || r == ')':
		default:
			return "", errors.New("Masukkan nomor HP yang valid, misalnya 081234567890.")
		}
	}
	number := digits.String()
	if number == "" {
		return "", errors.New("Nomor HP wajib diisi.")
	}
	if plus {
		if strings.HasPrefix(number, "620") {
			number = "62" + strings.TrimPrefix(number, "620")
		}
		value = "+" + number
	} else if strings.HasPrefix(number, "0") {
		value = "+62" + strings.TrimPrefix(number, "0")
	} else if strings.HasPrefix(number, "62") {
		value = "+" + number
	} else if strings.HasPrefix(number, "8") {
		value = "+62" + number
	} else {
		return "", errors.New("Gunakan nomor Indonesia, misalnya 081234567890.")
	}
	if len(value) < 9 || len(value) > 16 || value[1] == '0' {
		return "", errors.New("Panjang nomor HP tidak valid.")
	}
	return value, nil
}

func allDigits(value string) bool {
	for _, r := range value {
		if r < '0' || r > '9' {
			return false
		}
	}
	return value != ""
}

type rpcError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *rpcError) Error() string { return e.Message }

func (h *Handler) callRPC(ctx context.Context, function string, payload any, destination any) error {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost,
		h.supabaseURL+"/rest/v1/rpc/"+url.PathEscape(function), bytes.NewReader(encoded))
	if err != nil {
		return err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := h.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var detail rpcError
		_ = json.Unmarshal(body, &detail)
		return &detail
	}
	return json.Unmarshal(body, destination)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
