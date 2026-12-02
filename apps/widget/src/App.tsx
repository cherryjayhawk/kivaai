import { type Component, createSignal, onMount, Show } from "solid-js";
import type { WidgetConfig } from "./types";
import { createApiClient, type ApiClient } from "./api/client";
import { initSession, sessionId } from "./stores/session";
import { addMessage, addWelcomeMessage, messages, restoreMessages } from "./stores/messages";
import { configureWidgetStorage, readWidgetStorage } from "./lib/widget-storage";
import { hydrateCartFromStorage, persistCartItems, type CartItem } from "./stores/cart";
import { hasCompleteBuyerInfo, readBuyerInfoSnapshot } from "./stores/buyer-info";
import type { SessionState } from "./types";
import { emitToParent } from "./lib/bridge";
import Launcher from "./components/Launcher";
import ChatWindow from "./components/ChatWindow";
import DemoGuide from "./components/DemoGuide";

interface AppProps {
  config: WidgetConfig;
  standalone?: boolean;
}

const App: Component<AppProps> = (props) => {
  const [isOpen, setIsOpen] = createSignal(false);
  const client = createApiClient(props.config.apiBaseUrl);
  client.setApiKey(props.config.apiKey);
  const [apiClient] = createSignal<ApiClient>(client);

  onMount(async () => {
    configureWidgetStorage(props.config.apiKey, props.config.hostOrigin);
    const storedCart = hydrateCartFromStorage();
    const storedBuyer = readBuyerInfoSnapshot();
    const priorSession = readWidgetStorage<SessionState>("session")?.sessionId || null;
    // Do not create a database conversation just because the widget was opened.
    // Existing sessions still resume and restore as before.
    const connected = priorSession
      ? await initSession(apiClient(), props.config.apiKey, false)
      : true;
    let historyRestored = !priorSession;
    if (connected && priorSession) {
      const activeSession = sessionId();
      if (priorSession && activeSession && priorSession !== activeSession && storedCart?.items.length) {
        for (const item of storedCart.items) {
          if (!item.sku) continue;
          try {
            await apiClient().request("/v1/cart", {
              method: "PATCH",
              body: JSON.stringify({ sku: item.sku, quantity: item.quantity }),
            });
          } catch {
            // The server validates stock and price again; keep the local cart if sync fails.
          }
        }
      }
      if (priorSession && activeSession && priorSession !== activeSession && storedBuyer?.serverSaved && hasCompleteBuyerInfo(storedBuyer.buyer)) {
        try {
          await apiClient().request("/v1/buyer-info", {
            method: "POST",
            body: JSON.stringify(storedBuyer.buyer),
          });
        } catch {
          // The browser copy remains available for the buyer to retry saving.
        }
      }
      try {
        const [history, checkoutState] = await Promise.all([
          apiClient().loadHistory(),
          apiClient().loadCheckoutState().catch(() => ({ found: false })),
        ]);
        restoreMessages(history.messages, checkoutState);
        historyRestored = true;
      } catch (error) {
        console.warn("[Kiva Widget] Chat history could not be restored:", error);
        if (messages().length === 0) {
          addMessage({
            role: "system",
            content: "Riwayat percakapan belum dapat dimuat. Percakapan lama belum tentu hilang; coba muat ulang sebentar lagi.",
          });
        }
      }
      try {
        const serverCart = await apiClient().request<{ cart: { items: CartItem[] } }>("/v1/cart");
        persistCartItems(serverCart.cart.items, activeSession);
      } catch {
        if (storedCart) persistCartItems(storedCart.items, activeSession);
      }
    }
    if (messages().length === 0 && (!connected || historyRestored)) addWelcomeMessage();
    emitToParent("WIDGET_READY");
  });

  const toggleChat = () => {
    const next = !isOpen();
    setIsOpen(next);
    emitToParent(next ? "CHAT_OPENED" : "CHAT_CLOSED");
    if (!next)
      requestAnimationFrame(() =>
        document.querySelector<HTMLButtonElement>(".kiva-launcher")?.focus(),
      );
  };

  const openChat = () => {
    if (isOpen()) return;
    setIsOpen(true);
    emitToParent("CHAT_OPENED");
  };

  return (
    <>
      {props.standalone && <DemoGuide apiConfigured={true} onLaunch={openChat} />}
      <div
        class="kiva-widget"
        classList={{ "kiva-widget--embedded": window.parent !== window }}
        style={{ "--kiva-primary": props.config.primaryColor }}
      >
        <Show when={isOpen()}>
          <ChatWindow
            position={props.config.position}
            apiClient={apiClient()}
            onClose={toggleChat}
            onRetry={() => {
              void initSession(apiClient(), props.config.apiKey);
            }}
          />
        </Show>

        <Launcher
          isOpen={isOpen()}
          position={props.config.position}
          primaryColor={props.config.primaryColor}
          onClick={toggleChat}
        />
      </div>
    </>
  );
};

export default App;
