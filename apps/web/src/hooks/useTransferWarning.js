import { useEffect } from 'react';

// Each mounted dashboard owns its listener. Finishing one session cannot
// disable the warning for an active transfer in another tab.
export function useTransferWarning(active) {
  useEffect(() => {
    if (!active) return;
    const warn = event => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
}
