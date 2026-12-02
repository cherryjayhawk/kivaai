import { Component, Show } from "solid-js";
import { sendMessage } from "../stores/messages";
import { getGlobalApiClient } from "../api/client";

export interface ProductCardProps {
  product: {
    id: string;
    name: string;
    price: number;
    compareAtPrice?: number | null;
    compare_at_price?: number;
    image?: string | null;
    images?: string[];
    stockQuantity?: number;
    stock_quantity?: number;
    inStock?: boolean;
    category?: string;
  };
  onAddToCart?: (productId: string) => void;
}

const ProductCard: Component<ProductCardProps> = (props) => {
  const stockQuantity = () =>
    props.product.stockQuantity ?? props.product.stock_quantity;
  const isInStock = () => {
    const quantity = stockQuantity();
    return quantity !== undefined ? quantity > 0 : props.product.inStock ?? false;
  };
  const imageUrl = () => props.product.image || props.product.images?.[0];
  const compareAtPrice = () =>
    props.product.compareAtPrice ?? props.product.compare_at_price;

  const formatIdr = (val: number) =>
    new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      minimumFractionDigits: 0,
    }).format(val);

  const handleAdd = () => {
    if (props.onAddToCart) {
      props.onAddToCart(props.product.id);
    } else {
      const client = getGlobalApiClient();
      if (client)
        void sendMessage(`Tambah ${props.product.name} ke keranjang`, client);
    }
  };

  return (
    <div class="kiva-product-card">
      <Show
        when={imageUrl()}
        fallback={
          <div class="kiva-product-card__placeholder" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
            >
              <path d="m12 3 9 5v8l-9 5-9-5V8l9-5ZM3 8l9 5 9-5M12 13v8M7 5.8l9 5" />
            </svg>
          </div>
        }
      >
        <img
          class="kiva-product-card__image"
          src={imageUrl()!}
          alt={props.product.name}
          loading="lazy"
        />
      </Show>

      <div class="kiva-product-card__content">
        <h3 class="kiva-product-card__name">{props.product.name}</h3>

        <div class="kiva-product-card__pricing">
          <span class="kiva-product-card__price">
            {formatIdr(props.product.price)}
          </span>
          <Show when={compareAtPrice()}>
            <span class="kiva-product-card__compare-price">
              {formatIdr(compareAtPrice()!)}
            </span>
          </Show>
        </div>

        <div
          class="kiva-product-card__stock-badge"
          data-empty={!isInStock()}
        >
          <span>
            {isInStock()
              ? stockQuantity() !== undefined
                ? `Tersedia (${stockQuantity()})`
                : "Tersedia"
              : "Habis"}
          </span>
        </div>

        <button
          class="kiva-product-card__add-btn"
          onClick={handleAdd}
          disabled={!isInStock()}
        >
          Tambah ke Keranjang
        </button>
      </div>
    </div>
  );
};

export default ProductCard;
