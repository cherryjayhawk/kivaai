package security

import (
	"net/http"
	"strings"
)

// ValidateContentType mirrors the Hono security middleware for requests that
// declare a body. Requests without a Content-Length header or Content-Type
// keep the existing API behavior.
func ValidateContentType(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost || r.Method == http.MethodPatch || r.Method == http.MethodPut {
			contentLength := r.Header.Get("Content-Length")
			contentType := r.Header.Get("Content-Type")
			hasBody := contentLength != "" && contentLength != "0"

			if hasBody && contentType != "" &&
				!strings.Contains(contentType, "application/json") &&
				!strings.Contains(contentType, "multipart/form-data") &&
				!strings.Contains(contentType, "application/x-www-form-urlencoded") {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusUnsupportedMediaType)
				_, _ = w.Write([]byte(`{"error":"Unsupported Media Type"}`))
				return
			}
		}

		next.ServeHTTP(w, r)
	})
}
