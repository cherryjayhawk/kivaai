import type { Component } from "solid-js";
interface ChatHeaderProps {
  status: "connecting" | "offline" | "handoff" | "ready";
  onClose: () => void;
}
const ChatHeader: Component<ChatHeaderProps> = (props) => (
  <header class="kiva-chat__header">
    <span class="kiva-chat__avatar" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linejoin="round"
      >
        <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" />
        <path d="m20 2 .6 1.4L22 4l-1.4.6L20 6l-.6-1.4L18 4l1.4-.6L20 2Z" />
      </svg>
    </span>
    <div class="kiva-chat__header-info">
      <div class="kiva-chat__heading">
        <span class="kiva-chat__title">
          Kiva<span>.</span>
        </span>
        <span class="kiva-chat__ai-label">Asisten AI</span>
      </div>
      <span class="kiva-chat__subtitle" role="status">
        <span class="kiva-status-dot" data-status={props.status} />
        {props.status === "connecting"
          ? "Menghubungkan…"
          : props.status === "offline"
            ? "Koneksi terputus"
            : props.status === "handoff"
              ? "Sedang ditangani CS"
              : "Siap membantu belanjamu"}
      </span>
    </div>
    <button
      type="button"
      class="kiva-chat__close"
      onClick={props.onClose}
      aria-label="Tutup chat"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
      >
        <path d="m6 6 12 12M18 6 6 18" />
      </svg>
    </button>
  </header>
);
export default ChatHeader;
