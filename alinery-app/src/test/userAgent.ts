/** The user agent the platform-aware labels and hotkeys read. jsdom's own is not a Mac, and a webview's never
 *  changes, so a test states the platform it asserts for and puts the real one back afterwards. */
export const MAC_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
export const WINDOWS_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

export function withUserAgent(userAgent: string): () => void {
  Object.defineProperty(navigator, "userAgent", { value: userAgent, configurable: true });
  return () => {
    Reflect.deleteProperty(navigator, "userAgent");
  };
}
