import { useEffect, useRef, useState } from 'react';
import { APP_CONFIG } from '../config.js';

export function useClipboard(value) {
  const [status, setStatus] = useState(null);
  const timer = useRef(null);
  const pending = useRef(null);

  useEffect(() => {
    setStatus(null);
    return () => {
      pending.current = null;
      clearTimeout(timer.current);
    };
  }, [value]);

  async function copy() {
    if (!value) return;
    const attempt = Symbol();
    pending.current = attempt;
    clearTimeout(timer.current);
    setStatus(null);
    try {
      await navigator.clipboard.writeText(value);
      if (attempt === pending.current) setStatus('copied');
    } catch {
      if (attempt === pending.current) setStatus('failed');
    }
    if (attempt === pending.current) {
      timer.current = setTimeout(() => setStatus(null), APP_CONFIG.ui.copiedFeedbackMs);
    }
  }

  return { copy, copied: status === 'copied', failed: status === 'failed' };
}
