import { createSignal } from 'solid-js';
import { sessionId } from './session';
import { readWidgetStorage, writeWidgetStorage } from '../lib/widget-storage';

export interface CartItem {
  name: string;
  sku: string;
  quantity: number;
  price: number;
  subtotal: number;
  image?: string;
}

export interface CartResponse {
  items: CartItem[];
  // Include other relevant fields if any
}

export interface CartSnapshot {
  sessionId: string | null;
  items: CartItem[];
  updatedAt: number;
}

const [cartItems, setCartItems] = createSignal<CartItem[]>([]);

const cartTotal = () => cartItems().reduce((sum, item) => sum + item.subtotal, 0);
const cartItemCount = () => cartItems().reduce((count, item) => count + item.quantity, 0);

const setCartFromResponse = (response: CartResponse) => {
  persistCartItems(response.items || []);
};

function persistCartItems(items: CartItem[], ownerSessionId = sessionId()) {
  const next = items || [];
  setCartItems(next);
  writeWidgetStorage('cart', { sessionId: ownerSessionId, items: next, updatedAt: Date.now() } satisfies CartSnapshot);
}

function hydrateCartFromStorage(): CartSnapshot | null {
  const snapshot = readWidgetStorage<CartSnapshot>('cart');
  if (snapshot && Array.isArray(snapshot.items)) setCartItems(snapshot.items);
  return snapshot;
}

const clearCart = () => {
  persistCartItems([]);
};

export { cartItems, cartTotal, cartItemCount, setCartFromResponse, persistCartItems, hydrateCartFromStorage, clearCart };
