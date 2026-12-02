package widgetchat

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"kiva.local/api-go/internal/widgetauth"
)

type TeamMessagesHandler struct {
	supabaseURL    string
	serviceRoleKey string
	httpClient     *http.Client
	authenticator  *widgetauth.Authenticator
	userNames      sync.Map
}

func NewTeamMessagesHandler() *TeamMessagesHandler {
	return &TeamMessagesHandler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		httpClient:     &http.Client{Timeout: 10 * time.Second},
		authenticator:  widgetauth.NewAuthenticator(),
	}
}

func (h *TeamMessagesHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/v1/chat/team-messages" && r.URL.Path != "/v1/chat/team-messages/" {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
		return
	}

	claims, status, message := h.authenticator.Authenticate(r)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	if h.supabaseURL == "" || h.serviceRoleKey == "" {
		log.Print("team messages endpoint requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}

	exists, err := h.tenantExists(r, claims.TenantID)
	if err != nil {
		log.Print("team messages tenant lookup failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	if !exists {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Tenant not found"})
		return
	}

	messages, err := h.fetchMessages(r, claims.TenantID, claims.SessionID)
	if err != nil {
		log.Print("team messages query failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Messages unavailable"})
		return
	}
	for left, right := 0, len(messages)-1; left < right; left, right = left+1, right-1 {
		messages[left], messages[right] = messages[right], messages[left]
	}
	supportCase, err := h.supportCase(r, claims.TenantID, claims.SessionID)
	if err != nil {
		log.Print("team messages support status query failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Conversation status unavailable"})
		return
	}
	botPaused := supportCase != nil && (supportCase.Status == "in_progress" || supportCase.Status == "waiting_customer" || supportCase.Status == "waiting_merchant")
	writeJSON(w, http.StatusOK, map[string]any{"messages": messages, "botPaused": botPaused, "supportCase": supportCase})
}

type teamMessage struct {
	ID         string `json:"id"`
	Role       string `json:"role"`
	Content    string `json:"content"`
	CreatedAt  string `json:"created_at"`
	AuthorID   string `json:"author_user_id"`
	AuthorName string `json:"authorName,omitempty"`
}

type teamSupportCase struct {
	ID         string `json:"id"`
	Status     string `json:"status"`
	ResolvedAt string `json:"resolvedAt,omitempty"`
}

func (h *TeamMessagesHandler) tenantExists(r *http.Request, tenantID string) (bool, error) {
	query := url.Values{}
	query.Set("select", "id")
	query.Set("id", "eq."+tenantID)
	request, err := h.newSupabaseGet(r, "/rest/v1/tenants?"+query.Encode())
	if err != nil {
		return false, err
	}
	response, err := h.httpClient.Do(request)
	if err != nil {
		return false, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if response.StatusCode >= 400 && response.StatusCode < 500 {
			return false, nil
		}
		return false, io.ErrUnexpectedEOF
	}
	var rows []struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&rows); err != nil {
		return false, err
	}
	return len(rows) > 0, nil
}

func (h *TeamMessagesHandler) fetchMessages(r *http.Request, tenantID, sessionID string) ([]teamMessage, error) {
	query := url.Values{}
	query.Set("select", "id,role,content,created_at,author_user_id")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("session_id", "eq."+sessionID)
	query.Set("or", "(author_user_id.not.is.null,role.eq.system)")
	query.Set("order", "created_at.desc,id.desc")
	query.Set("limit", "100")
	request, err := h.newSupabaseGet(r, "/rest/v1/messages?"+query.Encode())
	if err != nil {
		return nil, err
	}
	response, err := h.httpClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, io.ErrUnexpectedEOF
	}

	var messages []teamMessage
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&messages); err != nil {
		return nil, err
	}
	if messages == nil {
		messages = []teamMessage{}
	}
	for index := range messages {
		if messages[index].AuthorID != "" {
			messages[index].AuthorName = h.authorDisplayName(r, messages[index].AuthorID)
		}
	}
	return messages, nil
}

func (h *TeamMessagesHandler) supportCase(r *http.Request, tenantID, sessionID string) (*teamSupportCase, error) {
	query := url.Values{}
	query.Set("select", "id,status,resolved_at")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("session_id", "eq."+sessionID)
	query.Set("limit", "1")
	request, err := h.newSupabaseGet(r, "/rest/v1/support_cases?"+query.Encode())
	if err != nil {
		return nil, err
	}
	response, err := h.httpClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, io.ErrUnexpectedEOF
	}
	var cases []struct {
		ID         string  `json:"id"`
		Status     string  `json:"status"`
		ResolvedAt *string `json:"resolved_at"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&cases); err != nil {
		return nil, err
	}
	if len(cases) == 0 {
		return nil, nil
	}
	result := &teamSupportCase{ID: cases[0].ID, Status: cases[0].Status}
	if cases[0].ResolvedAt != nil {
		result.ResolvedAt = *cases[0].ResolvedAt
	}
	return result, nil
}

func (h *TeamMessagesHandler) authorDisplayName(r *http.Request, userID string) string {
	if userID == "" {
		return "Customer Service"
	}
	if cached, ok := h.userNames.Load(userID); ok {
		return cached.(string)
	}
	request, err := h.newSupabaseGet(r, "/auth/v1/admin/users/"+url.PathEscape(userID))
	if err != nil {
		return "Customer Service"
	}
	response, err := h.httpClient.Do(request)
	if err != nil {
		return "Customer Service"
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "Customer Service"
	}
	var user struct {
		UserMetadata map[string]any `json:"user_metadata"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&user) != nil {
		return "Customer Service"
	}
	name, _ := user.UserMetadata["full_name"].(string)
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Customer Service"
	}
	h.userNames.Store(userID, name)
	return name
}

func (h *TeamMessagesHandler) newSupabaseGet(r *http.Request, path string) (*http.Request, error) {
	request, err := http.NewRequestWithContext(r.Context(), http.MethodGet, h.supabaseURL+path, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
	return request, nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
