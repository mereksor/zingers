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

const CHECK_TIMEOUT_MS = 2000;
// Long enough for a small hosted server on a slow moment; a truly dead link is caught
// sooner by the connection check that runs when the phone wakes.
const ACTION_TIMEOUT_MS = 6000;

/** Drops the current connection and opens a fresh one. The page rejoins by itself on connect. */
export function forceReconnect(): void {
  socket.disconnect();
  socket.connect();
}

/**
 * Proves the connection really works. A phone that was locked or sent to the
 * background comes back still believing it is connected, when the link is
 * dead: the page looks normal and every tap goes nowhere. Left alone, it takes
 * up to 20 seconds to notice by itself.
 */
export function verifyConnection(): void {
  if (!socket.connected) {
    socket.connect();
    return;
  }
  let alive = false;
  socket.emit('net:check', () => {
    alive = true;
  });
  setTimeout(() => {
    if (!alive) forceReconnect();
  }, CHECK_TIMEOUT_MS);
}

if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') verifyConnection();
  });
  // pageshow covers a page restored from the phone browser's back/forward cache.
  window.addEventListener('pageshow', verifyConnection);
  window.addEventListener('online', verifyConnection);
  window.addEventListener('focus', verifyConnection);
}

/**
 * Sends a player action and always reports an outcome. Without the timeout, a
 * tap on a dead connection gave no feedback at all; now it says so and repairs
 * the connection so the next tap works.
 */
export function sendAction(send: (ack: (problem: string | null) => void) => void, onResult: (problem: string | null) => void): void {
  if (!socket.connected) {
    // Do not queue the action: it would be delivered after reconnecting but before
    // this phone has identified itself again, and the server would reject it.
    onResult('Reconnecting to the game. Try again in a second.');
    socket.connect();
    return;
  }
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    onResult('That did not go through. Reconnecting, try again in a second.');
    forceReconnect();
  }, ACTION_TIMEOUT_MS);
  send((problem) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    // "Already answered" or "already voted" means an earlier try did land (its reply
    // was just lost or late), so to the player this is a success, not an error.
    onResult(problem && /^You already (answered|voted)/.test(problem) ? null : problem);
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
