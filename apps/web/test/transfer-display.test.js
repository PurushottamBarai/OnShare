import { afterEach, expect, it, vi } from 'vitest';
import { APP_CONFIG } from '../src/config.js';
import { requiresDiskSave } from '../src/transfer/receiverSink.js';
import { formatBytes } from '../src/utils/formatBytes.js';

afterEach(() => vi.unstubAllGlobals());

it('uses the memory limit including ZIP overhead only when direct saving is unavailable', () => {
  const totalSize = APP_CONFIG.transfer.maxMemoryDownloadBytes;
  const offer = { mode: 'files', totalSize, wireSize: totalSize + 120 };
  expect(requiresDiskSave({ mode: 'files', totalSize })).toBe(false);
  expect(requiresDiskSave(offer)).toBe(true);
  expect(requiresDiskSave({ mode: 'text' })).toBe(false);
  vi.stubGlobal('showSaveFilePicker', vi.fn());
  expect(requiresDiskSave(offer)).toBe(false);
});

it('formats progress and fractional speeds with a valid unit', () => {
  expect(formatBytes(0.5)).toBe('0.5 B');
  expect(formatBytes(1536)).toBe('1.5 KB');
  expect(formatBytes(undefined)).toBe('0 B');
});
