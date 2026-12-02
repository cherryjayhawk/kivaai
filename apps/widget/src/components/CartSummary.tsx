import { Component, For, Show, createSignal, createEffect } from "solid-js";
import { getGlobalApiClient } from "../api/client";
import { persistCartItems, type CartItem } from "../stores/cart";

export interface CartSummaryItem {
  id?: string;
  sku?: string;
  name: string;
  quantity: number;
  price: number;
  subtotal: number;
}

interface CartSummaryProps {
  items: CartSummaryItem[];
  total?: number;
}

const CartSummary: Component<CartSummaryProps> = (props) => {
  // Use a local state for optimistic UI updates
  const [items, setItems] = createSignal<CartSummaryItem[]>(props.items || []);
  const [updating, setUpdating] = createSignal(false);
  const [error, setError] = createSignal("");

  createEffect(() => {
    setItems(props.items || []);
  });

  const formatIdr = (val: number) =>
    new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      minimumFractionDigits: 0,
    }).format(val);

  const calculateTotal = () =>
    items().reduce((sum, item) => sum + item.price * item.quantity, 0);

  const updateQuantity = async (index: number, newQuantity: number) => {
    if (newQuantity < 0 || updating()) return;
    const targetItem = items()[index];
    const client = getGlobalApiClient();
    if (!client || !targetItem?.sku) {
      setError("Minta keranjang terbaru melalui chat.");
      return;
    }
    setUpdating(true);
    setError("");

    // Optimistic update
    const previousItems = items();
    const newItems = [...previousItems];
    if (newQuantity === 0) {
      newItems.splice(index, 1);
    } else {
      newItems[index] = {
        ...newItems[index],
        quantity: newQuantity,
        subtotal: newItems[index].price * newQuantity,
      };
    }
    setItems(newItems);

    if (client) {
      try {
        const response = await client.request<{
          cart: { items: CartItem[] };
        }>("/v1/cart", {
          method: "PATCH",
          body: JSON.stringify({
            sku: targetItem.sku,
            quantity: newQuantity,
          }),
        });
        setItems(response.cart.items);
        persistCartItems(response.cart.items);
      } catch (e) {
        console.error("Failed to update cart", e);
        // Revert optimistic update
        setItems(previousItems);
        setError(
          e instanceof Error ? e.message : "Gagal memperbarui keranjang.",
        );
      } finally {
        setUpdating(false);
      }
    }
  };

  return (
    <div class="kiva-cart-summary">
      <div class="kiva-cart-summary__items">
        <For each={items()}>
          {(item, index) => (
            <div class="kiva-cart-item">
              <div class="kiva-cart-item__info">
                <div class="kiva-cart-item__name">{item.name}</div>
                <div class="kiva-cart-item__price">{formatIdr(item.price)}</div>
              </div>
              <div class="kiva-cart-item__controls">
                <button
                  onClick={() => updateQuantity(index(), item.quantity - 1)}
                  disabled={updating()}
                  aria-label={
                    item.quantity === 1
                      ? `Hapus ${item.name} dari keranjang`
                      : `Kurangi ${item.name}`
                  }
                  title={
                    item.quantity === 1
                      ? `Hapus ${item.name} dari keranjang`
                      : `Kurangi ${item.name}`
                  }
                >
                  -
                </button>
                <span>{item.quantity}</span>
                <button
                  onClick={() => updateQuantity(index(), item.quantity + 1)}
                  disabled={updating()}
                  aria-label={`Tambah ${item.name}`}
                >
                  +
                </button>
              </div>
            </div>
          )}
        </For>
      </div>
      <div class="kiva-cart-summary__footer">
        <span class="kiva-cart-summary__total-label">Total</span>
        <span class="kiva-cart-summary__total-value">
          {formatIdr(calculateTotal())}
        </span>
      </div>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
    </div>
  );
};

export default CartSummary;
