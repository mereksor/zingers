import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import type { ClientToServerEvents, HostClaim, JoinResult, ServerToClientEvents } from '../shared/types.js';
import { DEFAULT_TIMING, Game, type Timing } from './game.js';
import { DEFAULT_VOICE, VOICES, synthesize, ttsReady, warmUpTts, type VoiceId } from './tts.js';

interface SocketData {
  code: string | null;
  playerId: string | null;
  isHost: boolean;
}

interface Room {
  game: Game;
  /** Given only to the big screen that opened the room. Without it nobody can claim host powers. */
  hostKey: string;
  emptySince: number | null;
}

const PORT = Number(process.env.PORT ?? 3005);

// Hosted mode: running on the public internet (Render, Fly.io, or anywhere PUBLIC_URL is set)
// rather than on someone's laptop. Strangers can reach it, so it gets limits a living-room
// copy does not need, and it skips the neural voice, which is too heavy for a small instance.
const PUBLIC_URL = (
  process.env.PUBLIC_URL ??
  process.env.RENDER_EXTERNAL_URL ??
  (process.env.FLY_APP_NAME ? `https://${process.env.FLY_APP_NAME}.fly.dev` : '')
).replace(/\/+$/, '');
const HOSTED = PUBLIC_URL !== '' || Boolean(process.env.ZINGERS_HOSTED);

const ROOM_TTL_MS = (HOSTED ? 10 : 30) * 60_000;
const MAX_ROOMS = HOSTED ? 200 : 1000;
/** New rooms one address may open per window, so one visitor cannot fill the server. */
const ROOM_BURST = { limit: 8, windowMs: 10 * 60_000 };
/** New rooms across all visitors, as a backstop if per-address counting is ever fooled. */
const ROOM_BURST_GLOBAL = { limit: 40, windowMs: 60_000 };
/** Wrong room codes one address may try, so codes cannot be found by guessing. */
const WRONG_CODE_BURST = { limit: 12, windowMs: 5 * 60_000 };
/** Messages one connection may send per window. A real player sends a handful per minute. */
const MESSAGE_BURST = { limit: 40, windowMs: 5_000 };
// ZINGERS_FAST=1 shortens the "watch the screen" pauses so a test game with bots takes about a minute.
const TIMING: Timing = process.env.ZINGERS_FAST
  ? { ...DEFAULT_TIMING, resultMs: 2_500, scoresMs: 4_000, finalResultMs: 8_000 }
  : DEFAULT_TIMING;
// No vowels, so a random code can never spell a real word.
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const app = express();
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size });
});
// Lets the bot script find the open room by itself. Home network only: on a public server
// this would hand every visitor the codes of other people's games.
app.get('/api/rooms', (_req, res) => {
  if (HOSTED) {
    res.status(404).end();
    return;
  }
  res.json(
    [...rooms.values()]
      // Skip abandoned rooms that no screen or phone is connected to any more.
      .filter(({ game }) => (io.sockets.adapter.rooms.get(game.code)?.size ?? 0) > 0)
      .map(({ game }) => {
        const state = game.publicState();
        return { code: state.code, phase: state.phase, players: state.players.length };
      }),
  );
});
// Narrator audio for the big screen. 503 means "not ready", and the page falls back to the browser's own voice.
app.get('/api/tts', (req, res) => {
  const text = typeof req.query.text === 'string' ? req.query.text : '';
  const asked = typeof req.query.voice === 'string' ? req.query.voice : '';
  const voice: VoiceId = VOICES.find((id) => id === asked) ?? DEFAULT_VOICE;
  if (!ttsReady() || !text.trim()) {
    res.status(503).end();
    return;
  }
  synthesize(text, voice)
    .then((wav) => {
      if (!wav) res.status(503).end();
      else res.type('audio/wav').set('Cache-Control', 'public, max-age=3600').send(wav);
    })
    .catch((error: unknown) => {
      console.error('Narrator voice failed for one line:', error);
      res.status(503).end();
    });
});
app.get('/api/tts/status', (_req, res) => {
  res.json({ ready: ttsReady(), voice: DEFAULT_VOICE, voices: VOICES });
});
app.use(express.static(distDir));
// /host and any other path load the same single-page app.
app.use((_req, res) => res.sendFile(path.join(distDir, 'index.html')));

const httpServer = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer, {
  // Notice a dead phone within about 20s instead of the default 45s.
  pingInterval: 10_000,
  pingTimeout: 10_000,
  // The largest real message is an 80-character answer.
  maxHttpBufferSize: 20_000,
});

/** A sliding-window counter: true while `key` is still under its limit. */
function makeLimiter(rule: { limit: number; windowMs: number }): (key: string) => boolean {
  const hits = new Map<string, number[]>();
  setInterval(() => {
    const cutoff = Date.now() - rule.windowMs;
    for (const [key, times] of hits) if ((times[times.length - 1] ?? 0) < cutoff) hits.delete(key);
  }, rule.windowMs).unref();
  return (key) => {
    const cutoff = Date.now() - rule.windowMs;
    const recent = (hits.get(key) ?? []).filter((time) => time > cutoff);
    if (recent.length >= rule.limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(Date.now());
    hits.set(key, recent);
    return true;
  };
}

const mayOpenRoom = makeLimiter(ROOM_BURST);
const mayOpenRoomGlobally = makeLimiter(ROOM_BURST_GLOBAL);
const wrongCodes = makeLimiter(WRONG_CODE_BURST);
const maySend = makeLimiter(MESSAGE_BURST);
const rooms = new Map<string, Room>();

/**
 * The address phones should use. A Mac often has VPN, bridge and AirDrop
 * interfaces too; picking one of those puts a dead address in the QR code,
 * so real Wi-Fi/Ethernet interfaces (en0, en1, ...) are tried first.
 */
function lanAddress(): string {
  const candidates: { name: string; address: string }[] = [];
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    for (const addr of addresses ?? []) {
      // 169.254.x.x is a self-assigned address: the interface has no real network.
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
        candidates.push({ name, address: addr.address });
      }
    }
  }
  const rank = (name: string): number => (/^(en|eth|wlan|wl)\d*/.test(name) ? 0 : /^(utun|bridge|awdl|llw|vmnet|docker|veth)/.test(name) ? 2 : 1);
  candidates.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
  return candidates[0]?.address ?? 'localhost';
}

/**
 * Worked out fresh each time, never once at startup: routers hand a laptop a new
 * address after a sleep or a network switch, and a QR code holding the old one
 * sends every phone to a dead page.
 */
function joinUrl(): string {
  return PUBLIC_URL || `http://${lanAddress()}:${PORT}`;
}

function newCode(): string {
  for (;;) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)];
    if (!rooms.has(code)) return code;
  }
}

function broadcast(code: string): void {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit('state', { ...room.game.publicState(), joinUrl: joinUrl() });
  for (const socketId of io.sockets.adapter.rooms.get(code) ?? []) {
    const socket = io.sockets.sockets.get(socketId);
    const playerId = socket?.data.playerId;
    if (socket && playerId) socket.emit('private', room.game.privateState(playerId));
  }
}

function createRoom(claim?: HostClaim): Room {
  const code = claim?.code ?? newCode();
  const room: Room = {
    game: new Game(code, () => broadcast(code), TIMING),
    hostKey: claim?.key ?? randomUUID(),
    emptySince: null,
  };
  rooms.set(code, room);
  return room;
}

/**
 * The visitor's real address, for rate limits. At home that is simply the socket's
 * address. Behind a hosting provider it has to come from a header, and only from one
 * the provider itself writes: anything the visitor can set would let them pose as a
 * new person on every request.
 */
function visitorAddress(headers: Record<string, string | string[] | undefined>, direct: string): string {
  if (!HOSTED) return direct;
  const header = (name: string): string | undefined => {
    const value = headers[name];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  // Set CLIENT_IP_HEADER to name the trusted header on other hosts.
  const named = process.env.CLIENT_IP_HEADER?.toLowerCase();
  if (named) return header(named) ?? direct;
  // Render sits behind Cloudflare, and Fly behind its own proxy; both overwrite these.
  if (process.env.RENDER) return header('cf-connecting-ip') ?? lastForwarded(header('x-forwarded-for')) ?? direct;
  if (process.env.FLY_APP_NAME) return header('fly-client-ip') ?? direct;
  // Unknown host: with no proxy in front, every forwarding header is the visitor's own
  // words, so none is trusted. Behind a proxy this lumps visitors together (the limits
  // get stricter, never looser) until CLIENT_IP_HEADER says which header to believe.
  return direct;
}

/** The entry the nearest proxy appended. Earlier entries are whatever the visitor sent. */
function lastForwarded(value: string | undefined): string | undefined {
  const parts = value?.split(',').map((part) => part.trim()).filter(Boolean) ?? [];
  return parts[parts.length - 1];
}

type Reply<T> = (value: T) => void;

/**
 * Runs a socket handler so that nothing a client sends can take the server
 * down: one bad message used to be able to end the game for everybody.
 */
function guarded<T>(ack: unknown, onError: T, run: (reply: Reply<T>) => void): void {
  const reply: Reply<T> = typeof ack === 'function' ? (ack as Reply<T>) : () => undefined;
  try {
    run(reply);
  } catch (error) {
    console.error('Handler failed:', error);
    reply(onError);
  }
}

const GENERIC_ERROR = 'Something went wrong. Try again.';

io.on('connection', (socket) => {
  socket.data.code = null;
  socket.data.playerId = null;
  socket.data.isHost = false;

  const address = visitorAddress(socket.handshake.headers, socket.handshake.address);

  // Drop messages from a connection that is flooding, and tell it why if it asked for a reply.
  socket.use((packet, next) => {
    if (maySend(socket.id)) {
      next();
      return;
    }
    const ack = packet[packet.length - 1];
    if (typeof ack === 'function') (ack as (problem: string) => void)('Slow down a moment.');
  });

  /** Resolves the room and player for a player action, or reports why it cannot. */
  const withPlayer = (ack: unknown, run: (game: Game, playerId: string) => string | null): void => {
    guarded<string | null>(ack, GENERIC_ERROR, (reply) => {
      const room = socket.data.code ? rooms.get(socket.data.code) : undefined;
      const playerId = socket.data.playerId;
      if (!room || !playerId) reply('You are not connected to a game. Refresh and rejoin.');
      else reply(run(room.game, playerId));
    });
  };

  socket.on('host:create', (saved, ack) => {
    guarded<HostClaim | null>(ack, null, (reply) => {
      const claim: HostClaim | undefined =
        typeof saved?.code === 'string' && /^[A-Z]{4}$/.test(saved.code) && typeof saved?.key === 'string' && /^[\w-]{16,64}$/.test(saved.key)
          ? { code: saved.code, key: saved.key }
          : undefined;
      // A refreshed host tab gets its own room back, but only with the key it was given:
      // knowing a room's code (it is on the TV for all to see) must not make you its host.
      const existing = claim ? rooms.get(claim.code) : undefined;
      let room = existing && existing.hostKey === claim?.key ? existing : undefined;
      if (!room) {
        // Null tells the big screen the server could not give it a room.
        if (rooms.size >= MAX_ROOMS || (HOSTED && (!mayOpenRoom(address) || !mayOpenRoomGlobally('all')))) {
          reply(null);
          return;
        }
        // If the server restarted, the room is gone but the big screen still shows its code.
        // Reopening it under the same code and key keeps what people see (and the QR) valid.
        // A code that is taken by someone else's room just gets a fresh room instead.
        room = createRoom(existing ? undefined : claim);
      }
      socket.data.code = room.game.code;
      socket.data.isHost = true;
      void socket.join(room.game.code);
      reply({ code: room.game.code, key: room.hostKey });
      broadcast(room.game.code);
    });
  });

  socket.on('player:join', (req, ack) => {
    guarded<JoinResult>(ack, { ok: false, error: GENERIC_ERROR }, (reply) => {
      const code = typeof req?.code === 'string' ? req.code.trim().toUpperCase() : '';
      const name = typeof req?.name === 'string' ? req.name : '';
      const token = typeof req?.token === 'string' ? req.token : null;
      const room = rooms.get(code);
      if (!room) {
        // Each miss is counted, so a script cannot find live rooms by trying every code.
        const allowed = wrongCodes(address);
        reply({ ok: false, error: allowed ? 'No room with that code.' : 'Too many wrong codes. Wait a few minutes and try again.' });
        return;
      }
      const result = room.game.join(name, token);
      if (result.ok) {
        socket.data.code = code;
        socket.data.playerId = result.playerId;
        void socket.join(code);
        room.emptySince = null;
      }
      reply(result);
      broadcast(code);
    });
  });

  socket.on('net:check', (ack) => {
    if (typeof ack === 'function') ack();
  });

  socket.on('player:start', (ack) => withPlayer(ack, (game, id) => game.start(id)));
  socket.on('player:answer', (req, ack) =>
    withPlayer(ack, (game, id) => game.answer(id, String(req?.promptId ?? ''), String(req?.text ?? ''))),
  );
  socket.on('player:vote', (choice, ack) => withPlayer(ack, (game, id) => game.vote(id, Number(choice))));
  socket.on('player:finalVote', (key, ack) => withPlayer(ack, (game, id) => game.finalVote(id, String(key))));
  socket.on('player:rename', (name, ack) => withPlayer(ack, (game, id) => game.rename(id, String(name ?? ''))));

  socket.on('player:finalUnvote', (ack) => withPlayer(ack, (game, id) => game.finalUnvote(id)));

  socket.on('room:skip', (ack) => {
    guarded<string | null>(ack, GENERIC_ERROR, (reply) => {
      const room = socket.data.code ? rooms.get(socket.data.code) : undefined;
      if (!room) reply('You are not connected to a game.');
      else if (socket.data.isHost) reply(room.game.skip(null));
      else if (socket.data.playerId) reply(room.game.skip(socket.data.playerId));
      else reply('Only the big screen or the VIP can skip.');
    });
  });

  socket.on('room:kick', (playerId, ack) => {
    guarded<string | null>(ack, GENERIC_ERROR, (reply) => {
      const code = socket.data.code;
      const room = code ? rooms.get(code) : undefined;
      if (!room || !code || !socket.data.isHost) {
        reply('Only the big screen can remove players.');
        return;
      }
      const problem = room.game.kick(String(playerId));
      if (!problem) {
        // Tell that phone, and stop treating its connection as the removed player.
        for (const socketId of io.sockets.adapter.rooms.get(code) ?? []) {
          const other = io.sockets.sockets.get(socketId);
          if (other && other.data.playerId === playerId) {
            other.data.playerId = null;
            other.data.code = null;
            other.emit('kicked');
            void other.leave(code);
          }
        }
      }
      reply(problem);
    });
  });

  socket.on('room:settings', (settings, ack) => {
    guarded<string | null>(ack, GENERIC_ERROR, (reply) => {
      const room = socket.data.code ? rooms.get(socket.data.code) : undefined;
      const change = {
        ...(typeof settings?.packId === 'string' ? { packId: settings.packId } : {}),
        ...(typeof settings?.finalMode === 'string' ? { finalMode: settings.finalMode } : {}),
      };
      if (!room) reply('You are not connected to a game.');
      else if (socket.data.isHost) reply(room.game.configure(null, change));
      else if (socket.data.playerId) reply(room.game.configure(socket.data.playerId, change));
      else reply('Only the big screen or the VIP can change the settings.');
    });
  });

  socket.on('room:restart', (ack) => {
    guarded<string | null>(ack, GENERIC_ERROR, (reply) => {
      const room = socket.data.code ? rooms.get(socket.data.code) : undefined;
      if (!room) reply('You are not connected to a game.');
      // The big screen may always restart; a phone only if it is the VIP.
      else if (socket.data.isHost) reply(room.game.restart(null));
      else if (socket.data.playerId) reply(room.game.restart(socket.data.playerId));
      else reply('Only the big screen or the VIP can restart.');
    });
  });

  socket.on('disconnect', () => {
    const { code, playerId } = socket.data;
    try {
    const room = code ? rooms.get(code) : undefined;
    if (!room || !code || !playerId) return;
    // The same player may still be connected from another tab.
    const stillHere = [...(io.sockets.adapter.rooms.get(code) ?? [])].some(
      (id) => io.sockets.sockets.get(id)?.data.playerId === playerId,
    );
    if (!stillHere) room.game.disconnect(playerId);
    } catch (error) {
      console.error('Disconnect handling failed:', error);
    }
  });
});

// If the address changes while a lobby is on screen, push the new one out so the QR code redraws.
let lastJoinUrl = joinUrl();
setInterval(() => {
  const current = joinUrl();
  if (current === lastJoinUrl) return;
  lastJoinUrl = current;
  console.log(`  Network address changed. Phones now join at: ${current}`);
  for (const code of rooms.keys()) broadcast(code);
}, 5_000).unref();

// Sweep rooms that everyone has left so timers and memory do not pile up.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const occupied = (io.sockets.adapter.rooms.get(code)?.size ?? 0) > 0;
    if (occupied) room.emptySince = null;
    else if (room.emptySince === null) room.emptySince = now;
    else if (now - room.emptySince > ROOM_TTL_MS) {
      room.game.dispose();
      rooms.delete(code);
    }
  }
}, 60_000).unref();

httpServer.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  // The usual cause is a second `npm start`; the game is then already up.
  console.error(`Port ${PORT} is already in use, so Zingers is probably running already.`);
  console.error(`  Open http://localhost:${PORT}/host, or stop the other copy with: lsof -ti:${PORT} | xargs kill`);
  process.exit(1);
});

// A stray error in a timer or socket callback should be logged, not end everyone's game.
process.on('uncaughtException', (error) => console.error('Unexpected error (server kept running):', error));
process.on('unhandledRejection', (error) => console.error('Unexpected rejection (server kept running):', error));

// If the Mac goes to sleep, every phone drops. caffeinate holds it awake for as long as this server runs.
if (process.platform === 'darwin' && !HOSTED) {
  spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: true })
    .on('error', () => undefined)
    .unref();
}

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Zingers is running.`);
  if (HOSTED) {
    console.log(`  Big screen: ${joinUrl()}/host`);
    console.log(`  Players:    ${joinUrl()}`);
  } else {
    console.log(`  Big screen (this computer): http://localhost:${PORT}/host`);
    console.log(`  Phones (same Wi-Fi):        ${joinUrl()}`);
  }
  if (HOSTED) console.log('  Hosted mode: public limits on, narrator uses the browser voice.');
  else if (process.env.ZINGERS_NO_VOICE) console.log('  Narrator voice: browser voice (ZINGERS_NO_VOICE is set).');
  else warmUpTts();
});
