package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"kiva.local/api-go/internal/shipmentstatus"
	"kiva.local/api-go/internal/widgetpayment"
)

type orderHistoryRow struct {
	ID              string                      `json:"id"`
	MidtransOrderID string                      `json:"midtrans_order_id"`
	Amount          json.RawMessage             `json:"amount"`
	Status          string                      `json:"status"`
	PaymentType     *string                     `json:"payment_type"`
	ItemsSnapshot   []widgetpayment.PaymentItem `json:"items_snapshot"`
	CreatedAt       string                      `json:"created_at"`
}

type orderProduct struct {
	ID         string          `json:"id"`
	Name       string          `json:"name"`
	Attributes json.RawMessage `json:"attributes"`
}

var completeOrderIDPattern = regexp.MustCompile(`(?i)\bORD-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`)

func extractCompleteOrderID(message string) string {
	return completeOrderIDPattern.FindString(message)
}

func trackingReply(result any) string {
	response, ok := result.(map[string]any)
	if !ok || response["found"] != true {
		return "Saya belum menemukan pesanan dengan ID itu. Pastikan ID lengkap dari nota atau email pembayaran."
	}
	order, ok := response["order"].(map[string]any)
	if !ok {
		return "Saya menemukan pesanan, tetapi statusnya belum dapat ditampilkan. Silakan coba lagi."
	}

	status, _ := order["statusLabel"].(string)
	if status == "" {
		status, _ = order["status"].(string)
	}
	if status == "" {
		status = "belum tersedia"
	}
	progress, _ := order["progressMessage"].(string)
	reply := "Saya menemukan pesanan Anda. Status pesanan: " + status + "."
	if progress != "" {
		reply = progress
	}

	if shipment, ok := order["shipment"].(map[string]any); ok {
		shipmentStatus, _ := shipment["statusLabel"].(string)
		if shipmentStatus != "" {
			reply += " Status pengiriman: " + shipmentStatus + "."
		}
		courier, _ := shipment["courier"].(string)
		if courier != "" {
			reply += " Kurir: " + courier + "."
		}
		waybill, _ := shipment["waybillId"].(string)
		if waybill == "" {
			waybill, _ = shipment["trackingId"].(string)
		}
		if waybill != "" {
			reply += " Nomor resi: " + waybill + "."
		}
	} else if progress == "" {
		reply += " Belum ada pembaruan pengiriman dari kurir."
	}
	return reply
}

func (h *Handler) trackOrder(ctx context.Context, toolCtx toolContext, requestedID string) (any, error) {
	requestedID = strings.TrimSpace(requestedID)
	if len(requestedID) >= 4 && strings.EqualFold(requestedID[:4], "ORD-") {
		requestedID = "ORD-" + strings.ToLower(requestedID[4:])
	}
	order, found, err := h.findSessionOrder(ctx, toolCtx, requestedID)
	if err != nil {
		return nil, err
	}
	if !found {
		return map[string]any{
			"found":   false,
			"message": "Pesanan tidak ditemukan. Periksa ID lengkap pada nota atau konfirmasi pembayaran.",
		}, nil
	}

	if order.PaymentType == "qris" && order.Status == "pending" {
		updated, err := h.paymentService.ReconcileOrder(ctx, order)
		if err != nil {
			return map[string]any{
				"found":   true,
				"message": "Status pembayaran belum dapat diverifikasi. Coba lagi; jangan bayar ulang.",
			}, nil
		}
		order = updated
	}

	items := make([]map[string]any, 0, len(order.ItemsSnapshot))
	for _, item := range order.ItemsSnapshot {
		price := parseNumber(item.Price)
		subtotal := parseNumber(item.Subtotal)
		if subtotal == 0 {
			subtotal = price * float64(item.Quantity)
		}
		items = append(items, map[string]any{
			"name": item.Name, "quantity": item.Quantity, "price": price, "subtotal": subtotal,
		})
	}

	result := map[string]any{
		"found": true,
		"order": map[string]any{
			"orderId":     order.MidtransOrderID,
			"status":      order.Status,
			"statusLabel": orderStatusLabel(order.Status),
			"amount":      parseNumber(order.Amount),
			"paymentType": nullableStringValue(order.PaymentType),
			"items":       items,
			"createdAt":   order.CreatedAt,
			"updatedAt":   order.UpdatedAt,
		},
	}
	orderDetails := result["order"].(map[string]any)
	orderDetails["progressMessage"] = orderProgressMessage(order.Status, "", "", false)
	var shipments []struct {
		Status         string          `json:"status"`
		ProviderStatus string          `json:"provider_status"`
		CourierName    string          `json:"courier_name"`
		ServiceName    string          `json:"courier_service_name"`
		TrackingID     string          `json:"tracking_id"`
		WaybillID      string          `json:"waybill_id"`
		TrackingURL    string          `json:"tracking_url"`
		QuotedAmount   json.RawMessage `json:"quoted_amount"`
		ActualAmount   json.RawMessage `json:"actual_amount"`
	}
	shipmentQuery := url.Values{}
	shipmentQuery.Set("select", "status,provider_status,courier_name,courier_service_name,tracking_id,waybill_id,tracking_url,quoted_amount,actual_amount")
	shipmentQuery.Set("tenant_id", "eq."+toolCtx.TenantID)
	shipmentQuery.Set("order_id", "eq."+postgrestQuoted(order.ID))
	shipmentQuery.Set("limit", "1")
	if h.getRows(ctx, "shipments", shipmentQuery, &shipments) == nil && len(shipments) > 0 {
		shipment := shipments[0]
		shipmentStatusLabel := shipmentstatus.Label(shipment.Status, shipment.ProviderStatus)
		orderDetails["shipment"] = map[string]any{
			"status":         shipment.Status,
			"statusLabel":    shipmentstatus.Label(shipment.Status, shipment.ProviderStatus),
			"providerStatus": shipment.ProviderStatus,
			"courier":        strings.TrimSpace(shipment.CourierName + " " + shipment.ServiceName),
			"trackingId":     shipment.TrackingID,
			"waybillId":      shipment.WaybillID,
			"trackingUrl":    shipment.TrackingURL,
			"quotedAmount":   parseNumber(shipment.QuotedAmount),
			"actualAmount":   parseNumber(shipment.ActualAmount),
		}
		orderDetails["progressMessage"] = orderProgressMessage(order.Status, shipment.Status, shipmentStatusLabel, true)
	}

	if order.Status == "paid" || order.Status == "shipped" || order.Status == "delivered" {
		if links := h.orderDownloadLinks(ctx, toolCtx.TenantID, order.ItemsSnapshot); len(links) > 0 {
			result["order"].(map[string]any)["downloadLinks"] = links
		}
	}
	return result, nil
}

func (h *Handler) orderHistory(ctx context.Context, toolCtx toolContext, limit int) (any, error) {
	var rows []orderHistoryRow
	loadOrders := func(filterKey, filterValue string) error {
		query := url.Values{}
		query.Set("select", "id,midtrans_order_id,amount,status,payment_type,items_snapshot,created_at")
		query.Set("tenant_id", "eq."+toolCtx.TenantID)
		query.Set(filterKey, filterValue)
		query.Set("order", "created_at.desc")
		query.Set("limit", fmt.Sprint(limit))
		return h.getRows(ctx, "orders", query, &rows)
	}
	if toolCtx.ContactID != nil && *toolCtx.ContactID != "" {
		if err := loadOrders("contact_id", "eq."+postgrestQuoted(*toolCtx.ContactID)); err != nil {
			return nil, err
		}
	}
	if len(rows) == 0 {
		if err := loadOrders("metadata", sessionMetadataFilter(toolCtx.SessionID)); err != nil {
			return nil, err
		}
	}
	if len(rows) == 0 {
		return map[string]any{
			"found":   false,
			"message": "Tidak ada pesanan di sesi percakapan ini. Untuk pesanan dari sesi sebelumnya, minta pelanggan memberikan ID pesanan lengkap dari nota atau konfirmasi pembayaran.",
			"orders":  []any{},
		}, nil
	}
	shipmentsByOrderID := make(map[string]struct {
		Status         string `json:"status"`
		ProviderStatus string `json:"provider_status"`
		CourierName    string `json:"courier_name"`
		ServiceName    string `json:"courier_service_name"`
		TrackingID     string `json:"tracking_id"`
		WaybillID      string `json:"waybill_id"`
		TrackingURL    string `json:"tracking_url"`
	})
	if len(rows) > 0 {
		orderIDs := make([]string, 0, len(rows))
		for _, row := range rows {
			if row.ID != "" {
				orderIDs = append(orderIDs, row.ID)
			}
		}
		if len(orderIDs) > 0 {
			query := url.Values{}
			query.Set("select", "order_id,status,provider_status,courier_name,courier_service_name,tracking_id,waybill_id,tracking_url")
			query.Set("tenant_id", "eq."+toolCtx.TenantID)
			query.Set("order_id", "in.("+strings.Join(orderIDs, ",")+")")
			var shipments []struct {
				OrderID        string `json:"order_id"`
				Status         string `json:"status"`
				ProviderStatus string `json:"provider_status"`
				CourierName    string `json:"courier_name"`
				ServiceName    string `json:"courier_service_name"`
				TrackingID     string `json:"tracking_id"`
				WaybillID      string `json:"waybill_id"`
				TrackingURL    string `json:"tracking_url"`
			}
			if h.getRows(ctx, "shipments", query, &shipments) == nil {
				for _, shipment := range shipments {
					shipmentsByOrderID[shipment.OrderID] = struct {
						Status         string `json:"status"`
						ProviderStatus string `json:"provider_status"`
						CourierName    string `json:"courier_name"`
						ServiceName    string `json:"courier_service_name"`
						TrackingID     string `json:"tracking_id"`
						WaybillID      string `json:"waybill_id"`
						TrackingURL    string `json:"tracking_url"`
					}{shipment.Status, shipment.ProviderStatus, shipment.CourierName, shipment.ServiceName, shipment.TrackingID, shipment.WaybillID, shipment.TrackingURL}
				}
			}
		}
	}

	orders := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		itemCount := 0
		itemNames := make([]string, 0, len(row.ItemsSnapshot))
		for _, item := range row.ItemsSnapshot {
			quantity := item.Quantity
			if quantity <= 0 {
				quantity = 1
			}
			itemCount += quantity
			itemNames = append(itemNames, item.Name)
		}
		orderResult := map[string]any{
			"orderId":         row.MidtransOrderID,
			"status":          row.Status,
			"statusLabel":     orderStatusLabel(row.Status),
			"progressMessage": orderProgressMessage(row.Status, "", "", false),
			"amount":          parseNumber(row.Amount),
			"paymentType":     row.PaymentType,
			"itemCount":       itemCount,
			"itemNames":       strings.Join(itemNames, ", "),
			"createdAt":       row.CreatedAt,
		}
		if shipment, ok := shipmentsByOrderID[row.ID]; ok {
			shipmentLabel := shipmentstatus.Label(shipment.Status, shipment.ProviderStatus)
			orderResult["shipment"] = map[string]any{
				"status": shipment.Status, "statusLabel": shipmentLabel,
				"courier":    strings.TrimSpace(shipment.CourierName + " " + shipment.ServiceName),
				"trackingId": shipment.TrackingID, "waybillId": shipment.WaybillID, "trackingUrl": shipment.TrackingURL,
			}
			orderResult["progressMessage"] = orderProgressMessage(row.Status, shipment.Status, shipmentLabel, true)
		}
		orders = append(orders, orderResult)
	}
	return map[string]any{"found": true, "orders": orders}, nil
}

func (h *Handler) findSessionOrder(ctx context.Context, toolCtx toolContext, requestedID string) (widgetpayment.PaymentOrder, bool, error) {
	queryOrder := func(filter string) (widgetpayment.PaymentOrder, bool, error) {
		query := url.Values{}
		query.Set("select", "*")
		query.Set("tenant_id", "eq."+toolCtx.TenantID)
		query.Set("metadata", sessionMetadataFilter(toolCtx.SessionID))
		query.Set("midtrans_order_id", filter)
		query.Set("limit", "1")
		var rows []widgetpayment.PaymentOrder
		if err := h.getRows(ctx, "orders", query, &rows); err != nil {
			return widgetpayment.PaymentOrder{}, false, err
		}
		if len(rows) == 0 {
			return widgetpayment.PaymentOrder{}, false, nil
		}
		return rows[0], true, nil
	}
	queryExactOrderID := func() (widgetpayment.PaymentOrder, bool, error) {
		query := url.Values{}
		query.Set("select", "*")
		query.Set("tenant_id", "eq."+toolCtx.TenantID)
		// isCompleteOrderID validates the full generated ID, so it is safe to
		// pass as a raw PostgREST token (the orders endpoint uses this format).
		query.Set("midtrans_order_id", "eq."+requestedID)
		query.Set("limit", "1")
		var rows []widgetpayment.PaymentOrder
		if err := h.getRows(ctx, "orders", query, &rows); err != nil {
			return widgetpayment.PaymentOrder{}, false, err
		}
		if len(rows) == 0 {
			return widgetpayment.PaymentOrder{}, false, nil
		}
		return rows[0], true, nil
	}

	var order widgetpayment.PaymentOrder
	var found bool
	var err error
	if isCompleteOrderID(requestedID) {
		order, found, err = queryOrder("eq." + requestedID)
		if err != nil || found {
			return order, found, err
		}
	} else {
		order, found, err = queryOrder("eq." + postgrestQuoted(requestedID))
		if err != nil || found {
			return order, found, err
		}
	}
	order, found, err = queryOrder(orderIDContains(requestedID))
	if err != nil || found || !isCompleteOrderID(requestedID) {
		return order, found, err
	}
	// A complete, high-entropy order ID from the buyer's receipt can recover
	// tracking across a lost chat session. Partial IDs remain session-scoped.
	return queryExactOrderID()
}

func isCompleteOrderID(value string) bool {
	if len(value) != 40 || !strings.HasPrefix(value, "ORD-") {
		return false
	}
	for index, char := range value[4:] {
		if index == 8 || index == 13 || index == 18 || index == 23 {
			if char != '-' {
				return false
			}
			continue
		}
		if !((char >= '0' && char <= '9') || (char >= 'a' && char <= 'f') || (char >= 'A' && char <= 'F')) {
			return false
		}
	}
	return true
}

func (h *Handler) orderDownloadLinks(ctx context.Context, tenantID string, items []widgetpayment.PaymentItem) []map[string]string {
	productIDs := make([]string, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, item := range items {
		if item.ProductID != "" && !seen[item.ProductID] {
			productIDs = append(productIDs, item.ProductID)
			seen[item.ProductID] = true
		}
	}
	if len(productIDs) == 0 {
		return nil
	}

	quotedIDs := make([]string, 0, len(productIDs))
	for _, id := range productIDs {
		quotedIDs = append(quotedIDs, postgrestQuoted(id))
	}
	query := url.Values{}
	query.Set("select", "name,attributes")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("id", "in.("+strings.Join(quotedIDs, ",")+")")
	var products []orderProduct
	if err := h.getRows(ctx, "products", query, &products); err != nil {
		return nil
	}

	links := make([]map[string]string, 0, len(products))
	for _, product := range products {
		attributes, _ := decodeJSONValue(product.Attributes, map[string]any{}).(map[string]any)
		filePath, _ := attributes["digital_file_path"].(string)
		if filePath == "" {
			continue
		}
		if signedURL, err := h.createProductDownloadURL(ctx, filePath); err == nil && signedURL != "" {
			links = append(links, map[string]string{"name": product.Name, "url": signedURL})
		}
	}
	return links
}

func (h *Handler) createProductDownloadURL(ctx context.Context, filePath string) (string, error) {
	storagePath := encodeStoragePath(filePath)
	path := "/storage/v1/object/sign/product-images/" + storagePath
	status, body, err := h.restRequest(ctx, http.MethodPost, path, map[string]int{"expiresIn": 3600}, "")
	if err != nil {
		return "", err
	}
	if status < 200 || status >= 300 {
		return "", fmt.Errorf("Supabase Storage returned HTTP %d", status)
	}
	var response struct {
		SignedURL string `json:"signedURL"`
	}
	if err := json.Unmarshal(body, &response); err != nil || response.SignedURL == "" {
		return "", fmt.Errorf("Supabase Storage returned an invalid signed URL")
	}
	if !strings.HasPrefix(response.SignedURL, "/object/sign/") {
		return "", fmt.Errorf("Supabase Storage returned an unexpected signed URL")
	}
	return strings.TrimRight(h.supabaseURL, "/") + "/storage/v1" + response.SignedURL, nil
}

func sessionMetadataFilter(sessionID string) string {
	metadata, _ := json.Marshal(map[string]string{"session_id": sessionID})
	return "cs." + string(metadata)
}

func orderIDContains(value string) string {
	escaped := strings.NewReplacer(`\`, `\\`, `"`, `\"`, `%`, `\%`, `_`, `\_`).Replace(value)
	return `ilike."*` + escaped + `*"`
}

func encodeStoragePath(path string) string {
	segments := strings.Split(path, "/")
	for index, segment := range segments {
		segments[index] = url.PathEscape(segment)
	}
	return strings.Join(segments, "/")
}

func orderStatusLabel(status string) string {
	labels := map[string]string{
		"pending":   "Menunggu Pembayaran",
		"paid":      "Pembayaran Diterima",
		"shipped":   "Dalam Pengiriman",
		"delivered": "Terkirim",
		"cancelled": "Dibatalkan",
		"refunded":  "Dikembalikan",
	}
	if label, ok := labels[status]; ok {
		return label
	}
	return status
}

func orderProgressMessage(orderStatus, shipmentStatus, shipmentLabel string, hasShipment bool) string {
	switch orderStatus {
	case "pending":
		return "Pembayaran belum terkonfirmasi, jadi pesanan belum mulai diproses oleh penjual."
	case "paid":
		if !hasShipment {
			return "Pembayaran sudah diterima. Pesanan menunggu penjual memproses dan menyiapkan barang. Informasi kurir dan nomor resi belum tersedia."
		}
		switch shipmentStatus {
		case "ready_to_ship":
			return "Pembayaran sudah diterima. Pesanan telah disiapkan penjual dan sedang menunggu kurir menjemput."
		case "booking":
			return "Pembayaran sudah diterima. Penjual sedang membuat pengiriman; penjemputan kurir belum dikonfirmasi."
		}
		if shipmentLabel == "Pengiriman dibuat" {
			return "Pembayaran sudah diterima. Pengiriman telah dibuat dan pesanan menunggu kurir menjemput."
		}
		if shipmentLabel != "" {
			return "Pembayaran sudah diterima. Tahap pengiriman saat ini: " + shipmentLabel + "."
		}
		return "Pembayaran sudah diterima. Pengiriman sedang diproses."
	case "shipped":
		if shipmentLabel != "" {
			return "Pesanan sudah masuk tahap pengiriman. Pembaruan terakhir: " + shipmentLabel + "."
		}
		return "Pesanan sudah dikirim. Detail kurir atau resi belum tersedia."
	case "delivered":
		return "Pesanan sudah ditandai terkirim."
	case "cancelled":
		return "Pesanan dibatalkan. Jika Anda sudah membayar, hubungi penjual untuk bantuan lebih lanjut."
	case "refunded":
		return "Pembayaran pesanan telah dikembalikan."
	default:
		return "Status pesanan: " + orderStatusLabel(orderStatus) + "."
	}
}
