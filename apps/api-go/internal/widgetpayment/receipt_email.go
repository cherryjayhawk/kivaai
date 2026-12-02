package widgetpayment

import (
	"bytes"
	"context"
	"encoding/json"
	"html/template"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type receiptEmailDelivery struct {
	Status string `json:"status"`
	Email  string `json:"email,omitempty"`
}

type receiptEmailItem struct {
	Name     string
	Quantity int
	Subtotal string
}

type receiptEmailData struct {
	MerchantName  string
	OrderID       string
	TransactionID string
	PaymentType   string
	Buyer         string
	Email         string
	Phone         string
	Address       string
	Items         []receiptEmailItem
	Subtotal      string
	Shipping      string
	Total         string
	PaidAt        string
}

var receiptEmailTemplate = template.Must(template.New("receipt").Parse(`
<!doctype html>
<html lang="id">
  <body style="margin:0;background:#f5f6f8;color:#18202b;font-family:Arial,sans-serif">
    <div style="max-width:600px;margin:24px auto;padding:24px;background:#fff;border:1px solid #e5e7eb;border-radius:12px">
      <p style="margin:0 0 6px;color:#596273;font-size:12px">NOTA TRANSAKSI DARI</p>
      <h1 style="font-size:23px;margin:0 0 8px">{{.MerchantName}}</h1>
      <p style="margin:0 0 20px;color:#596273">Pembayaran berhasil. Berikut rincian pesanan kamu.</p>
      <p><strong>Pesanan:</strong> {{.OrderID}}<br><strong>ID transaksi:</strong> {{.TransactionID}}<br><strong>Metode pembayaran:</strong> {{.PaymentType}}<br><strong>Waktu pembayaran:</strong> {{.PaidAt}} WIB</p>
      <p><strong>Pembeli:</strong> {{.Buyer}}<br><strong>Email:</strong> {{.Email}}<br><strong>Telepon:</strong> {{.Phone}}<br><strong>Alamat:</strong> {{.Address}}</p>
      <table style="width:100%;border-collapse:collapse;margin:20px 0">
        <thead><tr><th align="left" style="border-bottom:1px solid #ddd;padding:8px 0">Produk</th><th align="right" style="border-bottom:1px solid #ddd;padding:8px 0">Jumlah</th><th align="right" style="border-bottom:1px solid #ddd;padding:8px 0">Subtotal</th></tr></thead>
        <tbody>{{range .Items}}<tr><td style="border-bottom:1px solid #eee;padding:9px 0">{{.Name}}</td><td align="right" style="border-bottom:1px solid #eee;padding:9px 0">{{.Quantity}}</td><td align="right" style="border-bottom:1px solid #eee;padding:9px 0">{{.Subtotal}}</td></tr>{{end}}</tbody>
      </table>
      <p style="text-align:right;line-height:1.8">Subtotal: {{.Subtotal}}<br>Ongkos kirim: {{.Shipping}}<br><strong>Total dibayar: {{.Total}}</strong></p>
      <p style="margin-top:24px;color:#596273">Penjual: {{.MerchantName}}.<br>Kiva membantu menyediakan layanan pemesanan dan pembayaran.</p>
    </div>
  </body>
</html>`))

func (s *Service) sendReceiptEmail(ctx context.Context, order PaymentOrder) receiptEmailDelivery {
	buyer := decodeBuyerSnapshot(order.ShippingAddress)
	email := snapshotString(buyer, "email")
	delivery := receiptEmailDelivery{Status: "missing_email", Email: email}
	if email == "" {
		return delivery
	}
	if order.ReceiptEmailSentAt != nil && *order.ReceiptEmailSentAt != "" {
		delivery.Status = "sent"
		return delivery
	}
	apiKey := strings.TrimSpace(os.Getenv("RESEND_API_KEY"))
	from := strings.TrimSpace(os.Getenv("RECEIPT_FROM_EMAIL"))
	if apiKey == "" || from == "" {
		delivery.Status = "not_configured"
		return delivery
	}
	if order.Status != "paid" && order.Status != "shipped" && order.Status != "delivered" {
		delivery.Status = "not_ready"
		return delivery
	}

	claimedAt := time.Now().UTC().Truncate(time.Microsecond)
	staleBefore := claimedAt.Add(-10 * time.Minute).Format(time.RFC3339Nano)
	query := url.Values{}
	query.Set("id", "eq."+order.ID)
	query.Set("tenant_id", "eq."+order.TenantID)
	query.Set("status", "in.(paid,shipped,delivered)")
	query.Set("receipt_email_sent_at", "is.null")
	query.Set("or", "(receipt_email_claimed_at.is.null,receipt_email_claimed_at.lt."+staleBefore+")")
	claimBody, _ := json.Marshal(map[string]any{"receipt_email_claimed_at": claimedAt.Format(time.RFC3339Nano)})
	status, body, err := s.restRequest(ctx, http.MethodPatch, "/rest/v1/orders?"+query.Encode(), claimBody, "return=representation")
	if err != nil || status < 200 || status >= 300 {
		log.Printf("[receipt] could not claim email delivery (HTTP %d)", status)
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}
	var claimed []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(body, &claimed); err != nil {
		log.Print("[receipt] email delivery claim returned an invalid response")
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}
	if len(claimed) == 0 {
		delivery.Status = "sending"
		return delivery
	}

	merchantName, err := s.getTenantName(ctx, order.TenantID)
	if err != nil {
		log.Print("[receipt] merchant name lookup failed")
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}
	data, err := makeReceiptEmailData(order, buyer, email, merchantName)
	if err != nil {
		log.Print("[receipt] could not prepare email content")
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}
	var htmlBody bytes.Buffer
	if err := receiptEmailTemplate.Execute(&htmlBody, data); err != nil {
		log.Print("[receipt] could not render email content")
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}
	payload, err := json.Marshal(map[string]any{
		"from":    from,
		"to":      []string{email},
		"subject": "Nota dari " + merchantName + " - " + order.MidtransOrderID,
		"html":    htmlBody.String(),
	})
	if err != nil {
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.resend.com/emails", bytes.NewReader(payload))
	if err != nil {
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}
	request.Header.Set("Authorization", "Bearer "+apiKey)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Idempotency-Key", "order-receipt/"+order.ID)
	client := s.payClient
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	response, err := client.Do(request)
	if err != nil {
		log.Print("[receipt] email provider request failed")
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}
	response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		log.Printf("[receipt] email provider returned HTTP %d", response.StatusCode)
		s.releaseReceiptEmailClaim(ctx, order, claimedAt)
		delivery.Status = "failed"
		return delivery
	}

	updateQuery := url.Values{}
	updateQuery.Set("id", "eq."+order.ID)
	updateQuery.Set("tenant_id", "eq."+order.TenantID)
	updateBody, _ := json.Marshal(map[string]any{
		"receipt_email_sent_at":    time.Now().UTC().Format(time.RFC3339Nano),
		"receipt_email_claimed_at": nil,
	})
	updateStatus, _, updateErr := s.restRequest(ctx, http.MethodPatch, "/rest/v1/orders?"+updateQuery.Encode(), updateBody, "return=minimal")
	if updateErr != nil || updateStatus < 200 || updateStatus >= 300 {
		log.Printf("[receipt] email sent but delivery state update failed (HTTP %d)", updateStatus)
		delivery.Status = "sending"
		return delivery
	}
	delivery.Status = "sent"
	return delivery
}

func (s *Service) releaseReceiptEmailClaim(ctx context.Context, order PaymentOrder, claimedAt time.Time) {
	query := url.Values{}
	query.Set("id", "eq."+order.ID)
	query.Set("tenant_id", "eq."+order.TenantID)
	query.Set("receipt_email_claimed_at", "eq."+claimedAt.UTC().Format(time.RFC3339Nano))
	body, _ := json.Marshal(map[string]any{"receipt_email_claimed_at": nil})
	status, _, err := s.restRequest(ctx, http.MethodPatch, "/rest/v1/orders?"+query.Encode(), body, "return=minimal")
	if err != nil || status < 200 || status >= 300 {
		log.Printf("[receipt] could not release email delivery claim (HTTP %d)", status)
	}
}

func decodeBuyerSnapshot(raw json.RawMessage) map[string]any {
	var buyer map[string]any
	if len(raw) == 0 || string(raw) == "null" || json.Unmarshal(raw, &buyer) != nil || buyer == nil {
		return map[string]any{}
	}
	return buyer
}

func snapshotString(buyer map[string]any, key string) string {
	value, _ := buyer[key].(string)
	return strings.TrimSpace(value)
}

func makeReceiptEmailData(order PaymentOrder, buyer map[string]any, email, merchantName string) (receiptEmailData, error) {
	amount, err := parseIntegerAmount(order.Amount)
	if err != nil {
		return receiptEmailData{}, err
	}
	shipping, err := parseIntegerAmount(order.ShippingAmount)
	if err != nil {
		shipping = 0
	}
	items := make([]receiptEmailItem, 0, len(order.ItemsSnapshot))
	for _, item := range order.ItemsSnapshot {
		subtotal, err := parseIntegerAmount(item.Subtotal)
		if err != nil {
			price, priceErr := parseIntegerAmount(item.Price)
			if priceErr != nil {
				return receiptEmailData{}, priceErr
			}
			subtotal = price * int64(item.Quantity)
		}
		items = append(items, receiptEmailItem{Name: item.Name, Quantity: item.Quantity, Subtotal: formatReceiptMoney(subtotal)})
	}
	address := strings.Join(nonEmptySnapshotFields(buyer, "addressLine", "subdistrict", "district", "city", "province", "postalCode"), ", ")
	if note := snapshotString(buyer, "deliveryNote"); note != "" {
		address += " (Catatan: " + note + ")"
	}
	paidAt := time.Now().In(time.FixedZone("WIB", 7*60*60)).Format("2 January 2006 15:04:05")
	if order.PaymentFulfilledAt != nil {
		if parsed, err := parseTimestamp(order.PaymentFulfilledAt); err == nil {
			paidAt = parsed.In(time.FixedZone("WIB", 7*60*60)).Format("2 January 2006 15:04:05")
		}
	}
	subtotal := amount - shipping
	if subtotal < 0 {
		subtotal = 0
	}
	transactionID := "-"
	if order.MidtransTransactionID != nil && *order.MidtransTransactionID != "" {
		transactionID = *order.MidtransTransactionID
	}
	return receiptEmailData{
		MerchantName:  merchantName,
		OrderID:       order.MidtransOrderID,
		TransactionID: transactionID,
		PaymentType:   "QRIS",
		Buyer:         snapshotString(buyer, "name"),
		Email:         email,
		Phone:         snapshotString(buyer, "phone"),
		Address:       address,
		Items:         items,
		Subtotal:      formatReceiptMoney(subtotal),
		Shipping:      formatReceiptMoney(shipping),
		Total:         formatReceiptMoney(amount),
		PaidAt:        paidAt,
	}, nil
}

func nonEmptySnapshotFields(buyer map[string]any, keys ...string) []string {
	values := make([]string, 0, len(keys))
	for _, key := range keys {
		if value := snapshotString(buyer, key); value != "" {
			values = append(values, value)
		}
	}
	return values
}

func formatReceiptMoney(value int64) string {
	digits := strconv.FormatInt(value, 10)
	if len(digits) <= 3 {
		return "Rp " + digits
	}
	var groups []string
	for len(digits) > 3 {
		groups = append([]string{digits[len(digits)-3:]}, groups...)
		digits = digits[:len(digits)-3]
	}
	groups = append([]string{digits}, groups...)
	return "Rp " + strings.Join(groups, ".")
}
