import type { Component } from "solid-js";
import { Show, For } from "solid-js";
import CartSummary from "./CartSummary";
import BuyerCheckoutCard from "./BuyerCheckoutCard";
import BuyerInfoCard from "./BuyerInfoCard";
import QRISDisplay from "./QRISDisplay";
import ProductCard from "./ProductCard";

function productsNotAddedToCart(products: any[], toolCalls?: any[]) {
  const cartTool = toolCalls?.find(
    (candidate) =>
      candidate.name === "addToCart" &&
      candidate.result?.success &&
      candidate.result?.cart?.items,
  );
  const cartItems = cartTool?.result.cart.items || [];
  return products.filter((product) => {
    const productKey = product.id || product.product_id;
    return !cartItems.some(
      (item: any) =>
        (productKey &&
          (item.id === productKey || item.product_id === productKey)) ||
        (product.sku && item.sku === product.sku),
    );
  });
}

interface MessageBubbleProps {
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  authorName?: string;
  toolCalls?: any[];
  onBuyerInfoSaved?: () => void;
}

/**
 * Lightweight markdown-to-HTML for chat bubbles.
 * Supports: **bold**, *italic*, `code`, [links](url), \n line breaks, and lists.
 */
function renderMarkdown(text: string): string {
  if (!text) return "";

  let html = text
    // Escape HTML
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    // Bold: **text** or __text__
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/__(.+?)__/g, "<strong>$1</strong>")
    // Italic: *text* or _text_ (but not inside words with underscores)
    .replace(/(?<!\w)\*(.+?)\*(?!\w)/g, "<em>$1</em>")
    .replace(/(?<!\w)_(.+?)_(?!\w)/g, "<em>$1</em>")
    // Inline code: `code`
    .replace(/`([^`]+)`/g, '<code class="kiva-inline-code">$1</code>')
    // Links: [text](url)
    .replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer" class="kiva-link">$1</a>',
    )
    // Unordered list items: - item or * item (at start of line)
    .replace(/^[\-\*]\s+(.+)$/gm, "<li>$1</li>")
    // Ordered list items: 1. item
    .replace(/^\d+\.\s+(.+)$/gm, "<li>$1</li>")
    // Wrap consecutive <li> in <ul>
    .replace(/((?:<li>.*<\/li>\n?)+)/g, '<ul class="kiva-list">$1</ul>')
    // Line breaks (double newline = paragraph break, single = <br>)
    .replace(/\n\n/g, "</p><p>")
    .replace(/\n/g, "<br>");

  // Wrap in paragraph
  html = `<p>${html}</p>`;
  // Clean empty paragraphs
  html = html.replace(/<p><\/p>/g, "");

  return html;
}

const MessageBubble: Component<MessageBubbleProps> = (props) => {
  const formatTime = (ts: number) => {
    const d = new Date(ts);
    return d.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <div class={`kiva-bubble kiva-bubble--${props.role}`}>
      <Show when={props.authorName}>
        <div class="kiva-bubble__author">{props.authorName} (CS):</div>
      </Show>
      <Show when={props.content}>
        <div
          class="kiva-bubble__content"
          innerHTML={renderMarkdown(props.content)}
        />
      </Show>

      <Show when={props.toolCalls && props.toolCalls.length > 0}>
        <div class="kiva-bubble__tools">
          <For each={props.toolCalls}>
            {(tool) => {
              const result = tool.result || {};
              return (
                <>
                  <Show when={result.cart && (tool.name === "addToCart" || tool.name === "getCart")}>
                    <CartSummary
                      items={result.cart.items || []}
                      total={result.cart.total}
                    />
                  </Show>
                  <Show when={tool.name === "showBuyerInfoForm" && result.success === true}>
                    <div class="kiva-bubble__buyer-form">
                      <BuyerInfoCard onSaved={props.onBuyerInfoSaved} />
                    </div>
                  </Show>
                  <Show
                    when={
                      tool.name === "checkout" &&
                      result.success &&
                      typeof result.requiresBuyerInfo === "boolean"
                    }
                  >
                    <BuyerCheckoutCard preview={result} />
                  </Show>
                  <Show
                    when={
                      tool.name === "checkout" &&
                      result.success &&
                      result.orderId
                    }
                  >
                    <QRISDisplay
                      qrUrl={result.qrUrl || ""}
                      amount={result.amount || 0}
                      orderId={result.orderId || ""}
                      status={result.status || "pending"}
                      expiresAt={result.expiresAt}
                      items={result.items || []}
                      shippingFee={result.shippingFee || 0}
                      receiptEmailStatus={result.receiptEmailStatus}
                      receiptEmail={result.receiptEmail}
                    />
                  </Show>
                  <Show
                    when={
                      result.products &&
                      Array.isArray(result.products) &&
                      productsNotAddedToCart(result.products, props.toolCalls).length > 0
                    }
                  >
                    <div class="kiva-bubble__products">
                      <For each={productsNotAddedToCart(result.products, props.toolCalls)}>
                        {(product) => <ProductCard product={product} />}
                      </For>
                    </div>
                  </Show>
                </>
              );
            }}
          </For>
        </div>
      </Show>

      {props.role !== "system" && (
        <span class="kiva-bubble__time">{formatTime(props.timestamp)}</span>
      )}
    </div>
  );
};

export default MessageBubble;
