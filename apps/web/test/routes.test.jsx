import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../src/App.jsx';

describe('App Route Shells', () => {
  beforeAll(() => {
    window.scrollTo = () => {};
  });

  const routes = [
    { path: '/' },
    { path: '/send' },
    { path: '/receive' },
    { path: '/text' },
    { path: '/how-it-works' },
    { path: '/about' },
    { path: '/privacy' },
    { path: '/terms' },
    { path: '/contact' },
    { path: '/feedback' },
  ];

  routes.forEach(({ path }) => {
    it(`renders page for route ${path}`, async () => {
      render(
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      );

      const el = await screen.findByRole('main');
      expect(el).toBeDefined();
    });
  });

  it('does not mount the dashboard on secondary routes like /contact', async () => {
    render(
      <MemoryRouter initialEntries={['/contact']}>
        <App />
      </MemoryRouter>
    );

    await screen.findByTestId('route-contact');
    expect(screen.queryByTestId('route-dashboard')).toBeNull();
  });

  it('renders a single main landmark on content routes', async () => {
    render(
      <MemoryRouter initialEntries={['/contact']}>
        <App />
      </MemoryRouter>
    );

    await screen.findByTestId('route-contact');
    expect(screen.getAllByRole('main')).toHaveLength(1);
  });

  it('keeps the header and sharing tabs aligned on a trailing slash route', async () => {
    const { container } = render(<MemoryRouter initialEntries={['/text/']}><App /></MemoryRouter>);
    await screen.findByTestId('route-dashboard');
    expect(container.querySelector('textarea')).not.toBeNull();
    expect(container.querySelectorAll('nav a[href="/text"][aria-current="page"]')).toHaveLength(2);
    expect(document.querySelector('meta[name="twitter:url"]').content).toBe('https://onshare.me/text');
  });

  it('exposes a skip link and marks the active navigation item', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/receive']}>
        <App />
      </MemoryRouter>
    );

    await screen.findByTestId('route-dashboard');

    expect(container.querySelector('a[href="#main-content"]')).not.toBeNull();

    const receiveLinks = container.querySelectorAll('a[href="/receive"]');
    expect(receiveLinks.length).toBeGreaterThan(0);
    receiveLinks.forEach((link) => {
      expect(link.getAttribute('aria-current')).toBe('page');
    });
  });

  it('exposes expanded state and closes the language menu with Escape', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>
    );

    await screen.findByTestId('route-dashboard');
    const langButton = document.querySelector('button[aria-controls="language-menu"]');

    expect(langButton.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(langButton);
    expect(langButton.getAttribute('aria-expanded')).toBe('true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(langButton.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(langButton);
  });
});
