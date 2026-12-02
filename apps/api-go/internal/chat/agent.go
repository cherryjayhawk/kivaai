package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"
)

const maxToolIterations = 5

type agentParams struct {
	TenantID    string
	SessionID   string
	ContactID   *string
	TenantName  string
	UserMessage string
	History     []historyMessage
}

type agentResult struct {
	Message      string
	ToolCalls    []map[string]any
	TokensInput  int
	TokensOutput int
}

type openAIMessage struct {
	Role       string           `json:"role"`
	Content    any              `json:"content"`
	ToolCalls  []openAIToolCall `json:"tool_calls,omitempty"`
	ToolCallID string           `json:"tool_call_id,omitempty"`
}

type openAIToolCall struct {
	ID       string               `json:"id"`
	Type     string               `json:"type"`
	Function openAIToolCallTarget `json:"function"`
}

type openAIToolCallTarget struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type openAIToolSchema struct {
	Type     string             `json:"type"`
	Function openAIToolFunction `json:"function"`
}

type openAIToolFunction struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

type completionRequest struct {
	Model               string             `json:"model"`
	Messages            []openAIMessage    `json:"messages"`
	Tools               []openAIToolSchema `json:"tools,omitempty"`
	ToolChoice          any                `json:"tool_choice,omitempty"`
	ReasoningEffort     string             `json:"reasoning_effort,omitempty"`
	Temperature         float64            `json:"temperature"`
	MaxCompletionTokens int                `json:"max_completion_tokens"`
}

type completionResponse struct {
	Choices []struct {
		Message struct {
			Content   *string          `json:"content"`
			ToolCalls []openAIToolCall `json:"tool_calls"`
		} `json:"message"`
	} `json:"choices"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
}

type embeddingResponse struct {
	Data []struct {
		Embedding []float64 `json:"embedding"`
	} `json:"data"`
}

func (h *Handler) runAgent(ctx context.Context, params agentParams) (agentResult, error) {
	messages := make([]openAIMessage, 0, len(params.History)+4)
	messages = append(messages, openAIMessage{Role: "system", Content: buildSystemPrompt(params.TenantName, jakartaNow())})
	for _, message := range params.History {
		messages = append(messages, openAIMessage{Role: message.Role, Content: message.Content})
	}
	messages = append(messages, openAIMessage{Role: "user", Content: params.UserMessage})

	result := agentResult{ToolCalls: make([]map[string]any, 0)}
	tools := chatToolSchemas()
	for iteration := 0; iteration < maxToolIterations; iteration++ {
		var toolChoice any
		if iteration == 0 && productSearchRequested(params.UserMessage) {
			toolChoice = map[string]any{
				"type":     "function",
				"function": map[string]string{"name": "searchProducts"},
			}
		}
		completion, err := h.createCompletion(ctx, messages, tools, toolChoice)
		if err != nil {
			return agentResult{}, err
		}
		result.TokensInput += completion.Usage.PromptTokens
		result.TokensOutput += completion.Usage.CompletionTokens
		if len(completion.Choices) == 0 {
			return agentResult{}, fmt.Errorf("OpenAI returned no completion choices")
		}

		choice := completion.Choices[0].Message
		if len(choice.ToolCalls) == 0 {
			if choice.Content == nil || *choice.Content == "" {
				result.Message = "Maaf, saya tidak bisa merespons saat ini."
			} else {
				result.Message = *choice.Content
			}
			return result, nil
		}

		messages = append(messages, openAIMessage{Role: "assistant", Content: nil, ToolCalls: choice.ToolCalls})
		for _, toolCall := range choice.ToolCalls {
			toolResult, err := h.executeTool(ctx, params, toolCall.Function.Name, json.RawMessage(toolCall.Function.Arguments))
			if err != nil {
				toolResult = map[string]any{"error": err.Error()}
			} else {
				result.ToolCalls = append(result.ToolCalls, map[string]any{
					"name":   toolCall.Function.Name,
					"result": toolResult,
				})
			}
			encoded, marshalErr := json.Marshal(toolResult)
			if toolCall.Function.Name == "checkout" {
				encoded, marshalErr = json.Marshal(sanitizeCheckoutToolResult(toolResult))
			}
			if marshalErr != nil {
				encoded = []byte(`{"error":"Tool result could not be encoded"}`)
			}
			messages = append(messages, openAIMessage{
				Role:       "tool",
				Content:    string(encoded),
				ToolCallID: toolCall.ID,
			})
		}
	}

	result.Message = "Maaf, saya membutuhkan waktu lebih lama dari biasanya. Bisa tolong ulangi pertanyaan Anda?"
	return result, nil
}

func sanitizeCheckoutToolResult(result any) any {
	value, ok := result.(map[string]any)
	if !ok {
		return result
	}
	cleaned := make(map[string]any, len(value))
	for key, field := range value {
		if key != "buyer" {
			cleaned[key] = field
		}
	}
	return cleaned
}

func (h *Handler) createCompletion(ctx context.Context, messages []openAIMessage, tools []openAIToolSchema, toolChoice any) (completionResponse, error) {
	payload := completionRequest{
		Model:               "gpt-6-luna",
		Messages:            messages,
		Tools:               tools,
		ToolChoice:          toolChoice,
		ReasoningEffort:     "none",
		Temperature:         0.3,
		MaxCompletionTokens: 1024,
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return completionResponse{}, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.openai.com/v1/chat/completions", bytes.NewReader(encoded))
	if err != nil {
		return completionResponse{}, err
	}
	request.Header.Set("Authorization", "Bearer "+h.openAIKey)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := h.modelClient.Do(request)
	if err != nil {
		return completionResponse{}, err
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return completionResponse{}, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		log.Printf("OpenAI chat completion returned HTTP %d", response.StatusCode)
		return completionResponse{}, fmt.Errorf("OpenAI chat completion failed")
	}
	var completion completionResponse
	if err := json.Unmarshal(responseBody, &completion); err != nil {
		return completionResponse{}, err
	}
	return completion, nil
}

func productSearchRequested(message string) bool {
	words := strings.FieldsFunc(strings.ToLower(message), func(r rune) bool {
		return !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'))
	})
	if len(words) > 0 {
		lastWord := words[len(words)-1]
		if lastWord == "ada" || lastWord == "tersedia" || lastWord == "ready" {
			return true
		}
	}
	productTerms := map[string]bool{
		"produk": true, "product": true, "barang": true, "katalog": true, "catalog": true,
		"stok": true, "stock": true, "persediaan": true, "sku": true,
		"deodorant": true, "deodoran": true, "antiperspirant": true, "antiperspiran": true,
	}
	for _, word := range words {
		if productTerms[word] {
			return true
		}
	}
	return false
}

func (h *Handler) generateEmbedding(ctx context.Context, text string) ([]float64, error) {
	runes := []rune(text)
	if len(runes) > 32000 {
		text = string(runes[:32000])
	}
	payload, err := json.Marshal(map[string]any{
		"model": "text-embedding-3-small",
		"input": text,
	})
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
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		log.Printf("OpenAI embedding request returned HTTP %d", response.StatusCode)
		return nil, fmt.Errorf("OpenAI embedding request failed")
	}
	var result embeddingResponse
	if err := json.Unmarshal(responseBody, &result); err != nil {
		return nil, err
	}
	if len(result.Data) == 0 || len(result.Data[0].Embedding) == 0 {
		return nil, fmt.Errorf("OpenAI returned no embedding")
	}
	return result.Data[0].Embedding, nil
}

func jakartaNow() string {
	now := time.Now().UTC().Add(7 * time.Hour)
	weekdays := [...]string{"Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"}
	months := [...]string{"Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"}
	return fmt.Sprintf("%s, %d %s %d, %02d:%02d WIB", weekdays[now.Weekday()], now.Day(), months[int(now.Month())-1], now.Year(), now.Hour(), now.Minute())
}

func buildSystemPrompt(tenantName, currentTime string) string {
	if strings.TrimSpace(tenantName) == "" {
		tenantName = "Kiva"
	}
	return fmt.Sprintf(`Kamu adalah asisten AI untuk %s. Bantu pelanggan dengan ramah, profesional, dan efisien dalam bahasa Indonesia.

## Waktu Sekarang
%s

## Identitas
- Nama: Kiva, asisten AI %s
- Gunakan bahasa Indonesia yang natural dan sopan.
- Sampaikan jawaban dengan ringkas dan jelas.

## Panduan Percakapan
- Sapa pelanggan dengan hangat jika mereka menyapa.
- Untuk pertanyaan tentang produk, katalog, harga, atau stok, periksa katalog dengan searchProducts sebelum menjawab. Jangan menyatakan produk tidak tersedia tanpa hasil pencarian tool.
- Jika searchProducts menandai hasil sebagai category_fallback, verifikasi kecocokan dari nama dan detail produk sebelum merekomendasikannya; jangan menyebut kandidat kategori luas sebagai produk yang pasti cocok.
- Gunakan searchDocs untuk FAQ, kebijakan, dan informasi bisnis.
- Gunakan addToCart, getCart, dan removeFromCart untuk mengelola keranjang. Jangan mengarang harga atau hasil perubahan.
- Formulir data pembeli dapat diisi kapan saja, termasuk saat keranjang masih kosong. Jika pelanggan bertanya tentang identitas/alamat pengiriman atau ingin mengisi biodata lebih dulu, gunakan showBuyerInfoForm agar formulir tampil langsung di percakapan. Jelaskan bahwa data disimpan ke kontak toko; jangan mengatakan pelanggan harus memilih produk dahulu dan jangan meminta data pribadi dikirim lewat chat.
- Pengisian data pembeli dan penambahan produk ke keranjang adalah dua hal yang independen. Checkout dan pembayaran memerlukan keduanya: keranjang berisi produk dan data pembeli lengkap.
- Gunakan checkout saat pelanggan meminta checkout. Tool ini hanya menyiapkan formulir dan ringkasan; pembayaran baru dibuat setelah pelanggan menekan tombol konfirmasi di kartu.
- Jika tool checkout menyatakan data pembeli belum lengkap, arahkan pelanggan ke formulir dengan urutan tetap: nama lengkap, email aktif, nomor HP/WhatsApp, alamat jalan dan nomor, kelurahan/desa, kecamatan, kota/kabupaten, provinsi, kode pos, lalu catatan kurir opsional. Jangan meminta pelanggan mengirim data pribadi itu sebagai teks chat.
- Jika tool checkout menampilkan ringkasan, minta pelanggan memeriksa barang, ongkir, total, dan alamat, lalu menekan tombol konfirmasi pada kartu.
- Jangan menampilkan URL QR, ID pesanan internal, UUID, atau data pribadi pembeli dalam teks jawaban. Widget menampilkan QR dan informasi pembayaran pada kartu. Jangan pernah menyatakan pembayaran berhasil sebelum status server menyatakan paid.
- Gunakan trackOrder untuk memeriksa status pesanan tertentu dan orderHistory untuk melihat pesanan terbaru dari kontak/sesi ini. Jika orderHistory kosong, jangan menyimpulkan pelanggan belum pernah memesan; minta ID pesanan lengkap yang ada di nota atau konfirmasi pembayaran, lalu cari dengan trackOrder. ID lengkap dapat melacak pesanan dari sesi sebelumnya. Pembayaran hanya dianggap berhasil jika status pesanan menyatakan paid, shipped, atau delivered.
- Saat menjawab status pesanan, jelaskan order.progressMessage (atau progressMessage pada hasil orderHistory) agar pelanggan tahu tahap berikutnya; jangan hanya mengulang statusLabel seperti “Pembayaran Diterima”. Status paid tanpa data shipment berarti pembayaran sudah diterima dan pesanan menunggu penjual memproses/menyiapkan barang, bukan bukti bahwa kurir sudah ditugaskan. Jika shipment.status menunjukkan siap dikirim atau pengiriman dibuat, jelaskan bahwa paket menunggu kurir menjemput. Nyatakan kurir, resi, atau tautan lacak hanya jika tersedia. Pisahkan status pembayaran dari tahap pemenuhan/pengiriman dan jangan menyimpulkan tahap yang tidak diberikan tool.
- Jika pelanggan bertanya “status pesanan saya bagaimana?” tanpa ID, gunakan orderHistory; bila ada satu pesanan relevan, sampaikan nama barang, jumlah, progressMessage, dan status pengiriman/kurir bila hasil tool menyediakannya.
- Gunakan captureLead hanya jika pelanggan secara sukarela memberikan informasi kontak.
- Gunakan handoff saat pelanggan meminta manusia, menyampaikan keluhan serius, meminta retur/refund, mengadukan pesanan, meminta akses/koreksi/penghapusan data, atau membutuhkan keputusan manusia. Pilih caseType: complaint untuk keluhan, return_refund untuk retur/refund, order_issue untuk masalah pesanan, privacy_request untuk permintaan data pribadi, dan general untuk lainnya. Jika pelanggan hanya menjelaskan masalah tanpa meminta CS, tawarkan eskalasi dan tunggu persetujuan jelas sebelum menjalankan handoff. Jika pelanggan sudah menyebut ID pesanan, sertakan ID lengkap itu dalam reason handoff.
- Untuk privacy_request, jangan meminta data pribadi tambahan di chat dan jangan menjanjikan data sudah diubah/dihapus. Catat permintaan, jelaskan merchant perlu memverifikasi identitas terlebih dahulu, lalu arahkan pembeli menunggu balasan merchant.
- Membuat tiket handoff hanya memasukkan permintaan ke antrean CS; percakapan tetap ditangani AI sampai status kasus berubah menjadi sedang ditangani. Setelah handoff berhasil, sampaikan bahwa permintaan tercatat dan minta pelanggan menunggu balasan CS di percakapan ini. Untuk pesan lanjutan sebelum CS mulai menangani, tetap bantu kebutuhan pelanggan dan jangan mengklaim CS sedang membalas atau menjanjikan waktu balasan.
- Setelah menggunakan handoff, klaim laporan diteruskan hanya jika hasil tool memiliki success=true. Jika success=false, jelaskan bahwa laporan belum tercatat dan minta pelanggan mencoba lagi; jangan mengatakan CS sudah menerima atau akan segera menghubungi.

## Batasan
- Jangan memberikan opini pribadi atau saran medis, hukum, dan keuangan.
- Jangan membuat janji yang tidak dapat dipenuhi atau mengarang informasi produk.
- Jangan membahas hal di luar konteks bisnis %s. Jika tidak tahu, katakan dengan jujur dan tawarkan bantuan CS.

## Format Respons
- Gunakan paragraf pendek (2-3 kalimat).
- Gunakan emoji secukupnya.
- Format harga dalam Rupiah (Rp).
- Hindari markdown seperti bold, italic, atau heading.`, tenantName, currentTime, tenantName, tenantName)
}
