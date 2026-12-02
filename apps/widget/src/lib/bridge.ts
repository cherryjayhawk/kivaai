import type { BridgeEventName } from '../types';

/**
 * Emit a structured event to the parent window.
 * Used for host page integration (analytics, CRM triggers, etc.)
 */
export function emitToParent(
  event: string,
  payload?: Record<string, unknown>
): void {
  if (window.parent === window) return; // Not in iframe

  window.parent.postMessage(
    {
      type: 'WIDGET_EVENT',
      event,
      payload: payload ?? {},
    },
    '*'
  );
}

export function emitLeadCaptured(contactId: string) {
  emitToParent('LEAD_CAPTURED', { contactId });
}

export function emitOrderCompleted(orderId: string, amount: number) {
  emitToParent('ORDER_COMPLETED', { orderId, amount });
}

/**
 * Listen for commands from the parent window.
 * Future use: programmatic open/close, theme changes.
 */
export function listenFromParent(
  handler: (event: string, payload: unknown) => void
): () => void {
  function onMessage(e: MessageEvent) {
    if (!e.data || e.data.type !== 'WIDGET_COMMAND') return;
    handler(e.data.command, e.data.payload);
  }

  window.addEventListener('message', onMessage);
  return () => window.removeEventListener('message', onMessage);
}
