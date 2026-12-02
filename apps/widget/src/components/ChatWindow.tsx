import { type Component, Show, onMount, onCleanup } from "solid-js";
import {
  isAuthenticated,
  sessionError,
  isInitializing,
  sessionStatus,
  setSessionStatus,
} from "../stores/session";
import { sendMessage as sendMsg, addTeamMessage } from "../stores/messages";
import type { ApiClient } from "../api/client";
import MessageList from "./MessageList";
import MessageInput from "./MessageInput";
import ChatHeader from "./ChatHeader";
interface ChatWindowProps {
  position: "bottom-right" | "bottom-left";
  apiClient: ApiClient;
  onClose: () => void;
  onRetry: () => void;
}
const ChatWindow: Component<ChatWindowProps> = (props) => {
  let panel: HTMLElement | undefined;
  let stopped=false; let timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{
    try{if(isAuthenticated()){
      const data=await props.apiClient.request<{
        messages:{id:string;role?:'assistant'|'system';content:string;created_at:string;authorName?:string}[];
        botPaused?:boolean;
      }>('/v1/chat/team-messages');
      if(!stopped){
        data.messages.forEach(addTeamMessage);
        setSessionStatus(data.botPaused?'handoff':'active');
      }
    }}catch{/* Retry transient errors while the chat is open. */}
    finally{if(!stopped)timer=setTimeout(poll,3000);}
  };
  onMount(()=>void poll());
  onCleanup(()=>{stopped=true;clearTimeout(timer);});
  onMount(() =>
    panel?.querySelector<HTMLButtonElement>(".kiva-chat__close")?.focus(),
  );
  return (
    <section
      ref={panel}
      id="kiva-chat-window"
      role="region"
      aria-label="Percakapan dengan Kiva"
      class={`kiva-chat kiva-chat--${props.position === "bottom-left" ? "left" : "right"}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") props.onClose();
      }}
    >
      <ChatHeader
        status={
          isInitializing()
            ? "connecting"
            : sessionError()
              ? "offline"
              : sessionStatus() === "handoff"
                ? "handoff"
                : "ready"
        }
        onClose={props.onClose}
      />
      <Show
        when={!sessionError()}
        fallback={
          <div class="kiva-error" role="alert">
            <span class="kiva-error__icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
              >
                <path d="M4 9a13 13 0 0 1 16 0M7 12a8 8 0 0 1 10 0M10 15a3 3 0 0 1 4 0M12 19h.01M3 3l18 18" />
              </svg>
            </span>
            <h2>Belum bisa terhubung</h2>
            <p class="kiva-error__text">
              Kami belum dapat membuka percakapan. Periksa koneksi internetmu,
              lalu coba sekali lagi.
            </p>
            <button
              type="button"
              class="kiva-error__retry"
              onClick={props.onRetry}
            >
              Coba lagi <span aria-hidden="true">↗</span>
            </button>
          </div>
        }
      >
        <MessageList />
      </Show>
      <Show when={!sessionError()}>
        <MessageInput
          onSend={(content) => sendMsg(content, props.apiClient)}
        />
      </Show>
      <footer class="kiva-chat__footer">
        <span aria-hidden="true">✦</span> Didukung oleh{" "}
        <a href="https://kiva.id" target="_blank" rel="noopener noreferrer">
          kiva.
        </a>
      </footer>
    </section>
  );
};
export default ChatWindow;
