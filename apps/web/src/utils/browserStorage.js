const codeKey = 'onshare_receiver_code';
const themeKey = 'onshare-theme';

export function initialTheme() {
  try {
    const saved = window.localStorage.getItem(themeKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Storage may be disabled in private or embedded browsers.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function rememberTheme(theme) {
  try {
    window.localStorage.setItem(themeKey, theme);
  } catch {
    // Keep the current in-memory preference.
  }
}

export function readReceiverCode() {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(codeKey));
    if (/^\d{6}$/.test(saved?.code) && saved.resumeToken && saved.expiresAt > Date.now()) {
      return { resumeCode: saved.code, resumeToken: saved.resumeToken };
    }
  } catch {
    // An invalid or inaccessible cache should never prevent a fresh connection.
  }
  return {};
}

export function cacheReceiverCode(payload) {
  try {
    if (!payload) return window.sessionStorage.removeItem(codeKey);
    const { code, resumeToken, expiresAt } = payload;
    window.sessionStorage.setItem(codeKey, JSON.stringify({ code, resumeToken, expiresAt }));
  } catch {
    // Resuming is optional. The current socket still works.
  }
}
