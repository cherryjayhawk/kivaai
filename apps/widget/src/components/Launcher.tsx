import type { Component } from "solid-js";

interface LauncherProps {
  isOpen: boolean;
  position: "bottom-right" | "bottom-left";
  primaryColor: string;
  onClick: () => void;
}

const Launcher: Component<LauncherProps> = (props) => {
  return (
    <button
      class={`kiva-launcher kiva-launcher--${props.position === "bottom-left" ? "left" : "right"} ${
        props.isOpen ? "kiva-launcher--open" : "kiva-launcher--closed"
      }`}
      style={`background-color: ${props.primaryColor}`}
      onClick={props.onClick}
      aria-expanded={props.isOpen}
      aria-controls="kiva-chat-window"
      aria-label={props.isOpen ? "Tutup chat" : "Buka chat"}
    >
      {/* Chat icon */}
      <svg
        class="kiva-icon-chat"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      {/* Close icon */}
      <svg
        class="kiva-icon-close"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    </button>
  );
};

export default Launcher;
