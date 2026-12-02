package ratelimit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

var ErrUnavailable = errors.New("Redis rate limiter unavailable")

const slidingWindowScript = `
local currentKey = KEYS[1]
local previousKey = KEYS[2]
local limit = tonumber(ARGV[1])
local now = tonumber(ARGV[2])
local window = tonumber(ARGV[3])

local current = tonumber(redis.call("GET", currentKey) or "0")
local previous = tonumber(redis.call("GET", previousKey) or "0")
local elapsed = now % window
local weightedPrevious = math.floor((1 - (elapsed / window)) * previous)
local resetAt = (math.floor(now / window) + 1) * window

if current + weightedPrevious >= limit then
  return {0, 0, resetAt}
end

local newValue = redis.call("INCR", currentKey)
if newValue == 1 then
  redis.call("PEXPIRE", currentKey, window * 2 + 1000)
end
return {1, math.max(0, limit - (newValue + weightedPrevious)), resetAt}
`

type Decision struct {
	Allowed   bool
	Remaining int64
	ResetAt   time.Time
}

func SetHeaders(writer http.ResponseWriter, decision Decision, limit int64) {
	writer.Header().Set("X-RateLimit-Limit", fmt.Sprintf("%d", limit))
	writer.Header().Set("X-RateLimit-Remaining", fmt.Sprintf("%d", decision.Remaining))
	writer.Header().Set("X-RateLimit-Reset", fmt.Sprintf("%d", decision.ResetAt.UnixMilli()))
}

func RetryAfterSeconds(resetAt time.Time) int64 {
	remaining := time.Until(resetAt)
	seconds := int64((remaining + time.Second - 1) / time.Second)
	if seconds < 1 {
		return 1
	}
	return seconds
}

type Limiter struct {
	endpoint string
	token    string
	client   *http.Client
}

func New(endpoint, token string) *Limiter {
	return &Limiter{
		endpoint: strings.TrimRight(strings.TrimSpace(endpoint), "/"),
		token:    strings.TrimSpace(token),
		client:   &http.Client{Timeout: 5 * time.Second},
	}
}

// Allow atomically applies a weighted sliding-window limit through Upstash.
// The scope is hashed before being stored so keys do not expose session IDs or IPs.
func (l *Limiter) Allow(ctx context.Context, scope string, limit int64, window time.Duration) (Decision, error) {
	if l == nil || l.endpoint == "" || l.token == "" {
		return Decision{}, ErrUnavailable
	}
	windowMillis := window.Milliseconds()
	if strings.TrimSpace(scope) == "" || limit <= 0 || windowMillis <= 0 {
		return Decision{}, fmt.Errorf("invalid rate limit parameters")
	}

	now := time.Now().UnixMilli()
	windowID := now / windowMillis
	digest := sha256.Sum256([]byte(scope))
	keyPrefix := "ratelimit:" + hex.EncodeToString(digest[:])
	currentKey := fmt.Sprintf("%s:%d", keyPrefix, windowID)
	previousKey := fmt.Sprintf("%s:%d", keyPrefix, windowID-1)

	command, err := json.Marshal([]any{
		"EVAL", slidingWindowScript, 2, currentKey, previousKey,
		limit, now, windowMillis,
	})
	if err != nil {
		return Decision{}, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, l.endpoint, strings.NewReader(string(command)))
	if err != nil {
		return Decision{}, err
	}
	request.Header.Set("Authorization", "Bearer "+l.token)
	request.Header.Set("Content-Type", "application/json")
	response, err := l.client.Do(request)
	if err != nil {
		return Decision{}, ErrUnavailable
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return Decision{}, ErrUnavailable
	}

	var envelope struct {
		Result json.RawMessage `json:"result"`
		Error  string          `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&envelope); err != nil || envelope.Error != "" {
		return Decision{}, ErrUnavailable
	}
	var values []int64
	if err := json.Unmarshal(envelope.Result, &values); err != nil || len(values) != 3 ||
		(values[0] != 0 && values[0] != 1) || values[1] < 0 || values[2] <= now {
		return Decision{}, ErrUnavailable
	}
	return Decision{
		Allowed:   values[0] == 1,
		Remaining: values[1],
		ResetAt:   time.UnixMilli(values[2]),
	}, nil
}

// ParseTrustedProxyCIDRs accepts only explicitly configured proxy networks.
// Loopback is trusted separately to support local reverse-proxy tunnels.
func ParseTrustedProxyCIDRs(raw string) ([]netip.Prefix, []string) {
	var prefixes []netip.Prefix
	var invalid []string
	for _, item := range strings.Split(raw, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		prefix, err := netip.ParsePrefix(item)
		if err != nil {
			invalid = append(invalid, item)
			continue
		}
		prefixes = append(prefixes, prefix.Masked())
	}
	return prefixes, invalid
}

// ClientIP uses forwarding headers only when the immediate peer is trusted.
// It walks the proxy chain from right to left, stopping at the first untrusted hop.
func ClientIP(request *http.Request, trustedProxies []netip.Prefix) string {
	peer, parseErr := parseAddress(request.RemoteAddr)
	if parseErr != nil {
		return "unknown"
	}
	if !trustedProxy(peer, trustedProxies) {
		return peer.String()
	}

	var forwarded []string
	for _, value := range request.Header.Values("X-Forwarded-For") {
		forwarded = append(forwarded, strings.Split(value, ",")...)
	}
	for index := len(forwarded) - 1; index >= 0; index-- {
		if !trustedProxy(peer, trustedProxies) {
			break
		}
		candidate, err := parseAddress(forwarded[index])
		if err != nil {
			return peer.String()
		}
		peer = candidate
	}
	return peer.String()
}

func parseAddress(raw string) (netip.Addr, error) {
	address := strings.TrimSpace(raw)
	if host, _, err := net.SplitHostPort(address); err == nil {
		address = host
	}
	parsed, err := netip.ParseAddr(strings.Trim(address, "[]"))
	if err != nil {
		return netip.Addr{}, err
	}
	if parsed.Zone() != "" {
		parsed = parsed.WithZone("")
	}
	return parsed.Unmap(), nil
}

func trustedProxy(address netip.Addr, prefixes []netip.Prefix) bool {
	if address.IsLoopback() {
		return true
	}
	for _, prefix := range prefixes {
		if prefix.Contains(address) {
			return true
		}
	}
	return false
}
