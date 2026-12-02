package dashboardauth

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

var organizationIDPattern = regexp.MustCompile(`^[0-9a-f-]{36}$`)

type Principal struct {
	UserID      string
	TenantID    string
	Permissions []string
}

type Authenticator struct {
	supabaseURL    string
	serviceRoleKey string
	client         *http.Client
}

func NewAuthenticator() *Authenticator {
	return &Authenticator{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		client:         &http.Client{Timeout: 10 * time.Second},
	}
}

// Authenticate verifies the Supabase account, organization membership, and
// route permission before returning an organization-scoped principal.
func (a *Authenticator) Authenticate(ctx context.Context, r *http.Request, permission string) (Principal, int, string) {
	if a.supabaseURL == "" || a.serviceRoleKey == "" {
		return Principal{}, http.StatusInternalServerError, "Internal Server Error"
	}
	authorization := r.Header.Get("Authorization")
	if !strings.HasPrefix(authorization, "Bearer ") || strings.TrimSpace(strings.TrimPrefix(authorization, "Bearer ")) == "" {
		return Principal{}, http.StatusUnauthorized, "Sign in required"
	}
	token := strings.TrimPrefix(authorization, "Bearer ")

	var user struct {
		ID               string  `json:"id"`
		EmailConfirmedAt *string `json:"email_confirmed_at"`
	}
	status, body, _, err := a.request(ctx, http.MethodGet, "/auth/v1/user", nil, token, "")
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &user) != nil || user.ID == "" {
		return Principal{}, http.StatusUnauthorized, "Session expired"
	}
	if user.EmailConfirmedAt == nil || *user.EmailConfirmedAt == "" {
		return Principal{}, http.StatusForbidden, "Verify your email before continuing"
	}

	organizationID := r.Header.Get("X-Organization-ID")
	if !organizationIDPattern.MatchString(organizationID) {
		return Principal{}, http.StatusBadRequest, "Select an organization"
	}

	membershipQuery := url.Values{}
	membershipQuery.Set("select", "status")
	membershipQuery.Set("organization_id", "eq."+organizationID)
	membershipQuery.Set("user_id", "eq."+user.ID)
	membershipQuery.Set("limit", "1")
	var memberships []struct {
		Status string `json:"status"`
	}
	if err := a.getRows(ctx, "organization_memberships", membershipQuery, &memberships); err != nil {
		return Principal{}, http.StatusServiceUnavailable, "Organization access could not be verified"
	}
	if len(memberships) == 0 || memberships[0].Status != "active" {
		return Principal{}, http.StatusForbidden, "You do not have access to this organization"
	}

	var permissions []string
	status, body, _, err = a.request(ctx, http.MethodPost, "/rest/v1/rpc/organization_permissions", map[string]string{
		"p_org":  organizationID,
		"p_user": user.ID,
	}, "", "")
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &permissions) != nil {
		return Principal{}, http.StatusServiceUnavailable, "Permissions unavailable"
	}
	if !HasPermission(permissions, permission) {
		return Principal{}, http.StatusForbidden, "Your role does not allow this action"
	}

	tenantQuery := url.Values{}
	tenantQuery.Set("select", "id")
	tenantQuery.Set("id", "eq."+organizationID)
	tenantQuery.Set("limit", "1")
	var tenants []struct {
		ID string `json:"id"`
	}
	if err := a.getRows(ctx, "tenants", tenantQuery, &tenants); err != nil {
		return Principal{}, http.StatusServiceUnavailable, "Tenant could not be loaded"
	}
	if len(tenants) == 0 {
		return Principal{}, http.StatusNotFound, "Tenant not found"
	}

	return Principal{UserID: user.ID, TenantID: organizationID, Permissions: permissions}, http.StatusOK, ""
}

func RequiredPermission(method, path string) string {
	relative := strings.TrimPrefix(path, "/v1/dashboard")
	parts := strings.Split(strings.Trim(relative, "/"), "/")
	if len(parts) == 1 && parts[0] == "" {
		return ""
	}
	resource := parts[0]
	rest := parts[1:]
	read := method == http.MethodGet || method == http.MethodHead
	last := ""
	if len(rest) > 0 {
		last = rest[len(rest)-1]
	}
	if resource == "products" && method == http.MethodPost && len(rest) == 2 && rest[1] == "image" {
		return "products.update"
	}

	switch resource {
	case "settings":
		if len(rest) > 0 && rest[0] == "team" {
			if read {
				return "team.read"
			}
			return "team.invite"
		}
		if len(rest) > 0 && rest[0] == "rotate-key" {
			return "api_keys.manage"
		}
		if len(rest) > 0 && rest[0] == "webhook-logs" {
			return "audit.read"
		}
		if read {
			return "settings.read"
		}
		return "settings.update"
	case "billing":
		if read {
			return "billing.read"
		}
		return "billing.manage"
	case "analytics":
		if read {
			return "analytics.read"
		}
	case "carts":
		if read {
			return "carts.read"
		}
		if last == "remind" {
			return "carts.remind"
		}
	case "orders":
		if read {
			return "orders.read"
		}
		if method == http.MethodPost && last == "shipment" {
			return "orders.update"
		}
		if method == http.MethodPatch {
			return "orders.update"
		}
	case "conversations":
		if read {
			return "conversations.read"
		}
		if last == "export" {
			return "conversations.export"
		}
		if last == "reply" || last == "support-case" {
			return "conversations.reply"
		}
	case "products", "documents", "contacts":
		if read {
			return resource + ".read"
		}
		switch method {
		case http.MethodDelete:
			return resource + ".delete"
		case http.MethodPatch:
			return resource + ".update"
		case http.MethodPost:
			if last == "import" {
				return resource + ".import"
			}
			if last == "embed" {
				return resource + ".update"
			}
			return resource + ".create"
		}
	}
	return ""
}

func HasPermission(permissions []string, permission string) bool {
	if permission == "" {
		return false
	}
	for _, granted := range permissions {
		if granted == "*" || granted == permission {
			return true
		}
	}
	return false
}

func (a *Authenticator) getRows(ctx context.Context, table string, query url.Values, destination any) error {
	status, body, _, err := a.request(ctx, http.MethodGet, "/rest/v1/"+table+"?"+query.Encode(), nil, "", "")
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("Supabase returned HTTP %d", status)
	}
	return json.Unmarshal(body, destination)
}

func (a *Authenticator) request(ctx context.Context, method, path string, payload any, userToken, prefer string) (int, []byte, http.Header, error) {
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, nil, err
		}
		body = strings.NewReader(string(encoded))
	}
	request, err := http.NewRequestWithContext(ctx, method, a.supabaseURL+path, body)
	if err != nil {
		return 0, nil, nil, err
	}
	request.Header.Set("apikey", a.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
	if userToken != "" {
		request.Header.Set("Authorization", "Bearer "+userToken)
	} else {
		request.Header.Set("Authorization", "Bearer "+a.serviceRoleKey)
	}
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if prefer != "" {
		request.Header.Set("Prefer", prefer)
	}
	response, err := a.client.Do(request)
	if err != nil {
		return 0, nil, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	return response.StatusCode, responseBody, response.Header.Clone(), err
}
