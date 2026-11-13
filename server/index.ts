import express from 'express';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '../shared/types.js';
import { DEFAULT_TIMING, Game, type Timing } from './game.js';

interface SocketData {
  code: string | null;
  playerId: string | null;
}

interface Room {
  game: Game;
  emptySince: number | null;
}

const PORT = Number(process.env.PORT ?? 3005);
const ROOM_TTL_MS = 30 * 60_000;
// ZINGERS_FAST=1 shortens the "watch the screen" pauses so a test game with bots takes about a minute.
const TIMING: Timing = process.env.ZINGERS_FAST
  ? { ...DEFAULT_TIMING, resultMs: 2_500, scoresMs: 4_000, finalResultMs: 8_000 }
  : DEFAULT_TIMING;
// No vowels, so a random code can never spell a real word.
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const app = express();
// Lets the bot script find the open room by itself. Fine to expose: this only ever runs on a home network.
app.get('/api/rooms', (_req, res) => {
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
app.use(express.static(distDir));
// /host and any other path load the same single-page app.
app.use((_req, res) => res.sendFile(path.join(distDir, 'index.html')));

const httpServer = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer);
const rooms = new Map<string, Room>();

function lanAddress(): string {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const addr of addresses ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) return addr.address;
    }
  }
  return 'localhost';
}

const joinUrl = `http://${lanAddress()}:${PORT}`;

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
  io.to(code).emit('state', { ...room.game.publicState(), joinUrl });
  for (const socketId of io.sockets.adapter.rooms.get(code) ?? []) {
    const socket = io.sockets.sockets.get(socketId);
    const playerId = socket?.data.playerId;
    if (socket && playerId) socket.emit('private', room.game.privateState(playerId));
  }
}

function createRoom(requestedCode?: string): Room {
  const code = requestedCode ?? newCode();
  const room: Room = { game: new Game(code, () => broadcast(code), TIMING), emptySince: null };
  rooms.set(code, room);
  return room;
}

io.on('connection', (socket) => {
  socket.data.code = null;
  socket.data.playerId = null;

  /** Resolves the room and player for a player action, or reports why it cannot. */
  const withPlayer = (ack: (error: string | null) => void, run: (game: Game, playerId: string) => string | null): void => {
    const room = socket.data.code ? rooms.get(socket.data.code) : undefined;
    const playerId = socket.data.playerId;
    if (!room || !playerId) {
      ack('You are not connected to a game. Refresh and rejoin.');
      return;
    }
    ack(run(room.game, playerId));
  };

  socket.on('host:create', (savedCode, ack) => {
    // A refreshed host tab picks its room back up instead of orphaning the players.
    // If the server restarted, the room is gone but the big screen still shows its code.
    // Recreating it under the same code keeps what people see (and the QR) valid.
    const reusable = typeof savedCode === 'string' && /^[A-Z]{4}$/.test(savedCode) ? savedCode : undefined;
    const room = (reusable ? rooms.get(reusable) : undefined) ?? createRoom(reusable);
    socket.data.code = room.game.code;
    void socket.join(room.game.code);
    ack(room.game.code);
    broadcast(room.game.code);
  });

  socket.on('player:join', (req, ack) => {
    const code = req.code.trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      ack({ ok: false, error: 'No room with that code.' });
      return;
    }
    socket.data.code = code;
    void socket.join(code);
    const result = room.game.join(req.name, req.playerId);
    if (result.ok) {
      socket.data.playerId = result.playerId;
      room.emptySince = null;
    } else {
      socket.data.code = null;
      void socket.leave(code);
    }
    ack(result);
    broadcast(code);
  });

  socket.on('player:start', (ack) => withPlayer(ack, (game, id) => game.start(id)));
  socket.on('player:answer', (req, ack) => withPlayer(ack, (game, id) => game.answer(id, req.promptId, req.text)));
  socket.on('player:vote', (choice, ack) => withPlayer(ack, (game, id) => game.vote(id, choice)));
  socket.on('player:finalVote', (key, ack) => withPlayer(ack, (game, id) => game.finalVote(id, key)));
  socket.on('player:playAgain', (ack) => withPlayer(ack, (game, id) => game.playAgain(id)));

  socket.on('disconnect', () => {
    const { code, playerId } = socket.data;
    const room = code ? rooms.get(code) : undefined;
    if (!room || !code || !playerId) return;
    // The same player may still be connected from another tab.
    const stillHere = [...(io.sockets.adapter.rooms.get(code) ?? [])].some(
      (id) => io.sockets.sockets.get(id)?.data.playerId === playerId,
    );
    if (!stillHere) room.game.disconnect(playerId);
  });
});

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

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Zingers is running.`);
  console.log(`  Big screen (this computer): http://localhost:${PORT}/host`);
  console.log(`  Phones (same Wi-Fi):        ${joinUrl}`);
});
