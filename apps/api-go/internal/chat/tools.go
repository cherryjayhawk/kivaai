package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"kiva.local/api-go/internal/postgrest"
)

type toolContext struct {
	TenantID  string
	SessionID string
	ContactID *string
}

type productRecord struct {
	ID             string          `json:"id"`
	SKU            string          `json:"sku"`
	Name           string          `json:"name"`
	Description    string          `json:"description"`
	Price          json.RawMessage `json:"price"`
	CompareAtPrice json.RawMessage `json:"compare_at_price"`
	Category       *string         `json:"category"`
	Attributes     json.RawMessage `json:"attributes"`
	StockQuantity  int             `json:"stock_quantity"`
	Images         []string        `json:"images"`
	IsActive       bool            `json:"is_active"`
}

type postgrestError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func chatToolSchemas() []openAIToolSchema {
	return []openAIToolSchema{
		toolSchema("searchProducts", "Search the tenant product catalog by keyword, category, price range, and stock.", objectSchema(map[string]any{
			"query":    stringSchema("Keyword or natural language search query"),
			"category": stringSchema("Optional product category"),
			"maxPrice": numberSchema("Maximum price in IDR"),
			"minPrice": numberSchema("Minimum price in IDR"),
			"inStock":  map[string]any{"type": "boolean", "description": "Only show in-stock products", "default": true},
		}, []string{"query"})),
		toolSchema("searchDocs", "Search the tenant knowledge base for FAQ, policy, and business information.", objectSchema(map[string]any{
			"query": stringSchema("Search query in natural language or keywords"),
		}, []string{"query"})),
		toolSchema("checkStock", "Check current stock for a product by exact SKU or name.", objectSchema(map[string]any{
			"query": stringSchema("Product name or SKU to check stock for"),
		}, []string{"query"})),
		toolSchema("compareProducts", "Compare 2 to 3 products by price, stock, category, and attributes.", objectSchema(map[string]any{
			"products": map[string]any{"type": "array", "items": stringSchema("Product name or SKU"), "minItems": 2, "maxItems": 3},
		}, []string{"products"})),
		toolSchema("captureLead", "Save contact information the customer voluntarily shares and optionally add tags.", objectSchema(map[string]any{
			"name":  stringSchema("Customer name"),
			"phone": stringSchema("Customer phone number"),
			"email": stringSchema("Customer email address"),
			"tags":  map[string]any{"type": "array", "items": stringSchema("Contact tag"), "description": "Tags to categorize the contact"},
		}, nil)),
		toolSchema("handoff", "Escalate this conversation to a human customer service agent.", objectSchema(map[string]any{
			"reason":   stringSchema("Optional reason for escalation; include the complete order reference if the customer provided it"),
			"caseType": map[string]any{"type": "string", "enum": []string{"general", "complaint", "return_refund", "order_issue", "privacy_request"}, "description": "Classify the request so the merchant can follow the correct handling steps"},
		}, nil)),
		toolSchema("addToCart", "Add a product by exact name or SKU to the current cart; validates stock.", objectSchema(map[string]any{
			"productName": stringSchema("Exact product name or SKU"),
			"quantity":    map[string]any{"type": "integer", "minimum": 1, "maximum": 10000, "default": 1},
		}, []string{"productName"})),
		toolSchema("getCart", "View the current shopping cart contents, quantities, prices, and total.", objectSchema(map[string]any{}, nil)),
		toolSchema("removeFromCart", "Remove a product by name or SKU, or clear the cart when productName is omitted.", objectSchema(map[string]any{
			"productName": stringSchema("Optional product name or SKU; omit to clear the cart"),
		}, nil)),
		toolSchema("showBuyerInfoForm", "Display the buyer information form inline in the conversation so the customer can fill in or update their details. This form is independent of the cart and can be shown when there are no products. Never ask the customer to send private details in chat.", objectSchema(map[string]any{}, nil)),
		toolSchema("checkout", "Prepare the buyer information form and itemized checkout review for the current cart. Checkout requires both cart items and complete buyer information. Do not create or resume a payment; the buyer must confirm in the widget first.", objectSchema(map[string]any{
			"paymentMethod": map[string]any{"type": "string", "enum": []string{"qris"}, "default": "qris", "description": "Use QRIS"},
		}, nil)),
		toolSchema("trackOrder", "Check an order's payment, shipment status, next fulfillment step, and available digital downloads. Explain the returned progressMessage, which distinguishes payment received from seller preparation and courier pickup. A full order ID from a receipt can recover an order from an earlier chat session; partial IDs only search this session.", objectSchema(map[string]any{
			"orderId": stringSchema("Full order ID from the receipt, or a partial ID for an order in this session"),
		}, []string{"orderId"})),
		toolSchema("orderHistory", "List recent orders for the contact linked to this session, or for this chat session when no contact is linked. Each order includes progressMessage describing whether payment is pending, the seller is preparing it, or shipment is underway.", objectSchema(map[string]any{
			"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": 10, "default": 5, "description": "Number of recent orders to return"},
		}, nil)),
	}
}

func toolSchema(name, description string, parameters map[string]any) openAIToolSchema {
	return openAIToolSchema{Type: "function", Function: openAIToolFunction{Name: name, Description: description, Parameters: parameters}}
}

func objectSchema(properties map[string]any, required []string) map[string]any {
	schema := map[string]any{"type": "object", "properties": properties}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

func stringSchema(description string) map[string]any {
	return map[string]any{"type": "string", "description": description}
}

func numberSchema(description string) map[string]any {
	return map[string]any{"type": "number", "description": description}
}

func (h *Handler) executeTool(ctx context.Context, params agentParams, name string, raw json.RawMessage) (any, error) {
	toolCtx := toolContext{TenantID: params.TenantID, SessionID: params.SessionID, ContactID: params.ContactID}
	switch name {
	case "searchProducts":
		var args struct {
			Query    string   `json:"query"`
			Category *string  `json:"category"`
			MaxPrice *float64 `json:"maxPrice"`
			MinPrice *float64 `json:"minPrice"`
			InStock  *bool    `json:"inStock"`
		}
		if err := decodeToolArguments(raw, &args); err != nil || args.Query == "" {
			return nil, fmt.Errorf("invalid searchProducts arguments")
		}
		return h.searchProducts(ctx, toolCtx, args)
	case "searchDocs":
		var args struct {
			Query string `json:"query"`
		}
		if err := decodeToolArguments(raw, &args); err != nil || args.Query == "" {
			return nil, fmt.Errorf("invalid searchDocs arguments")
		}
		return h.searchDocs(ctx, toolCtx, args.Query)
	case "checkStock":
		var args struct {
			Query string `json:"query"`
		}
		if err := decodeToolArguments(raw, &args); err != nil || args.Query == "" {
			return nil, fmt.Errorf("invalid checkStock arguments")
		}
		return h.checkStock(ctx, toolCtx, args.Query)
	case "compareProducts":
		var args struct {
			Products []string `json:"products"`
		}
		if err := decodeToolArguments(raw, &args); err != nil || len(args.Products) < 2 || len(args.Products) > 3 {
			return nil, fmt.Errorf("invalid compareProducts arguments")
		}
		for _, product := range args.Products {
			if product == "" {
				return nil, fmt.Errorf("invalid compareProducts arguments")
			}
		}
		return h.compareProducts(ctx, toolCtx, args.Products)
	case "captureLead":
		var args struct {
			Name  *string  `json:"name"`
			Phone *string  `json:"phone"`
			Email *string  `json:"email"`
			Tags  []string `json:"tags"`
		}
		if err := decodeToolArguments(raw, &args); err != nil {
			return nil, fmt.Errorf("invalid captureLead arguments")
		}
		return h.captureLead(ctx, toolCtx, args.Name, args.Phone, args.Email, args.Tags)
	case "handoff":
		var args struct {
			Reason   *string `json:"reason"`
			CaseType *string `json:"caseType"`
		}
		if err := decodeToolArguments(raw, &args); err != nil {
			return nil, fmt.Errorf("invalid handoff arguments")
		}
		return h.handoff(ctx, toolCtx, args.Reason, args.CaseType)
	case "addToCart":
		var args struct {
			ProductName string `json:"productName"`
			Quantity    *int   `json:"quantity"`
		}
		if err := decodeToolArguments(raw, &args); err != nil || args.ProductName == "" {
			return nil, fmt.Errorf("invalid addToCart arguments")
		}
		quantity := 1
		if args.Quantity != nil {
			quantity = *args.Quantity
		}
		if quantity < 1 || quantity > 10000 {
			return nil, fmt.Errorf("invalid addToCart arguments")
		}
		return h.mutateCart(ctx, toolCtx, "add", args.ProductName, quantity)
	case "getCart":
		if len(strings.TrimSpace(string(raw))) > 0 && string(raw) != "{}" {
			var args map[string]json.RawMessage
			if err := decodeToolArguments(raw, &args); err != nil || len(args) != 0 {
				return nil, fmt.Errorf("invalid getCart arguments")
			}
		}
		return h.getCart(ctx, toolCtx)
	case "removeFromCart":
		var args struct {
			ProductName *string `json:"productName"`
		}
		if err := decodeToolArguments(raw, &args); err != nil {
			return nil, fmt.Errorf("invalid removeFromCart arguments")
		}
		product := ""
		if args.ProductName != nil {
			product = *args.ProductName
			if product == "" {
				return nil, fmt.Errorf("invalid removeFromCart arguments")
			}
		}
		return h.mutateCart(ctx, toolCtx, map[bool]string{true: "remove", false: "clear"}[product != ""], product, 0)
	case "showBuyerInfoForm":
		var args map[string]json.RawMessage
		if err := decodeToolArguments(raw, &args); err != nil || len(args) != 0 {
			return nil, fmt.Errorf("invalid showBuyerInfoForm arguments")
		}
		return map[string]any{"success": true}, nil
	case "checkout":
		var args struct {
			PaymentMethod *string `json:"paymentMethod"`
		}
		if err := decodeToolArguments(raw, &args); err != nil {
			return nil, fmt.Errorf("invalid checkout arguments")
		}
		if args.PaymentMethod != nil && *args.PaymentMethod != "qris" {
			return map[string]any{"success": false, "message": "Saat ini hanya QRIS yang tersedia."}, nil
		}
		return h.paymentService.Checkout(ctx, params.TenantID, params.SessionID)
	case "trackOrder":
		var args struct {
			OrderID string `json:"orderId"`
		}
		if err := decodeToolArguments(raw, &args); err != nil || strings.TrimSpace(args.OrderID) == "" || len([]rune(args.OrderID)) > 200 {
			return nil, fmt.Errorf("invalid trackOrder arguments")
		}
		return h.trackOrder(ctx, toolCtx, args.OrderID)
	case "orderHistory":
		var args struct {
			Limit *int `json:"limit"`
		}
		if err := decodeToolArguments(raw, &args); err != nil {
			return nil, fmt.Errorf("invalid orderHistory arguments")
		}
		limit := 5
		if args.Limit != nil {
			limit = *args.Limit
		}
		if limit < 1 || limit > 10 {
			return nil, fmt.Errorf("invalid orderHistory arguments")
		}
		return h.orderHistory(ctx, toolCtx, limit)
	default:
		return nil, fmt.Errorf("tool %q not found", name)
	}
}

func decodeToolArguments(raw json.RawMessage, destination any) error {
	if len(raw) == 0 || string(raw) == "null" {
		return fmt.Errorf("tool arguments are missing")
	}
	return json.Unmarshal(raw, destination)
}

func (h *Handler) searchProducts(ctx context.Context, toolCtx toolContext, args struct {
	Query    string   `json:"query"`
	Category *string  `json:"category"`
	MaxPrice *float64 `json:"maxPrice"`
	MinPrice *float64 `json:"minPrice"`
	InStock  *bool    `json:"inStock"`
}) (any, error) {
	if embedding, err := h.generateEmbedding(ctx, args.Query); err == nil {
		var semanticProducts []productRecord
		rpcErr := h.getRPC(ctx, "match_products", map[string]any{
			"query_embedding": mustJSON(embedding),
			"match_tenant_id": toolCtx.TenantID,
			"match_count":     5,
			"match_threshold": 0.3,
		}, &semanticProducts)
		if rpcErr == nil && len(semanticProducts) > 0 {
			filtered := make([]productRecord, 0, len(semanticProducts))
			for _, product := range semanticProducts {
				if args.Category != nil && *args.Category != "" &&
					(product.Category == nil || !strings.EqualFold(*product.Category, *args.Category)) {
					continue
				}
				price := parseNumber(product.Price)
				if args.MaxPrice != nil && *args.MaxPrice > 0 && price > *args.MaxPrice {
					continue
				}
				if args.MinPrice != nil && *args.MinPrice > 0 && price < *args.MinPrice {
					continue
				}
				if (args.InStock == nil || *args.InStock) && product.StockQuantity <= 0 {
					continue
				}
				filtered = append(filtered, product)
			}
			if len(filtered) > 0 {
				formatted := make([]map[string]any, 0, len(filtered))
				for _, product := range filtered {
					formatted = append(formatted, formatProduct(product, 200))
				}
				return map[string]any{"found": true, "searchType": "semantic", "products": formatted}, nil
			}
		}
	}

	fields := []string{"name", "description", "category"}
	searchTerms := productSearchTerms(args.Query)
	products := make([]productRecord, 0, 5)
	seen := map[string]bool{}
	for _, term := range searchTerms {
		for _, field := range fields {
			query := url.Values{}
			query.Set("select", "id,sku,name,description,price,compare_at_price,category,attributes,stock_quantity,images,is_active")
			query.Set("tenant_id", "eq."+toolCtx.TenantID)
			query.Set("is_active", "eq.true")
			query.Set(field, ilikeContains(term))
			if args.Category != nil && *args.Category != "" {
				query.Add("category", ilikeContains(*args.Category))
			}
			if args.MaxPrice != nil {
				query.Add("price", "lte."+strconv.FormatFloat(*args.MaxPrice, 'f', -1, 64))
			}
			if args.MinPrice != nil {
				query.Add("price", "gte."+strconv.FormatFloat(*args.MinPrice, 'f', -1, 64))
			}
			if args.InStock == nil || *args.InStock {
				query.Set("stock_quantity", "gt.0")
			}
			query.Set("limit", "5")
			var rows []productRecord
			if err := h.getRows(ctx, "products", query, &rows); err != nil {
				return map[string]any{"found": false, "message": "Terjadi kesalahan saat mencari produk."}, nil
			}
			for _, product := range rows {
				if !seen[product.ID] {
					seen[product.ID] = true
					products = append(products, product)
					if len(products) == 5 {
						break
					}
				}
			}
			if len(products) == 5 {
				break
			}
		}
		if len(products) == 5 {
			break
		}
	}
	if len(products) == 0 && (args.Category == nil || *args.Category == "") {
		for _, category := range productSearchFallbackCategories(args.Query) {
			query := url.Values{}
			query.Set("select", "id,sku,name,description,price,compare_at_price,category,attributes,stock_quantity,images,is_active")
			query.Set("tenant_id", "eq."+toolCtx.TenantID)
			query.Set("is_active", "eq.true")
			query.Set("category", ilikeContains(category))
			if args.MaxPrice != nil {
				query.Add("price", "lte."+strconv.FormatFloat(*args.MaxPrice, 'f', -1, 64))
			}
			if args.MinPrice != nil {
				query.Add("price", "gte."+strconv.FormatFloat(*args.MinPrice, 'f', -1, 64))
			}
			if args.InStock == nil || *args.InStock {
				query.Set("stock_quantity", "gt.0")
			}
			query.Set("order", "stock_quantity.desc,name.asc")
			query.Set("limit", "20")
			if err := h.getRows(ctx, "products", query, &products); err != nil {
				return map[string]any{"found": false, "message": "Terjadi kesalahan saat mencari produk."}, nil
			}
			if len(products) > 0 {
				formatted := make([]map[string]any, 0, len(products))
				for _, product := range products {
					formatted = append(formatted, formatProduct(product, 200))
				}
				return map[string]any{
					"found": true, "searchType": "category_fallback", "matchedCategory": category,
					"products": formatted,
				}, nil
			}
		}
	}
	if len(products) == 0 {
		return map[string]any{"found": false, "message": "Tidak ada produk yang cocok dengan pencarian Anda."}, nil
	}
	formatted := make([]map[string]any, 0, len(products))
	for _, product := range products {
		formatted = append(formatted, formatProduct(product, 200))
	}
	return map[string]any{"found": true, "searchType": "keyword", "products": formatted}, nil
}

func productSearchTerms(query string) []string {
	stopWords := map[string]bool{
		"ada": true, "apa": true, "apakah": true, "apaaja": true, "aja": true,
		"cari": true, "carikan": true, "dengan": true, "dong": true, "ini": true, "itu": true,
		"mau": true, "ingin": true, "saya": true, "aku": true, "kami": true, "yang": true,
		"untuk": true, "dan": true, "atau": true, "di": true, "ke": true, "dari": true,
		"produk": true, "barang": true, "katalog": true, "tolong": true, "please": true,
	}
	terms := make([]string, 0, 8)
	seen := make(map[string]bool)
	add := func(term string) {
		term = strings.TrimSpace(strings.ToLower(term))
		if term != "" && !seen[term] {
			seen[term] = true
			terms = append(terms, term)
		}
	}
	for _, token := range strings.FieldsFunc(strings.ToLower(query), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}) {
		if len([]rune(token)) < 2 || stopWords[token] {
			continue
		}
		add(token)
		switch token {
		case "deodorant", "deodoran", "antiperspirant", "antiperspiran":
			add("deodorant")
			add("deodoran")
			add("antiperspirant")
			add("antiperspiran")
		case "shampoo", "sampo":
			add("shampoo")
			add("sampo")
		case "sneaker", "sneakers":
			add("sneaker")
			add("sneakers")
		}
		if len(terms) >= 12 {
			break
		}
	}
	return terms
}

func productSearchFallbackCategories(query string) []string {
	terms := productSearchTerms(query)
	for _, term := range terms {
		switch term {
		case "deodorant", "deodoran", "antiperspirant", "antiperspiran":
			return []string{"perawatan"}
		}
	}
	return nil
}

func (h *Handler) searchDocs(ctx context.Context, toolCtx toolContext, queryText string) (any, error) {
	if embedding, err := h.generateEmbedding(ctx, queryText); err == nil {
		var chunks []struct {
			Content    string          `json:"content"`
			Similarity float64         `json:"similarity"`
			Metadata   json.RawMessage `json:"metadata"`
		}
		rpcErr := h.getRPC(ctx, "match_document_chunks", map[string]any{
			"query_embedding": mustJSON(embedding),
			"match_tenant_id": toolCtx.TenantID,
			"match_count":     3,
			"match_threshold": 0.3,
		}, &chunks)
		if rpcErr == nil {
			if len(chunks) == 0 {
				return map[string]any{"found": false, "message": "Tidak ditemukan informasi yang relevan dalam knowledge base."}, nil
			}
			results := make([]map[string]any, 0, len(chunks))
			for _, chunk := range chunks {
				results = append(results, map[string]any{
					"content": chunk.Content, "similarity": chunk.Similarity,
					"metadata": decodeJSONValue(chunk.Metadata, map[string]any{}),
				})
			}
			return map[string]any{"found": true, "results": results}, nil
		}
	}

	query := url.Values{}
	query.Set("select", "content,metadata")
	query.Set("tenant_id", "eq."+toolCtx.TenantID)
	query.Set("content", ilikeContains(queryText))
	query.Set("limit", "3")
	var rows []struct {
		Content  string          `json:"content"`
		Metadata json.RawMessage `json:"metadata"`
	}
	if err := h.getRows(ctx, "document_chunks", query, &rows); err != nil || len(rows) == 0 {
		return map[string]any{"found": false, "message": "Tidak ditemukan informasi yang relevan dalam knowledge base."}, nil
	}
	results := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		results = append(results, map[string]any{"content": row.Content, "metadata": decodeJSONValue(row.Metadata, map[string]any{})})
	}
	return map[string]any{"found": true, "results": results}, nil
}

func (h *Handler) checkStock(ctx context.Context, toolCtx toolContext, search string) (any, error) {
	product, err := h.findProduct(ctx, toolCtx.TenantID, search, false)
	if err != nil || product == nil {
		return map[string]any{"found": false, "message": fmt.Sprintf("Produk %q tidak ditemukan di katalog.", search)}, nil
	}
	stockStatus := "tersedia"
	if product.StockQuantity <= 0 {
		stockStatus = "habis"
	} else if product.StockQuantity <= 10 {
		stockStatus = "stok terbatas"
	}
	return map[string]any{"found": true, "product": map[string]any{
		"name": product.Name, "sku": product.SKU, "stockQuantity": product.StockQuantity,
		"status": stockStatus, "isActive": product.IsActive, "price": parseNumber(product.Price),
	}}, nil
}

func (h *Handler) compareProducts(ctx context.Context, toolCtx toolContext, queries []string) (any, error) {
	found := make([]map[string]any, 0, len(queries))
	notFound := make([]string, 0)
	for _, search := range queries {
		product, err := h.findProduct(ctx, toolCtx.TenantID, search, true)
		if err != nil || product == nil {
			notFound = append(notFound, search)
			continue
		}
		found = append(found, formatProduct(*product, 150))
	}
	if len(found) < 2 {
		return map[string]any{
			"success": false,
			"message": fmt.Sprintf("Tidak cukup produk ditemukan untuk perbandingan. Tidak ditemukan: %s", strings.Join(notFound, ", ")),
			"found":   len(found),
		}, nil
	}
	cheapest, mostStock := found[0], found[0]
	attributeKeys := make(map[string]bool)
	for _, product := range found {
		if numericValue(product["price"]) < numericValue(cheapest["price"]) {
			cheapest = product
		}
		if numericValue(product["stockQuantity"]) > numericValue(mostStock["stockQuantity"]) {
			mostStock = product
		}
		attributes, _ := product["attributes"].(map[string]any)
		for key := range attributes {
			attributeKeys[key] = true
		}
	}
	keys := make([]string, 0, len(attributeKeys))
	for key := range attributeKeys {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return map[string]any{
		"success":    true,
		"comparison": found,
		"highlights": map[string]any{
			"cheapest": cheapest["name"], "cheapestPrice": cheapest["price"],
			"mostStock": mostStock["name"], "mostStockQuantity": mostStock["stockQuantity"],
		},
		"attributeKeys": keys,
		"notFound":      notFound,
	}, nil
}

func (h *Handler) captureLead(ctx context.Context, toolCtx toolContext, name, phone, email *string, tags []string) (any, error) {
	query := url.Values{}
	query.Set("select", "id,name,phone,email,tags")
	query.Set("tenant_id", "eq."+toolCtx.TenantID)
	query.Set("session_id", "eq."+toolCtx.SessionID)
	query.Set("limit", "1")
	var existing []struct {
		ID    string   `json:"id"`
		Name  *string  `json:"name"`
		Phone *string  `json:"phone"`
		Email *string  `json:"email"`
		Tags  []string `json:"tags"`
	}
	if err := h.getRows(ctx, "contacts", query, &existing); err != nil {
		return map[string]any{"success": false, "message": "Gagal menyimpan data kontak."}, nil
	}
	updates := map[string]any{"last_seen": time.Now().UTC().Format(time.RFC3339Nano), "status": "warm"}
	if name != nil && *name != "" {
		updates["name"] = *name
	}
	if phone != nil && *phone != "" {
		updates["phone"] = *phone
	}
	if email != nil && *email != "" {
		updates["email"] = *email
	}
	if len(existing) > 0 {
		if len(tags) > 0 {
			merged := append([]string{}, existing[0].Tags...)
			seen := make(map[string]bool, len(merged)+len(tags))
			for _, tag := range merged {
				seen[tag] = true
			}
			for _, tag := range tags {
				if !seen[tag] {
					merged = append(merged, tag)
					seen[tag] = true
				}
			}
			updates["tags"] = merged
		}
		updateQuery := url.Values{}
		updateQuery.Set("id", "eq."+existing[0].ID)
		status, _, err := h.restRequest(ctx, http.MethodPatch, "/rest/v1/contacts?"+updateQuery.Encode(), updates, "return=minimal")
		if err != nil || status < 200 || status >= 300 {
			return map[string]any{"success": false, "message": "Gagal memperbarui data kontak."}, nil
		}
		return map[string]any{"success": true, "contactId": existing[0].ID, "updated": true, "message": "Data kontak berhasil diperbarui."}, nil
	}
	newContact := map[string]any{
		"tenant_id": toolCtx.TenantID, "session_id": toolCtx.SessionID,
		"name": nullableString(name), "phone": nullableString(phone), "email": nullableString(email),
		"source": "widget", "status": "warm", "tags": tagsOrEmpty(tags),
	}
	status, body, err := h.restRequest(ctx, http.MethodPost, "/rest/v1/contacts", []map[string]any{newContact}, "return=representation")
	if err != nil || status < 200 || status >= 300 {
		return map[string]any{"success": false, "message": "Gagal menyimpan data kontak."}, nil
	}
	var inserted []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(body, &inserted); err != nil || len(inserted) == 0 {
		return map[string]any{"success": false, "message": "Gagal menyimpan data kontak."}, nil
	}
	updateSessionQuery := url.Values{}
	updateSessionQuery.Set("id", "eq."+toolCtx.SessionID)
	updateSessionQuery.Set("tenant_id", "eq."+toolCtx.TenantID)
	_, _, _ = h.restRequest(ctx, http.MethodPatch, "/rest/v1/chat_sessions?"+updateSessionQuery.Encode(), map[string]string{"contact_id": inserted[0].ID}, "return=minimal")
	return map[string]any{"success": true, "contactId": inserted[0].ID, "updated": false, "message": "Data kontak berhasil disimpan."}, nil
}

func (h *Handler) handoff(ctx context.Context, toolCtx toolContext, reason, caseType *string) (any, error) {
	resultReason := "Pembeli meminta bantuan customer service."
	if reason != nil && strings.TrimSpace(*reason) != "" {
		resultReason = strings.TrimSpace(*reason)
	}
	resultCaseType := "general"
	if caseType != nil {
		switch strings.TrimSpace(*caseType) {
		case "general", "complaint", "return_refund", "order_issue", "privacy_request":
			resultCaseType = strings.TrimSpace(*caseType)
		default:
			return map[string]any{"success": false, "message": "Kategori permintaan bantuan tidak valid."}, nil
		}
	}
	previousStatus, _ := h.supportCaseStatus(ctx, toolCtx.TenantID, toolCtx.SessionID)
	status, body, err := h.restRequest(ctx, http.MethodPost, "/rest/v1/rpc/create_support_case", map[string]any{
		"p_tenant_id":  toolCtx.TenantID,
		"p_session_id": toolCtx.SessionID,
		"p_reason":     resultReason,
		"p_case_type":  resultCaseType,
	}, "")
	if err != nil || status < 200 || status >= 300 {
		return map[string]any{
			"success": false,
			"message": "Permintaan bantuan belum berhasil diteruskan. Jangan menyatakan bahwa CS sudah menerima laporan; minta pelanggan mencoba lagi sebentar.",
		}, nil
	}
	var supportCase map[string]any
	if err := json.Unmarshal(body, &supportCase); err != nil || supportCase["id"] == nil {
		return map[string]any{
			"success": false,
			"message": "Permintaan bantuan belum berhasil dikonfirmasi. Jangan menyatakan bahwa CS sudah menerima laporan; minta pelanggan mencoba lagi sebentar.",
		}, nil
	}
	caseStatus, _ := supportCase["status"].(string)
	if caseStatus == "new" && previousStatus != "new" {
		if err := h.insertMessage(ctx, toolCtx.TenantID, toolCtx.SessionID, "system", "Permintaan bantuan Anda telah diteruskan ke antrean Customer Service. Mohon tunggu balasan di percakapan ini.", nil, 0, 0); err != nil {
			log.Print("support handoff status message could not be persisted")
		}
	}
	return map[string]any{
		"success":  true,
		"reason":   resultReason,
		"caseType": resultCaseType,
		"case":     supportCase,
		"message":  "Permintaan bantuan sudah tercatat di antrean CS. Minta pelanggan menunggu balasan di percakapan ini. Sampai CS menekan Mulai menangani, kamu tetap bertanggung jawab membantu kebutuhan pelanggan dan jangan menjanjikan waktu balasan tertentu.",
	}, nil
}

func (h *Handler) mutateCart(ctx context.Context, toolCtx toolContext, action, product string, quantity int) (any, error) {
	var productArg any
	if product != "" {
		productArg = product
	}
	payload := map[string]any{
		"p_tenant_id": toolCtx.TenantID, "p_session_id": toolCtx.SessionID,
		"p_action": action, "p_product": productArg,
	}
	if action == "add" {
		payload["p_quantity"] = quantity
	}
	status, body, err := h.restRequest(ctx, http.MethodPost, "/rest/v1/rpc/mutate_widget_cart", payload, "")
	if err != nil {
		return map[string]any{"success": false, "message": "Gagal memperbarui keranjang."}, nil
	}
	if status < 200 || status >= 300 {
		var rpcError postgrestError
		_ = json.Unmarshal(body, &rpcError)
		message := "Gagal memperbarui keranjang."
		if rpcError.Code == "P0001" && rpcError.Message != "" {
			message = rpcError.Message
		}
		return map[string]any{"success": false, "message": message}, nil
	}
	message := "Keranjang diperbarui."
	if action == "add" {
		message = "Produk ditambahkan ke keranjang."
	}
	return map[string]any{"success": true, "message": message, "cart": json.RawMessage(body)}, nil
}

func (h *Handler) getCart(ctx context.Context, toolCtx toolContext) (any, error) {
	query := url.Values{}
	query.Set("select", "id,items,updated_at")
	query.Set("tenant_id", "eq."+toolCtx.TenantID)
	query.Set("session_id", "eq."+toolCtx.SessionID)
	query.Set("status", "eq.active")
	query.Set("limit", "1")
	var rows []struct {
		ID        string          `json:"id"`
		Items     json.RawMessage `json:"items"`
		UpdatedAt string          `json:"updated_at"`
	}
	if err := h.getRows(ctx, "carts", query, &rows); err != nil || len(rows) == 0 {
		return emptyCart(), nil
	}
	var items []map[string]any
	if err := json.Unmarshal(rows[0].Items, &items); err != nil || len(items) == 0 {
		return emptyCart(), nil
	}
	formatted := make([]map[string]any, 0, len(items))
	total := float64(0)
	itemCount := 0
	for _, item := range items {
		price := numericValue(item["price"])
		quantity := int(numericValue(item["quantity"]))
		total += price * float64(quantity)
		itemCount += quantity
		formatted = append(formatted, map[string]any{
			"name": item["name"], "sku": item["sku"], "quantity": quantity,
			"price": price, "subtotal": price * float64(quantity), "image": item["image"],
		})
	}
	return map[string]any{"empty": false, "cart": map[string]any{"items": formatted, "total": total, "itemCount": itemCount}}, nil
}

func emptyCart() map[string]any {
	return map[string]any{"empty": true, "message": "Keranjang belanja kosong.", "cart": map[string]any{"items": []any{}, "total": 0, "itemCount": 0}}
}

func (h *Handler) getRPC(ctx context.Context, function string, payload any, destination any) error {
	status, body, err := h.restRequest(ctx, http.MethodPost, "/rest/v1/rpc/"+url.PathEscape(function), payload, "")
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("Supabase RPC returned HTTP %d", status)
	}
	return json.Unmarshal(body, destination)
}

func (h *Handler) findProduct(ctx context.Context, tenantID, search string, activeOnly bool) (*productRecord, error) {
	query := url.Values{}
	query.Set("select", "id,sku,name,description,price,compare_at_price,category,attributes,stock_quantity,images,is_active")
	query.Set("tenant_id", "eq."+tenantID)
	if activeOnly {
		query.Set("is_active", "eq.true")
	}
	query.Set("sku", "eq."+postgrestQuoted(search))
	query.Set("limit", "1")
	var rows []productRecord
	err := h.getRows(ctx, "products", query, &rows)
	if err != nil || len(rows) == 0 {
		query.Del("sku")
		query.Set("name", ilikeContains(search))
		if err := h.getRows(ctx, "products", query, &rows); err != nil {
			return nil, err
		}
	}
	if len(rows) == 0 {
		return nil, nil
	}
	return &rows[0], nil
}

func formatProduct(product productRecord, descriptionLimit int) map[string]any {
	description := product.Description
	if len([]rune(description)) > descriptionLimit {
		description = string([]rune(description)[:descriptionLimit])
	}
	var image any
	if len(product.Images) > 0 && product.Images[0] != "" {
		image = product.Images[0]
	}
	return map[string]any{
		"id": product.ID, "sku": product.SKU, "name": product.Name,
		"description": nullableStringValue(description), "price": parseNumber(product.Price),
		"compareAtPrice": parseNullableNumber(product.CompareAtPrice), "category": product.Category,
		"stockQuantity": product.StockQuantity, "inStock": product.StockQuantity > 0,
		"attributes": decodeJSONValue(product.Attributes, map[string]any{}), "image": image,
	}
}

func ilikeContains(value string) string {
	var pattern strings.Builder
	for _, r := range value {
		switch {
		case unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsSpace(r) || r == '-':
			pattern.WriteRune(r)
		case r == '.' || r == ',' || r == ':' || r == '(' || r == ')':
			pattern.WriteByte('*')
		default:
			pattern.WriteByte(' ')
		}
	}
	cleaned := strings.Join(strings.Fields(pattern.String()), " ")
	if cleaned == "" {
		return `ilike.*__no_product_match__*`
	}
	return `ilike.*` + cleaned + `*`
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
}

func parseNumber(raw json.RawMessage) float64 {
	var value json.Number
	if json.Unmarshal(raw, &value) == nil {
		parsed, _ := strconv.ParseFloat(value.String(), 64)
		return parsed
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		parsed, _ := strconv.ParseFloat(text, 64)
		return parsed
	}
	return 0
}

func mustJSON(value any) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		return "[]"
	}
	return string(encoded)
}

func parseNullableNumber(raw json.RawMessage) any {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	return parseNumber(raw)
}

func numericValue(value any) float64 {
	switch number := value.(type) {
	case float64:
		return number
	case float32:
		return float64(number)
	case int:
		return float64(number)
	case int64:
		return float64(number)
	case json.Number:
		parsed, _ := number.Float64()
		return parsed
	case string:
		parsed, _ := strconv.ParseFloat(number, 64)
		return parsed
	default:
		return 0
	}
}

func decodeJSONValue(raw json.RawMessage, fallback any) any {
	if len(raw) == 0 || string(raw) == "null" {
		return fallback
	}
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return fallback
	}
	return value
}

func nullableString(value *string) any {
	if value == nil || *value == "" {
		return nil
	}
	return *value
}

func nullableStringValue(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func tagsOrEmpty(tags []string) []string {
	if tags == nil {
		return []string{}
	}
	return tags
}
