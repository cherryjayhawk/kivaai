/* @refresh reload */
import { render } from "solid-js/web";
import type { WidgetConfig } from "./types";
import App from "./App";
import DemoGuide from "./components/DemoGuide";
import "./styles.css";

/**
 * Parse widget configuration from URL params.
 * When loaded as an iframe, the loader script passes config as query params.
 */
function parseConfig(): WidgetConfig {
  const params = new URLSearchParams(window.location.search);

  return {
    apiKey: params.get("apiKey") || "",
    apiBaseUrl:
      params.get("apiBaseUrl") ||
      import.meta.env.VITE_API_URL ||
      "http://localhost:3002",
    hostOrigin: params.get("hostOrigin") || undefined,
    position:
      (params.get("position") as WidgetConfig["position"]) || "bottom-right",
    primaryColor: params.get("color") || "#e94362",
  };
}

const root = document.getElementById("root");
if (root) {
  const config = parseConfig();

  if (!config.apiKey) {
    if (window.parent === window) {
      render(() => <DemoGuide apiConfigured={false} />, root);
    } else {
      console.error("[Kiva Widget] Missing apiKey parameter");
    }
  } else {
    render(() => <App config={config} standalone={window.parent === window} />, root);
  }
}
