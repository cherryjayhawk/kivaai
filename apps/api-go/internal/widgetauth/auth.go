package widgetauth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

type Claims struct {
	TenantID    string
	SessionID   string
	Fingerprint string
	JTI         string
}

type Authenticator struct {
	jwtSecret  string
	redisURL   string
	redisToken string
	httpClient *http.Client
}

func NewAuthenticator() *Authenticator {
	return &Authenticator{
		jwtSecret:  os.Getenv("JWT_SECRET"),
		redisURL:   strings.TrimRight(os.Getenv("UPSTASH_REDIS_REST_URL"), "/"),
		redisToken: os.Getenv("UPSTASH_REDIS_REST_TOKEN"),
		httpClient: &http.Client{Timeout: 6 * time.Second},
	}
}

// Authenticate mirrors the widget JWT checks in the Hono middleware.
func (a *Authenticator) Authenticate(r *http.Request) (Claims, int, string) {
	const unauthorized = http.StatusUnauthorized
	authorization := r.Header.Get("Authorization")
	if !strings.HasPrefix(authorization, "Bearer ") {
		return Claims{}, unauthorized, "Missing or invalid Authorization header"
	}
	if a.jwtSecret == "" {
		return Claims{}, http.StatusInternalServerError, "Internal Server Error"
	}

	claims, err := verifyToken(strings.TrimPrefix(authorization, "Bearer "), a.jwtSecret)
	if err != nil {
		return Claims{}, unauthorized, "Invalid or expired token"
	}
	if claims.TenantID == "" || claims.SessionID == "" || claims.Fingerprint == "" {
		return Claims{}, unauthorized, "Invalid token claims"
	}
	if fingerprint := r.Header.Get("X-Fingerprint"); fingerprint != "" && fingerprint != claims.Fingerprint {
		return Claims{}, unauthorized, "Fingerprint mismatch"
	}

	if claims.JTI != "" {
		blocked, err := a.isSessionBlocked(r.Context(), claims.JTI)
		if err != nil {
			log.Print("widget session revocation check unavailable; allowing request")
		} else if blocked {
			return Claims{}, unauthorized, "Session has been revoked"
		}
	}

	return Claims{
		TenantID:    claims.TenantID,
		SessionID:   claims.SessionID,
		Fingerprint: claims.Fingerprint,
		JTI:         claims.JTI,
	}, http.StatusOK, ""
}

type tokenClaims struct {
	TenantID    string      `json:"tenant_id"`
	SessionID   string      `json:"session_id"`
	Fingerprint string      `json:"fingerprint"`
	JTI         string      `json:"jti"`
	ExpiresAt   json.Number `json:"exp"`
	NotBefore   json.Number `json:"nbf"`
}

func verifyToken(token, secret string) (tokenClaims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return tokenClaims{}, fmt.Errorf("invalid token structure")
	}

	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return tokenClaims{}, fmt.Errorf("invalid token header")
	}
	var header struct {
		Algorithm string `json:"alg"`
	}
	if err := json.Unmarshal(headerBytes, &header); err != nil || header.Algorithm != "HS256" {
		return tokenClaims{}, fmt.Errorf("unsupported token algorithm")
	}

	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return tokenClaims{}, fmt.Errorf("invalid token signature")
	}
	mac := hmac.New(sha256.New, []byte(secret))
	if _, err := mac.Write([]byte(parts[0] + "." + parts[1])); err != nil {
		return tokenClaims{}, err
	}
	if !hmac.Equal(signature, mac.Sum(nil)) {
		return tokenClaims{}, fmt.Errorf("invalid token signature")
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return tokenClaims{}, fmt.Errorf("invalid token payload")
	}
	var claims tokenClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return tokenClaims{}, fmt.Errorf("invalid token claims")
	}
	if claims.ExpiresAt != "" {
		expiresAt, err := claims.ExpiresAt.Int64()
		if err != nil || time.Now().Unix() >= expiresAt {
			return tokenClaims{}, fmt.Errorf("token expired")
		}
	}
	if claims.NotBefore != "" {
		notBefore, err := claims.NotBefore.Int64()
		if err != nil || time.Now().Unix() < notBefore {
			return tokenClaims{}, fmt.Errorf("token is not active")
		}
	}

	return claims, nil
}

func (a *Authenticator) isSessionBlocked(ctx context.Context, jti string) (bool, error) {
	if a.redisURL == "" || a.redisToken == "" {
		return false, fmt.Errorf("Upstash credentials are not configured")
	}
	command, err := json.Marshal([]string{"GET", "blocked:session:" + jti})
	if err != nil {
		return false, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, a.redisURL, strings.NewReader(string(command)))
	if err != nil {
		return false, err
	}
	request.Header.Set("Authorization", "Bearer "+a.redisToken)
	request.Header.Set("Content-Type", "application/json")

	response, err := a.httpClient.Do(request)
	if err != nil {
		return false, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return false, fmt.Errorf("Upstash returned HTTP %d", response.StatusCode)
	}

	var result struct {
		Value json.RawMessage `json:"result"`
		Error string          `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&result); err != nil {
		return false, err
	}
	if result.Error != "" {
		return false, fmt.Errorf("Upstash command failed")
	}
	return len(result.Value) > 0 && string(result.Value) != "null", nil
}
