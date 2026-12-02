/** Embeds the isolated widget. Closed frames occupy only the launcher area. */
(function () {
  const host = window as Window & { __KIVA_LOADED__?: boolean };
  if (host.__KIVA_LOADED__) return;
  const currentScript = document.currentScript as HTMLScriptElement | null;
  const script =
    currentScript ||
    Array.from(document.scripts)
      .reverse()
      .find((item) => item.src.includes("loader"));
  const apiKey = script?.getAttribute("data-api-key");
  if (!script || !apiKey) {
    console.error("[Kiva Widget] Missing loader script or data-api-key");
    return;
  }
  host.__KIVA_LOADED__ = true;
  const position =
    script.getAttribute("data-launcher-position") === "bottom-left"
      ? "bottom-left"
      : "bottom-right";
  const primaryColor = script.getAttribute("data-primary-color") || "#e94362";
  const apiBaseUrl = script.getAttribute("data-api-base-url") || "";
  const widgetUrl = new URL("./index.html", script.src);
  const params = new URLSearchParams({
    apiKey,
    position,
    color: primaryColor,
    hostOrigin: window.location.origin,
    ...(apiBaseUrl ? { apiBaseUrl } : {}),
  });
  widgetUrl.search = params.toString();
  const iframe = document.createElement("iframe");
  iframe.id = "kiva-widget-frame";
  iframe.src = widgetUrl.href;
  iframe.setAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads",
  );
  iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
  iframe.setAttribute("title", "Percakapan Kiva");
  Object.assign(iframe.style, {
    position: "fixed",
    bottom: "0",
    [position === "bottom-left" ? "left" : "right"]: "0",
    width: "96px",
    height: "96px",
    maxWidth: "100vw",
    maxHeight: "100dvh",
    border: "none",
    zIndex: "99999",
    colorScheme: "normal",
    background: "transparent",
  });
  window.addEventListener("message", (event) => {
    if (
      event.source !== iframe.contentWindow ||
      event.origin !== widgetUrl.origin ||
      event.data?.type !== "WIDGET_EVENT"
    )
      return;
    if (event.data.event === "CHAT_OPENED") {
      iframe.style.width = "420px";
      iframe.style.height = "680px";
    } else if (event.data.event === "CHAT_CLOSED") {
      iframe.style.width = "96px";
      iframe.style.height = "96px";
    }
  });
  const inject = () => document.body.appendChild(iframe);
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", inject, { once: true });
  else inject();
})();
