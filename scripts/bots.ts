// Fake players for testing alone: `npm run bots -- 3` joins 3 bots to the open room
// (add a 4-letter code to pick a specific room).
// Bots answer and vote on their own. Join from a real phone first if you want to be the VIP,
// or add `start` (`npm run bots -- ABCD 10 start`) to have the first bot start the game.
import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, PrivateState, PublicState, ServerToClientEvents } from '../shared/types';
import type { FinalTwist } from '../shared/twist';

// Arguments can come in any order: a 4-letter room code, a bot count, and `start`.
// With no code (or a wrong one) the bots join the one room that is waiting in its lobby.
const args = process.argv.slice(2);
const requestedCode = args.find((a) => /^[A-Za-z]{4}$/.test(a))?.toUpperCase() ?? null;
const count = Number(args.find((a) => /^\d+$/.test(a)) ?? 3);
const autoStart = args.includes('start');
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

interface RoomInfo {
  code: string;
  phase: string;
  players: number;
}

async function findRoom(): Promise<string> {
  let rooms: RoomInfo[];
  try {
    const response = await fetch(`${url}/api/rooms`);
    // A hosted server does not list its rooms, so there the code has to be given.
    if (response.status === 404) {
      if (requestedCode) return requestedCode;
      console.error('This server does not list its rooms. Pass the room code: npm run bots -- CODE 3');
      process.exit(1);
    }
    rooms = (await response.json()) as RoomInfo[];
  } catch {
    console.error(`No game server at ${url}. Start it first with: npm start`);
    process.exit(1);
  }
  if (requestedCode && rooms.some((r) => r.code === requestedCode)) return requestedCode;

  const open = rooms.filter((r) => r.phase === 'lobby');
  const [only] = open;
  if (open.length === 1 && only) {
    if (requestedCode) console.log(`No room ${requestedCode}; joining the open room ${only.code} instead.`);
    else console.log(`Joining room ${only.code}.`);
    return only.code;
  }
  if (open.length === 0) console.error(`No room is waiting for players. Open ${url}/host in a browser first.`);
  else console.error(`Several rooms are open (${open.map((r) => r.code).join(', ')}). Pass the one you want.`);
  process.exit(1);
}

const code = await findRoom();

const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)] as T;
// BOTS_LONG=1 makes every answer a long one, the worst case for the big-screen layout.
const quip = (): string => pick(process.env.BOTS_LONG ? QUIPS.filter((q) => q.length > 60) : QUIPS);
const noop = (): void => undefined;

/** An answer that follows the final round's rule, so bots show both the kept and the broken case. */
function obey(twist: FinalTwist | null): string {
  if (!twist) return quip();
  if (twist.kind === 'three') return pick(['Forty angry bees', 'My uncle Gary', 'Soup, but angry']);
  if (twist.kind === 'banned') {
    const safe = QUIPS.filter((q) => !q.toLowerCase().includes((twist.letter ?? '').toLowerCase()));
    return safe.length ? pick(safe) : 'Hmm';
  }
  return `${quip()}, plus one ${twist.word}`;
}

for (let i = 0; i < count; i++) {
  const name = NAMES[i % NAMES.length] as string;
  const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(url);
  let state: PublicState | null = null;

  socket.on('connect', () => {
    socket.emit('player:join', { code, name, playerId: null }, (res) => {
      console.log(res.ok ? `${name} joined` : `${name} failed: ${res.error}`);
      // Without this a failed bot would keep reconnecting and repeating the same error.
      if (!res.ok) socket.disconnect();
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
        const text = Math.random() < 0.75 ? obey(todo.twist) : quip();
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
