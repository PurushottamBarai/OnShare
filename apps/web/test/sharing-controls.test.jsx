import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSharingControls } from '../src/hooks/useSharingControls.js';

afterEach(() => vi.useRealTimers());

it('expires a retry countdown without clearing a newer error', () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useSharingControls({ current: null }));
  act(() => result.current.onError({ code: 'RATE_LIMITED', retryAfter: 3 }));
  expect(result.current.lockoutSeconds).toBe(3);
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current.lockoutSeconds).toBe(2);
  act(() => result.current.onError({ code: 'INTERNAL_ERROR', message: 'Service busy' }));
  act(() => vi.advanceTimersByTime(2000));
  expect(result.current.lockoutSeconds).toBe(0);
  expect(result.current.codeError).toBe('Service busy');
});
