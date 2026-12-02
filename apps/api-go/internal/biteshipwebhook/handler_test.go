package biteshipwebhook

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEmptyValidationPostIsAcknowledgedWithoutAuthBypass(t *testing.T) {
	handler := &Handler{
		secret:         "test-secret",
		supabaseURL:    "https://example.supabase.co",
		serviceRoleKey: "service-role-key",
		client:         http.DefaultClient,
	}

	request := httptest.NewRequest(http.MethodPost, "/v1/webhooks/biteship", strings.NewReader(" \n"))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Webhook-Token", "test-secret")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("expected empty validation POST to return 200, got %d: %s", response.Code, response.Body.String())
	}
}

func TestEmptyValidationPostStillRequiresConfiguredWebhookToken(t *testing.T) {
	handler := &Handler{
		secret:         "test-secret",
		supabaseURL:    "https://example.supabase.co",
		serviceRoleKey: "service-role-key",
		client:         http.DefaultClient,
	}

	request := httptest.NewRequest(http.MethodPost, "/v1/webhooks/biteship", nil)
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusUnauthorized {
		t.Fatalf("expected empty validation POST without token to return 401, got %d: %s", response.Code, response.Body.String())
	}
}
