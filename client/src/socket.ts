import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  PrivateState,
  PublicState,
  ServerToClientEvents,
} from '../../shared/types';

export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io({
  // Phones drop off Wi-Fi all the time; retry quickly so a blip is over in about a second.
  reconnectionDelay: 400,
  reconnectionDelayMax: 2000,
});

// A phone that was locked or switched to another app often comes back with a dead
// connection and would otherwise wait out a retry timer before noticing.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !socket.connected) socket.connect();
  });
}

interface GameConnection {
  state: PublicState | null;
  priv: PrivateState | null;
  connected: boolean;
}

export function useGameConnection(): GameConnection {
  const [state, setState] = useState<PublicState | null>(null);
  const [priv, setPriv] = useState<PrivateState | null>(null);
  const [connected, setConnected] = useState(socket.connected);

  useEffect(() => {
    const onConnect = (): void => setConnected(true);
    const onDisconnect = (): void => setConnected(false);
    socket.on('state', setState);
    socket.on('private', setPriv);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('state', setState);
      socket.off('private', setPriv);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, []);

  return { state, priv, connected };
}

/**
 * Seconds left in the current phase. The server sends a duration rather than a
 * timestamp so phones with a wrong clock still count down correctly.
 */
export function useSecondsLeft(state: PublicState | null): number | null {
  const [seconds, setSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!state || state.msLeft === null) {
      setSeconds(null);
      return;
    }
    const endsAt = Date.now() + state.msLeft;
    const tick = (): void => setSeconds(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    tick();
    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [state]);

  return seconds;
}
