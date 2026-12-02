package main

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"kiva.local/api-go/internal/biteshipwebhook"
	"kiva.local/api-go/internal/chat"
	"kiva.local/api-go/internal/dashboardanalytics"
	"kiva.local/api-go/internal/dashboardbilling"
	"kiva.local/api-go/internal/dashboardcarts"
	"kiva.local/api-go/internal/dashboardcontacts"
	"kiva.local/api-go/internal/dashboardconversations"
	"kiva.local/api-go/internal/dashboarddocuments"
	"kiva.local/api-go/internal/dashboardorders"
	"kiva.local/api-go/internal/dashboardproducts"
	"kiva.local/api-go/internal/dashboardsettings"
	"kiva.local/api-go/internal/health"
	"kiva.local/api-go/internal/organizations"
	"kiva.local/api-go/internal/security"
	"kiva.local/api-go/internal/session"
	"kiva.local/api-go/internal/widgetbuyer"
	"kiva.local/api-go/internal/widgetcart"
	"kiva.local/api-go/internal/widgetchat"
	"kiva.local/api-go/internal/widgetpayment"
	"kiva.local/api-go/internal/widgetshipping"
)

func main() {
	loadRootDotEnv()

	port := envOrDefault("API_GO_PORT", "3002")
	version := envOrDefault("API_VERSION", "0.1.0")

	mux := http.NewServeMux()
	healthHandler := health.NewHandler(version)
	mux.HandleFunc("GET /health/live", healthHandler.Live)
	mux.HandleFunc("GET /health/ready", healthHandler.Ready)
	mux.HandleFunc("GET /health", healthHandler.Ready)
	sessionHandler := session.NewHandler()
	mux.Handle("/v1/session", sessionHandler)
	mux.Handle("/v1/session/", sessionHandler)
	cartHandler := widgetcart.NewHandler()
	mux.Handle("/v1/cart", cartHandler)
	mux.Handle("/v1/cart/", cartHandler)
	teamMessagesHandler := widgetchat.NewTeamMessagesHandler()
	mux.Handle("/v1/chat/team-messages", teamMessagesHandler)
	mux.Handle("/v1/chat/team-messages/", teamMessagesHandler)
	buyerInfoHandler := widgetbuyer.NewHandler()
	mux.Handle("/v1/buyer-info", buyerInfoHandler)
	mux.Handle("/v1/buyer-info/", buyerInfoHandler)
	chatHandler := chat.NewHandler()
	mux.Handle("/v1/chat", chatHandler)
	mux.Handle("/v1/chat/", chatHandler)
	paymentService := widgetpayment.NewService()
	mux.Handle("/v1/checkout", paymentService.CheckoutHandler())
	mux.Handle("/v1/checkout/", paymentService.CheckoutHandler())
	qrisHandler := paymentService.QRISHandler()
	mux.Handle("/v1/qris/", qrisHandler)
	shippingHandler := widgetshipping.NewHandler()
	mux.Handle("/v1/shipping/", shippingHandler)
	mux.Handle("/v1/webhooks/midtrans/client", paymentService.ClientWebhookHandler())
	mux.Handle("/v1/webhooks/midtrans/saas", paymentService.SaaSWebhookHandler())
	mux.Handle("/v1/webhooks/biteship", biteshipwebhook.NewHandler())
	ordersHandler := dashboardorders.NewHandler()
	mux.Handle("/v1/dashboard/orders", ordersHandler)
	mux.Handle("/v1/dashboard/orders/", ordersHandler)
	productsHandler := dashboardproducts.NewHandler()
	mux.Handle("/v1/dashboard/products", productsHandler)
	mux.Handle("/v1/dashboard/products/", productsHandler)
	contactsHandler := dashboardcontacts.NewHandler()
	mux.Handle("/v1/dashboard/contacts", contactsHandler)
	mux.Handle("/v1/dashboard/contacts/", contactsHandler)
	documentsHandler := dashboarddocuments.NewHandler()
	mux.Handle("/v1/dashboard/documents", documentsHandler)
	mux.Handle("/v1/dashboard/documents/", documentsHandler)
	conversationsHandler := dashboardconversations.NewHandler()
	mux.Handle("/v1/dashboard/conversations", conversationsHandler)
	mux.Handle("/v1/dashboard/conversations/", conversationsHandler)
	analyticsHandler := dashboardanalytics.NewHandler()
	mux.Handle("/v1/dashboard/analytics/", analyticsHandler)
	billingHandler := dashboardbilling.NewHandler()
	mux.Handle("/v1/dashboard/billing", billingHandler)
	mux.Handle("/v1/dashboard/billing/", billingHandler)
	settingsHandler := dashboardsettings.NewHandler()
	mux.Handle("/v1/dashboard/settings", settingsHandler)
	mux.Handle("/v1/dashboard/settings/", settingsHandler)
	organizationsHandler := organizations.NewHandler()
	mux.Handle("/v1/organizations", organizationsHandler)
	mux.Handle("/v1/organizations/", organizationsHandler)
	cartsHandler := dashboardcarts.NewHandler()
	mux.Handle("/v1/dashboard/carts/", cartsHandler)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{
			"error":   "Not Found",
			"message": "Route " + r.Method + " " + r.URL.Path + " not found",
		})
	})

	server := &http.Server{
		Addr:              ":" + port,
		Handler:           securityHeaders(corsMiddleware(security.ValidateContentType(mux))),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	log.Printf("Kiva Go API running on http://localhost:%s", port)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

func envOrDefault(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		w.Header().Set("X-XSS-Protection", "1; mode=block")
		next.ServeHTTP(w, r)
	})
}

func corsMiddleware(next http.Handler) http.Handler {
	allowedOrigins := strings.Split(envOrDefault("ALLOWED_ORIGINS", ""), ",")
	if os.Getenv("ALLOWED_ORIGINS") == "" {
		allowedOrigins = []string{
			"http://localhost:3000",
			"http://localhost:3001",
			"http://localhost:3002",
			"http://localhost:3003",
			"http://127.0.0.1:3000",
			"http://127.0.0.1:3002",
			"http://127.0.0.1:3003",
			"http://localhost:5173",
			"http://127.0.0.1:5500",
			"null",
		}
	}
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, origin := range allowedOrigins {
		allowed[strings.TrimSpace(origin)] = struct{}{}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		_, isAllowed := allowed[origin]
		if origin != "" && isAllowed {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Add("Vary", "Origin")
		}

		if r.Method == http.MethodOptions {
			if origin != "" && isAllowed {
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, PATCH, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key, X-Fingerprint, X-Organization-ID")
				w.Header().Set("Access-Control-Max-Age", "600")
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}

		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func loadRootDotEnv() {
	if os.Getenv("NODE_ENV") == "production" {
		return
	}

	currentDir, err := os.Getwd()
	if err != nil {
		log.Printf("could not locate project root for local .env loading: %v", err)
		return
	}

	for dir := currentDir; ; dir = filepath.Dir(dir) {
		envPath := filepath.Join(dir, ".env")
		if err := loadDotEnvFile(envPath); err == nil {
			return
		} else if !errors.Is(err, os.ErrNotExist) {
			log.Printf("could not load local .env file: %v", err)
			return
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return
		}
	}
}

func loadDotEnvFile(path string) error {
	contents, err := os.ReadFile(path)
	if err != nil {
		return err
	}

	for lineNumber, line := range strings.Split(string(contents), "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			log.Printf("ignoring malformed .env entry on line %d", lineNumber+1)
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		if key == "" {
			continue
		}
		if _, alreadySet := os.LookupEnv(key); alreadySet {
			continue
		}

		if len(value) >= 2 && value[0] == value[len(value)-1] && (value[0] == '\'' || value[0] == '"') {
			if value[0] == '"' {
				if parsed, parseErr := strconv.Unquote(value); parseErr == nil {
					value = parsed
				} else {
					log.Printf("ignoring malformed quoted .env entry on line %d", lineNumber+1)
					continue
				}
			} else {
				value = value[1 : len(value)-1]
			}
		} else if commentIndex := strings.Index(value, " #"); commentIndex >= 0 {
			value = strings.TrimSpace(value[:commentIndex])
		}

		if err := os.Setenv(key, value); err != nil {
			log.Printf("could not set .env value for %s: %v", key, err)
		}
	}
	return nil
}
