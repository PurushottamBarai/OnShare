import { useEffect, useRef, useState } from 'react';
import { APP_CONFIG } from '../config.js';

export function useClipboard(value) {
  const [status, setStatus] = useState(null);
  const timer = useRef(null);
  const sequence = useRef(0);

  useEffect(() => {
    setStatus(null);
    return () => {
      sequence.current++;
      clearTimeout(timer.current);
    };
  }, [value]);

  async function copy() {
    if (!value) return;
    const attempt = ++sequence.current;
    clearTimeout(timer.current);
    setStatus(null);
    try {
      await navigator.clipboard.writeText(value);
      if (attempt === sequence.current) setStatus('copied');
    } catch {
      if (attempt === sequence.current) setStatus('failed');
    }
    if (attempt === sequence.current) {
      timer.current = setTimeout(() => setStatus(null), APP_CONFIG.ui.copiedFeedbackMs);
    }
  }

  return { copy, copied: status === 'copied', failed: status === 'failed' };
}
