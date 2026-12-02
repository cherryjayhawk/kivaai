import { type Component, createSignal } from "solid-js";
import { isSending } from "../stores/messages";

interface MessageInputProps {
  onSend: (content: string) => void;
}

const MessageInput: Component<MessageInputProps> = (props) => {
  const [text, setText] = createSignal("");
  let textareaRef: HTMLTextAreaElement | undefined;

  const handleSend = () => {
    const value = text().trim();
    if (!value || isSending()) return;
    props.onSend(value);
    setText("");
    // Reset textarea height
    if (textareaRef) {
      textareaRef.style.height = "auto";
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleInput = (e: Event) => {
    const target = e.target as HTMLTextAreaElement;
    setText(target.value);

    // Auto-resize textarea
    target.style.height = "auto";
    target.style.height = Math.min(target.scrollHeight, 120) + "px";
  };

  return (
    <div class="kiva-composer">
      <div class="kiva-input">
        <textarea
          ref={textareaRef}
          class="kiva-input__field"
          placeholder="Tanyakan sesuatu…"
          aria-label="Pesan untuk Kiva"
          value={text()}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          rows={1}
          disabled={isSending()}
        />
        <button
          class="kiva-input__send"
          onClick={handleSend}
          disabled={isSending() || !text().trim()}
          aria-label="Kirim pesan"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <line x1="22" y1="2" x2="11" y2="13" />
            <polygon points="22 2 15 22 11 13 2 9 22 2" />
          </svg>
        </button>
      </div>
      <p class="kiva-composer__hint">
        Kiva menggunakan AI. Periksa kembali informasi penting.
      </p>
    </div>
  );
};

export default MessageInput;
