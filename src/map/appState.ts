import { AppState } from "react-native";

/**
 * Call `cb` whenever the app comes back to the foreground. Returns the unsubscribe.
 * A no-op where AppState is unavailable (tests, non-RN hosts).
 */
export function onAppActive(cb: () => void): () => void {
  const sub = AppState?.addEventListener?.("change", (state: string) => {
    if (state === "active") cb();
  });
  return () => sub?.remove();
}
