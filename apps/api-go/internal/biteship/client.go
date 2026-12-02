package biteship

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const defaultBaseURL = "https://api.biteship.com"

var areaIDPattern = regexp.MustCompile(`^IDNP[0-9]+IDNC[0-9]+IDND[0-9]+IDZ[0-9]+$`)

func ValidAreaID(value string) bool { return areaIDPattern.MatchString(value) }

type Client struct {
	apiKey     string
	baseURL    string
	httpClient *http.Client
	mu         sync.Mutex
	couriers   []string
	couriersAt time.Time
}

type Area struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Province    string `json:"administrative_division_level_1_name"`
	City        string `json:"administrative_division_level_2_name"`
	District    string `json:"administrative_division_level_3_name"`
	PostalCode  int64  `json:"postal_code"`
	CountryCode string `json:"country_code"`
}

type Item struct {
	Name     string  `json:"name"`
	SKU      string  `json:"sku,omitempty"`
	Value    int64   `json:"value"`
	Quantity int     `json:"quantity"`
	Weight   int     `json:"weight"`
	Length   float64 `json:"length,omitempty"`
	Width    float64 `json:"width,omitempty"`
	Height   float64 `json:"height,omitempty"`
}

type RateOption struct {
	RateID           string   `json:"rateId"`
	Company          string   `json:"company"`
	CourierName      string   `json:"courierName"`
	ServiceCode      string   `json:"serviceCode"`
	CourierType      string   `json:"courierType"`
	ServiceName      string   `json:"serviceName"`
	Description      string   `json:"description,omitempty"`
	Duration         string   `json:"duration,omitempty"`
	ServiceType      string   `json:"serviceType,omitempty"`
	CollectionMethod string   `json:"collectionMethod"`
	AvailableMethods []string `json:"availableCollectionMethods,omitempty"`
	Price            int64    `json:"price"`
}

type CreateOrderResult struct {
	ID              string         `json:"id"`
	Status          string         `json:"status"`
	CourierTracking string         `json:"courier_tracking_id"`
	CourierWaybill  string         `json:"courier_waybill_id"`
	CourierCompany  string         `json:"courier_company"`
	CourierType     string         `json:"courier_type"`
	CourierLink     string         `json:"courier_link"`
	Price           int64          `json:"price"`
	Raw             map[string]any `json:"-"`
}

type apiError struct {
	Status  int
	Message string
	Code    int64
	Details map[string]any
}

func (e *apiError) Error() string { return e.Message }

func DuplicateReferenceResult(err error) (CreateOrderResult, bool) {
	var providerErr *apiError
	if !errors.As(err, &providerErr) || providerErr.Code != 40002060 {
		return CreateOrderResult{}, false
	}
	result := CreateOrderResult{
		ID:             nestedString(providerErr.Details, "order_id"),
		CourierWaybill: nestedString(providerErr.Details, "waybill_id"),
		Status:         "confirmed",
	}
	return result, result.ID != ""
}

func NewClient() *Client {
	baseURL := strings.TrimRight(strings.TrimSpace(os.Getenv("BITESHIP_BASE_URL")), "/")
	if baseURL == "" {
		baseURL = defaultBaseURL
	}
	return &Client{
		apiKey:     strings.TrimSpace(os.Getenv("BITESHIP_API_KEY")),
		baseURL:    baseURL,
		httpClient: &http.Client{Timeout: 18 * time.Second},
	}
}

func (c *Client) Configured() bool { return c != nil && c.apiKey != "" }

func (c *Client) SearchAreas(ctx context.Context, input string) ([]Area, error) {
	input = strings.TrimSpace(input)
	if len([]rune(input)) < 3 {
		return []Area{}, nil
	}
	query := url.Values{}
	query.Set("countries", "ID")
	query.Set("input", input)
	query.Set("type", "single")
	var response struct {
		Success bool   `json:"success"`
		Areas   []Area `json:"areas"`
	}
	if err := c.do(ctx, http.MethodGet, "/v1/maps/areas?"+query.Encode(), nil, &response); err != nil {
		return nil, err
	}
	areas := make([]Area, 0, len(response.Areas))
	for _, area := range response.Areas {
		if area.ID == "" || area.District == "" || area.City == "" || area.Province == "" {
			continue
		}
		areas = append(areas, area)
		if len(areas) == 10 {
			break
		}
	}
	return areas, nil
}

func (c *Client) Rates(ctx context.Context, originAreaID, destinationAreaID string, items []Item) ([]RateOption, error) {
	couriers, err := c.regularPickupCouriers(ctx)
	if err != nil {
		return nil, err
	}
	if len(couriers) == 0 {
		return nil, fmt.Errorf("no regular pickup couriers are available")
	}
	payload := map[string]any{
		"origin_area_id":      originAreaID,
		"destination_area_id": destinationAreaID,
		"couriers":            strings.Join(couriers, ","),
		"items":               items,
	}
	var response struct {
		Success bool `json:"success"`
		Pricing []struct {
			Company     string   `json:"company"`
			CourierName string   `json:"courier_name"`
			ServiceCode string   `json:"courier_service_code"`
			ServiceName string   `json:"courier_service_name"`
			Description string   `json:"description"`
			Duration    string   `json:"duration"`
			ServiceType string   `json:"service_type"`
			Methods     []string `json:"available_collection_method"`
			Price       int64    `json:"price"`
			Type        string   `json:"type"`
		} `json:"pricing"`
	}
	if err := c.do(ctx, http.MethodPost, "/v1/rates/couriers", payload, &response); err != nil {
		return nil, err
	}
	options := make([]RateOption, 0, len(response.Pricing))
	seen := make(map[string]struct{})
	for _, rate := range response.Pricing {
		if rate.Company == "" || rate.ServiceName == "" || rate.Price < 0 || !hasMethod(rate.Methods, "pickup") || isInstant(rate.ServiceType) {
			continue
		}
		serviceCode := rate.ServiceCode
		if serviceCode == "" {
			serviceCode = rate.Type
		}
		courierType := rate.Type
		if courierType == "" {
			courierType = serviceCode
		}
		rateID := strings.Join([]string{rate.Company, serviceCode, courierType}, ":")
		if _, exists := seen[rateID]; exists {
			continue
		}
		seen[rateID] = struct{}{}
		options = append(options, RateOption{
			RateID: rateID, Company: rate.Company, CourierName: rate.CourierName,
			ServiceCode: serviceCode, CourierType: courierType, ServiceName: rate.ServiceName,
			Description: rate.Description, Duration: rate.Duration,
			ServiceType: rate.ServiceType, CollectionMethod: "pickup",
			AvailableMethods: rate.Methods, Price: rate.Price,
		})
	}
	sort.Slice(options, func(i, j int) bool {
		if options[i].Price == options[j].Price {
			return options[i].CourierName+options[i].ServiceName < options[j].CourierName+options[j].ServiceName
		}
		return options[i].Price < options[j].Price
	})
	return options, nil
}

func (c *Client) CreateOrder(ctx context.Context, payload map[string]any) (CreateOrderResult, error) {
	var response struct {
		Success           bool           `json:"success"`
		ID                string         `json:"id"`
		Status            string         `json:"status"`
		CourierTrackingID string         `json:"courier_tracking_id"`
		CourierWaybillID  string         `json:"courier_waybill_id"`
		CourierCompany    string         `json:"courier_company"`
		CourierType       string         `json:"courier_type"`
		CourierLink       string         `json:"courier_link"`
		Price             int64          `json:"price"`
		Courier           map[string]any `json:"courier"`
		Origin            map[string]any `json:"origin"`
		Destination       map[string]any `json:"destination"`
		Delivery          map[string]any `json:"delivery"`
		Raw               map[string]any `json:"-"`
	}
	if err := c.do(ctx, http.MethodPost, "/v1/orders", payload, &response); err != nil {
		return CreateOrderResult{}, err
	}
	if response.ID == "" {
		return CreateOrderResult{}, fmt.Errorf("Biteship returned no order id")
	}
	raw, _ := json.Marshal(response)
	var data map[string]any
	_ = json.Unmarshal(raw, &data)
	result := CreateOrderResult{
		ID: response.ID, Status: response.Status, CourierTracking: response.CourierTrackingID,
		CourierWaybill: response.CourierWaybillID, CourierCompany: response.CourierCompany,
		CourierType: response.CourierType, CourierLink: response.CourierLink,
		Price: response.Price, Raw: data,
	}
	if result.CourierCompany == "" {
		result.CourierCompany = nestedString(response.Courier, "company")
	}
	if result.CourierType == "" {
		result.CourierType = nestedString(response.Courier, "type")
	}
	if result.CourierTracking == "" {
		result.CourierTracking = nestedString(response.Courier, "tracking_id")
	}
	if result.CourierWaybill == "" {
		result.CourierWaybill = nestedString(response.Courier, "waybill_id")
	}
	if result.CourierLink == "" {
		result.CourierLink = nestedString(response.Courier, "link")
	}
	return result, nil
}

func (c *Client) regularPickupCouriers(ctx context.Context) ([]string, error) {
	c.mu.Lock()
	if len(c.couriers) > 0 && time.Since(c.couriersAt) < 30*time.Minute {
		couriers := append([]string(nil), c.couriers...)
		c.mu.Unlock()
		return couriers, nil
	}
	c.mu.Unlock()
	var response struct {
		Couriers []struct {
			Code        string `json:"courier_code"`
			ServiceType string `json:"service_type"`
		} `json:"couriers"`
	}
	if err := c.do(ctx, http.MethodGet, "/v1/couriers", nil, &response); err != nil {
		return nil, err
	}
	seen := make(map[string]struct{})
	for _, courier := range response.Couriers {
		code := strings.TrimSpace(courier.Code)
		if code == "" || isInstant(courier.ServiceType) {
			continue
		}
		seen[code] = struct{}{}
	}
	codes := make([]string, 0, len(seen))
	for code := range seen {
		codes = append(codes, code)
	}
	sort.Strings(codes)
	c.mu.Lock()
	c.couriers = append([]string(nil), codes...)
	c.couriersAt = time.Now()
	c.mu.Unlock()
	return codes, nil
}

func (c *Client) do(ctx context.Context, method, path string, payload any, destination any) error {
	if !c.Configured() {
		return &apiError{Status: http.StatusServiceUnavailable, Message: "Pengiriman belum dikonfigurasi."}
	}
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		body = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", c.apiKey)
	request.Header.Set("Accept", "application/json")
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.httpClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		message := "Layanan pengiriman tidak dapat memproses permintaan."
		var provider struct {
			Message string         `json:"message"`
			Error   string         `json:"error"`
			Code    int64          `json:"code"`
			Details map[string]any `json:"details"`
		}
		if json.Unmarshal(responseBody, &provider) == nil {
			if provider.Message != "" {
				message = provider.Message
			} else if provider.Error != "" {
				message = provider.Error
			}
		}
		return &apiError{Status: response.StatusCode, Message: message, Code: provider.Code, Details: provider.Details}
	}
	if destination != nil && len(responseBody) > 0 {
		if err := json.Unmarshal(responseBody, destination); err != nil {
			return fmt.Errorf("Biteship returned an invalid response")
		}
	}
	return nil
}

func hasMethod(methods []string, expected string) bool {
	for _, method := range methods {
		if strings.EqualFold(strings.TrimSpace(method), expected) {
			return true
		}
	}
	return false
}

func isInstant(serviceType string) bool {
	value := strings.ToLower(strings.TrimSpace(serviceType))
	return strings.Contains(value, "instant") || strings.Contains(value, "same_day") || strings.Contains(value, "same day")
}

func nestedString(value map[string]any, key string) string {
	if value == nil {
		return ""
	}
	text, _ := value[key].(string)
	return text
}
