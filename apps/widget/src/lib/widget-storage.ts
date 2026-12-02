let namespace = "kiva-widget:v1:default:";

export function configureWidgetStorage(apiKey: string, hostOrigin?: string): void {
  let siteOrigin = "standalone";
  try {
    siteOrigin = hostOrigin
      ? new URL(hostOrigin).origin
      : document.referrer
        ? new URL(document.referrer).origin
        : window.location.origin;
  } catch {
    // Keep a stable fallback for malformed or unavailable referrers.
  }
  namespace = `kiva-widget:v1:${encodeURIComponent(apiKey)}:${encodeURIComponent(siteOrigin)}:`;
}

export function readWidgetStorage<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(namespace + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeWidgetStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(namespace + key, JSON.stringify(value));
  } catch {
    // Storage may be disabled or full; the server remains the source of truth.
  }
}

export function removeWidgetStorage(key: string): void {
  try {
    localStorage.removeItem(namespace + key);
  } catch {
    // Ignore unavailable browser storage.
  }
}
