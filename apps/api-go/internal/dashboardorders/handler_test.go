package dashboardorders

import (
	"net/url"
	"strings"
	"testing"
)

func TestAddOrderListFiltersIncludesQRISAndCustomerSearch(t *testing.T) {
	const tenantID = "a5b0a304-9439-49cf-8b57-ff45560ec5d5"
	query := url.Values{"select": {"id,contact:contacts(id,name)"}}
	params := url.Values{
		"payment_type": {"QRIS"},
		"q":            {"Mubira"},
	}

	if message := addOrderListFilters(query, tenantID, params); message != "" {
		t.Fatalf("unexpected filter error: %s", message)
	}
	if got := query.Get("payment_type"); got != "eq.qris" {
		t.Errorf("payment filter = %q, want %q", got, "eq.qris")
	}
	if got := query.Get("customer_search.name"); got != `ilike."*Mubira*"` {
		t.Errorf("customer name filter = %q, want ilike pattern for Mubira", got)
	}
	if got := query.Get("customer_search.tenant_id"); got != "eq."+tenantID {
		t.Errorf("customer search tenant filter = %q", got)
	}
	if !strings.Contains(query.Get("select"), "customer_search:contacts()") {
		t.Errorf("select does not include the customer search relation: %q", query.Get("select"))
	}
	orFilter := query.Get("or")
	if !strings.Contains(orFilter, "midtrans_order_id.ilike.") || !strings.Contains(orFilter, "customer_search.not.is.null") {
		t.Errorf("search OR filter does not cover order ID and customer name: %q", orFilter)
	}
}

func TestAddOrderListFiltersRejectsUnsupportedPaymentFilter(t *testing.T) {
	query := url.Values{"select": {"id"}}
	message := addOrderListFilters(query, "a5b0a304-9439-49cf-8b57-ff45560ec5d5", url.Values{"payment_type": {"qris)"}})
	if message == "" {
		t.Fatal("expected invalid payment filter to be rejected")
	}
	if query.Has("payment_type") {
		t.Fatalf("invalid payment filter was added to the PostgREST query: %q", query.Get("payment_type"))
	}
}
