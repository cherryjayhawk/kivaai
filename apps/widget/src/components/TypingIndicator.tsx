import type { Component } from 'solid-js';

const TypingIndicator: Component = () => {
  return (
    <div class="kiva-typing">
      <div class="kiva-typing__dot" />
      <div class="kiva-typing__dot" />
      <div class="kiva-typing__dot" />
    </div>
  );
};

export default TypingIndicator;
