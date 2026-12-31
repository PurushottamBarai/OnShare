import { useEffect, useState } from 'react';
import { APP_CONFIG } from '../config.js';

export function useSharingControls(signalingRef) {
  const [isBroadcast, setIsBroadcast] = useState(false);
  const [broadcastCode, setBroadcastCode] = useState(null);
  const [codeEntry, setCodeEntry] = useState('');
  const [codeError, setCodeError] = useState(null);
  const [deadline, setDeadline] = useState(0);
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  useEffect(() => {
    if (!deadline) return;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setLockoutSeconds(remaining);
      if (!remaining) setDeadline(0);
    };
    const timer = setInterval(tick, APP_CONFIG.ui.lockoutTickMs);
    return () => clearInterval(timer);
  }, [deadline]);

  function onError(payload) {
    if (payload.code !== 'RATE_LIMITED') {
      setCodeError(payload.message || 'Error communicating with server.');
      return;
    }
    const seconds = payload.retryAfter || APP_CONFIG.signaling.defaultRetryAfterSeconds;
    setCodeError(null);
    setLockoutSeconds(seconds);
    setDeadline(Date.now() + seconds * 1000);
  }

  function onToggle() {
    if (isBroadcast) signalingRef.current?.invalidateBroadcast();
    setIsBroadcast(!isBroadcast);
    setBroadcastCode(null);
  }

  return {
    isBroadcast, setIsBroadcast, broadcastCode, setBroadcastCode, codeEntry, setCodeEntry,
    codeError, setCodeError, lockoutSeconds, onError, onToggle,
  };
}
