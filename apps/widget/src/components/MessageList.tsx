import { type Component, For, Show, createEffect, createSignal, onMount } from "solid-js";
import { messages, isTyping, isSending, sendMessage } from "../stores/messages";
import { getGlobalApiClient } from "../api/client";
import MessageBubble from "./MessageBubble";
import TypingIndicator from "./TypingIndicator";
import QuickReplies from "./QuickReplies";
import { emitLeadCaptured } from "../lib/bridge";

const MessageList: Component = () => {
  let containerRef: HTMLDivElement | undefined;
  let lastCapturedLeadId: string | null = null;
  const [buyerInfoSaved, setBuyerInfoSaved] = createSignal(false);

  // Auto-scroll to bottom on new messages or typing state change
  const scrollToBottom = () => {
    if (containerRef) {
      containerRef.scrollTop = containerRef.scrollHeight;
    }
  };

  createEffect(() => {
    // Track messages array and isTyping signal
    const msgs = messages();
    isTyping();
    // Scroll after DOM update
    requestAnimationFrame(scrollToBottom);

    const lastMsg = msgs[msgs.length - 1];
    if (
      lastMsg?.role === "assistant" &&
      lastMsg.toolCalls?.some((tool) => tool.name === "showBuyerInfoForm")
    ) {
      setBuyerInfoSaved(false);
    }
    if (lastMsg && lastMsg.role === "assistant" && lastMsg.toolCalls) {
      const capture = lastMsg.toolCalls.find(
        (t: any) => t.name === "captureLead",
      );
      if (capture && capture.result && (capture.result as any).contactId) {
        if (lastCapturedLeadId !== (capture.result as any).contactId) {
          lastCapturedLeadId = (capture.result as any).contactId;
          emitLeadCaptured(lastCapturedLeadId!);
        }
      }
    }
  });

  onMount(scrollToBottom);

  const handleQuickReply = (msg: string) => {
    const client = getGlobalApiClient();
    if (client) {
      sendMessage(msg, client);
    }
  };

  const getQuickReplies = (msg: any, index: number, total: number) => {
    if (index !== total - 1 || msg.role !== "assistant" || !msg.toolCalls)
      return null;

    const paidCheckout = msg.toolCalls.some(
      (t: any) => t.name === "checkout" && t.result?.status === "paid",
    );
    if (paidCheckout) {
      return [
        { label: "Cek pesanan", message: "Cek pesanan" },
        { label: "Belanja lagi", message: "Belanja lagi" },
      ];
    }

    // A checkout card owns the next action (enter buyer info, confirm, or pay).
    // Don't suggest unrelated product actions while the buyer is reviewing it.
    if (msg.toolCalls.some((t: any) => t.name === "checkout")) return null;

    if (msg.toolCalls.some((t: any) => t.name === "showBuyerInfoForm")) {
      return buyerInfoSaved()
        ? [{ label: "Cari produk", message: "Bantu saya mencari produk" }]
        : null;
    }

    // Agent turns may call searchProducts and then addToCart. Prefer the cart
    // state so the quick replies reflect what just happened.
    if (
      msg.toolCalls.some(
        (t: any) =>
          (t.name === "addToCart" || t.name === "getCart") &&
          t.result?.cart,
      )
    ) {
      return [
        { label: "Checkout QRIS", message: "Checkout pakai QRIS" },
        { label: "Lihat keranjang", message: "Lihat keranjang" },
        { label: "Lanjut belanja", message: "Lanjut belanja" },
      ];
    }

    if (msg.toolCalls.some((t: any) => t.name === "searchProducts")) {
      return [
        { label: "Lihat detail", message: "Lihat detail produk" },
        { label: "Tambah ke keranjang", message: "Tambah ke keranjang" },
        { label: "Cari yang lain", message: "Cari produk yang lain" },
      ];
    }

    return null;
  };

  return (
    <div
      class="kiva-messages"
      ref={containerRef}
      role="log"
      aria-label="Pesan percakapan"
      aria-live="polite"
      aria-relevant="additions text"
    >
      <Show when={messages().length <= 1}>
        <div class="kiva-welcome">
          <span class="kiva-welcome__eyebrow">TEMAN BELANJAMU</span>
          <h2>
            Halo, ada yang
            <br />
            bisa dibantu?
          </h2>
          <p>Temukan produk yang pas, tanyakan detail, atau cek pesananmu.</p>
        </div>
      </Show>
      <For each={messages()}>
        {(msg, i) => (
          <>
            <MessageBubble
              role={msg.role}
              content={msg.content}
              timestamp={msg.timestamp}
              authorName={msg.authorName}
              toolCalls={msg.toolCalls}
              onBuyerInfoSaved={() => setBuyerInfoSaved(true)}
            />
            <Show when={getQuickReplies(msg, i(), messages().length)}>
              <QuickReplies
                replies={getQuickReplies(msg, i(), messages().length)!}
                onSelect={handleQuickReply}
              />
            </Show>
          </>
        )}
      </For>
      <Show when={messages().length === 1}>
        <QuickReplies
          replies={[
            { label: "Cari produk", message: "Bantu saya mencari produk" },
            { label: "Cek pesanan", message: "Saya ingin mengecek pesanan" },
          ]}
          onSelect={handleQuickReply}
          disabled={isSending()}
        />
      </Show>
      <Show when={isTyping()}>
        <TypingIndicator />
      </Show>
    </div>
  );
};

export default MessageList;
