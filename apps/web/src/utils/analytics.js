// Sender only. Never attach file details, shared text, codes or peer IDs.
export function trackEvent(name) {
  try {
    window.gtag?.('event', name);
  } catch {
    // Analytics must never interrupt a session or its cleanup.
  }
}
