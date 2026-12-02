package health

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	probeTimeout = 2 * time.Second
	cacheTTL     = 3 * time.Second
)

type Handler struct {
	version       string
	supabaseURL   string
	supabaseKey   string
	redisURL      string
	redisToken    string
	client        *http.Client
	mu            sync.Mutex
	cachedAt      time.Time
	cachedResults map[string]componentStatus
}

type componentStatus struct {
	Status   string `json:"status"`
	Required bool   `json:"required"`
}

type response struct {
	Status    string                     `json:"status"`
	Ready     *bool                      `json:"ready,omitempty"`
	Timestamp string                     `json:"timestamp"`
	Version   string                     `json:"version"`
	Checks    map[string]componentStatus `json:"checks,omitempty"`
}

func NewHandler(version string) *Handler {
	return &Handler{
		version:     version,
		supabaseURL: strings.TrimRight(strings.TrimSpace(os.Getenv("SUPABASE_URL")), "/"),
		supabaseKey: strings.TrimSpace(os.Getenv("SUPABASE_SERVICE_ROLE_KEY")),
		redisURL:    strings.TrimRight(strings.TrimSpace(os.Getenv("UPSTASH_REDIS_REST_URL")), "/"),
		redisToken:  strings.TrimSpace(os.Getenv("UPSTASH_REDIS_REST_TOKEN")),
		client:      &http.Client{Timeout: probeTimeout},
	}
}

// Live only confirms that the API process can accept and respond to HTTP requests.
func (h *Handler) Live(w http.ResponseWriter, _ *http.Request) {
	h.write(w, http.StatusOK, response{
		Status:    "ok",
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		Version:   h.version,
	})
}

// Ready checks dependencies required by the API's core widget and dashboard flows.
func (h *Handler) Ready(w http.ResponseWriter, r *http.Request) {
	checks := h.checks(r.Context())
	ready := true
	for _, check := range checks {
		if check.Required && check.Status != "ok" {
			ready = false
			break
		}
	}

	statusCode := http.StatusOK
	status := "ok"
	if !ready {
		statusCode = http.StatusServiceUnavailable
		status = "degraded"
	}
	h.write(w, statusCode, response{
		Status:    status,
		Ready:     boolPointer(ready),
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		Version:   h.version,
		Checks:    checks,
	})
}

func (h *Handler) checks(ctx context.Context) map[string]componentStatus {
	h.mu.Lock()
	if time.Since(h.cachedAt) < cacheTTL && h.cachedResults != nil {
		checks := cloneChecks(h.cachedResults)
		h.mu.Unlock()
		return checks
	}
	h.mu.Unlock()

	checks := make(map[string]componentStatus, 2)
	var wait sync.WaitGroup
	var resultMu sync.Mutex
	wait.Add(2)
	go func() {
		defer wait.Done()
		status := h.checkSupabase(ctx)
		resultMu.Lock()
		checks["supabase"] = componentStatus{Status: status, Required: true}
		resultMu.Unlock()
	}()
	go func() {
		defer wait.Done()
		status := h.checkRedis(ctx)
		resultMu.Lock()
		checks["redis"] = componentStatus{Status: status, Required: true}
		resultMu.Unlock()
	}()
	wait.Wait()

	h.mu.Lock()
	h.cachedAt = time.Now()
	h.cachedResults = cloneChecks(checks)
	h.mu.Unlock()
	return checks
}

func (h *Handler) checkSupabase(parent context.Context) string {
	if h.supabaseURL == "" || h.supabaseKey == "" {
		return "not_configured"
	}

	ctx, cancel := context.WithTimeout(parent, probeTimeout)
	defer cancel()
	endpoint := h.supabaseURL + "/rest/v1/tenants?select=id&limit=0"
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "error"
	}
	request.Header.Set("apikey", h.supabaseKey)
	request.Header.Set("Authorization", "Bearer "+h.supabaseKey)
	request.Header.Set("Accept", "application/json")
	response, err := h.client.Do(request)
	if err != nil {
		return "error"
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1024))
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return "error"
	}
	return "ok"
}

func (h *Handler) checkRedis(parent context.Context) string {
	if h.redisURL == "" || h.redisToken == "" {
		return "not_configured"
	}
	if _, err := url.ParseRequestURI(h.redisURL); err != nil {
		return "error"
	}

	command, err := json.Marshal([]string{"PING"})
	if err != nil {
		return "error"
	}
	ctx, cancel := context.WithTimeout(parent, probeTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, h.redisURL, bytes.NewReader(command))
	if err != nil {
		return "error"
	}
	request.Header.Set("Authorization", "Bearer "+h.redisToken)
	request.Header.Set("Content-Type", "application/json")
	response, err := h.client.Do(request)
	if err != nil {
		return "error"
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return "error"
	}
	var result struct {
		Result string `json:"result"`
		Error  string `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&result); err != nil || result.Error != "" || result.Result != "PONG" {
		return "error"
	}
	return "ok"
}

func (h *Handler) write(w http.ResponseWriter, status int, value response) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func cloneChecks(checks map[string]componentStatus) map[string]componentStatus {
	copy := make(map[string]componentStatus, len(checks))
	for name, status := range checks {
		copy[name] = status
	}
	return copy
}

func boolPointer(value bool) *bool {
	return &value
}
