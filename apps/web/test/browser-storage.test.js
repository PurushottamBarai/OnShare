import { afterEach, expect, it, vi } from 'vitest';
import { initialTheme, rememberTheme, readReceiverCode, cacheReceiverCode } from '../src/utils/browserStorage.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

it('uses the system preference unless an explicit theme was saved', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  expect(initialTheme()).toBe('dark');
  rememberTheme('light');
  expect(initialTheme()).toBe('light');
});

it('keeps the app usable when storage getters throw', () => {
  for (const name of ['localStorage', 'sessionStorage']) {
    vi.spyOn(window, name, 'get').mockImplementation(() => { throw new Error('Blocked'); });
  }
  expect(() => rememberTheme(initialTheme())).not.toThrow();
  expect(() => cacheReceiverCode(null)).not.toThrow();
  expect(readReceiverCode()).toEqual({});
});

it('resumes only a live code with a token', () => {
  const data = { code: '000123', resumeToken: 'token', expiresAt: Date.now() + 10000 };
  cacheReceiverCode(data);
  expect(readReceiverCode()).toEqual({ resumeCode: data.code, resumeToken: data.resumeToken });
  cacheReceiverCode({ ...data, expiresAt: 0 });
  expect(readReceiverCode()).toEqual({});
  cacheReceiverCode(null);
  expect(readReceiverCode()).toEqual({});
});
