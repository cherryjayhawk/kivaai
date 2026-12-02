/** Widget configuration parsed from URL params or data-* attributes */
export interface WidgetConfig {
  apiKey: string;
  apiBaseUrl: string;
  /** Origin of the merchant page embedding this widget. */
  hostOrigin?: string;
  position: 'bottom-right' | 'bottom-left';
  primaryColor: string;
}

/** Chat message */
export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  authorName?: string;
  toolCalls?: ToolCallResult[];
}

/** Tool call result from agent */
export interface ToolCallResult {
  name: string;
  result: unknown;
}

/** Session state stored in browser storage for conversation recovery. */
export interface SessionState {
  token: string;
  sessionId: string;
  expiresAt: string;
  resumeToken?: string;
  fingerprint?: string;
  merchantProfile?: MerchantProfile;
}

export interface MerchantProfile {
  name: string;
  privacyPolicyUrl?: string;
  supportEmail?: string;
  supportPhone?: string;
}

/** Bridge event sent to parent window */
export interface BridgeEvent {
  type: 'WIDGET_EVENT';
  event: BridgeEventName;
  payload?: Record<string, unknown>;
}

export type BridgeEventName =
  | 'WIDGET_READY'
  | 'WIDGET_OPENED'
  | 'WIDGET_CLOSED'
  | 'SESSION_CREATED'
  | 'MESSAGE_SENT';

/** API response from POST /v1/session */
export interface SessionResponse {
  token: string;
  sessionId: string;
  expiresAt: string;
  resumeToken?: string;
  merchantProfile?: MerchantProfile;
}

/** API response from POST /v1/chat (Phase 4 placeholder) */
export interface ChatResponse {
  message: string;
  messageId?: string;
  role?: 'assistant' | 'system';
  toolCalls?: ToolCallResult[];
  sessionId: string;
  handoff?: boolean;
}

/** Persisted messages restored when the widget session is reopened. */
export interface ChatHistoryMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
  authorName?: string;
  toolCalls?: ToolCallResult[] | null;
}

export interface ChatHistoryResponse {
  messages: ChatHistoryMessage[];
}
