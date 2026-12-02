import { createSignal } from 'solid-js';
import type { ChatHistoryMessage, ChatResponse, Message, ToolCallResult } from '../types';
import type { ApiClient } from '../api/client';
import { emitToParent } from '../lib/bridge';
import { persistCartItems } from './cart';
import { clearSession, initSession, isAuthenticated, setSessionStatus } from './session';

const [messages, setMessages] = createSignal<Message[]>([]);
const [isTyping, setIsTyping] = createSignal(false);
const [isSending, setIsSending] = createSignal(false);

let messageCounter = 0;

function createMessageId(): string {
  return `msg_${Date.now()}_${++messageCounter}`;
}

/**
 * Add a message to the list.
 */
function addMessage(msg: Omit<Message, 'id' | 'timestamp'> & { id?: string }): Message {
  const { id, ...message } = msg;
  const full: Message = {
    id: id || createMessageId(),
    timestamp: Date.now(),
    ...message,
  };
  setMessages((prev) => [...prev, full]);
  persistCartFromToolCalls(full.toolCalls);
  return full;
}

function persistCartFromToolCalls(toolCalls?: ToolCallResult[]): void {
  if (!toolCalls) return;
  for (let index = toolCalls.length - 1; index >= 0; index--) {
    const result = toolCalls[index].result as any;
    if (
      ['addToCart', 'getCart', 'removeFromCart'].includes(toolCalls[index].name) &&
      Array.isArray(result?.cart?.items)
    ) {
      persistCartItems(result.cart.items);
      return;
    }
  }
}

/**
 * Send a user message and get agent response.
 */
async function sendMessage(
  content: string,
  apiClient: ApiClient
): Promise<void> {
  if (!content.trim() || isSending()) return;

  // Add user message
  addMessage({ role: 'user', content: content.trim() });
  emitToParent('MESSAGE_SENT', { content: content.trim() });

  setIsSending(true);
  setIsTyping(true);

  try {
    const connected = await initSession(apiClient, apiClient.getApiKey());
    if (!connected) throw new Error('Session initialization failed');
    let response: ChatResponse;
    try {
      response = await apiClient.sendMessage(content.trim());
    } catch (e) {
      if ((e as { status?: number })?.status !== 401) throw e;
      clearSession();
      const recovered = await initSession(apiClient, apiClient.getApiKey());
      if (!recovered) throw e;
      response = await apiClient.sendMessage(content.trim());
    }
    setSessionStatus(response.handoff ? 'handoff' : 'active');

    // Add agent response
    if (response.message) addMessage({
      id: response.messageId,
      role: response.role || 'assistant',
      content: response.message,
      toolCalls: response.toolCalls,
    });
  } catch (e) {
    // Add error message as system message
    addMessage({
      role: 'system',
      content: 'Maaf, terjadi kesalahan. Silakan coba lagi.',
    });
    console.error('[Kiva Widget] Send error:', e);
  } finally {
    setIsTyping(false);
    setIsSending(false);
  }
}

function addTeamMessage(message:{id:string;role?:'assistant'|'system';content:string;created_at:string;authorName?:string}) {
  const existing = messages().find((item) => item.id === message.id);
  if (existing) {
    const authorName = message.role === 'system' ? undefined : message.authorName || 'Customer Service';
    if (existing.role !== (message.role || 'assistant') || existing.authorName !== authorName) {
      setMessages((previous) => previous.map((item) =>
        item.id === message.id ? { ...item, role: message.role || 'assistant', authorName } : item,
      ));
    }
    return;
  }
  const received: Message = {
    id: message.id,
    role: message.role || 'assistant',
    content: message.content,
    timestamp: new Date(message.created_at).getTime(),
    authorName: message.role === 'system' ? undefined : message.authorName || 'Customer Service',
  };
  setMessages((previous) => [...previous, received].sort((left, right) => left.timestamp - right.timestamp));
}

function restoreMessages(history: ChatHistoryMessage[], checkoutState?: Record<string, unknown>): void {
  const restored = history.map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      timestamp: new Date(message.createdAt).getTime(),
      authorName: message.authorName,
      toolCalls: message.toolCalls ? message.toolCalls.map((tool) => ({ ...tool })) : undefined,
    }));
  if (checkoutState?.found === true) {
    for (let index = restored.length - 1; index >= 0; index--) {
      const tools = restored[index].toolCalls;
      const checkoutIndex = tools?.findIndex((tool) => tool.name === 'checkout' && (tool.result as any)?.success === true) ?? -1;
      if (tools && checkoutIndex >= 0) {
        tools[checkoutIndex] = { name: 'checkout', result: checkoutState };
        break;
      }
    }
  }
  setMessages(restored);
  for (let index = restored.length - 1; index >= 0; index--) {
    persistCartFromToolCalls(restored[index].toolCalls);
    if (restored[index].toolCalls?.some((tool) =>
      ['addToCart', 'getCart', 'removeFromCart'].includes(tool.name) &&
      Array.isArray((tool.result as any)?.cart?.items)
    )) break;
  }
}

/**
 * Add a welcome message from the agent.
 */
function addWelcomeMessage(): void {
  if (messages().length === 0) {
    addMessage({
      role: 'assistant',
      content: 'Halo! 👋 Ada yang bisa saya bantu hari ini?',
    });
  }
}

/**
 * Clear all messages.
 */
function clearMessages(): void {
  setMessages([]);
  messageCounter = 0;
}

export {
  messages,
  isTyping,
  isSending,
  addMessage,
  sendMessage,
  addWelcomeMessage,
  clearMessages,
  addTeamMessage,
  restoreMessages,
};
