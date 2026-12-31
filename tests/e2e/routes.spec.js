import { test, expect } from '@playwright/test';

const routes = [
  { path: '/', testId: 'route-dashboard' },
  { path: '/send', testId: 'route-dashboard' },
  { path: '/receive', testId: 'route-dashboard' },
  { path: '/text', testId: 'route-dashboard' },
];

const staticRoutes = [
  '/how-it-works',
  '/privacy',
  '/terms',
  '/contact',
  '/components',
];

test.describe('Route shell placeholder rendering', () => {
  for (const { path, testId } of routes) {
    test(`renders route shell placeholder for ${path}`, async ({ page }) => {
      await page.goto(path);
      const element = page.locator(`[data-testid="${testId}"]`);
      await expect(element).toBeVisible({ timeout: 15000 });
    });
  }

  for (const path of staticRoutes) {
    test(`renders route shell placeholder for ${path}`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('main').first()).toBeVisible();
    });
  }
});

test.describe('Home Screen & Theme Verification', () => {
  test('keeps the same header links across pages and screen sizes', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');
    const nav = page.locator('#primary-navigation');
    const menu = page.locator('button[aria-controls="primary-navigation"]');
    const links = nav.locator('a:visible');
    const paths = ['/send', '/receive', '/text', '/about', '/contact'];
    const checkLinks = async () => {
      await expect(links).toHaveCount(paths.length);
      expect(await links.evaluateAll(items => items.map(item => item.pathname))).toEqual(paths);
    };
    await checkLinks();
    await nav.locator('a[href="/about"]').click();
    await expect(nav.locator('[aria-current="page"]')).toHaveAttribute('href', '/about');
    await checkLinks();
    await page.setViewportSize({ width: 375, height: 720 });
    await expect(nav).toBeHidden();
    await menu.click();
    await checkLinks();
    await nav.locator('a[href="/send"]').click();
    await expect(nav).toBeHidden();
    await menu.click();
    await checkLinks();
    await nav.locator('a[href="/send"]').click();
    await expect(nav).toBeHidden();
  });

  test('shows a receive code and accessible heading on narrow screens', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/receive');
    await expect(page.getByTestId('receive-code')).toHaveText(/[0-9]{3} [0-9]{3}/, { timeout: 15000 });
    await expect(page.locator('h1')).toHaveAccessibleName('Direct Browser-to-Browser File & Live Text Sharing');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });

  test('rotates hero phrases without shifting the description and respects reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    const phrase = page.locator('.hero-phrase:visible').last();
    const description = page.locator('.share-intro p');
    await expect(phrase).toHaveText('File & Live Text');
    await page.evaluate(() => document.fonts.ready);
    const start = await description.boundingBox();
    await expect(phrase).toHaveText('High-Speed File', { timeout: 8500 });
    expect((await description.boundingBox()).y).toBeCloseTo(start.y, 0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(phrase).toHaveText('File & Live Text');
  });

  test('renders tabbed interface for send, receive, and text modes, and supports mobile layout', async ({ page }) => {
    // Desktop Viewport
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/');

    await expect(page.locator('[data-testid="route-dashboard"]')).toBeVisible();
    await expect(page.locator('[data-testid="route-dashboard"] a[href="/send"]:visible')).toBeVisible();
    await expect(page.locator('[data-testid="route-dashboard"] a[href="/receive"]:visible')).toBeVisible();
    await expect(page.locator('[data-testid="route-dashboard"] a[href="/text"]:visible')).toBeVisible();

    // Mobile Viewport (HM-2 breakpoint <= 640px)
    await page.setViewportSize({ width: 375, height: 667 });
    await expect(page.locator('[data-testid="route-dashboard"]')).toBeVisible();
    await expect(page.locator('[data-testid="route-dashboard"] a[href="/send"]:visible')).toBeVisible();
    await expect(page.locator('[data-testid="route-dashboard"] a[href="/receive"]:visible')).toBeVisible();
    await expect(page.locator('[data-testid="route-dashboard"] a[href="/text"]:visible')).toBeVisible();
  });

  test('toggles between dark and light themes smoothly', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');

    // Check dark theme
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', 'dark');

    // Click theme toggle button to switch to light
    const toggleBtn = page.locator('[data-testid="theme-toggle-btn"]');
    await toggleBtn.click();
    await expect(html).toHaveAttribute('data-theme', 'light');

    // Click back to dark
    await toggleBtn.click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
  });

  test('renders shared UI components in isolation with all documented states', async ({ page }) => {
    await page.goto('/components');

    // Status pills
    await expect(page.locator('[data-testid="status-pill-connecting"]')).toBeVisible();
    await expect(page.locator('[data-testid="status-pill-waiting"]')).toBeVisible();
    await expect(page.locator('[data-testid="status-pill-sending"]').first()).toBeVisible();
    await expect(page.locator('[data-testid="status-pill-done"]')).toBeVisible();
    await expect(page.locator('[data-testid="status-pill-declined"]')).toBeVisible();
    await expect(page.locator('[data-testid="status-pill-failed"]')).toBeVisible();

    // Device label chip
    await expect(page.locator('[data-testid="device-label-chip"]').first()).toBeVisible();

    // Lockout banner
    await expect(page.locator('[data-testid="lockout-banner"]').first()).toBeVisible();
  });
});
