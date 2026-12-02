import type {
  SessionResponse,
  ChatResponse,
  ChatHistoryResponse,
} from "../types";
import { readWidgetStorage, writeWidgetStorage } from "../lib/widget-storage";

/**
 * Create an API client for the Kiva backend.
 * Injects Authorization and X-Fingerprint headers automatically.
 */
let globalClient: ApiClient | null = null;

async function readJsonResponse<T>(response: Response, path: string): Promise<T> {
  if (response.status === 204) return undefined as T;

  const body = await response.text();
  if (!body.trim()) {
    throw new Error(
      `API returned an empty response for ${path} (HTTP ${response.status}).`,
    );
  }

  try {
    return JSON.parse(body.replace(/^\uFEFF/, "")) as T;
  } catch {
    throw new Error(
      `API returned invalid JSON for ${path} (HTTP ${response.status}).`,
    );
  }
}

export function getGlobalApiClient() {
  return globalClient;
}

export function createApiClient(baseUrl: string) {
  let authToken: string | null = null;
  let fingerprint: string | null = null;
  let apiKey = "";
  let resumeToken = "";

  function setToken(token: string) {
    authToken = token;
  }

  function setFingerprint(fp: string) {
    fingerprint = fp;
  }

  function setApiKey(key: string) {
    apiKey = key;
  }

  function setResumeToken(token: string) {
    resumeToken = token;
  }

  function getToken(): string | null {
    return authToken;
  }

  function getApiKey(): string {
    return apiKey;
  }

  async function request<T>(
    path: string,
    options: RequestInit = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    };

    if (authToken) {
      headers["Authorization"] = `Bearer ${authToken}`;
    }

    if (fingerprint) {
      headers["X-Fingerprint"] = fingerprint;
    }

    const url = `${baseUrl.replace(/\/$/, "")}${path}`;
    const requestDescription = `${(options.method || "GET").toUpperCase()} ${path}`;

    let response = await fetch(url, { ...options, headers });

    // Handle 401 Unauthorized token refresh
    if (response.status === 401) {
      const currentFp = fingerprint;
      if (apiKey && currentFp && resumeToken) {
        try {
          // Re-call session
          const refreshRes = await fetch(
            `${baseUrl.replace(/\/$/, "")}/v1/session`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                apiKey,
                fingerprint: currentFp,
                resumeToken,
                resumeOnly: true,
              }),
            },
          );
          if (refreshRes.ok) {
            const data = await readJsonResponse<SessionResponse>(
              refreshRes,
              "/v1/session",
            );
            setToken(data.token);
            const state = {
              token: data.token,
              sessionId: data.sessionId,
              expiresAt: data.expiresAt,
              resumeToken: data.resumeToken || resumeToken,
              fingerprint: currentFp,
            };
            resumeToken = state.resumeToken;
            writeWidgetStorage("session", state);
            sessionStorage.setItem("kiva_session", JSON.stringify(state));

            // Update auth header for retry
            headers["Authorization"] = `Bearer ${data.token}`;
            response = await fetch(url, { ...options, headers });
          }
        } catch (e) {
          // Ignore, fallback to original error
        }
      }
    }

    if (!response.ok) {
      let body: unknown = {};
      try {
        body = await readJsonResponse<unknown>(response, requestDescription);
      } catch {
        // Keep the HTTP status as the primary error when an error body is not JSON.
      }
      const error = new Error(
        (body as any)?.message ||
          (body as any)?.error ||
          `API error: ${response.status}`,
      );
      (error as any).status = response.status;
      (error as any).body = body;
      throw error;
    }

    return readJsonResponse<T>(response, requestDescription);
  }

  /**
   * POST /v1/session — create a widget session.
   */
  async function createSession(
    apiKey: string,
    fp: string,
    existingResumeToken?: string,
    resumeOnly = false,
  ): Promise<SessionResponse> {
    setApiKey(apiKey);
    setResumeToken(existingResumeToken || "");
    setFingerprint(fp);
    const body: Record<string, string | boolean> = { apiKey, fingerprint: fp };
    if (existingResumeToken) body.resumeToken = existingResumeToken;
    if (resumeOnly) body.resumeOnly = true;
    const data = await request<SessionResponse>("/v1/session", {
      method: "POST",
      body: JSON.stringify(body),
    });
    setToken(data.token);
    setResumeToken(data.resumeToken || "");
    return data;
  }

  /**
   * POST /v1/chat — send a chat message (Phase 4).
   * Sends user message to the ReAct agent and returns the response.
   */
  async function sendMessage(content: string): Promise<ChatResponse> {
    return request<ChatResponse>("/v1/chat", {
      method: "POST",
      body: JSON.stringify({ message: content }),
    });
  }

  /**
   * GET /v1/chat/history — restore persisted messages for this widget session.
   */
  async function loadHistory(): Promise<ChatHistoryResponse> {
    return request<ChatHistoryResponse>("/v1/chat/history");
  }

  async function loadCheckoutState(): Promise<Record<string, unknown>> {
    return request<Record<string, unknown>>("/v1/checkout/state");
  }

  async function renewSession(): Promise<SessionResponse> {
    const data = await request<SessionResponse>("/v1/session/renew", { method: "POST" });
    setToken(data.token);
    setResumeToken(data.resumeToken || "");
    const existing = readWidgetStorage<Record<string, unknown>>("session") || {};
    writeWidgetStorage("session", {
      ...existing,
      token: data.token,
      sessionId: data.sessionId,
      expiresAt: data.expiresAt,
      resumeToken: data.resumeToken,
    });
    return data;
  }

  const client = {
    setToken,
    setFingerprint,
    setApiKey,
    setResumeToken,
    getToken,
    getApiKey,
    createSession,
    sendMessage,
    loadHistory,
    loadCheckoutState,
    renewSession,
    request,
  };
  globalClient = client;
  return client;
}

export type ApiClient = ReturnType<typeof createApiClient>;
