export const sharingTabs = [
  { path: '/send', label: 'nav.send' },
  { path: '/receive', label: 'nav.receive' },
  { path: '/text', label: 'nav.textLive' },
];

export const primaryLinks = [
  ...sharingTabs,
  { path: '/about', label: 'nav.about' },
  { path: '/contact', label: 'nav.contact' },
];

export function activePath(pathname) {
  const path = pathname.replace(/\/+$/, '');
  if (!path) return '/send';
  return path === '/about-us' ? '/about' : path;
}

export function scrollToTop() {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo?.({ top: 0, behavior: reduced ? 'instant' : 'smooth' });
}
