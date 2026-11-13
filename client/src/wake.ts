import { useEffect } from 'react';

/**
 * Keeps this device's screen on while the page is open. On the big screen it
 * stops the TV laptop from dimming. On phones it matters more: a phone that
 * auto-locks while its owner watches the TV loses its connection to the game.
 */
export function useWakeLock(): void {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const request = (): void => {
      if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
      navigator.wakeLock
        .request('screen')
        .then((sentinel) => {
          lock = sentinel;
        })
        // Refused in low power mode or on older browsers; the game works either way.
        .catch(() => undefined);
    };
    request();
    // The browser drops the lock whenever the page is hidden, so take it again on return.
    document.addEventListener('visibilitychange', request);
    return () => {
      document.removeEventListener('visibilitychange', request);
      void lock?.release();
    };
  }, []);
}
