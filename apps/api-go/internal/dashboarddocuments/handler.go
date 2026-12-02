package dashboarddocuments

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"kiva.local/api-go/internal/dashboardauth"
	"kiva.local/api-go/internal/postgrest"
)

const documentsPath = "/v1/dashboard/documents"

const maxDocumentSize = 10 << 20

type Handler struct {
	supabaseURL    string
	serviceRoleKey string
	openAIKey      string
	client         *http.Client
	modelClient    *http.Client
	authenticator  *dashboardauth.Authenticator
}

func NewHandler() *Handler {
	return &Handler{
		supabaseURL:    strings.TrimRight(os.Getenv("SUPABASE_URL"), "/"),
		serviceRoleKey: os.Getenv("SUPABASE_SERVICE_ROLE_KEY"),
		openAIKey:      os.Getenv("OPENAI_API_KEY"),
		client:         &http.Client{Timeout: 15 * time.Second},
		modelClient:    &http.Client{Timeout: 45 * time.Second},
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
	if path == documentsPath {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			h.listDocuments(w, ctx, principal.TenantID)
			return
		}
		writeNotFound(w, r)
		return
	}
	if path == documentsPath+"/upload" {
		if r.Method != http.MethodPost {
			writeNotFound(w, r)
			return
		}
		h.uploadDocument(w, r, ctx, principal.TenantID)
		return
	}
	if !strings.HasPrefix(path, documentsPath+"/") {
		writeNotFound(w, r)
		return
	}
	documentID := strings.TrimPrefix(path, documentsPath+"/")
	if documentID == "" || strings.Contains(documentID, "/") {
		writeNotFound(w, r)
		return
	}
	switch r.Method {
	case http.MethodPatch:
		h.toggleDocument(w, r, ctx, principal.TenantID, documentID)
	case http.MethodDelete:
		h.deleteDocument(w, ctx, principal.TenantID, documentID)
	default:
		writeNotFound(w, r)
	}
}

func (h *Handler) listDocuments(w http.ResponseWriter, ctx context.Context, tenantID string) {
	query := url.Values{}
	query.Set("select", "id,filename,mime_type,chunk_count,status,is_active,created_at,updated_at")
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("order", "created_at.desc")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/documents?"+query.Encode(), nil, "", "")
	if err != nil || status < 200 || status >= 300 {
		log.Printf("[Documents] List request failed (status %d): %v", status, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar dokumen."})
		return
	}
	var documents []any
	if err := json.Unmarshal(body, &documents); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengambil daftar dokumen."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"documents": documents})
}

func (h *Handler) toggleDocument(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID, documentID string) {
	body, err := decodeJSONMap(w, r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Body JSON tidak valid."})
		return
	}
	updates := map[string]any{"updated_at": time.Now().UTC().Format(time.RFC3339Nano)}
	if raw, exists := body["is_active"]; exists {
		var active bool
		if json.Unmarshal(raw, &active) == nil {
			updates["is_active"] = active
		}
	}

	query := url.Values{}
	query.Set("id", "eq."+postgrestQuoted(documentID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("select", "id,filename,is_active,status")
	status, responseBody, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/documents?"+query.Encode(), updates, "return=representation", "")
	var documents []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(responseBody, &documents) != nil || len(documents) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Dokumen tidak ditemukan."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"document": documents[0]})
}

func (h *Handler) deleteDocument(w http.ResponseWriter, ctx context.Context, tenantID, documentID string) {
	lookup := url.Values{}
	lookup.Set("select", "id,storage_path")
	lookup.Set("id", "eq."+postgrestQuoted(documentID))
	lookup.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	lookup.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/documents?"+lookup.Encode(), nil, "", "")
	var documents []struct {
		ID          string `json:"id"`
		StoragePath string `json:"storage_path"`
	}
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &documents) != nil || len(documents) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Dokumen tidak ditemukan."})
		return
	}
	document := documents[0]

	chunkQuery := url.Values{}
	chunkQuery.Set("document_id", "eq."+postgrestQuoted(document.ID))
	chunkQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	if status, _, _, err := h.request(ctx, http.MethodDelete, "/rest/v1/document_chunks?"+chunkQuery.Encode(), nil, "return=minimal", ""); err != nil || status < 200 || status >= 300 {
		log.Printf("[Documents] Chunk cleanup failed for %s (status %d): %v", document.ID, status, err)
	}
	if document.StoragePath != "" {
		if status, _, _, err := h.request(ctx, http.MethodDelete, "/storage/v1/object/documents", map[string]any{
			"prefixes": []string{document.StoragePath},
		}, "", ""); err != nil || status < 200 || status >= 300 {
			log.Printf("[Documents] Storage cleanup failed for %s (status %d): %v", document.ID, status, err)
		}
	}
	documentQuery := url.Values{}
	documentQuery.Set("id", "eq."+postgrestQuoted(document.ID))
	documentQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	if status, _, _, err := h.request(ctx, http.MethodDelete, "/rest/v1/documents?"+documentQuery.Encode(), nil, "return=minimal", ""); err != nil || status < 200 || status >= 300 {
		log.Printf("[Documents] Record cleanup failed for %s (status %d): %v", document.ID, status, err)
	}
	writeJSON(w, http.StatusOK, map[string]string{"message": "Dokumen berhasil dihapus."})
}

func (h *Handler) uploadDocument(w http.ResponseWriter, r *http.Request, ctx context.Context, tenantID string) {
	r.Body = http.MaxBytesReader(w, r.Body, maxDocumentSize+(1<<20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "File terlalu besar. Maksimal 10MB."})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "No file provided. Use \"file\" field."})
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	file, fileHeader, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "No file provided. Use \"file\" field."})
		return
	}
	defer file.Close()
	if fileHeader.Size > maxDocumentSize {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "File terlalu besar. Maksimal 10MB."})
		return
	}

	filename := filepath.Base(fileHeader.Filename)
	mimeType := documentMIMEType(filename)
	if mimeType == "" {
		mediaType, _, _ := mime.ParseMediaType(fileHeader.Header.Get("Content-Type"))
		mimeType = mediaType
	}
	if !supportedDocumentMIME(mimeType) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Tipe file tidak didukung. Gunakan PDF, TXT, CSV, atau MD."})
		return
	}
	contents, err := io.ReadAll(io.LimitReader(file, maxDocumentSize+1))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "File tidak dapat dibaca."})
		return
	}
	if len(contents) > maxDocumentSize {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "File terlalu besar. Maksimal 10MB."})
		return
	}

	documentID, err := newUUID()
	if err != nil {
		log.Printf("[Documents] Could not generate document ID: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengupload file."})
		return
	}
	storagePath := tenantID + "/" + documentID + "_" + filename
	if status, err := h.uploadStorageObject(ctx, storagePath, mimeType, contents); err != nil || status < 200 || status >= 300 {
		log.Printf("[Documents] Storage upload failed (status %d): %v", status, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal mengupload file."})
		return
	}

	status, body, _, err := h.request(ctx, http.MethodPost, "/rest/v1/documents?select=id,filename,status,created_at", map[string]any{
		"tenant_id":    tenantID,
		"filename":     filename,
		"storage_path": storagePath,
		"mime_type":    mimeType,
		"status":       "pending",
	}, "return=representation", "")
	var documents []map[string]any
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &documents) != nil || len(documents) == 0 {
		_, _, _, _ = h.request(ctx, http.MethodDelete, "/storage/v1/object/documents", map[string]any{"prefixes": []string{storagePath}}, "", "")
		log.Printf("[Documents] Database insert failed after upload (status %d): %v", status, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Gagal menyimpan dokumen."})
		return
	}
	document := documents[0]
	recordID, _ := document["id"].(string)
	go func() {
		processCtx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		defer cancel()
		if err := h.processDocument(processCtx, recordID, tenantID); err != nil {
			log.Printf("[Documents] Async processing failed for %s: %v", recordID, err)
		}
	}()
	writeJSON(w, http.StatusCreated, map[string]any{
		"document": document,
		"message":  "Dokumen berhasil diupload dan sedang diproses.",
	})
}

func (h *Handler) uploadStorageObject(ctx context.Context, storagePath, contentType string, contents []byte) (int, error) {
	path := "/storage/v1/object/documents/" + escapeStoragePath(storagePath)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.supabaseURL+path, bytes.NewReader(contents))
	if err != nil {
		return 0, err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Content-Type", contentType)
	request.Header.Set("Accept", "application/json")
	response, err := h.client.Do(request)
	if err != nil {
		return 0, err
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1<<20))
	return response.StatusCode, nil
}

func documentMIMEType(filename string) string {
	switch strings.ToLower(filepath.Ext(filename)) {
	case ".pdf":
		return "application/pdf"
	case ".txt":
		return "text/plain"
	case ".csv":
		return "text/csv"
	case ".md":
		return "text/markdown"
	default:
		return ""
	}
}

func supportedDocumentMIME(value string) bool {
	switch value {
	case "application/pdf", "text/plain", "text/csv", "text/markdown":
		return true
	default:
		return false
	}
}

func escapeStoragePath(value string) string {
	segments := strings.Split(value, "/")
	for index := range segments {
		segments[index] = url.PathEscape(segments[index])
	}
	return strings.Join(segments, "/")
}

func newUUID() (string, error) {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", err
	}
	value[6] = (value[6] & 0x0f) | 0x40
	value[8] = (value[8] & 0x3f) | 0x80
	encoded := hex.EncodeToString(value[:])
	return encoded[:8] + "-" + encoded[8:12] + "-" + encoded[12:16] + "-" + encoded[16:20] + "-" + encoded[20:], nil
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

func decodeJSONMap(w http.ResponseWriter, r *http.Request) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	var body map[string]json.RawMessage
	if err := decoder.Decode(&body); err != nil {
		return nil, err
	}
	if body == nil {
		return nil, io.ErrUnexpectedEOF
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return nil, io.ErrUnexpectedEOF
	}
	return body, nil
}

func postgrestQuoted(value string) string {
	return postgrest.FilterValue(value)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeNotFound(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not Found", "message": "Route " + r.Method + " " + r.URL.Path + " not found"})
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
