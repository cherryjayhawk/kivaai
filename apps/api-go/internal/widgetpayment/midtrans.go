package widgetpayment

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type midtransError struct {
	code string
}

func (e *midtransError) Error() string { return "Midtrans request failed" }

var midtransAmountPattern = regexp.MustCompile(`^\d+(\.\d{1,2})?$`)

func (s *Service) baseURL() string {
	if s.production {
		return "https://api.midtrans.com"
	}
	return "https://api.sandbox.midtrans.com"
}

func (s *Service) getTransactionStatus(ctx context.Context, orderID string) (TransactionStatus, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, s.baseURL()+"/v2/"+url.PathEscape(orderID)+"/status", nil)
	if err != nil {
		return TransactionStatus{}, err
	}
	request.Header.Set("Authorization", s.basicAuthorization())
	request.Header.Set("Accept", "application/json")
	response, err := s.payClient.Do(request)
	if err != nil {
		return TransactionStatus{}, err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	if err != nil {
		return TransactionStatus{}, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return TransactionStatus{}, &midtransError{code: strconv.Itoa(response.StatusCode)}
	}
	var tx TransactionStatus
	if err := json.Unmarshal(body, &tx); err != nil {
		return TransactionStatus{}, err
	}
	if tx.StatusCode != "200" && tx.StatusCode != "201" && tx.StatusCode != "202" {
		return TransactionStatus{}, &midtransError{code: tx.StatusCode}
	}
	return tx, nil
}

func (s *Service) createQRISCharge(ctx context.Context, order PaymentOrder) (TransactionStatus, error) {
	amount, err := parseIntegerAmount(order.Amount)
	if err != nil {
		return TransactionStatus{}, err
	}
	if amount > 10000000 || len(order.ItemsSnapshot) == 0 {
		return TransactionStatus{}, fmt.Errorf("invalid QRIS amount or items")
	}
	type chargeItem struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Price    int64  `json:"price"`
		Quantity int    `json:"quantity"`
	}
	items := make([]chargeItem, 0, len(order.ItemsSnapshot)+1)
	var itemTotal int64
	for _, item := range order.ItemsSnapshot {
		price, err := parseIntegerAmount(item.Price)
		if err != nil || price > amount || item.Quantity <= 0 || item.Quantity > 10000 {
			return TransactionStatus{}, fmt.Errorf("invalid QRIS item amount or quantity")
		}
		itemTotal += price * int64(item.Quantity)
		if itemTotal > amount {
			return TransactionStatus{}, fmt.Errorf("QRIS item total exceeds order amount")
		}
		name := truncateRunes(item.Name, 50)
		items = append(items, chargeItem{ID: item.SKU, Name: name, Price: price, Quantity: item.Quantity})
	}
	shippingFee, err := parseIntegerAmount(order.ShippingAmount)
	if err != nil || shippingFee < 0 || shippingFee > amount {
		return TransactionStatus{}, fmt.Errorf("invalid QRIS shipping amount")
	}
	if shippingFee > 0 {
		items = append(items, chargeItem{ID: "shipping", Name: "Ongkos kirim", Price: shippingFee, Quantity: 1})
	}
	if itemTotal+shippingFee != amount {
		return TransactionStatus{}, fmt.Errorf("QRIS item total does not match order amount")
	}
	expires, err := parseTimestamp(order.QRISExpiresAt)
	if err != nil {
		return TransactionStatus{}, err
	}
	orderTime := expires.Add(-15 * time.Minute).In(time.FixedZone("WIB", 7*60*60)).Format("2006-01-02 15:04:05 -0700")
	payload, err := json.Marshal(map[string]any{
		"payment_type": "qris",
		"transaction_details": map[string]any{
			"order_id":     order.MidtransOrderID,
			"gross_amount": amount,
		},
		"item_details": items,
		"qris":         map[string]string{"acquirer": "gopay"},
		"custom_expiry": map[string]any{
			"order_time":      orderTime,
			"expiry_duration": 15,
			"unit":            "minute",
		},
	})
	if err != nil {
		return TransactionStatus{}, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, s.baseURL()+"/v2/charge", bytes.NewReader(payload))
	if err != nil {
		return TransactionStatus{}, err
	}
	request.Header.Set("Authorization", s.basicAuthorization())
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := s.payClient.Do(request)
	if err != nil {
		return TransactionStatus{}, err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	if err != nil {
		return TransactionStatus{}, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return TransactionStatus{}, fmt.Errorf("Midtrans charge returned HTTP %d", response.StatusCode)
	}
	var tx TransactionStatus
	if err := json.Unmarshal(body, &tx); err != nil {
		return TransactionStatus{}, err
	}
	if tx.StatusCode != "200" && tx.StatusCode != "201" && tx.StatusCode != "202" {
		return TransactionStatus{}, &midtransError{code: tx.StatusCode}
	}
	return tx, nil
}

func (s *Service) basicAuthorization() string {
	encoded := base64.StdEncoding.EncodeToString([]byte(s.midtransKey + ":"))
	return "Basic " + encoded
}

func assertTransaction(tx TransactionStatus, order PaymentOrder) error {
	amount, err := parseIntegerAmount(order.Amount)
	if err != nil {
		return err
	}
	if tx.OrderID != order.MidtransOrderID || tx.PaymentType != "qris" || tx.TransactionID == "" ||
		!midtransAmountPattern.MatchString(tx.GrossAmount) {
		return fmt.Errorf("payment identity or amount mismatch")
	}
	grossAmount, err := strconv.ParseFloat(tx.GrossAmount, 64)
	if err != nil || grossAmount != float64(amount) {
		return fmt.Errorf("payment identity or amount mismatch")
	}
	if order.MidtransTransactionID != nil && *order.MidtransTransactionID != "" && tx.TransactionID != *order.MidtransTransactionID {
		return fmt.Errorf("payment transaction ID mismatch")
	}
	if tx.Currency != "" && tx.Currency != "IDR" {
		return fmt.Errorf("payment currency mismatch")
	}
	allowedStatus := map[string]bool{
		"pending": true, "settlement": true, "expire": true, "deny": true,
		"cancel": true, "refund": true, "partial_refund": true,
	}
	if !allowedStatus[tx.TransactionStatus] {
		return fmt.Errorf("unsupported QRIS transaction status")
	}
	if tx.TransactionStatus == "settlement" && tx.FraudStatus != "" && tx.FraudStatus != "accept" {
		return fmt.Errorf("payment has not been accepted")
	}
	return nil
}

func qrURL(tx TransactionStatus, baseURL string) (string, error) {
	var action *TransactionAction
	for index := range tx.Actions {
		if tx.Actions[index].Name == "generate-qr-code-v2" {
			action = &tx.Actions[index]
			break
		}
	}
	if action == nil {
		for index := range tx.Actions {
			if tx.Actions[index].Name == "generate-qr-code" {
				action = &tx.Actions[index]
				break
			}
		}
	}
	base, err := url.Parse(baseURL)
	if err != nil || base.Scheme != "https" ||
		(base.Host != "api.sandbox.midtrans.com" && base.Host != "api.midtrans.com") ||
		base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return "", fmt.Errorf("unexpected Midtrans API base URL")
	}
	if action != nil {
		parsed, parseErr := url.Parse(action.URL)
		if parseErr == nil && action.Method == http.MethodGet && parsed.Scheme == "https" &&
			parsed.Host == base.Host && parsed.User == nil && parsed.RawQuery == "" && parsed.Fragment == "" &&
			(strings.HasPrefix(parsed.Path, "/v2/qris/") || strings.HasPrefix(parsed.Path, "/v4/qris/")) &&
			strings.HasSuffix(parsed.Path, "/qr-code") {
			return parsed.String(), nil
		}
	}

	// Get Status does not return QR actions for GoPay QRIS. Rebuild the legacy
	// QR image endpoint on our configured Midtrans host so a pending charge can
	// be resumed safely without creating another transaction.
	if tx.PaymentType == "qris" && tx.TransactionStatus == "pending" && strings.TrimSpace(tx.TransactionID) != "" {
		return baseURL + "/v2/qris/" + url.PathEscape(tx.TransactionID) + "/qr-code", nil
	}
	if action != nil {
		return "", fmt.Errorf("unexpected Midtrans QR URL")
	}
	return "", nil
}

func paymentResponse(order PaymentOrder, baseURL string) (map[string]any, error) {
	status := order.Status
	if status == "paid" || status == "shipped" || status == "delivered" {
		status = "paid"
	} else if status == "cancelled" && order.MidtransTransactionStatus != nil && *order.MidtransTransactionStatus == "expire" {
		status = "expired"
	}
	var qr any
	if status == "pending" && order.PaymentDetails != nil {
		value, err := qrURL(*order.PaymentDetails, baseURL)
		if err != nil {
			return nil, err
		}
		if value != "" {
			qr = value
		}
	}
	amount, err := parseIntegerAmount(order.Amount)
	if err != nil {
		return nil, err
	}
	var expiresAt any
	if order.PaymentDetails != nil && order.PaymentDetails.ExpiryTime != "" {
		value, err := midtransTime(order.PaymentDetails.ExpiryTime)
		if err != nil {
			return nil, err
		}
		expiresAt = value
	} else if order.QRISExpiresAt != nil {
		value, err := midtransTime(*order.QRISExpiresAt)
		if err != nil {
			return nil, err
		}
		expiresAt = value
	}
	items := make([]map[string]any, 0, len(order.ItemsSnapshot))
	for _, item := range order.ItemsSnapshot {
		price, err := parseIntegerAmount(item.Price)
		if err != nil {
			return nil, err
		}
		subtotal, err := parseIntegerAmount(item.Subtotal)
		if err != nil {
			subtotal = price * int64(item.Quantity)
		}
		items = append(items, map[string]any{
			"product_id": item.ProductID, "sku": item.SKU, "name": item.Name,
			"quantity": item.Quantity, "price": price, "subtotal": subtotal,
			"image": item.Image,
		})
	}
	shippingFee, err := parseIntegerAmount(order.ShippingAmount)
	if err != nil {
		shippingFee = 0
	}
	return map[string]any{
		"success":           true,
		"orderId":           order.MidtransOrderID,
		"orderDbId":         order.ID,
		"paymentType":       "qris",
		"status":            status,
		"transactionStatus": order.MidtransTransactionStatus,
		"amount":            amount,
		"shippingFee":       shippingFee,
		"qrUrl":             qr,
		"expiresAt":         expiresAt,
		"paidAt":            order.PaymentFulfilledAt,
		"transactionId":     order.MidtransTransactionID,
		"items":             items,
	}, nil
}

func midtransTime(value string) (string, error) {
	parsed, err := parseTimestamp(&value)
	if err != nil {
		return "", err
	}
	return parsed.UTC().Format("2006-01-02T15:04:05.000Z"), nil
}

func truncateRunes(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}
