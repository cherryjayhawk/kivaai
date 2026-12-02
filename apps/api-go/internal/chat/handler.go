package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/ratelimit"
	"kiva.local/api-go/internal/widgetauth"
	"kiva.local/api-go/internal/widgetpayment"
)

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	openAIKey      string
	redisURL       string
	redisToken     string
	rateLimiter    *ratelimit.Limiter
	dbClient       *http.Client
	modelClient    *http.Client
	authenticator  *widgetauth.Authenticator
	paymentService *widgetpayment.Service
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		openAIKey:      os.Getenv("OPENAI_API_KEY"),
		redisURL:       strings.TrimRight(os.Getenv("UPSTASH_REDIS_REST_URL"), "/"),
		redisToken:     os.Getenv("UPSTASH_REDIS_REST_TOKEN"),
		rateLimiter:    ratelimit.New(os.Getenv("UPSTASH_REDIS_REST_URL"), os.Getenv("UPSTASH_REDIS_REST_TOKEN")),
		dbClient:       &http.Client{Timeout: 10 * time.Second},
		modelClient:    &http.Client{Timeout: 25 * time.Second},
		authenticator:  widgetauth.NewAuthenticator(),
		paymentService: widgetpayment.NewService(),
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	recorder := &chatResponseRecorder{ResponseWriter: w, statusCode: http.StatusOK}
	h.serveChat(recorder, r)
	if recorder.tenantID != "" {
		entry, err := json.Marshal(map[string]any{
			"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
			"method":    r.Method,
			"path":      r.URL.Path,
			"tenantId":  recorder.tenantID,
			"userId":    "unknown",
			"status":    recorder.statusCode,
		})
		if err == nil {
			log.Print(string(entry))
		}
	}
}

func (h *Handler) serveChat(w http.ResponseWriter, r *http.Request) {
	if (r.URL.Path == "/v1/chat/history" || r.URL.Path == "/v1/chat/history/") && r.Method == http.MethodGet {
		h.serveHistory(w, r)
		return
	}
	if r.URL.Path != "/v1/chat" && r.URL.Path != "/v1/chat/" {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
		return
	}
	if r.Method != http.MethodPost {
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
	if recorder, ok := w.(*chatResponseRecorder); ok {
		recorder.tenantID = claims.TenantID
	}
	if !h.applyChatRateLimit(w, r, claims.TenantID, claims.SessionID) {
		return
	}
	if h.supabaseURL == "" || h.serviceRoleKey == "" {
		log.Print("chat endpoint requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}

	requestCtx, cancel := context.WithTimeout(r.Context(), 110*time.Second)
	defer cancel()
	r = r.WithContext(requestCtx)

	tenant, found, err := h.loadTenant(r.Context(), claims.TenantID)
	if err != nil {
		log.Print("chat tenant lookup failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	if !found {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Tenant not found"})
		return
	}

	allowed, quotaMessage, quotaUsed := h.checkQuotaWithWarning(r.Context(), tenant)
	if !allowed {
		writeJSON(w, http.StatusPaymentRequired, map[string]string{"error": quotaMessage})
		return
	}
	remaining := tenant.MessageQuota - quotaUsed
	w.Header().Set("X-Quota-Remaining", strconv.Itoa(remaining))
	if quotaMessage != "" {
		percentage := 100
		if tenant.MessageQuota > 0 {
			percentage = int(math.Round(float64(quotaUsed) / float64(tenant.MessageQuota) * 100))
		}
		w.Header().Set("X-Quota-Warning", quotaMessage)
		w.Header().Set("X-Quota-Percentage", strconv.Itoa(percentage))
	}

	userMessage, valid := parseChatRequest(w, r)
	if !valid {
		return
	}
	quotaAllowed, _, _ := h.checkQuotaWithWarning(r.Context(), tenant)
	if !quotaAllowed {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"error": "Kuota pesan habis. Hubungi admin untuk upgrade paket.",
		})
		return
	}

	chatSession, sessionFound, err := h.resolveSession(r.Context(), claims.TenantID, claims.SessionID)
	if err != nil {
		log.Print("chat session lookup failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	databaseSessionID := claims.SessionID
	var contactID *string
	if sessionFound {
		databaseSessionID = chatSession.ID
		contactID = chatSession.ContactID
	}
	supportStatus, err := h.supportCaseStatus(r.Context(), claims.TenantID, databaseSessionID)
	if err != nil {
		log.Print("chat support case lookup failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error":   "Support status unavailable",
			"message": "Status bantuan belum bisa diperiksa. Coba lagi sebentar.",
		})
		return
	}

	history, err := h.loadHistory(r.Context(), claims.TenantID, databaseSessionID)
	if err != nil {
		log.Print("chat history lookup failed")
		// The legacy agent treated history lookup failures as an empty history.
		history = nil
	}
	if err := h.insertMessage(r.Context(), claims.TenantID, databaseSessionID, "user", userMessage, nil, 0, 0); err != nil {
		log.Print("chat user message could not be persisted")
	}

	if supportCaseIsHandled(supportStatus) {
		h.replyWhileCSHandling(w, r, tenant, databaseSessionID)
		return
	}
	if reply, matched := standaloneBuyerInfoReply(userMessage); matched {
		toolCalls := []map[string]any{{
			"name":   "showBuyerInfoForm",
			"result": map[string]any{"success": true},
		}}
		if err := h.insertMessage(r.Context(), claims.TenantID, databaseSessionID, "assistant", reply, sanitizeToolCallsForStorage(toolCalls), 0, 0); err != nil {
			log.Print("chat assistant message could not be persisted")
		}
		h.incrementMessageUsage(r.Context(), tenant)
		h.logUsage(r.Context(), claims.TenantID, "chat_message", 1)
		writeJSON(w, http.StatusOK, map[string]any{
			"message":   reply,
			"toolCalls": toolCalls,
			"sessionId": databaseSessionID,
		})
		return
	}
	if orderID := extractCompleteOrderID(userMessage); orderID != "" {
		toolCtx := toolContext{TenantID: claims.TenantID, SessionID: databaseSessionID, ContactID: contactID}
		result, err := h.trackOrder(r.Context(), toolCtx, orderID)
		if err != nil {
			log.Print("chat order lookup failed")
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{
				"error":   "Order status unavailable",
				"message": "Status pesanan belum bisa diperiksa. Coba lagi sebentar.",
			})
			return
		}
		reply := trackingReply(result)
		toolCalls := []map[string]any{{"name": "trackOrder", "result": result}}
		if err := h.insertMessage(r.Context(), claims.TenantID, databaseSessionID, "assistant", reply, sanitizeToolCallsForStorage(toolCalls), 0, 0); err != nil {
			log.Print("chat order status reply could not be persisted")
		}
		h.incrementMessageUsage(r.Context(), tenant)
		h.logUsage(r.Context(), claims.TenantID, "chat_message", 1)
		writeJSON(w, http.StatusOK, map[string]any{
			"message":   reply,
			"toolCalls": toolCalls,
			"sessionId": databaseSessionID,
		})
		return
	}

	if h.openAIKey == "" {
		log.Print("chat endpoint requires OPENAI_API_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	agentResult, err := h.runAgent(r.Context(), agentParams{
		TenantID:    claims.TenantID,
		SessionID:   databaseSessionID,
		ContactID:   contactID,
		TenantName:  tenant.Name,
		UserMessage: userMessage,
		History:     history,
	})
	if err != nil {
		log.Print("chat agent request failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	latestSupportStatus, err := h.supportCaseStatus(r.Context(), claims.TenantID, databaseSessionID)
	if err != nil {
		log.Print("chat support case recheck failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error":   "Support status unavailable",
			"message": "Status bantuan belum bisa diperiksa. Coba lagi sebentar.",
		})
		return
	}
	if supportCaseIsHandled(latestSupportStatus) {
		h.replyWhileCSHandling(w, r, tenant, databaseSessionID)
		return
	}
	if message, found := standardizedCheckoutMessage(agentResult.ToolCalls); found {
		agentResult.Message = message
	}
	if successfulHandoff(agentResult.ToolCalls) {
		agentResult.Message = "Sambil menunggu balasan Customer Service, saya tetap bisa membantu pertanyaan lain."
	}

	var storedToolCalls any
	if len(agentResult.ToolCalls) > 0 {
		storedToolCalls = sanitizeToolCallsForStorage(agentResult.ToolCalls)
	}
	if err := h.insertMessage(r.Context(), claims.TenantID, databaseSessionID, "assistant", agentResult.Message, storedToolCalls, agentResult.TokensInput, agentResult.TokensOutput); err != nil {
		log.Print("chat assistant message could not be persisted")
	}

	h.incrementMessageUsage(r.Context(), tenant)
	h.logUsage(r.Context(), claims.TenantID, "chat_message", 1)
	if agentResult.TokensInput > 0 {
		h.logUsage(r.Context(), claims.TenantID, "token_input", agentResult.TokensInput)
	}
	if agentResult.TokensOutput > 0 {
		h.logUsage(r.Context(), claims.TenantID, "token_output", agentResult.TokensOutput)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"message":   agentResult.Message,
		"toolCalls": agentResult.ToolCalls,
		"sessionId": databaseSessionID,
	})
}

func (h *Handler) supportCaseStatus(ctx context.Context, tenantID, sessionID string) (string, error) {
	query := url.Values{}
	query.Set("select", "status")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("session_id", "eq."+postgrestQuoted(sessionID))
	query.Set("limit", "1")
	var cases []struct {
		Status string `json:"status"`
	}
	if err := h.getRows(ctx, "support_cases", query, &cases); err != nil {
		return "", err
	}
	if len(cases) == 0 {
		return "", nil
	}
	return cases[0].Status, nil
}

func supportCaseIsHandled(status string) bool {
	switch status {
	case "in_progress", "waiting_customer", "waiting_merchant":
		return true
	default:
		return false
	}
}

func (h *Handler) replyWhileCSHandling(w http.ResponseWriter, r *http.Request, tenant tenantRecord, sessionID string) {
	const reply = "Pesan Anda sudah diterima. Tim CS sedang menangani percakapan ini. Mohon tunggu balasan di chat ini."
	messageID, err := h.insertSystemNotice(r.Context(), tenant.ID, sessionID, reply)
	if err != nil {
		log.Print("CS waiting status message could not be persisted")
	}
	h.incrementMessageUsage(r.Context(), tenant)
	h.logUsage(r.Context(), tenant.ID, "chat_message", 1)
	writeJSON(w, http.StatusOK, map[string]any{
		"message":   reply,
		"messageId": messageID,
		"role":      "system",
		"toolCalls": []any{},
		"sessionId": sessionID,
		"handoff":   true,
	})
}

func (h *Handler) insertSystemNotice(ctx context.Context, tenantID, sessionID, content string) (string, error) {
	status, body, err := h.restRequest(ctx, http.MethodPost, "/rest/v1/messages", []map[string]any{{
		"tenant_id":  tenantID,
		"session_id": sessionID,
		"role":       "system",
		"content":    content,
	}}, "return=representation")
	if err != nil {
		return "", err
	}
	if status < 200 || status >= 300 {
		return "", fmt.Errorf("system notice insert returned HTTP %d", status)
	}
	var rows []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(body, &rows); err != nil || len(rows) == 0 {
		return "", fmt.Errorf("system notice insert returned no message id")
	}
	return rows[0].ID, nil
}

func successfulHandoff(toolCalls []map[string]any) bool {
	for _, call := range toolCalls {
		name, _ := call["name"].(string)
		if name != "handoff" {
			continue
		}
		result, _ := call["result"].(map[string]any)
		success, _ := result["success"].(bool)
		if success {
			return true
		}
	}
	return false
}

func standaloneBuyerInfoReply(userMessage string) (string, bool) {
	message := strings.ToLower(strings.TrimSpace(userMessage))
	if message == "" {
		return "", false
	}

	profileTerms := []string{"biodata", "data pembeli", "data diri", "formulir", "identitas"}
	independentTerms := []string{"dulu", "terlebih dahulu", "sebelum", "tanpa produk", "tanpa barang", "tanpa keranjang", "belum memilih produk", "belum pilih produk", "keranjang kosong", "sekarang"}
	profileIntent := containsAny(message, profileTerms)
	independentIntent := containsAny(message, independentTerms)
	identityQuestion := containsAny(message, []string{"bagaimana anda tahu", "bagaimana kamu tahu", "gimana anda tahu", "gimana kamu tahu", "kenal saya", "tahu saya siapa"}) ||
		(strings.Contains(message, "siapa") && containsAny(message, []string{"alamat", "pengiriman", "tujuan kirim", "kirim ke mana"}))

	if !((profileIntent && independentIntent) || identityQuestion) {
		return "", false
	}

	return "Baik, saya tampilkan formulir data pembeli di sini. Anda bisa mengisinya sekarang meskipun keranjang masih kosong; data akan tersimpan di kontak toko dan digunakan saat checkout. Untuk membayar nanti, tetap perlu ada produk di keranjang dan data pembeli lengkap.", true
}

func containsAny(value string, terms []string) bool {
	for _, term := range terms {
		if strings.Contains(value, term) {
			return true
		}
	}
	return false
}

func (h *Handler) serveHistory(w http.ResponseWriter, r *http.Request) {
	claims, status, message := h.authenticator.Authenticate(r)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": message})
		return
	}
	if recorder, ok := w.(*chatResponseRecorder); ok {
		recorder.tenantID = claims.TenantID
	}
	if h.supabaseURL == "" || h.serviceRoleKey == "" {
		log.Print("chat history endpoint requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}

	session, found, err := h.resolveSession(r.Context(), claims.TenantID, claims.SessionID)
	if err != nil {
		log.Print("chat history session lookup failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}
	if !found {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Chat session not found"})
		return
	}

	query := url.Values{}
	query.Set("select", "id,role,content,created_at,tool_calls,author_user_id")
	query.Set("tenant_id", "eq."+claims.TenantID)
	query.Set("session_id", "eq."+session.ID)
	query.Set("role", "in.(user,assistant,system)")
	query.Set("order", "created_at.desc,id.desc")
	query.Set("limit", "50")
	var rows []persistedChatMessage
	if err := h.getRows(r.Context(), "messages", query, &rows); err != nil {
		log.Print("chat history messages lookup failed")
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Internal Server Error"})
		return
	}

	messages := make([]map[string]any, 0, len(rows))
	authorNames := make(map[string]string)
	for index := len(rows) - 1; index >= 0; index-- {
		row := rows[index]
		if row.Content == "" && len(row.ToolCalls) == 0 {
			continue
		}
		message := map[string]any{
			"id":        row.ID,
			"role":      row.Role,
			"content":   row.Content,
			"createdAt": row.CreatedAt,
			"toolCalls": sanitizeStoredToolCalls(row.ToolCalls),
		}
		if row.AuthorUserID != nil && *row.AuthorUserID != "" {
			name, exists := authorNames[*row.AuthorUserID]
			if !exists {
				name = h.chatAuthorDisplayName(r.Context(), *row.AuthorUserID)
				authorNames[*row.AuthorUserID] = name
			}
			message["authorName"] = name
		}
		messages = append(messages, message)
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": messages})
}

type persistedChatMessage struct {
	ID           string          `json:"id"`
	Role         string          `json:"role"`
	Content      string          `json:"content"`
	CreatedAt    string          `json:"created_at"`
	ToolCalls    json.RawMessage `json:"tool_calls"`
	AuthorUserID *string         `json:"author_user_id"`
}

func (h *Handler) chatAuthorDisplayName(ctx context.Context, userID string) string {
	status, body, err := h.restRequest(ctx, http.MethodGet, "/auth/v1/admin/users/"+url.PathEscape(userID), nil, "")
	if err != nil || status < 200 || status >= 300 {
		return "Customer Service"
	}
	var user struct {
		UserMetadata map[string]any `json:"user_metadata"`
	}
	if json.Unmarshal(body, &user) != nil {
		return "Customer Service"
	}
	name, _ := user.UserMetadata["full_name"].(string)
	if name = strings.TrimSpace(name); name == "" {
		return "Customer Service"
	}
	return name
}

func sanitizeStoredToolCalls(raw json.RawMessage) []map[string]any {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var toolCalls []map[string]any
	if err := json.Unmarshal(raw, &toolCalls); err != nil {
		return nil
	}
	return sanitizeToolCallsForStorage(toolCalls)
}

func standardizedCheckoutMessage(toolCalls []map[string]any) (string, bool) {
	for _, tool := range toolCalls {
		if tool["name"] != "checkout" {
			continue
		}
		result, ok := tool["result"].(map[string]any)
		if !ok || result["success"] != true {
			continue
		}
		requiresInfo, ok := result["requiresBuyerInfo"].(bool)
		if !ok {
			continue
		}
		if requiresInfo {
			return "Untuk melanjutkan checkout, silakan isi formulir dengan urutan: nama lengkap, email aktif, nomor HP/WhatsApp, alamat jalan dan nomor, kelurahan/desa, kecamatan, kota/kabupaten, provinsi, dan kode pos. Catatan untuk kurir boleh diisi bila diperlukan.", true
		}
		return "Silakan periksa nama, kontak, alamat pengiriman, daftar barang, ongkir, dan total pada ringkasan. Jika sudah sesuai, tekan Konfirmasi & Bayar dengan QRIS.", true
	}
	return "", false
}

func sanitizeToolCallsForStorage(toolCalls []map[string]any) []map[string]any {
	cleaned := make([]map[string]any, 0, len(toolCalls))
	for _, tool := range toolCalls {
		copyTool := make(map[string]any, len(tool))
		for key, value := range tool {
			copyTool[key] = value
		}
		if copyTool["name"] == "checkout" {
			if result, ok := copyTool["result"].(map[string]any); ok {
				copyResult := make(map[string]any, len(result))
				for key, value := range result {
					if key != "buyer" {
						copyResult[key] = value
					}
				}
				copyTool["result"] = copyResult
			}
		}
		cleaned = append(cleaned, copyTool)
	}
	return cleaned
}

type chatResponseRecorder struct {
	http.ResponseWriter
	statusCode int
	tenantID   string
}

func (w *chatResponseRecorder) WriteHeader(status int) {
	w.statusCode = status
	w.ResponseWriter.WriteHeader(status)
}

type tenantRecord struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Plan         string `json:"plan"`
	MessageQuota int    `json:"message_quota"`
	MessagesUsed int    `json:"messages_used"`
}

type chatSessionRecord struct {
	ID        string  `json:"id"`
	ContactID *string `json:"contact_id"`
	Status    string  `json:"status"`
}

func (h *Handler) loadTenant(ctx context.Context, tenantID string) (tenantRecord, bool, error) {
	query := url.Values{}
	query.Set("select", "id,name,plan,message_quota,messages_used")
	query.Set("id", "eq."+tenantID)
	var tenants []tenantRecord
	if err := h.getRows(ctx, "tenants", query, &tenants); err != nil {
		return tenantRecord{}, false, err
	}
	if len(tenants) == 0 {
		return tenantRecord{}, false, nil
	}
	return tenants[0], true, nil
}

func (h *Handler) resolveSession(ctx context.Context, tenantID, sessionID string) (chatSessionRecord, bool, error) {
	query := url.Values{}
	query.Set("select", "id,contact_id,status")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("or", "(id.eq."+sessionID+",session_token_hash.eq."+sessionID+")")
	query.Set("limit", "1")
	var sessions []chatSessionRecord
	if err := h.getRows(ctx, "chat_sessions", query, &sessions); err != nil {
		return chatSessionRecord{}, false, err
	}
	if len(sessions) == 0 {
		return chatSessionRecord{}, false, nil
	}
	return sessions[0], true, nil
}

type historyMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

func (h *Handler) loadHistory(ctx context.Context, tenantID, sessionID string) ([]historyMessage, error) {
	query := url.Values{}
	query.Set("select", "role,content")
	query.Set("tenant_id", "eq."+tenantID)
	query.Set("session_id", "eq."+sessionID)
	query.Set("order", "created_at.desc,id.desc")
	query.Set("limit", "10")
	var rows []historyMessage
	if err := h.getRows(ctx, "messages", query, &rows); err != nil {
		return nil, err
	}
	history := make([]historyMessage, 0, len(rows))
	for index := len(rows) - 1; index >= 0; index-- {
		row := rows[index]
		if (row.Role == "user" || row.Role == "assistant") && row.Content != "" {
			history = append(history, row)
		}
	}
	return history, nil
}

func parseChatRequest(w http.ResponseWriter, r *http.Request) (string, bool) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var payload map[string]json.RawMessage
	if err := decoder.Decode(&payload); err != nil || payload == nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": []map[string]any{{"code": "invalid_json", "path": []string{}, "message": "Invalid JSON body"}},
		})
		return "", false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": []map[string]any{{"code": "invalid_json", "path": []string{}, "message": "Invalid JSON body"}},
		})
		return "", false
	}
	raw, ok := payload["message"]
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": []map[string]any{{"code": "invalid_type", "expected": "string", "received": "undefined", "path": []string{"message"}, "message": "Required"}},
		})
		return "", false
	}
	var message string
	if err := json.Unmarshal(raw, &message); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": []map[string]any{{"code": "invalid_type", "expected": "string", "received": "non-string", "path": []string{"message"}, "message": "Expected string"}},
		})
		return "", false
	}
	if message == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": []map[string]any{{"code": "too_small", "minimum": 1, "type": "string", "inclusive": true, "exact": false, "path": []string{"message"}, "message": "Message is required"}},
		})
		return "", false
	}
	if len([]rune(message)) > 4000 {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   "Validation failed",
			"details": []map[string]any{{"code": "too_big", "maximum": 4000, "type": "string", "inclusive": true, "exact": false, "path": []string{"message"}, "message": "Message too long"}},
		})
		return "", false
	}
	return message, true
}

func (h *Handler) checkQuotaWithWarning(ctx context.Context, tenant tenantRecord) (bool, string, int) {
	used := tenant.MessagesUsed
	redisUsed, err := h.getUsageCount(ctx, tenant.ID)
	if err == nil && redisUsed > used {
		used = redisUsed
	}
	percentage := 100
	if tenant.MessageQuota > 0 {
		percentage = int(math.Round(float64(used) / float64(tenant.MessageQuota) * 100))
	}
	if used >= tenant.MessageQuota {
		message := fmt.Sprintf("Kuota pesan habis (%d/%d). Upgrade paket Anda untuk melanjutkan.", used, tenant.MessageQuota)
		return false, message, used
	}
	if percentage >= 80 {
		return true, fmt.Sprintf("Kuota hampir habis (%d%%). Pertimbangkan upgrade paket.", percentage), used
	}
	return true, "", used
}

func (h *Handler) applyChatRateLimit(w http.ResponseWriter, r *http.Request, tenantID, sessionID string) bool {
	const limit = int64(20)
	const window = time.Minute
	scope := "chat:" + tenantID + ":" + sessionID
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	decision, err := h.rateLimiter.Allow(ctx, scope, limit, window)
	if err != nil {
		log.Print("chat rate limiter unavailable; rejecting request")
		w.Header().Set("Retry-After", "5")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "Layanan sementara tidak tersedia. Coba lagi sebentar.",
		})
		return false
	}
	ratelimit.SetHeaders(w, decision, limit)
	if !decision.Allowed {
		w.Header().Set("Retry-After", strconv.FormatInt(ratelimit.RetryAfterSeconds(decision.ResetAt), 10))
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Terlalu banyak pesan. Tunggu sebentar."})
		return false
	}
	return true
}

func (h *Handler) getUsageCount(ctx context.Context, tenantID string) (int, error) {
	if h.redisURL == "" || h.redisToken == "" {
		return 0, fmt.Errorf("Upstash credentials are not configured")
	}
	key := fmt.Sprintf("usage:%s:message:%s", tenantID, time.Now().UTC().Format("2006-01"))
	result, err := h.redisCommand(ctx, []any{"GET", key})
	if err != nil || len(result) == 0 || string(result) == "null" {
		return 0, err
	}
	var numeric json.Number
	if err := json.Unmarshal(result, &numeric); err == nil {
		value, parseErr := numeric.Int64()
		return int(value), parseErr
	}
	var text string
	if err := json.Unmarshal(result, &text); err != nil {
		return 0, err
	}
	value, err := strconv.Atoi(text)
	return value, err
}

func (h *Handler) incrementMessageUsage(ctx context.Context, tenant tenantRecord) {
	count, err := h.incrementRedisUsage(ctx, tenant.ID)
	if err != nil {
		count = h.incrementDatabaseUsage(ctx, tenant)
	}
	if count > 0 && count%10 == 0 {
		body := map[string]any{"messages_used": count}
		query := url.Values{}
		query.Set("id", "eq."+tenant.ID)
		if _, _, err := h.restRequest(ctx, http.MethodPatch, "/rest/v1/tenants?"+query.Encode(), body, "return=minimal"); err != nil {
			log.Print("chat usage counter database sync failed")
		}
	}
}

func (h *Handler) incrementRedisUsage(ctx context.Context, tenantID string) (int, error) {
	if h.redisURL == "" || h.redisToken == "" {
		return 0, fmt.Errorf("Upstash credentials are not configured")
	}
	key := fmt.Sprintf("usage:%s:message:%s", tenantID, time.Now().UTC().Format("2006-01"))
	result, err := h.redisCommand(ctx, []any{"INCRBY", key, 1})
	if err != nil {
		return 0, err
	}
	var number json.Number
	if err := json.Unmarshal(result, &number); err != nil {
		return 0, err
	}
	count64, err := number.Int64()
	if err != nil {
		return 0, err
	}
	count := int(count64)
	if count == 1 {
		if _, err := h.redisCommand(ctx, []any{"EXPIRE", key, 35 * 24 * 60 * 60}); err != nil {
			log.Print("chat usage counter expiration could not be set")
		}
	}
	return count, nil
}

func (h *Handler) incrementDatabaseUsage(ctx context.Context, tenant tenantRecord) int {
	query := url.Values{}
	query.Set("select", "messages_used")
	query.Set("id", "eq."+tenant.ID)
	var rows []struct {
		MessagesUsed int `json:"messages_used"`
	}
	if err := h.getRows(ctx, "tenants", query, &rows); err != nil || len(rows) == 0 {
		return 0
	}
	count := rows[0].MessagesUsed + 1
	updateQuery := url.Values{}
	updateQuery.Set("id", "eq."+tenant.ID)
	if _, _, err := h.restRequest(ctx, http.MethodPatch, "/rest/v1/tenants?"+updateQuery.Encode(), map[string]int{"messages_used": count}, "return=minimal"); err != nil {
		log.Print("chat usage counter fallback sync failed")
	}
	return count
}

func (h *Handler) insertMessage(ctx context.Context, tenantID, sessionID, role, content string, toolCalls any, inputTokens, outputTokens int) error {
	if err := h.insertRows(ctx, "messages", []map[string]any{{
		"tenant_id":     tenantID,
		"session_id":    sessionID,
		"role":          role,
		"content":       content,
		"tool_calls":    toolCalls,
		"tokens_input":  inputTokens,
		"tokens_output": outputTokens,
	}}); err != nil {
		return err
	}
	if role == "user" {
		baseQuery := url.Values{}
		baseQuery.Set("tenant_id", "eq."+tenantID)
		baseQuery.Set("session_id", "eq."+sessionID)
		updatedAt := time.Now().UTC().Format(time.RFC3339Nano)
		activeQuery := url.Values{}
		for key, values := range baseQuery {
			activeQuery[key] = values
		}
		activeQuery.Set("status", "in.(in_progress,waiting_customer,waiting_merchant)")
		status, _, err := h.restRequest(ctx, http.MethodPatch, "/rest/v1/support_cases?"+activeQuery.Encode(), map[string]any{
			"status": "waiting_merchant", "read_at": nil, "resolved_at": nil, "updated_at": updatedAt,
		}, "return=minimal")
		if err != nil || status < 200 || status >= 300 {
			log.Print("active support case could not be updated after customer reply")
		}
		newQuery := url.Values{}
		for key, values := range baseQuery {
			newQuery[key] = values
		}
		newQuery.Set("status", "eq.new")
		status, _, err = h.restRequest(ctx, http.MethodPatch, "/rest/v1/support_cases?"+newQuery.Encode(), map[string]any{
			"read_at": nil, "updated_at": updatedAt,
		}, "return=minimal")
		if err != nil || status < 200 || status >= 300 {
			log.Print("pending support case unread state could not be updated")
		}
	}
	return nil
}

func (h *Handler) logUsage(ctx context.Context, tenantID, resourceType string, quantity int) {
	if err := h.insertRows(ctx, "usage_logs", []map[string]any{{
		"tenant_id":     tenantID,
		"resource_type": resourceType,
		"quantity":      quantity,
		"metadata":      map[string]any{},
	}}); err != nil {
		log.Print("chat usage log insert failed")
	}
}

func (h *Handler) insertRows(ctx context.Context, table string, rows []map[string]any) error {
	status, _, err := h.restRequest(ctx, http.MethodPost, "/rest/v1/"+table, rows, "return=minimal")
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("Supabase insert returned HTTP %d", status)
	}
	return nil
}

func (h *Handler) getRows(ctx context.Context, table string, query url.Values, destination any) error {
	status, body, err := h.restRequest(ctx, http.MethodGet, "/rest/v1/"+table+"?"+query.Encode(), nil, "")
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("Supabase returned HTTP %d", status)
	}
	if err := json.Unmarshal(body, destination); err != nil {
		return err
	}
	return nil
}

func (h *Handler) restRequest(ctx context.Context, method, path string, payload any, prefer string) (int, []byte, error) {
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, err
		}
		body = strings.NewReader(string(encoded))
	}
	request, err := http.NewRequestWithContext(ctx, method, h.supabaseURL+path, body)
	if err != nil {
		return 0, nil, err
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
	response, err := h.dbClient.Do(request)
	if err != nil {
		return 0, nil, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	if err != nil {
		return response.StatusCode, nil, err
	}
	return response.StatusCode, responseBody, nil
}

func (h *Handler) redisCommand(ctx context.Context, command []any) (json.RawMessage, error) {
	body, err := json.Marshal(command)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.redisURL, strings.NewReader(string(body)))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+h.redisToken)
	request.Header.Set("Content-Type", "application/json")
	response, err := h.dbClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("Upstash returned HTTP %d", response.StatusCode)
	}
	var envelope struct {
		Result json.RawMessage `json:"result"`
		Error  string          `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&envelope); err != nil {
		return nil, err
	}
	if envelope.Error != "" {
		return nil, fmt.Errorf("Upstash command failed")
	}
	return envelope.Result, nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
