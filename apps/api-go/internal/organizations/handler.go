package organizations

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"kiva.local/api-go/internal/postgrest"
)

const organizationsPath = "/v1/organizations"

var organizationIDPattern = regexp.MustCompile(`(?i)^[0-9a-f-]{36}$`)
var strictUUIDPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
var invitationTokenPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

var permissionCatalog = []string{
	"organization.read", "organization.update", "team.read", "team.invite", "team.update", "team.remove",
	"roles.read", "roles.manage", "audit.read", "products.read", "products.create", "products.update",
	"products.delete", "products.import", "documents.read", "documents.create", "documents.update", "documents.delete",
	"conversations.read", "conversations.reply", "conversations.export", "contacts.read", "contacts.create",
	"contacts.update", "contacts.delete", "contacts.import", "orders.read", "orders.update", "analytics.read",
	"carts.read", "carts.remind", "billing.read", "billing.manage", "settings.read", "settings.update", "api_keys.manage",
}

var permissionSet = func() map[string]struct{} {
	result := make(map[string]struct{}, len(permissionCatalog))
	for _, permission := range permissionCatalog {
		result[permission] = struct{}{}
	}
	return result
}()

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	client         *http.Client
}

type account struct {
	ID               string  `json:"id"`
	EmailConfirmedAt *string `json:"email_confirmed_at"`
}

type organizationContext struct {
	userID         string
	organizationID string
	permissions    []string
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		client:         &http.Client{Timeout: 15 * time.Second},
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()

	userID, status, message := h.authenticateAccount(ctx, r)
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
			"userId":    userID,
			"status":    recorder.statusCode,
		})
		if err == nil {
			log.Print(string(entry))
		}
	}()

	path := strings.TrimRight(r.URL.Path, "/")
	if path == organizationsPath {
		switch r.Method {
		case http.MethodGet, http.MethodHead:
			h.listOrganizations(w, ctx, userID)
		case http.MethodPost:
			h.createOrganization(w, r, ctx, userID)
		default:
			writeNotFound(w, r)
		}
		return
	}
	if path == organizationsPath+"/accept" {
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.acceptInvitation(w, r, ctx, userID)
		return
	}
	if !strings.HasPrefix(path, organizationsPath+"/current/") {
		writeNotFound(w, r)
		return
	}

	org, status, message := h.authenticateOrganization(ctx, r, userID)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	switch path {
	case organizationsPath + "/current/team":
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeNotFound(w, r)
			return
		}
		if !hasPermission(org.permissions, "team.read") {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Team access required"})
			return
		}
		h.getTeam(w, ctx, org.organizationID)
	case organizationsPath + "/current/manage":
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.manageOrganization(w, r, ctx, org)
	default:
		writeNotFound(w, r)
	}
}

func (h *Handler) authenticateAccount(ctx context.Context, r *http.Request) (string, int, string) {
	if h.supabaseURL == "" || h.serviceRoleKey == "" {
		return "", http.StatusInternalServerError, "Internal Server Error"
	}
	authorization := r.Header.Get("Authorization")
	if !strings.HasPrefix(authorization, "Bearer ") || strings.TrimPrefix(authorization, "Bearer ") == "" {
		return "", http.StatusUnauthorized, "Sign in required"
	}
	status, body, err := h.request(ctx, http.MethodGet, "/auth/v1/user", nil, strings.TrimPrefix(authorization, "Bearer "))
	var user account
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &user) != nil || user.ID == "" {
		return "", http.StatusUnauthorized, "Session expired"
	}
	if user.EmailConfirmedAt == nil || *user.EmailConfirmedAt == "" {
		return "", http.StatusForbidden, "Verify your email before continuing"
	}
	return user.ID, http.StatusOK, ""
}

func (h *Handler) authenticateOrganization(ctx context.Context, r *http.Request, userID string) (organizationContext, int, string) {
	organizationID := r.Header.Get("X-Organization-ID")
	if !organizationIDPattern.MatchString(organizationID) {
		return organizationContext{}, http.StatusBadRequest, "Select an organization"
	}
	query := url.Values{}
	query.Set("select", "status")
	query.Set("organization_id", "eq."+postgrestQuoted(organizationID))
	query.Set("user_id", "eq."+postgrestQuoted(userID))
	query.Set("limit", "1")
	status, body, err := h.request(ctx, http.MethodGet, "/rest/v1/organization_memberships?"+query.Encode(), nil, "")
	if err != nil || status < 200 || status >= 300 {
		return organizationContext{}, http.StatusServiceUnavailable, "Organization access could not be verified"
	}
	var memberships []struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(body, &memberships) != nil {
		return organizationContext{}, http.StatusServiceUnavailable, "Organization access could not be verified"
	}
	if len(memberships) == 0 || memberships[0].Status != "active" {
		return organizationContext{}, http.StatusForbidden, "You do not have access to this organization"
	}
	status, body, err = h.request(ctx, http.MethodPost, "/rest/v1/rpc/organization_permissions", map[string]string{
		"p_org": organizationID, "p_user": userID,
	}, "")
	var permissions []string
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &permissions) != nil {
		return organizationContext{}, http.StatusServiceUnavailable, "Permissions unavailable"
	}
	return organizationContext{userID: userID, organizationID: organizationID, permissions: permissions}, http.StatusOK, ""
}

func (h *Handler) listOrganizations(w http.ResponseWriter, ctx context.Context, userID string) {
	query := url.Values{}
	query.Set("select", "organization_id,status")
	query.Set("user_id", "eq."+postgrestQuoted(userID))
	query.Set("status", "eq.active")
	query.Set("order", "created_at.asc")
	status, body, err := h.request(ctx, http.MethodGet, "/rest/v1/organization_memberships?"+query.Encode(), nil, "")
	var memberships []struct {
		OrganizationID string `json:"organization_id"`
	}
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &memberships) != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Organizations unavailable"})
		return
	}
	organizations := make([]map[string]any, len(memberships))
	var wait sync.WaitGroup
	errors := make(chan error, len(memberships))
	for index, membership := range memberships {
		wait.Add(1)
		go func(index int, organizationID string) {
			defer wait.Done()
			organization, err := h.organizationDetails(ctx, organizationID, userID)
			if err != nil {
				errors <- err
				return
			}
			organizations[index] = organization
		}(index, membership.OrganizationID)
	}
	wait.Wait()
	close(errors)
	for err := range errors {
		if err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Organization unavailable"})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"organizations":     organizations,
		"userId":            userID,
		"permissionCatalog": permissionCatalog,
	})
}

func (h *Handler) organizationDetails(ctx context.Context, organizationID, userID string) (map[string]any, error) {
	tenantQuery := url.Values{}
	tenantQuery.Set("select", "id,name,plan")
	tenantQuery.Set("id", "eq."+postgrestQuoted(organizationID))
	tenantQuery.Set("limit", "1")
	var tenantRows []map[string]any
	orgQuery := url.Values{}
	orgQuery.Set("select", "owner_id")
	orgQuery.Set("id", "eq."+postgrestQuoted(organizationID))
	orgQuery.Set("limit", "1")
	var orgRows []map[string]any
	var permissions []string
	var wait sync.WaitGroup
	errors := make(chan error, 3)
	wait.Add(3)
	go func() {
		defer wait.Done()
		if err := h.getRows(ctx, "/rest/v1/tenants?"+tenantQuery.Encode(), &tenantRows); err != nil || len(tenantRows) == 0 {
			errors <- fmt.Errorf("organization tenant unavailable")
		}
	}()
	go func() {
		defer wait.Done()
		if err := h.getRows(ctx, "/rest/v1/organizations?"+orgQuery.Encode(), &orgRows); err != nil || len(orgRows) == 0 {
			errors <- fmt.Errorf("organization owner unavailable")
		}
	}()
	go func() {
		defer wait.Done()
		status, body, err := h.request(ctx, http.MethodPost, "/rest/v1/rpc/organization_permissions", map[string]string{
			"p_org": organizationID, "p_user": userID,
		}, "")
		if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &permissions) != nil {
			errors <- fmt.Errorf("organization permissions unavailable")
		}
	}()
	wait.Wait()
	close(errors)
	for err := range errors {
		if err != nil {
			return nil, err
		}
	}
	result := tenantRows[0]
	result["ownerId"] = orgRows[0]["owner_id"]
	result["permissions"] = permissions
	return result, nil
}

func (h *Handler) createOrganization(w http.ResponseWriter, r *http.Request, ctx context.Context, userID string) {
	body, err := decodeJSONObject(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter an organization name"})
		return
	}
	var name string
	if raw, exists := body["name"]; exists {
		_ = json.Unmarshal(raw, &name)
	}
	name = strings.TrimSpace(name)
	if len([]rune(name)) < 1 || len([]rune(name)) > 80 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter an organization name"})
		return
	}
	result, status, message := h.mutate(ctx, userID, nil, "create", map[string]any{"name": name})
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	writeJSON(w, http.StatusCreated, result)
}

func (h *Handler) acceptInvitation(w http.ResponseWriter, r *http.Request, ctx context.Context, userID string) {
	body, err := decodeJSONObject(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid invitation"})
		return
	}
	var token string
	if raw, exists := body["token"]; exists {
		_ = json.Unmarshal(raw, &token)
	}
	if !invitationTokenPattern.MatchString(token) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid invitation"})
		return
	}
	hash := sha256.Sum256([]byte(token))
	result, status, message := h.mutate(ctx, userID, nil, "accept", map[string]any{
		"token_hash": hex.EncodeToString(hash[:]),
	})
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (h *Handler) getTeam(w http.ResponseWriter, ctx context.Context, organizationID string) {
	var members []map[string]any
	var roles []map[string]any
	var invitations []map[string]any
	var wait sync.WaitGroup
	errors := make(chan error, 3)
	wait.Add(3)
	go func() {
		defer wait.Done()
		query := url.Values{}
		query.Set("select", "*")
		query.Set("organization_id", "eq."+postgrestQuoted(organizationID))
		query.Set("order", "created_at.asc")
		if err := h.getRows(ctx, "/rest/v1/organization_memberships?"+query.Encode(), &members); err != nil {
			errors <- err
		}
	}()
	go func() {
		defer wait.Done()
		query := url.Values{}
		query.Set("select", "*")
		query.Set("organization_id", "eq."+postgrestQuoted(organizationID))
		query.Set("order", "name.asc")
		if err := h.getRows(ctx, "/rest/v1/organization_roles?"+query.Encode(), &roles); err != nil {
			errors <- err
		}
	}()
	go func() {
		defer wait.Done()
		query := url.Values{}
		query.Set("select", "id,email,role_ids,status,expires_at,created_at")
		query.Set("organization_id", "eq."+postgrestQuoted(organizationID))
		query.Set("status", "eq.pending")
		query.Set("order", "created_at.desc")
		if err := h.getRows(ctx, "/rest/v1/organization_invitations?"+query.Encode(), &invitations); err != nil {
			errors <- err
		}
	}()
	wait.Wait()
	close(errors)
	for err := range errors {
		if err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Team unavailable"})
			return
		}
	}

	var usersWait sync.WaitGroup
	for _, member := range members {
		userID, _ := member["user_id"].(string)
		usersWait.Add(1)
		go func(member map[string]any, userID string) {
			defer usersWait.Done()
			email, name := h.userDisplay(ctx, userID)
			member["email"] = email
			member["name"] = name
		}(member, userID)
	}
	usersWait.Wait()
	writeJSON(w, http.StatusOK, map[string]any{
		"members": members, "roles": roles, "invitations": invitations,
	})
}

func (h *Handler) userDisplay(ctx context.Context, userID string) (string, string) {
	if !strictUUIDPattern.MatchString(userID) {
		return "", ""
	}
	status, body, err := h.request(ctx, http.MethodGet, "/auth/v1/admin/users/"+url.PathEscape(userID), nil, "")
	if err != nil || status < 200 || status >= 300 {
		return "", ""
	}
	var user struct {
		Email        string         `json:"email"`
		UserMetadata map[string]any `json:"user_metadata"`
	}
	if json.Unmarshal(body, &user) != nil {
		return "", ""
	}
	name, _ := user.UserMetadata["full_name"].(string)
	return user.Email, name
}

func (h *Handler) manageOrganization(w http.ResponseWriter, r *http.Request, ctx context.Context, org organizationContext) {
	body, err := decodeJSONObject(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid organization change"})
		return
	}
	var action string
	if raw, exists := body["action"]; exists {
		_ = json.Unmarshal(raw, &action)
	}
	data, valid := validateAction(action, body)
	if !valid {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid organization change"})
		return
	}
	if action == "role" {
		data["permissions"] = expandPermissions(data["permissions"].([]string))
	}

	var invitationToken string
	if action == "invite" {
		var tokenBytes [32]byte
		if _, err := rand.Read(tokenBytes[:]); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
			return
		}
		invitationToken = hex.EncodeToString(tokenBytes[:])
		hash := sha256.Sum256([]byte(invitationToken))
		data["token_hash"] = hex.EncodeToString(hash[:])
	}
	result, status, message := h.mutate(ctx, org.userID, &org.organizationID, action, data)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	if invitationToken != "" {
		result = mergeResult(result, map[string]any{"invitationToken": invitationToken, "delivery": "link"})
	}
	writeJSON(w, http.StatusOK, result)
}

func validateAction(action string, body map[string]json.RawMessage) (map[string]any, bool) {
	data := make(map[string]any)
	switch action {
	case "rename":
		name, ok := jsonString(body, "name")
		if !ok {
			return nil, false
		}
		name = strings.TrimSpace(name)
		if len([]rune(name)) < 1 || len([]rune(name)) > 80 {
			return nil, false
		}
		data["name"] = name
	case "invite":
		email, ok := jsonString(body, "email")
		if !ok || len(email) > 254 || !validEmail(email) {
			return nil, false
		}
		roleIDs, ok := jsonUUIDArray(body, "role_ids", 1, 20)
		if !ok {
			return nil, false
		}
		data["email"] = email
		data["role_ids"] = roleIDs
	case "revoke":
		id, ok := jsonUUID(body, "id")
		if !ok {
			return nil, false
		}
		data["id"] = id
	case "member":
		userID, userOK := jsonUUID(body, "user_id")
		roleIDs, rolesOK := jsonUUIDArray(body, "role_ids", 1, 20)
		memberStatus, statusOK := jsonString(body, "status")
		if !userOK || !rolesOK || !statusOK || (memberStatus != "active" && memberStatus != "suspended") {
			return nil, false
		}
		data["user_id"] = userID
		data["role_ids"] = roleIDs
		data["status"] = memberStatus
	case "remove", "transfer":
		userID, ok := jsonUUID(body, "user_id")
		if !ok {
			return nil, false
		}
		data["user_id"] = userID
	case "role":
		if raw, exists := body["id"]; exists {
			var id string
			if json.Unmarshal(raw, &id) != nil || !strictUUIDPattern.MatchString(id) {
				return nil, false
			}
			data["id"] = id
		}
		name, ok := jsonString(body, "name")
		if !ok {
			return nil, false
		}
		name = strings.TrimSpace(name)
		if len([]rune(name)) < 1 || len([]rune(name)) > 80 {
			return nil, false
		}
		permissions, ok := jsonStringArray(body, "permissions", 0, 100)
		if !ok {
			return nil, false
		}
		for _, permission := range permissions {
			if _, exists := permissionSet[permission]; !exists {
				return nil, false
			}
		}
		data["name"] = name
		data["permissions"] = permissions
	case "delete_role":
		id, ok := jsonUUID(body, "id")
		if !ok {
			return nil, false
		}
		data["id"] = id
	default:
		return nil, false
	}
	return data, true
}

func expandPermissions(input []string) []string {
	result := make([]string, 0, len(input)+8)
	seen := make(map[string]struct{}, len(input)+8)
	add := func(permission string) {
		if _, exists := seen[permission]; exists {
			return
		}
		seen[permission] = struct{}{}
		result = append(result, permission)
	}
	for _, permission := range input {
		add(permission)
	}
	for _, permission := range input {
		resource, operation, hasOperation := strings.Cut(permission, ".")
		if hasOperation && operation != "read" && isReadGrantResource(resource) {
			add(resource + ".read")
		}
		if resource == "team" || resource == "roles" {
			add("team.read")
		}
		if resource == "api_keys" {
			add("settings.read")
		}
	}
	return result
}

func isReadGrantResource(resource string) bool {
	switch resource {
	case "products", "documents", "contacts", "conversations", "orders", "billing", "settings", "carts":
		return true
	default:
		return false
	}
}

func (h *Handler) mutate(ctx context.Context, actor string, organizationID *string, action string, data any) (any, int, string) {
	status, body, err := h.request(ctx, http.MethodPost, "/rest/v1/rpc/manage_organization", map[string]any{
		"p_actor": actor, "p_org": organizationID, "p_action": action, "p_data": data,
	}, "")
	if err != nil {
		return nil, http.StatusBadRequest, "Organization change failed"
	}
	if status < 200 || status >= 300 {
		var dbError struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		_ = json.Unmarshal(body, &dbError)
		if dbError.Message == "" {
			dbError.Message = "Organization change failed"
		}
		if dbError.Code == "42501" {
			return nil, http.StatusForbidden, dbError.Message
		}
		return nil, http.StatusBadRequest, dbError.Message
	}
	var result any
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, http.StatusBadRequest, "Organization change failed"
	}
	return result, http.StatusOK, ""
}

func (h *Handler) getRows(ctx context.Context, path string, destination any) error {
	status, body, err := h.request(ctx, http.MethodGet, path, nil, "")
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("Supabase returned HTTP %d", status)
	}
	return json.Unmarshal(body, destination)
}

func (h *Handler) request(ctx context.Context, method, path string, payload any, userToken string) (int, []byte, error) {
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, err
		}
		body = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, h.supabaseURL+path, body)
	if err != nil {
		return 0, nil, err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
	if userToken != "" {
		request.Header.Set("Authorization", "Bearer "+userToken)
	} else {
		request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	}
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := h.client.Do(request)
	if err != nil {
		return 0, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	return response.StatusCode, responseBody, err
}

func decodeJSONObject(w http.ResponseWriter, r *http.Request) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var body map[string]json.RawMessage
	if err := decoder.Decode(&body); err != nil || body == nil {
		return nil, fmt.Errorf("invalid JSON object")
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return nil, fmt.Errorf("invalid trailing JSON")
	}
	return body, nil
}

func jsonString(body map[string]json.RawMessage, field string) (string, bool) {
	raw, exists := body[field]
	if !exists {
		return "", false
	}
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return "", false
	}
	return value, true
}

func jsonUUID(body map[string]json.RawMessage, field string) (string, bool) {
	value, ok := jsonString(body, field)
	return value, ok && strictUUIDPattern.MatchString(value)
}

func jsonUUIDArray(body map[string]json.RawMessage, field string, min, max int) ([]string, bool) {
	values, ok := jsonStringArray(body, field, min, max)
	if !ok {
		return nil, false
	}
	for _, value := range values {
		if !strictUUIDPattern.MatchString(value) {
			return nil, false
		}
	}
	return values, true
}

func jsonStringArray(body map[string]json.RawMessage, field string, min, max int) ([]string, bool) {
	raw, exists := body[field]
	if !exists {
		return nil, false
	}
	var values []string
	if json.Unmarshal(raw, &values) != nil || values == nil || len(values) < min || len(values) > max {
		return nil, false
	}
	return values, true
}

func validEmail(value string) bool {
	parsed, err := mail.ParseAddress(value)
	return err == nil && parsed.Address == value && strings.Contains(value, "@")
}

func hasPermission(permissions []string, permission string) bool {
	for _, granted := range permissions {
		if granted == "*" || granted == permission {
			return true
		}
	}
	return false
}

func mergeResult(result any, extra map[string]any) any {
	object, ok := result.(map[string]any)
	if !ok {
		object = make(map[string]any)
	}
	for key, value := range extra {
		object[key] = value
	}
	return object
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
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

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeNotFound(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusNotFound, map[string]string{
		"error":   "Not Found",
		"message": "Route " + r.Method + " " + r.URL.Path + " not found",
	})
}
