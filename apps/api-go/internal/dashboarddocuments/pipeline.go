package dashboarddocuments

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"

	pdf "github.com/ledongthuc/pdf"
)

const (
	chunkMaxTokens     = 500
	chunkOverlapTokens = 50
	chunkCharsPerToken = 4
)

var documentParagraphSeparator = regexp.MustCompile(`\n\s*\n`)

type textChunk struct {
	Content       string
	Index         int
	TokenEstimate int
}

func (h *Handler) processDocument(ctx context.Context, documentID, tenantID string) (processErr error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			processErr = fmt.Errorf("document processing panic: %v", recovered)
		}
		if processErr != nil {
			h.setDocumentStatus(ctx, documentID, tenantID, "failed", nil)
		}
	}()

	h.setDocumentStatus(ctx, documentID, tenantID, "processing", nil)
	document, err := h.getDocumentForProcessing(ctx, documentID, tenantID)
	if err != nil {
		return err
	}
	contents, status, err := h.downloadStorageObject(ctx, document.StoragePath)
	if err != nil {
		return fmt.Errorf("document download failed: %w", err)
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("document download returned HTTP %d", status)
	}
	text, err := parseDocument(contents, document.MIMEType)
	if err != nil {
		return fmt.Errorf("document parsing failed: %w", err)
	}
	if strings.TrimSpace(text) == "" {
		return fmt.Errorf("document contains no extractable text")
	}
	chunks := chunkDocument(text)
	log.Printf("[Pipeline] Document %s: extracted %d chars and created %d chunks", documentID, len(text), len(chunks))
	embeddings, err := h.generateDocumentEmbeddings(ctx, chunkTexts(chunks))
	if err != nil {
		return fmt.Errorf("document embedding failed: %w", err)
	}
	if len(embeddings) != len(chunks) {
		return fmt.Errorf("embedding count %d does not match chunk count %d", len(embeddings), len(chunks))
	}

	chunkQuery := url.Values{}
	chunkQuery.Set("document_id", "eq."+postgrestQuoted(documentID))
	chunkQuery.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	status, _, _, err = h.request(ctx, http.MethodDelete, "/rest/v1/document_chunks?"+chunkQuery.Encode(), nil, "return=minimal", "")
	if err != nil || status < 200 || status >= 300 {
		return fmt.Errorf("could not clear previous document chunks (HTTP %d): %v", status, err)
	}

	chunkRecords := make([]map[string]any, len(chunks))
	for index, chunk := range chunks {
		chunkRecords[index] = map[string]any{
			"tenant_id":   tenantID,
			"document_id": documentID,
			"content":     chunk.Content,
			"embedding":   vectorString(embeddings[index]),
			"metadata": map[string]any{
				"filename":       document.Filename,
				"chunk_index":    chunk.Index,
				"token_estimate": chunk.TokenEstimate,
			},
			"chunk_index": chunk.Index,
		}
	}
	for start := 0; start < len(chunkRecords); start += 50 {
		end := start + 50
		if end > len(chunkRecords) {
			end = len(chunkRecords)
		}
		status, _, _, err = h.request(ctx, http.MethodPost, "/rest/v1/document_chunks", chunkRecords[start:end], "return=minimal", "")
		if err != nil || status < 200 || status >= 300 {
			return fmt.Errorf("could not insert document chunks (HTTP %d): %v", status, err)
		}
	}
	h.setDocumentStatus(ctx, documentID, tenantID, "processed", &chunkCount{Count: len(chunks)})
	log.Printf("[Pipeline] Document %s: processed successfully (%d chunks)", documentID, len(chunks))
	return nil
}

type chunkCount struct {
	Count int
}

type processingDocument struct {
	ID          string `json:"id"`
	Filename    string `json:"filename"`
	StoragePath string `json:"storage_path"`
	MIMEType    string `json:"mime_type"`
}

func (h *Handler) getDocumentForProcessing(ctx context.Context, documentID, tenantID string) (processingDocument, error) {
	query := url.Values{}
	query.Set("select", "id,filename,storage_path,mime_type")
	query.Set("id", "eq."+postgrestQuoted(documentID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	query.Set("limit", "1")
	status, body, _, err := h.request(ctx, http.MethodGet, "/rest/v1/documents?"+query.Encode(), nil, "", "")
	var documents []processingDocument
	if err != nil || status < 200 || status >= 300 || json.Unmarshal(body, &documents) != nil || len(documents) == 0 {
		return processingDocument{}, fmt.Errorf("document not found or could not be loaded (HTTP %d): %v", status, err)
	}
	return documents[0], nil
}

func (h *Handler) setDocumentStatus(ctx context.Context, documentID, tenantID, status string, count *chunkCount) {
	updates := map[string]any{
		"status":     status,
		"updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	}
	if count != nil {
		updates["chunk_count"] = count.Count
	}
	query := url.Values{}
	query.Set("id", "eq."+postgrestQuoted(documentID))
	query.Set("tenant_id", "eq."+postgrestQuoted(tenantID))
	statusCode, _, _, err := h.request(ctx, http.MethodPatch, "/rest/v1/documents?"+query.Encode(), updates, "return=minimal", "")
	if err != nil || statusCode < 200 || statusCode >= 300 {
		log.Printf("[Pipeline] Could not set document %s status to %s (HTTP %d): %v", documentID, status, statusCode, err)
	}
}

func (h *Handler) downloadStorageObject(ctx context.Context, storagePath string) ([]byte, int, error) {
	path := "/storage/v1/object/authenticated/documents/" + escapeStoragePath(storagePath)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, h.supabaseURL+path, nil)
	if err != nil {
		return nil, 0, err
	}
	request.Header.Set("apikey", h.serviceRoleKey)
	request.Header.Set("Authorization", "Bearer "+h.serviceRoleKey)
	request.Header.Set("Accept", "application/octet-stream")
	response, err := h.client.Do(request)
	if err != nil {
		return nil, 0, err
	}
	defer response.Body.Close()
	contents, err := io.ReadAll(io.LimitReader(response.Body, maxDocumentSize+1))
	if err != nil {
		return nil, response.StatusCode, err
	}
	if len(contents) > maxDocumentSize {
		return nil, response.StatusCode, fmt.Errorf("stored document exceeds the %d byte limit", maxDocumentSize)
	}
	return contents, response.StatusCode, nil
}

func parseDocument(contents []byte, mimeType string) (string, error) {
	switch mimeType {
	case "application/pdf":
		reader, err := pdf.NewReader(bytes.NewReader(contents), int64(len(contents)))
		if err != nil {
			return "", err
		}
		textReader, err := reader.GetPlainText()
		if err != nil {
			return "", err
		}
		text, err := io.ReadAll(textReader)
		if err != nil {
			return "", err
		}
		return string(text), nil
	case "text/plain", "text/csv", "text/markdown":
		return strings.ToValidUTF8(string(contents), "�"), nil
	default:
		return "", fmt.Errorf("unsupported document MIME type %q", mimeType)
	}
}

func chunkDocument(text string) []textChunk {
	maxChars := chunkMaxTokens * chunkCharsPerToken
	overlapChars := chunkOverlapTokens * chunkCharsPerToken
	if estimateDocumentTokens(text) <= chunkMaxTokens {
		return []textChunk{{Content: strings.TrimSpace(text), Index: 0, TokenEstimate: estimateDocumentTokens(text)}}
	}

	paragraphs := documentParagraphSeparator.Split(text, -1)
	chunks := make([]textChunk, 0)
	current := ""
	chunkIndex := 0
	appendChunk := func(content string) {
		if strings.TrimSpace(content) == "" {
			return
		}
		chunks = append(chunks, textChunk{
			Content:       strings.TrimSpace(content),
			Index:         chunkIndex,
			TokenEstimate: estimateDocumentTokens(content),
		})
		chunkIndex++
	}

	for _, rawParagraph := range paragraphs {
		paragraph := strings.TrimSpace(rawParagraph)
		if paragraph == "" {
			continue
		}
		if current != "" && utf16Length(current)+utf16Length(paragraph)+2 > maxChars {
			appendChunk(current)
			if overlapChars > 0 && utf16Length(current) > overlapChars {
				overlap := takeLastUTF16(current, overlapChars)
				sentences := splitDocumentSentences(overlap)
				if len(sentences) > 1 {
					current = sentences[len(sentences)-1] + "\n\n"
				} else {
					current = ""
				}
			} else {
				current = ""
			}
		}

		if utf16Length(paragraph) > maxChars {
			for _, sentence := range splitDocumentSentences(paragraph) {
				if current != "" && utf16Length(current)+utf16Length(sentence)+1 > maxChars {
					appendChunk(current)
					current = ""
				}
				if current != "" {
					current += " "
				}
				current += sentence
			}
		} else {
			if current != "" {
				current += "\n\n"
			}
			current += paragraph
		}
	}
	appendChunk(current)
	return chunks
}

func splitDocumentSentences(text string) []string {
	runes := []rune(text)
	sentences := make([]string, 0)
	start := 0
	for index, value := range runes {
		if value != '.' && value != '!' && value != '?' {
			continue
		}
		if index+1 < len(runes) && !unicode.IsSpace(runes[index+1]) {
			continue
		}
		part := strings.TrimSpace(string(runes[start : index+1]))
		if part != "" {
			sentences = append(sentences, part)
		}
		start = index + 1
	}
	if start < len(runes) {
		part := strings.TrimSpace(string(runes[start:]))
		if part != "" {
			sentences = append(sentences, part)
		}
	}
	return sentences
}

func estimateDocumentTokens(text string) int {
	length := utf16Length(text)
	if length == 0 {
		return 0
	}
	return (length + chunkCharsPerToken - 1) / chunkCharsPerToken
}

func utf16Length(text string) int {
	length := 0
	for _, value := range text {
		if value > 0xffff {
			length += 2
		} else {
			length++
		}
	}
	return length
}

func takeLastUTF16(text string, units int) string {
	runes := []rune(text)
	length := 0
	start := len(runes)
	for start > 0 {
		runeUnits := 1
		if runes[start-1] > 0xffff {
			runeUnits = 2
		}
		if length+runeUnits > units {
			break
		}
		length += runeUnits
		start--
	}
	return string(runes[start:])
}

func chunkTexts(chunks []textChunk) []string {
	texts := make([]string, len(chunks))
	for index, chunk := range chunks {
		texts[index] = chunk.Content
	}
	return texts
}

func (h *Handler) generateDocumentEmbeddings(ctx context.Context, texts []string) ([][]float64, error) {
	if len(texts) == 0 {
		return [][]float64{}, nil
	}
	if h.openAIKey == "" {
		return nil, fmt.Errorf("OPENAI_API_KEY is not configured")
	}
	allEmbeddings := make([][]float64, 0, len(texts))
	for start := 0; start < len(texts); start += 100 {
		end := start + 100
		if end > len(texts) {
			end = len(texts)
		}
		batch := make([]string, end-start)
		for index, value := range texts[start:end] {
			batch[index] = truncateRunes(value, 32000)
		}
		payload, err := json.Marshal(map[string]any{"model": "text-embedding-3-small", "input": batch})
		if err != nil {
			return nil, err
		}
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.openai.com/v1/embeddings", bytes.NewReader(payload))
		if err != nil {
			return nil, err
		}
		request.Header.Set("Authorization", "Bearer "+h.openAIKey)
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Accept", "application/json")
		response, err := h.modelClient.Do(request)
		if err != nil {
			return nil, err
		}
		responseBody, readErr := io.ReadAll(io.LimitReader(response.Body, 16<<20))
		response.Body.Close()
		if readErr != nil {
			return nil, readErr
		}
		if response.StatusCode < 200 || response.StatusCode >= 300 {
			return nil, fmt.Errorf("OpenAI embedding request returned HTTP %d", response.StatusCode)
		}
		var result struct {
			Data []struct {
				Index     int       `json:"index"`
				Embedding []float64 `json:"embedding"`
			} `json:"data"`
		}
		if err := json.Unmarshal(responseBody, &result); err != nil {
			return nil, err
		}
		if len(result.Data) != len(batch) {
			return nil, fmt.Errorf("OpenAI returned %d embeddings for %d inputs", len(result.Data), len(batch))
		}
		embeddings := make([][]float64, len(batch))
		for _, item := range result.Data {
			if item.Index < 0 || item.Index >= len(batch) || len(item.Embedding) == 0 {
				return nil, fmt.Errorf("OpenAI returned invalid embedding data")
			}
			embeddings[item.Index] = item.Embedding
		}
		for _, embedding := range embeddings {
			if len(embedding) == 0 {
				return nil, fmt.Errorf("OpenAI omitted an embedding result")
			}
		}
		allEmbeddings = append(allEmbeddings, embeddings...)
	}
	return allEmbeddings, nil
}

func truncateRunes(value string, max int) string {
	runes := []rune(value)
	if len(runes) > max {
		return string(runes[:max])
	}
	return value
}

func vectorString(values []float64) string {
	encoded, err := json.Marshal(values)
	if err != nil {
		return "[]"
	}
	return string(encoded)
}
