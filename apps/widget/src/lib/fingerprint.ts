import { readWidgetStorage, writeWidgetStorage } from "./widget-storage";

const FINGERPRINT_KEY = "device-fingerprint";

/** Return a stable, tenant-and-site scoped identifier for this widget browser. */
export function generateFingerprint(): string {
  const stored = readWidgetStorage<unknown>(FINGERPRINT_KEY);
  if (typeof stored === "string" && stored.startsWith("fp_")) return stored;

  let value = "";
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    value = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    // Keep older or restricted browsers functional; this fallback is persisted too.
    const entropy = `${Date.now()}|${Math.random()}|${navigator.userAgent}`;
    let hash = 0;
    for (let index = 0; index < entropy.length; index++) {
      hash = ((hash << 5) - hash + entropy.charCodeAt(index)) | 0;
    }
    value = Math.abs(hash).toString(36);
  }

  const fingerprint = `fp_${value}`;
  writeWidgetStorage(FINGERPRINT_KEY, fingerprint);
  return fingerprint;
}
