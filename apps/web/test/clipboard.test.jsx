import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useClipboard } from '../src/hooks/useClipboard.js';

afterEach(() => vi.unstubAllGlobals());

it('only reports a successful clipboard write for the current value', async () => {
  let finish;
  const writeText = vi.fn()
    .mockRejectedValueOnce(new Error('Permission denied'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const { result, rerender } = renderHook(value => useClipboard(value), { initialProps: '123456' });
  await act(() => result.current.copy());
  expect(result.current.failed).toBe(true);
  act(() => { void result.current.copy(); });
  rerender('654321');
  await act(async () => finish());
  expect(result.current.copied).toBe(false);
  await act(() => result.current.copy());
  expect(result.current.copied).toBe(true);
  expect(writeText).toHaveBeenLastCalledWith('654321');
});
