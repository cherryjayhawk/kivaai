package dashboardconversations

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"kiva.local/api-go/internal/dashboardauth"
	"kiva.local/api-go/internal/postgrest"
)

const conversationsPath = "/v1/dashboard/conversations"

var messageCursorIDPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	client         *http.Client
	authenticator  *dashboardauth.Authenticator
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		client:         &http.Client{Timeout: 15 * time.Second},
		authenticator:  dashboardauth.NewAuthenticator(),
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()

	principal, status, message := h.authenticator.Authenticate(ctx, r, dashboardauth.RequiredPermission(r.Method, r.URL.Path))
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
			"tenantId":  principal.TenantID,
			"userId":    principal.UserID,
			"status":    recorder.statusCode,
		})
		if err == nil {
			log.Print(string(entry))
		}
	}()

	path := strings.TrimRight(r.URL.Path, "/")
	if path == conversationsPath {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeNotFound(w, r)
			return
		}
		h.listConversations(w, r, ctx, principal.TenantID)
		return
	}
	if path == conversationsPath+"/support-summary" && r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, map[string]int{"unread": h.unreadSupportCount(ctx, principal.TenantID)})
		return
	}
	if !strings.HasPrefix(path, conversationsPath+"/") {
		writeNotFound(w, r)
		return
	}
	parts := strings.Split(strings.TrimPrefix(path, conversationsPath+"/"), "/")
	if len(parts) != 2 || parts[0] == "" {
		writeNotFound(w, r)
		return
	}
	sessionID, action := parts[0], parts[1]
	switch {
	case action == "messages" && (r.Method == http.MethodGet || r.Method == http.MethodHead):
		h.conversationMessages(w, r, ctx, principal.TenantID, sessionID, dashboardauth.HasPermission(principal.Permissions, "conversations.reply"))
	case action == "export" && r.Method == http.MethodPost:
		h.exportConversation(w, ctx, principal.TenantID, sessionID)
	case action == "reply" && r.Method == http.MethodPost:
		h.replyToConversation(w, r, ctx, principal, sessionID)
	case action == "support-case" && r.Method == http.MethodPatch:
		h.updateSupportCase(w, r, ctx, principal, sessionID)
	default:
		writeNotFound(w, r)
	}
}

func (h *Handler) listConversations(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
	page, err := parseQueryInt(r.URL.Query().Get("page"), 1)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter halaman tidak valid."})
		return
	}
	limit, err := parseQueryInt(r.URL.Query().Get("limit"), 20)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter limit tidak valid."})
		return
	}
	if page < 1 || limit < 1 || page > 100000000 || limit > 10000 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter pagination tidak valid."})
		return
	}
	maxInt := int(^uint(0) >> 1)
	if page-1 > maxInt/limit {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter pagination tidak valid."})
		return
	}
	offset := (page - 1) * limit
	if offset > maxInt-(limit-1) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter pagination tidak valid."})
		return
	}

	query := url.Values{}
	selectColumns := "id,status,created_at,ended_at,origin,fingerprint,contact:contacts(id,name,email,phone),support_case:support_cases(id,status,case_type,order_reference,priority,reason,resolution_note,identity_verified_at,created_at,read_at,assigned_to),messages()"
	search := strings.TrimSpace(r.URL.Query().Get("search"))
	if len([]rune(search)) > 200 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Kata pencarian terlalu panjang."})
		return
	}
	filter := r.URL.Query().Get("status")
	if filter == "" {
		filter = "all"
	}
	switch filter {
	case "all":
	case "active":
		query.Set("status", "eq.active")
	case "handoff":
		selectColumns = "id,status,created_at,ended_at,origin,fingerprint,contact:contacts(id,name,email,phone),support_case:support_cases!inner(id,status,case_type,order_reference,priority,reason,resolution_note,identity_verified_at,created_at,read_at,assigned_to),messages()"
		query.Set("support_case.status", "in.(new,in_progress,waiting_customer,waiting_merchant)")
	case "closed":
		selectColumns = "id,status,created_at,ended_at,origin,fingerprint,contact:contacts(id,name,email,phone),support_case:support_cases!inner(id,status,case_type,order_reference,priority,reason,resolution_note,identity_verified_at,created_at,read_at,assigned_to),messages()"
		query.Set("support_case.status", "in.(resolved,closed)")
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Filter percakapan tidak valid."})
		return
	}
	query.Set("messages", "not.is.null")
	if search != "" {
		// Empty embeds let PostgREST filter parent sessions by a match in either
		// the contact record or any message without returning the filter rows.
		pattern := postgrestQuoted("%" + search + "%")
		selectColumns = strings.Replace(
			selectColumns,
			",messages()",
			",messages(),contact_match:contacts(),messages_match:messages()",
			1,
		)
		query.Set("contact_match.or", "(name.ilike."+pattern+",email.ilike."+pattern+",phone.ilike."+pattern+")")
		query.Set("messages_match.content", "ilike."+pattern)
		query.Set("or", "(contact_match.not.is.null,messages_match.not.is.null)")
	}
	query.Set("select", selectColumns)
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("order", "created_at.desc")
	status, body, headers, err := h.request(ctx, http.MethodGet, "/rest/v1/chat_sessions?"+query.Encode(), nil, "count=exact", fmt.Sprintf("%d-%d", offset, offset+limit-1))
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar percakapan."})
		return
	}
	var sessions []map[string]any
	if json.Unmarshal(body, &sessions) != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar percakapan."})
		return
	}
	for _, session := range sessions {
		delete(session, "contact_match")
		delete(session, "messages_match")
	}
	h.attachLatestMessages(ctx, tenantID, sessions)
	unreadCount := h.unreadSupportCount(ctx, tenantID)
	total := contentRangeTotal(headers.Get("Content-Range"))
	totalPages := 0
	if total > 0 {
		totalPages = int(math.Ceil(float64(total) / float64(limit)))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"conversations":  sessions,
		"supportSummary": map[string]int{"unread": unreadCount},
		"pagination": map[string]int{
			"page": page, "limit": limit, "total": total, "totalPages": totalPages,
		},
	})
}

func (h *Handler) attachLatestMessages(ctx context.Context, tenantID string, sessions []map[string]any) {
	if len(sessions) == 0 {
		return
	}
	workerCount := 16
	if len(sessions) < workerCount {
		workerCount = len(sessions)
	}
	type previewResult struct {
		index   int
		message any
	}
	jobs := make(chan int, len(sessions))
	results := make(chan previewResult, len(sessions))
	var workers sync.WaitGroup
	workers.Add(workerCount)
	for range workerCount {
		go func() {
			defer workers.Done()
			for index := range jobs {
				sessionID, _ := sessions[index]["id"].(string)
				results <- previewResult{index: index, message: h.latestMessage(ctx, tenantID, sessionID)}
			}
		}()
	}
	for index := range sessions {
		jobs <- index
	}
	close(jobs)
	workers.Wait()
	close(results)
	for result := range results {
		if latest, ok := result.message.(map[string]any); ok {
			sessions[result.index]["latest_message"] = latest["content"]
			sessions[result.index]["last_message_at"] = latest["created_at"]
		}
	}
}

func (h *Handler) unreadSupportCount(ctx context.Context, tenantID string) int {
	query := url.Values{}
	query.Set("select", "id")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("status", "in.(new,in_progress,waiting_customer,waiting_merchant)")
	query.Set("read_at", "is.null")
	status, _, headers, err := h.request(ctx, http.MethodGet, "/rest/v1/support_cases?"+query.Encode(), nil, "count=exact", "0-0")
	if err != nil || status < 200 || status >= 300 {
		return 0
	}
	return contentRangeTotal(headers.Get("Content-Range"))
}

func (h *Handler) latestMessage(ctx context.Context, tenantID, sessionID string) any {
	query := url.Values{}
	query.Set("select", "content,role,created_at")
	query.Set("session_id", "eq."+postgrestQuoted(sessionID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("order", "created_at.desc")
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/messages?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		return nil
	}
	var messages []map[string]any
	if json.Unmarshal(body, &messages) != nil || len(messages) == 0 {
		return nil
	}
	return messages[0]
}

func (h *Handler) conversationMessages(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, sessionID string, canHandle bool) {
	sessionQuery := url.Values{}
	sessionQuery.Set("select", "id,status,created_at,ended_at,contact_id,support_case:support_cases(id,status,case_type,order_reference,priority,reason,resolution_note,identity_verified_at,created_at,read_at,assigned_to)")
	sessionQuery.Set("id", "eq."+postgrestQuoted(sessionID))
	sessionQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	sessionQuery.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/chat_sessions?"+sessionQuery.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Percakapan tidak ditemukan."})
		return
	}
	var sessions []map[string]any
	if json.Unmarshal(body, &sessions) != nil || len(sessions) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Percakapan tidak ditemukan."})
		return
	}

	messageQuery := url.Values{}
	messageQuery.Set("select", "id,role,content,created_at")
	messageQuery.Set("session_id", "eq."+postgrestQuoted(sessionID))
	messageQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	messageQuery.Set("order", "created_at.desc,id.desc")
	limit, err := parseQueryInt(r.URL.Query().Get("limit"), 50)
	if err != nil || limit < 1 || limit > 200 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Parameter limit tidak valid."})
		return
	}
	messageQuery.Set("limit", strconv.Itoa(limit+1))
	beforeCreatedAt := r.URL.Query().Get("before")
	beforeID := r.URL.Query().Get("beforeId")
	if beforeCreatedAt != "" || beforeID != "" {
		parsed, timeErr := time.Parse(time.RFC3339Nano, beforeCreatedAt)
		if timeErr != nil || !messageCursorIDPattern.MatchString(beforeID) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Cursor pesan tidak valid."})
			return
		}
		cursorTime := parsed.UTC().Format(time.RFC3339Nano)
		messageQuery.Set("or", "(created_at.lt."+postgrest.FilterValue(cursorTime)+",and(created_at.eq."+postgrest.FilterValue(cursorTime)+",id.lt."+postgrest.FilterValue(beforeID)+"))")
	}
	status, messageBody, _, err := h.request(ctx, http.MethodGet, "/rest/v1/messages?"+messageQuery.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil pesan."})
		return
	}
	var messages []map[string]any
	if json.Unmarshal(messageBody, &messages) != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil pesan."})
		return
	}
	hasMore := len(messages) > limit
	if hasMore {
		messages = messages[:limit]
	}
	var nextBefore any
	if len(messages) > 0 {
		oldest := messages[len(messages)-1]
		nextBefore = map[string]any{"createdAt": oldest["created_at"], "id": oldest["id"]}
	}
	for left, right := 0, len(messages)-1; left < right; left, right = left+1, right-1 {
		messages[left], messages[right] = messages[right], messages[left]
	}
	if canHandle {
		h.markSupportCaseRead(ctx, tenantID, sessionID)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"session": sessions[0], "messages": messages,
		"pagination": map[string]any{"limit": limit, "hasMore": hasMore, "nextBefore": nextBefore},
	})
}

func (h *Handler) markSupportCaseRead(ctx context.Context, tenantID, sessionID string) {
	query := url.Values{}
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("session_id", "eq."+postgrestQuoted(sessionID))
	query.Set("status", "not.in.(resolved,closed)")
	query.Set("read_at", "is.null")
	status, _, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/support_cases?"+query.Encode(), map[string]any{
		"read_at": time.Now().UTC().Format(time.RFC3339Nano),
	}, "return=minimal", "")
	if err != nil || status < 200 || status >= 300 {
		log.Print("support case read state could not be updated")
	}
}

func (h *Handler) updateSupportCase(w http.ResponseWriter, r *http.Request, ctx context.Context, principal dashboardauth.Principal, sessionID string) {
	var payload struct {
		Status           string  `json:"status"`
		IdentityVerified *bool   `json:"identityVerified"`
		ResolutionNote   *string `json:"resolutionNote"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	if decoder.Decode(&payload) != nil || (payload.Status != "" && payload.Status != "in_progress" && payload.Status != "resolved") || (payload.Status == "" && payload.IdentityVerified == nil && payload.ResolutionNote == nil) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Status kasus CS tidak valid."})
		return
	}
	caseState, err := h.supportCaseDetails(ctx, principal.TenantID, sessionID)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Kasus CS belum bisa diperiksa."})
		return
	}
	previousStatus, _ := caseState["status"].(string)
	if previousStatus == "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Kasus CS tidak ditemukan."})
		return
	}
	if payload.Status != "" && (previousStatus == "resolved" || previousStatus == "closed") {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Kasus CS sudah selesai."})
		return
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	update := map[string]any{"updated_at": now}
	if payload.Status != "" {
		update["status"] = payload.Status
		update["read_at"] = now
		if payload.Status == "in_progress" {
			update["assigned_to"] = principal.UserID
			update["resolved_at"] = nil
		} else {
			resolution := ""
			if payload.ResolutionNote != nil {
				resolution = strings.TrimSpace(*payload.ResolutionNote)
			}
			if resolution == "" || len([]rune(resolution)) > 2000 {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Catatan penyelesaian wajib diisi (maksimal 2.000 karakter)."})
				return
			}
			if caseState["case_type"] == "privacy_request" {
				verified := caseState["identity_verified_at"] != nil
				if payload.IdentityVerified != nil {
					verified = *payload.IdentityVerified
				}
				if !verified {
					writeJSON(w, http.StatusConflict, map[string]string{"error": "Verifikasi identitas pembeli sebelum menyelesaikan permintaan privasi."})
					return
				}
			}
			update["resolution_note"] = resolution
			update["resolved_at"] = now
		}
	}
	if payload.IdentityVerified != nil {
		if caseState["case_type"] != "privacy_request" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Verifikasi identitas hanya berlaku untuk permintaan privasi."})
			return
		}
		if previousStatus == "new" && payload.Status != "in_progress" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "Mulai menangani tiket sebelum mencatat verifikasi identitas."})
			return
		}
		if *payload.IdentityVerified {
			update["identity_verified_at"] = now
			update["identity_verified_by"] = principal.UserID
		} else {
			update["identity_verified_at"] = nil
			update["identity_verified_by"] = nil
		}
	}
	if payload.ResolutionNote != nil && payload.Status != "resolved" {
		resolution := strings.TrimSpace(*payload.ResolutionNote)
		if len([]rune(resolution)) > 2000 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Catatan penyelesaian maksimal 2.000 karakter."})
			return
		}
		update["resolution_note"] = resolution
	}
	query := url.Values{}
	query.Set("tenant_id", "eq."+postgrestQuoted(principal.TenantID))
	query.Set("session_id", "eq."+postgrestQuoted(sessionID))
	if payload.Status != "" {
		query.Set("status", "eq."+previousStatus)
	}
	status, body, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/support_cases?"+query.Encode(), update, "return=representation", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal memperbarui kasus CS."})
		return
	}
	var updated []map[string]any
	if json.Unmarshal(body, &updated) != nil || len(updated) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Kasus CS tidak ditemukan atau sudah selesai."})
		return
	}
	if payload.Status != "" {
		sessionStatus := "handoff"
		if payload.Status == "resolved" {
			sessionStatus = "active"
		}
		sessionQuery := url.Values{}
		sessionQuery.Set("tenant_id", "eq."+postgrestQuoted(principal.TenantID))
		sessionQuery.Set("id", "eq."+postgrestQuoted(sessionID))
		sessionQuery.Set("status", "neq.closed")
		sessionHTTPStatus, _, _, sessionErr := h.request(ctx, http.MethodPatch, "/rest/v1/chat_sessions?"+sessionQuery.Encode(), map[string]any{
			"status": sessionStatus, "ended_at": nil,
		}, "return=minimal", "")
		if sessionErr != nil || sessionHTTPStatus < 200 || sessionHTTPStatus >= 300 {
			log.Print("conversation status could not be synchronized with support case")
		}
	}
	if payload.Status != "" && previousStatus != payload.Status {
		content := "Tim Customer Service telah menyelesaikan tiket bantuan ini. Kiva siap membantu Anda kembali."
		if payload.Status == "in_progress" {
			content = "Customer Service mulai menangani percakapan ini. Silakan sampaikan detail yang ingin dibantu."
		}
		if err := h.insertSystemMessage(ctx, principal.TenantID, sessionID, content); err != nil {
			log.Print("support case status message could not be persisted")
		}
	}
	action := "support_case.updated"
	if payload.Status == "in_progress" {
		action = "support_case.claimed"
	} else if payload.Status == "resolved" {
		action = "support_case.resolved"
	} else if payload.IdentityVerified != nil {
		action = "privacy.identity_verified"
	}
	if err := h.writeAuditEvent(ctx, principal.TenantID, principal.UserID, action, sessionID); err != nil {
		log.Print("support case audit event could not be persisted")
	}
	writeJSON(w, http.StatusOK, map[string]any{"supportCase": updated[0]})
}

func (h *Handler) supportCaseDetails(ctx context.Context, tenantID, sessionID string) (map[string]any, error) {
	query := url.Values{}
	query.Set("select", "status,case_type,identity_verified_at,resolution_note")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("session_id", "eq."+postgrestQuoted(sessionID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/support_cases?"+query.Encode(), nil, "", "")
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("support case lookup returned HTTP %d", status)
	}
	var cases []map[string]any
	if err := json.Unmarshal(body, &cases); err != nil {
		return nil, err
	}
	if len(cases) == 0 {
		return map[string]any{}, nil
	}
	return cases[0], nil
}

func (h *Handler) writeAuditEvent(ctx context.Context, tenantID, actorID, action, targetID string) error {
	status, _, _, err := h.request(ctx, http.MethodPost, "/rest/v1/organization_audit_events", map[string]any{
		"organization_id": tenantID,
		"actor_id":        actorID,
		"action":          action,
		"target_id":       targetID,
	}, "return=minimal", "")
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("audit insert returned HTTP %d", status)
	}
	return nil
}

func (h *Handler) insertSystemMessage(ctx context.Context, tenantID, sessionID, content string) error {
	status, _, _, err := h.request(ctx, http.MethodPost, "/rest/v1/messages", map[string]any{
		"tenant_id":  tenantID,
		"session_id": sessionID,
		"role":       "system",
		"content":    content,
	}, "return=minimal", "")
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("system message insert returned HTTP %d", status)
	}
	return nil
}

func (h *Handler) exportConversation(w http.ResponseWriter, ctx context.Context, tenantID, sessionID string) {
	sessionQuery := url.Values{}
	sessionQuery.Set("select", "id,status,created_at,ended_at,contact:contacts(name,email,phone)")
	sessionQuery.Set("id", "eq."+postgrestQuoted(sessionID))
	sessionQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	sessionQuery.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/chat_sessions?"+sessionQuery.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Percakapan tidak ditemukan."})
		return
	}
	var sessions []map[string]any
	if json.Unmarshal(body, &sessions) != nil || len(sessions) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Percakapan tidak ditemukan."})
		return
	}
	session := sessions[0]

	messageQuery := url.Values{}
	messageQuery.Set("select", "role,content,created_at")
	messageQuery.Set("session_id", "eq."+postgrestQuoted(sessionID))
	messageQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	messageQuery.Set("order", "created_at.asc")
	_, messageBody, _, _ := h.request(ctx, http.MethodGet, "/rest/v1/messages?"+messageQuery.Encode(), nil, "", "")
	var rawMessages []map[string]any
	_ = json.Unmarshal(messageBody, &rawMessages)
	messages := make([]map[string]any, 0, len(rawMessages))
	for _, message := range rawMessages {
		messages = append(messages, map[string]any{
			"role":      message["role"],
			"content":   message["content"],
			"timestamp": message["created_at"],
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"export": map[string]any{
			"session": map[string]any{
				"id":        session["id"],
				"status":    session["status"],
				"startedAt": session["created_at"],
				"endedAt":   session["ended_at"],
				"contact":   session["contact"],
			},
			"messages":   messages,
			"exportedAt": time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		},
	})
}

func (h *Handler) supportCaseStatus(ctx context.Context, tenantID, sessionID string) (string, error) {
	query := url.Values{}
	query.Set("select", "status")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("session_id", "eq."+postgrestQuoted(sessionID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/support_cases?"+query.Encode(), nil, "", "")
	if err != nil {
		return "", err
	}
	if status < 200 || status >= 300 {
		return "", fmt.Errorf("support case lookup returned HTTP %d", status)
	}
	var cases []struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(body, &cases); err != nil {
		return "", err
	}
	if len(cases) == 0 {
		return "", nil
	}
	return cases[0].Status, nil
}

func (h *Handler) replyToConversation(w http.ResponseWriter, r *http.Request, ctx context.Context, principal dashboardauth.Principal, sessionID string) {
	var body map[string]json.RawMessage
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	if decoder.Decode(&body) != nil || body == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter a message up to 4000 characters"})
		return
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter a message up to 4000 characters"})
		return
	}
	caseStatus, err := h.supportCaseStatus(ctx, principal.TenantID, sessionID)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Status kasus CS belum bisa diperiksa."})
		return
	}
	if caseStatus != "in_progress" && caseStatus != "waiting_customer" && caseStatus != "waiting_merchant" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Tekan Mulai menangani sebelum membalas pembeli."})
		return
	}
	var content string
	if raw, exists := body["content"]; !exists || json.Unmarshal(raw, &content) != nil || strings.TrimSpace(content) == "" || len(utf16.Encode([]rune(content))) > 4000 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter a message up to 4000 characters"})
		return
	}

	payload := map[string]string{
		"p_actor":   principal.UserID,
		"p_org":     principal.TenantID,
		"p_session": sessionID,
		"p_content": content,
	}
	status, responseBody, _, err := h.request(ctx, http.MethodPost, "/rest/v1/rpc/reply_to_conversation", payload, "", "")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if status < 200 || status >= 300 {
		var databaseError struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		_ = json.Unmarshal(responseBody, &databaseError)
		responseStatus := http.StatusBadRequest
		if databaseError.Code == "42501" {
			responseStatus = http.StatusForbidden
		}
		if databaseError.Message == "" {
			databaseError.Message = "Request failed"
		}
		writeJSON(w, responseStatus, map[string]string{"error": databaseError.Message})
		return
	}
	var result any
	if err := json.Unmarshal(responseBody, &result); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengirim balasan."})
		return
	}
	writeJSON(w, http.StatusCreated, result)
}

func (h *Handler) request(ctx context.Context, method, path string, payload any, prefer, rangeValue string) (int, []byte, http.Header, error) {
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, nil, err
		}
		body = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, h.supabaseURL+path, body)
	if err != nil {
		return 0, nil, nil, err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Accept", "application/json")
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if prefer != "" {
		request.Header.Set("Prefer", prefer)
	}
	if rangeValue != "" {
		request.Header.Set("Range-Unit", "items")
		request.Header.Set("Range", rangeValue)
	}
	response, err := h.client.Do(request)
	if err != nil {
		return 0, nil, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	return response.StatusCode, responseBody, response.Header.Clone(), err
}

func parseQueryInt(value string, fallback int) (int, error) {
	if value == "" {
		return fallback, nil
	}
	return strconv.Atoi(value)
}

func contentRangeTotal(value string) int {
	_, total, found := strings.Cut(value, "/")
	if !found || total == "*" {
		return 0
	}
	parsed, err := strconv.Atoi(total)
	if err != nil || parsed < 0 {
		return 0
	}
	return parsed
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
