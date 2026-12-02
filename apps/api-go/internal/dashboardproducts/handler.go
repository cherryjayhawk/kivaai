package dashboardproducts

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/dashboardauth"
	"kiva.local/api-go/internal/postgrest"
)

const productsPath = "/v1/dashboard/products"
const maxProductImageSize = 5 << 20

var (
	floatPrefixPattern = regexp.MustCompile(`^[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)`)
	intPrefixPattern   = regexp.MustCompile(`^[+-]?\d+`)
	productIDPattern   = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	openAIKey      string
	client         *http.Client
	modelClient    *http.Client
	authenticator  *dashboardauth.Authenticator
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		openAIKey:      os.Getenv("OPENAI_API_KEY"),
		client:         &http.Client{Timeout: 15 * time.Second},
		modelClient:    &http.Client{Timeout: 20 * time.Second},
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
	if path == productsPath {
		switch r.Method {
		case http.MethodGet, http.MethodHead:
			h.listProducts(w, r, ctx, principal.TenantID)
		case http.MethodPost:
			h.createProduct(w, r, ctx, principal.TenantID)
		default:
			writeNotFound(w, r)
		}
		return
	}
	if path == productsPath+"/import" {
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.importProducts(w, r, ctx, principal.TenantID)
		return
	}
	if strings.HasPrefix(path, productsPath+"/") {
		parts := strings.Split(strings.TrimPrefix(path, productsPath+"/"), "/")
		if len(parts) == 2 && parts[0] != "" && parts[1] == "image" {
			if r.Method != http.MethodPost {
				writeNotFound(w, r)
				return
			}
			h.uploadProductImage(w, r, ctx, principal.TenantID, parts[0])
			return
		}
	}
	if !strings.HasPrefix(path, productsPath+"/") {
		writeNotFound(w, r)
		return
	}
	parts := strings.Split(strings.TrimPrefix(path, productsPath+"/"), "/")
	if len(parts) == 2 && parts[0] != "" && parts[1] == "embed" {
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.embedProduct(w, ctx, principal.TenantID, parts[0])
		return
	}
	if len(parts) != 1 || parts[0] == "" {
		writeNotFound(w, r)
		return
	}
	productID := parts[0]
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		h.productDetail(w, ctx, principal.TenantID, productID)
	case http.MethodPatch:
		h.updateProduct(w, r, ctx, principal.TenantID, productID)
	case http.MethodDelete:
		h.deleteProduct(w, ctx, principal.TenantID, productID)
	default:
		writeNotFound(w, r)
	}
}

func (h *Handler) listProducts(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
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
	query.Set("select", "id,sku,name,description,price,compare_at_price,category,attributes,stock_quantity,weight_grams,length_cm,width_cm,height_cm,images,is_active,created_at,updated_at")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("order", "created_at.desc")
	if search := r.URL.Query().Get("search"); search != "" {
		pattern := postgrestQuoted("%" + search + "%")
		query.Set("or", "(name.ilike."+pattern+",sku.ilike."+pattern+",description.ilike."+pattern+")")
	}
	if category := r.URL.Query().Get("category"); category != "" {
		query.Set("category", "eq."+postgrestQuoted(category))
	}
	switch r.URL.Query().Get("stock") {
	case "low":
		query.Set("and", "(stock_quantity.gt.0,stock_quantity.lte.10)")
	case "out":
		query.Set("stock_quantity", "lte.0")
	}

	status, body, headers, err := h.request(ctx, http.MethodGet, "/rest/v1/products?"+query.Encode(), nil, "count=exact", fmt.Sprintf("%d-%d", offset, offset+limit-1))
	if err != nil || status < 200 || status >= 300 {
		log.Printf("[Products] List request failed (status %d): %v", status, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar produk."})
		return
	}
	var products []any
	if err := json.Unmarshal(body, &products); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar produk."})
		return
	}

	categories := h.productCategories(ctx, tenantID)
	total := contentRangeTotal(headers.Get("Content-Range"))
	totalPages := 0
	if total > 0 {
		totalPages = int(math.Ceil(float64(total) / float64(limit)))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"products":   products,
		"categories": categories,
		"pagination": map[string]int{"page": page, "limit": limit, "total": total, "totalPages": totalPages},
	})
}

func (h *Handler) productCategories(ctx context.Context, tenantID string) []string {
	query := url.Values{}
	query.Set("select", "category")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("category", "not.is.null")
	query.Set("order", "category.asc")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/products?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		return []string{}
	}
	var rows []struct {
		Category any `json:"category"`
	}
	if json.Unmarshal(body, &rows) != nil {
		return []string{}
	}
	seen := make(map[string]struct{}, len(rows))
	categories := make([]string, 0, len(rows))
	for _, row := range rows {
		category, ok := row.Category.(string)
		if !ok || category == "" {
			continue
		}
		if _, exists := seen[category]; exists {
			continue
		}
		seen[category] = struct{}{}
		categories = append(categories, category)
	}
	return categories
}

func (h *Handler) productDetail(w http.ResponseWriter, ctx context.Context, tenantID, productID string) {
	query := url.Values{}
	query.Set("select", "*")
	query.Set("id", "eq."+postgrestQuoted(productID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/products?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Produk tidak ditemukan."})
		return
	}
	var products []map[string]any
	if json.Unmarshal(body, &products) != nil || len(products) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Produk tidak ditemukan."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"product": products[0]})
}

func (h *Handler) createProduct(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
	body, err := decodeJSONMap(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Body JSON tidak valid."})
		return
	}

	record := map[string]any{"tenant_id": tenantID}
	for _, field := range []string{"sku", "name", "price"} {
		if value, exists := body[field]; exists {
			record[field] = rawJSONValue(value)
		}
	}
	record["description"] = rawOrDefault(body, "description", nil, false)
	record["compare_at_price"] = rawOrDefault(body, "compare_at_price", nil, false)
	record["category"] = rawOrDefault(body, "category", nil, false)
	record["attributes"] = rawOrDefault(body, "attributes", map[string]any{}, false)
	record["stock_quantity"] = rawOrDefault(body, "stock_quantity", 0, true)
	record["weight_grams"] = rawOrDefault(body, "weight_grams", nil, false)
	record["length_cm"] = rawOrDefault(body, "length_cm", nil, false)
	record["width_cm"] = rawOrDefault(body, "width_cm", nil, false)
	record["height_cm"] = rawOrDefault(body, "height_cm", nil, false)
	record["images"] = rawOrDefault(body, "images", []any{}, false)
	record["is_active"] = rawOrDefault(body, "is_active", true, true)
	if !validWeight(record["weight_grams"]) || !validDimension(record["length_cm"]) || !validDimension(record["width_cm"]) || !validDimension(record["height_cm"]) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Berat wajib diisi dalam gram. Dimensi, jika diisi, harus lebih besar dari 0 cm."})
		return
	}

	name := jsString(record["name"])
	description := jsString(record["description"])
	category := jsString(record["category"])
	if embedding, err := h.generateEmbedding(ctx, strings.TrimSpace(name+" "+description+" "+category)); err == nil {
		record["embedding"] = vectorString(embedding)
	} else {
		log.Printf("[Products] Embedding generation failed: %v", err)
	}

	status, responseBody, _, err := h.request(ctx, http.MethodPost, "/rest/v1/products?select=id,sku,name,price,stock_quantity,weight_grams,length_cm,width_cm,height_cm,created_at", record, "return=representation", "")
	if err != nil || status < 200 || status >= 300 {
		if code, _ := postgrestError(responseBody); code == "23505" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "SKU sudah digunakan untuk produk lain."})
			return
		}
		log.Printf("[Products] Create request failed (status %d): %v", status, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal membuat produk."})
		return
	}
	var products []map[string]any
	if json.Unmarshal(responseBody, &products) != nil || len(products) == 0 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal membuat produk."})
		return
	}
	product := products[0]
	selected := map[string]any{}
	for _, field := range []string{"id", "sku", "name", "price", "stock_quantity", "weight_grams", "length_cm", "width_cm", "height_cm", "created_at"} {
		if value, exists := product[field]; exists {
			selected[field] = value
		}
	}
	writeJSON(w, http.StatusCreated, map[string]any{"product": selected})
}

func (h *Handler) updateProduct(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, productID string) {
	body, err := decodeJSONMap(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Body JSON tidak valid."})
		return
	}
	updates := map[string]any{"updated_at": time.Now().UTC().Format(time.RFC3339Nano)}
	allowedFields := []string{"sku", "name", "description", "price", "compare_at_price", "category", "attributes", "stock_quantity", "weight_grams", "length_cm", "width_cm", "height_cm", "images", "is_active"}
	for _, field := range allowedFields {
		if value, exists := body[field]; exists {
			updates[field] = rawJSONValue(value)
		}
	}
	if raw, exists := body["weight_grams"]; exists {
		if !validWeight(rawJSONValue(raw)) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Berat produk wajib berupa bilangan gram lebih besar dari 0."})
			return
		}
	}
	for _, field := range []string{"length_cm", "width_cm", "height_cm"} {
		if value, exists := updates[field]; exists && !validDimension(value) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Dimensi produk, jika diisi, harus lebih besar dari 0 cm."})
			return
		}
	}

	if jsTruthy(updates["name"]) || jsTruthy(updates["description"]) || jsTruthy(updates["category"]) {
		query := url.Values{}
		query.Set("select", "name,description,category")
		query.Set("id", "eq."+postgrestQuoted(productID))
		query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
		query.Set("limit", "1")
		status, responseBody, _, requestErr := h.request(ctx, http.MethodGet, "/rest/v1/products?"+query.Encode(), nil, "", "")
		var currentRows []map[string]any
		if requestErr == nil && status >= 200 && status < 300 && json.Unmarshal(responseBody, &currentRows) == nil && len(currentRows) > 0 {
			current := currentRows[0]
			name := truthyOr(updates["name"], current["name"])
			description := truthyOr(updates["description"], current["description"])
			category := truthyOr(updates["category"], current["category"])
			text := strings.TrimSpace(jsString(name) + " " + jsString(truthyOr(description, "")) + " " + jsString(truthyOr(category, "")))
			if embedding, embeddingErr := h.generateEmbedding(ctx, text); embeddingErr == nil {
				updates["embedding"] = vectorString(embedding)
			} else {
				log.Printf("[Products] Embedding re-generation failed: %v", embeddingErr)
			}
		}
	}

	query := url.Values{}
	query.Set("id", "eq."+postgrestQuoted(productID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	status, responseBody, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/products?"+query.Encode(), updates, "return=representation", "")
	var products []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(responseBody, &products) != nil || len(products) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Produk tidak ditemukan."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"product": products[0]})
}

func (h *Handler) deleteProduct(w http.ResponseWriter, ctx context.Context, tenantID, productID string) {
	query := url.Values{}
	query.Set("id", "eq."+postgrestQuoted(productID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	status, _, _, err := h.request(ctx, http.MethodDelete, "/rest/v1/products?"+query.Encode(), nil, "return=minimal", "")
	if err != nil || status < 200 || status >= 300 {
		log.Printf("[Products] Delete request failed (status %d): %v", status, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal menghapus produk."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"message": "Produk berhasil dihapus."})
}

func (h *Handler) uploadProductImage(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, productID string) {
	if !productIDPattern.MatchString(productID) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Produk tidak ditemukan."})
		return
	}
	if h.supabaseURL == "" || h.serviceRoleKey == "" {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Layanan penyimpanan belum dikonfigurasi."})
		return
	}

	productQuery := url.Values{}
	productQuery.Set("select", "id")
	productQuery.Set("id", "eq."+postgrestQuoted(productID))
	productQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	productQuery.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/products?"+productQuery.Encode(), nil, "", "")
	var ownedProducts []struct {
		ID string `json:"id"`
	}
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &ownedProducts) != nil || len(ownedProducts) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Produk tidak ditemukan."})
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxProductImageSize+(1<<20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Ukuran gambar maksimal 5 MB."})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Pilih file gambar untuk diunggah."})
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	file, fileHeader, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Pilih file gambar untuk diunggah."})
		return
	}
	defer file.Close()
	if fileHeader.Size > maxProductImageSize {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Ukuran gambar maksimal 5 MB."})
		return
	}
	contents, err := io.ReadAll(io.LimitReader(file, maxProductImageSize+1))
	if err != nil || len(contents) == 0 || len(contents) > maxProductImageSize {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "File gambar tidak valid atau terlalu besar."})
		return
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(contents))
	if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 10000 || config.Height > 10000 || int64(config.Width)*int64(config.Height) > 40000000 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Gambar tidak valid atau dimensinya terlalu besar."})
		return
	}
	mimeType, extension := productImageFormat(format)
	if mimeType == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Format gambar yang didukung: JPEG, PNG, dan GIF."})
		return
	}

	var randomBytes [16]byte
	if _, err := rand.Read(randomBytes[:]); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal menyiapkan file gambar."})
		return
	}
	storagePath := tenantID + "/products/" + productID + "/" + hex.EncodeToString(randomBytes[:]) + extension
	uploadPath := "/storage/v1/object/product-images/" + escapeProductStoragePath(storagePath)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.supabaseURL+uploadPath, bytes.NewReader(contents))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal menyiapkan upload gambar."})
		return
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Content-Type", mimeType)
	request.Header.Set("Accept", "application/json")
	response, err := h.client.Do(request)
	if err != nil {
		log.Printf("[Products] Image upload request failed: %v", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Gagal mengunggah gambar ke penyimpanan."})
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1<<20))
	response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		log.Printf("[Products] Storage upload failed (status %d)", response.StatusCode)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Gagal mengunggah gambar ke penyimpanan."})
		return
	}

	imageURL := h.supabaseURL + "/storage/v1/object/public/product-images/" + escapeProductStoragePath(storagePath)
	updateQuery := url.Values{}
	updateQuery.Set("id", "eq."+postgrestQuoted(productID))
	updateQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	status, body, _, err = h.request(ctx, http.MethodPatch, "/rest/v1/products?"+updateQuery.Encode(), map[string]any{
		"images":     []string{imageURL},
		"updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	}, "return=representation", "")
	var updatedProducts []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &updatedProducts) != nil || len(updatedProducts) == 0 {
		_, _, _, cleanupErr := h.request(ctx, http.MethodDelete, "/storage/v1/object/product-images", map[string]any{"prefixes": []string{storagePath}}, "", "")
		log.Printf("[Products] Image record update failed (status %d, request error %v, cleanup error %v)", status, err, cleanupErr)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gambar terunggah tetapi gagal ditautkan ke produk."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"imageUrl": imageURL, "product": updatedProducts[0]})
}

func productImageFormat(format string) (string, string) {
	switch format {
	case "jpeg":
		return "image/jpeg", ".jpg"
	case "png":
		return "image/png", ".png"
	case "gif":
		return "image/gif", ".gif"
	default:
		return "", ""
	}
}

func escapeProductStoragePath(path string) string {
	parts := strings.Split(path, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}

func (h *Handler) importProducts(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
	body, err := decodeJSONMapLimit(w, r, 8<<20)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Body JSON tidak valid."})
		return
	}
	productsRaw, exists := body["products"]
	var input []json.RawMessage
	if !exists || len(productsRaw) == 0 || productsRaw[0] != '[' || json.Unmarshal(productsRaw, &input) != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Field \"products\" harus berupa array."})
		return
	}

	rows := make([]map[string]any, 0, len(input))
	for _, rawProduct := range input {
		var product map[string]json.RawMessage
		if err := json.Unmarshal(rawProduct, &product); err != nil || product == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Setiap produk harus berupa object JSON."})
			return
		}
		sku := rawJSONValue(product["sku"])
		if !jsTruthy(sku) {
			sku = randomSKU()
		}
		row := map[string]any{
			"tenant_id":        tenantID,
			"sku":              sku,
			"description":      rawOrDefault(product, "description", nil, false),
			"price":            jsParsePrice(rawJSONValue(product["price"])),
			"compare_at_price": nil,
			"category":         rawOrDefault(product, "category", nil, false),
			"attributes":       rawOrDefault(product, "attributes", map[string]any{}, false),
			"stock_quantity":   jsParseIntOrZero(rawJSONValue(product["stock_quantity"])),
			"weight_grams":     rawJSONValue(product["weight_grams"]),
			"length_cm":        nullablePositiveNumber(rawJSONValue(product["length_cm"])),
			"width_cm":         nullablePositiveNumber(rawJSONValue(product["width_cm"])),
			"height_cm":        nullablePositiveNumber(rawJSONValue(product["height_cm"])),
			"images":           rawOrDefault(product, "images", []any{}, false),
			"is_active":        true,
		}
		if name, exists := product["name"]; exists {
			row["name"] = rawJSONValue(name)
		}
		if !jsTruthy(row["name"]) || !validWeight(row["weight_grams"]) || !validDimension(row["length_cm"]) || !validDimension(row["width_cm"]) || !validDimension(row["height_cm"]) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Setiap produk impor wajib memiliki nama dan berat dalam gram; dimensi opsional harus lebih besar dari 0 cm."})
			return
		}
		compareAtPrice := rawJSONValue(product["compare_at_price"])
		if jsTruthy(compareAtPrice) {
			row["compare_at_price"] = jsParseFloatOrNull(compareAtPrice)
		}
		rows = append(rows, row)
	}

	const batchSize = 50
	imported, failed := 0, 0
	for start := 0; start < len(rows); start += batchSize {
		end := start + batchSize
		if end > len(rows) {
			end = len(rows)
		}
		status, _, _, requestErr := h.request(ctx, http.MethodPost, "/rest/v1/products", rows[start:end], "return=minimal", "")
		if requestErr != nil || status < 200 || status >= 300 {
			log.Printf("[Products] Import batch failed (status %d): %v", status, requestErr)
			failed += end - start
		} else {
			imported += end - start
		}
	}

	if imported > 0 {
		go h.generateProductEmbeddings(context.Background(), tenantID)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"message":  fmt.Sprintf("Import selesai: %d berhasil, %d gagal.", imported, failed),
		"imported": imported,
		"failed":   failed,
		"total":    len(rows),
	})
}

func (h *Handler) embedProduct(w http.ResponseWriter, ctx context.Context, tenantID, productID string) {
	query := url.Values{}
	query.Set("select", "name,description,category")
	query.Set("id", "eq."+postgrestQuoted(productID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/products?"+query.Encode(), nil, "", "")
	var products []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &products) != nil || len(products) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Produk tidak ditemukan."})
		return
	}
	product := products[0]
	text := strings.TrimSpace(jsString(product["name"]) + " " + jsString(product["description"]) + " " + jsString(product["category"]))
	embedding, err := h.generateEmbedding(ctx, text)
	if err != nil {
		log.Printf("[Products] Embedding generation failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal membuat embedding produk."})
		return
	}
	updateQuery := url.Values{}
	updateQuery.Set("id", "eq."+postgrestQuoted(productID))
	updateQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	_, _, _, _ = h.request(ctx, http.MethodPatch, "/rest/v1/products?"+updateQuery.Encode(), map[string]any{
		"embedding": vectorString(embedding),
	}, "return=minimal", "")
	writeJSON(w, http.StatusOK, map[string]string{"message": "Embedding berhasil di-generate."})
}

func (h *Handler) generateProductEmbeddings(ctx context.Context, tenantID string) {
	query := url.Values{}
	query.Set("select", "id,name,description,category")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("embedding", "is.null")
	query.Set("limit", "100")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/products?"+query.Encode(), nil, "", "")
	var products []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &products) != nil {
		log.Printf("[Products] Could not load products for embedding (status %d): %v", status, err)
		return
	}
	for _, product := range products {
		id := jsString(product["id"])
		text := strings.TrimSpace(jsString(product["name"]) + " " + jsString(product["description"]) + " " + jsString(product["category"]))
		embedding, embeddingErr := h.generateEmbedding(ctx, text)
		if embeddingErr != nil {
			log.Printf("[Products] Embedding failed for %s: %v", id, embeddingErr)
			continue
		}
		updateQuery := url.Values{}
		updateQuery.Set("id", "eq."+postgrestQuoted(id))
		updateQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
		updateStatus, _, _, updateErr := h.request(ctx, http.MethodPatch, "/rest/v1/products?"+updateQuery.Encode(), map[string]any{
			"embedding": vectorString(embedding),
		}, "return=minimal", "")
		if updateErr != nil || updateStatus < 200 || updateStatus >= 300 {
			log.Printf("[Products] Could not save embedding for %s (status %d): %v", id, updateStatus, updateErr)
		}
	}
	log.Printf("[Products] Generated embeddings for %d products", len(products))
}

func (h *Handler) generateEmbedding(ctx context.Context, text string) ([]float64, error) {
	if h.openAIKey == "" {
		return nil, fmt.Errorf("OPENAI_API_KEY is not configured")
	}
	runes := []rune(text)
	if len(runes) > 32000 {
		text = string(runes[:32000])
	}
	payload, err := json.Marshal(map[string]any{"model": "text-embedding-3-small", "input": text})
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.openai.com/v1/embeddings", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+h.openAIKey)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := h.modelClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("OpenAI embedding request returned HTTP %d", response.StatusCode)
	}
	var result struct {
		Data []struct {
			Embedding []float64 `json:"embedding"`
		} `json:"data"`
	}
	if err := json.Unmarshal(responseBody, &result); err != nil {
		return nil, err
	}
	if len(result.Data) == 0 || len(result.Data[0].Embedding) == 0 {
		return nil, fmt.Errorf("OpenAI returned no embedding")
	}
	return result.Data[0].Embedding, nil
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

func decodeJSONMap(w http.ResponseWriter, r *http.Request) (map[string]json.RawMessage, error) {
	return decodeJSONMapLimit(w, r, 1<<20)
}

func decodeJSONMapLimit(w http.ResponseWriter, r *http.Request, maxBytes int64) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBytes))
	var body map[string]json.RawMessage
	if err := decoder.Decode(&body); err != nil {
		return nil, err
	}
	if body == nil {
		return nil, fmt.Errorf("expected JSON object")
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return nil, fmt.Errorf("unexpected data after JSON object")
	}
	return body, nil
}

func randomSKU() string {
	var randomBytes [4]byte
	if _, err := rand.Read(randomBytes[:]); err != nil {
		return fmt.Sprintf("SKU-%08x", time.Now().UnixNano())
	}
	return "SKU-" + hex.EncodeToString(randomBytes[:])
}

func jsParseFloatOrNull(value any) any {
	input := strings.TrimSpace(jsString(value))
	prefix := floatPrefixPattern.FindString(input)
	if prefix == "" {
		return nil
	}
	if strings.HasSuffix(prefix, "Infinity") {
		return nil // JSON.stringify converts non-finite numbers to null.
	}
	parsed, err := strconv.ParseFloat(prefix, 64)
	if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
		return nil
	}
	return parsed
}

func jsParsePrice(value any) any {
	input := strings.TrimSpace(jsString(value))
	prefix := floatPrefixPattern.FindString(input)
	if prefix == "" {
		return float64(0)
	}
	if strings.HasSuffix(prefix, "Infinity") {
		return nil
	}
	parsed, err := strconv.ParseFloat(prefix, 64)
	if err != nil || math.IsInf(parsed, 0) || math.IsNaN(parsed) {
		return nil
	}
	if parsed == 0 {
		return float64(0)
	}
	return parsed
}

func jsParseIntOrZero(value any) int {
	if !jsTruthy(value) {
		return 0
	}
	prefix := intPrefixPattern.FindString(strings.TrimSpace(jsString(value)))
	if prefix == "" {
		return 0
	}
	parsed, err := strconv.Atoi(prefix)
	if err != nil {
		return 0
	}
	return parsed
}

func validWeight(value any) bool {
	weight, ok := numericValue(value)
	return ok && weight > 0 && weight <= 1000000 && math.Trunc(weight) == weight
}

func validDimension(value any) bool {
	if value == nil {
		return true
	}
	dimension, ok := numericValue(value)
	return ok && dimension > 0 && dimension <= 100000 && !math.IsInf(dimension, 0) && !math.IsNaN(dimension)
}

func nullablePositiveNumber(value any) any {
	if value == nil || value == "" {
		return nil
	}
	return value
}

func numericValue(value any) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		return typed, !math.IsInf(typed, 0) && !math.IsNaN(typed)
	case json.Number:
		parsed, err := typed.Float64()
		return parsed, err == nil && !math.IsInf(parsed, 0) && !math.IsNaN(parsed)
	case int:
		return float64(typed), true
	case int64:
		return float64(typed), true
	default:
		return 0, false
	}
}

func rawJSONValue(raw json.RawMessage) any {
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil
	}
	return value
}

func rawOrDefault(body map[string]json.RawMessage, key string, fallback any, nullish bool) any {
	raw, exists := body[key]
	if !exists {
		return fallback
	}
	value := rawJSONValue(raw)
	if nullish {
		if value == nil {
			return fallback
		}
		return value
	}
	if !jsTruthy(value) {
		return fallback
	}
	return value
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

func truthyOr(value, fallback any) any {
	if jsTruthy(value) {
		return value
	}
	return fallback
}

func jsString(value any) string {
	if value == nil {
		return ""
	}
	switch typed := value.(type) {
	case string:
		return typed
	case map[string]any:
		return "[object Object]"
	case []any:
		parts := make([]string, len(typed))
		for i, item := range typed {
			parts[i] = jsString(item)
		}
		return strings.Join(parts, ",")
	default:
		return fmt.Sprint(value)
	}
}

func vectorString(embedding []float64) string {
	encoded, err := json.Marshal(embedding)
	if err != nil {
		return "[]"
	}
	return string(encoded)
}

func postgrestError(body []byte) (string, string) {
	var parsed struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	if json.Unmarshal(body, &parsed) != nil {
		return "", ""
	}
	return parsed.Code, parsed.Message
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

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeNotFound(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not Found", "message": "Route " + r.Method + " " + r.URL.Path + " not found"})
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
