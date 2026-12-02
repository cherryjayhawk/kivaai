import { Component, For } from "solid-js";

interface QuickRepliesProps {
  replies: { label: string; message: string }[];
  onSelect: (message: string) => void;
  disabled?: boolean;
}

const QuickReplies: Component<QuickRepliesProps> = (props) => {
  return (
    <div class="kiva-quick-replies">
      <For each={props.replies}>
        {(reply) => (
          <button
            class="kiva-quick-reply-btn"
            disabled={props.disabled}
            onClick={() => props.onSelect(reply.message)}
          >
            {reply.label}
          </button>
        )}
      </For>
    </div>
  );
};

export default QuickReplies;
