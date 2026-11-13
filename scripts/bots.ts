// Fake players for testing alone: `npm run bots -- ABCD 3` joins 3 bots to room ABCD.
// Bots answer and vote on their own. Join from a real phone first if you want to be the VIP,
// or add `start` (`npm run bots -- ABCD 10 start`) to have the first bot start the game.
import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, PrivateState, PublicState, ServerToClientEvents } from '../shared/types';

const code = (process.argv[2] ?? '').toUpperCase();
const count = Number(process.argv[3] ?? 3);
const autoStart = process.argv[4] === 'start';
const url = process.env.ZINGERS_URL ?? 'http://localhost:3005';
const NAMES = ['Botley', 'Beep', 'Gizmo', 'Sprocket', 'Widget', 'Clank', 'Bolt', 'Rivet', 'Pixel', 'Diode'];
// A mix of lengths, including one near the 80-character limit, so layouts get stress-tested.
const QUIPS = [
  'A wet sock',
  'My uncle Gary',
  'Forty bees',
  'Regret',
  'Soup, but angry',
  'The moon, probably',
  'Free samples',
  'A strongly worded letter to the neighborhood raccoon association about bins',
  'Whatever was in that unlabeled container at the back of the office fridge',
];

if (code.length !== 4) {
  console.error('Usage: npm run bots -- <ROOM CODE> [count]');
  process.exit(1);
}

const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)] as T;
// BOTS_LONG=1 makes every answer a long one, the worst case for the big-screen layout.
const quip = (): string => pick(process.env.BOTS_LONG ? QUIPS.filter((q) => q.length > 60) : QUIPS);
const noop = (): void => undefined;

for (let i = 0; i < count; i++) {
  const name = NAMES[i % NAMES.length] as string;
  const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(url);
  let state: PublicState | null = null;

  socket.on('connect', () => {
    socket.emit('player:join', { code, name, playerId: null }, (res) => {
      console.log(res.ok ? `${name} joined` : `${name} failed: ${res.error}`);
    });
  });
  let started = false;
  socket.on('state', (next) => {
    state = next;
    const iAmVip = next.players.some((p) => p.isVip && p.name === name);
    if (autoStart && iAmVip && !started && next.phase === 'lobby' && next.players.length >= count) {
      started = true;
      // Leaves a moment to see the full lobby before the game begins.
      setTimeout(() => socket.emit('player:start', noop), 4000);
    }
  });
  socket.on('private', (priv: PrivateState) => {
    // A short random delay so the big screen fills in the way it does with real people.
    setTimeout(() => {
      const todo = priv.todo[0];
      if (todo) {
        const text = todo.secretWord && Math.random() < 0.75 ? `${quip()}, plus one ${todo.secretWord}` : quip();
        socket.emit('player:answer', { promptId: todo.promptId, text }, noop);
      }
      else if (priv.canVote) socket.emit('player:vote', Math.random() < 0.5 ? 0 : 1, noop);
      else if (priv.votesLeft > 0 && state?.final) {
        const options = state.final.answers.filter((a) => a.key !== priv.ownFinalKey && a.text);
        const choice = options.length ? pick(options) : null;
        if (choice) socket.emit('player:finalVote', choice.key, noop);
      }
    }, 600 + Math.random() * 1500);
  });
}
