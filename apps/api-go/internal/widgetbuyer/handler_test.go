package widgetbuyer

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestBuyerInfoPayloadAcceptsContactAndSelectedArea(t *testing.T) {
	payload := `{"contactId":"021cc29d-dfb1-41c2-af4b-c111980b2522","name":"Agus Wibowo","email":"email@gmail.com","phone":"+6281192389121","addressLine":"Jl1","subdistrict":"Purwosari","district":"Wonoasri","city":"Bandung","province":"Jawa Timur","postalCode":"12345","destinationAreaId":"IDNP1IDNC2IDND3IDZ4","deliveryNote":null}`
	decoder := json.NewDecoder(strings.NewReader(payload))
	decoder.DisallowUnknownFields()
	var buyer buyerInfo
	if err := decoder.Decode(&buyer); err != nil {
		t.Fatalf("decode widget buyer payload: %v", err)
	}
	if buyer.ContactID != "021cc29d-dfb1-41c2-af4b-c111980b2522" {
		t.Fatalf("contact ID was not accepted: %q", buyer.ContactID)
	}
	if _, err := normalizeBuyer(buyer); err != nil {
		t.Fatalf("normalize buyer payload: %v", err)
	}
}

func TestBuyerInfoWithoutDestinationAreaExplainsRequiredSelection(t *testing.T) {
	buyer := buyerInfo{
		Name: "Agus Wibowo", Email: "email@gmail.com", Phone: "+6281192389121",
		AddressLine: "Jl1", Subdistrict: "Purwosari", District: "Wonoasri",
		City: "Bandung", Province: "Jawa Timur", PostalCode: "12345",
	}
	_, err := normalizeBuyer(buyer)
	if err == nil || err.Error() != "Pilih kecamatan dari hasil pencarian area." {
		t.Fatalf("expected a clear missing-area error, got %v", err)
	}
}
