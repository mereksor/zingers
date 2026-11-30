// End-to-end check: plays real games against a running server over the same
// connection the phones use, and verifies every feature along the way.
//
//   npm run e2e                          start a throwaway local server and test it
//   npm run e2e -- hosted                same, but started in hosted (public) mode
//   npm run e2e -- https://your.site     test a server that is already deployed
//
// Against a deployed site the pauses between screens run at full length, so the
// script uses the big screen's Skip button to keep the run short.
import { spawn, type ChildProcess } from 'node:child_process';
import { io, type Socket } from 'socket.io-client';
import { TWIST_KINDS, followsTwist, type FinalTwist, type TwistKind } from '../shared/twist';
import type {
  ClientToServerEvents,
  HostClaim,
  JoinResult,
  PrivateState,
  PublicState,
  ServerToClientEvents,
} from '../shared/types';

type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const arg = process.argv[2] ?? 'local';
const remote = /^https?:\/\//.test(arg);
const hosted = remote || arg === 'hosted';
const PORT = 3099;
const url = remote ? arg.replace(/\/+$/, '') : `http://localhost:${PORT}`;

let passed = 0;
const failures: string[] = [];

function check(label: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed += 1;
    console.log(`  ok    ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL  ${label}${detail ? `  (${detail})` : ''}`);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, test: () => boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await sleep(40);
  }
}

interface Client {
  socket: GameSocket;
  state: PublicState | null;
  priv: PrivateState | null;
  kicked: boolean;
}

interface Seat extends Client {
  name: string;
  id: string;
  token: string;
}

// Each simulated visitor gets its own address, the way separate households would.
let visitors = 0;
function connect(address?: string): Promise<Client> {
  visitors += 1;
  // Only for the throwaway local server. A real site sits behind Cloudflare, which
  // rejects any request that arrives already carrying this header (it cannot be faked).
  const headers = hosted && !remote ? { 'cf-connecting-ip': address ?? `198.51.100.${visitors}` } : undefined;
  return new Promise((resolve, reject) => {
    const socket: GameSocket = io(url, { forceNew: true, extraHeaders: headers, reconnection: false });
    const client: Client = { socket, state: null, priv: null, kicked: false };
    socket.on('state', (state) => {
      client.state = state;
    });
    socket.on('private', (priv) => {
      client.priv = priv;
    });
    socket.on('kicked', () => {
      client.kicked = true;
    });
    const giveUp = setTimeout(() => reject(new Error(`could not connect to ${url} within 8 seconds`)), 8000);
    socket.on('connect', () => {
      clearTimeout(giveUp);
      resolve(client);
    });
    socket.on('connect_error', (error) => reject(new Error(`could not connect to ${url}: ${error.message}`)));
  });
}

/** Fails loudly, naming the request, when the server never answers it. A silent hang helps nobody. */
function answered<T>(what: string, run: (resolve: (value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no reply from the server to: ${what}`)), 8000);
    run((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

const claimRoom = (client: Client, saved: HostClaim | null): Promise<HostClaim | null> =>
  answered('host:create', (resolve) => client.socket.emit('host:create', saved, resolve));

const joinRoom = (client: Client, code: string, name: string, token: string | null): Promise<JoinResult> =>
  answered(`player:join as ${name}`, (resolve) => client.socket.emit('player:join', { code, name, token }, resolve));

async function seat(code: string, name: string): Promise<Seat> {
  const client = await connect();
  const result = await joinRoom(client, code, name, null);
  if (!result.ok) throw new Error(`${name} could not join: ${result.error}`);
  return Object.assign(client, { name, id: result.playerId, token: result.token });
}

type Problem = string | null;
const act = (run: (ack: (problem: Problem) => void) => void): Promise<Problem> => answered('a player action', run);
const start = (c: Client): Promise<Problem> => act((ack) => c.socket.emit('player:start', ack));
const answer = (c: Client, promptId: string, text: string): Promise<Problem> =>
  act((ack) => c.socket.emit('player:answer', { promptId, text }, ack));
const vote = (c: Client, choice: number): Promise<Problem> => act((ack) => c.socket.emit('player:vote', choice, ack));
const finalVote = (c: Client, key: string): Promise<Problem> => act((ack) => c.socket.emit('player:finalVote', key, ack));
const unvote = (c: Client): Promise<Problem> => act((ack) => c.socket.emit('player:finalUnvote', ack));
const rename = (c: Client, name: string): Promise<Problem> => act((ack) => c.socket.emit('player:rename', name, ack));
const skip = (c: Client): Promise<Problem> => act((ack) => c.socket.emit('room:skip', ack));
const restart = (c: Client): Promise<Problem> => act((ack) => c.socket.emit('room:restart', ack));
const kick = (c: Client, playerId: string): Promise<Problem> => act((ack) => c.socket.emit('room:kick', playerId, ack));
const lock = (c: Client, locked: boolean): Promise<Problem> => act((ack) => c.socket.emit('room:lock', locked, ack));
const configure = (c: Client, settings: { packId?: string; finalMode?: TwistKind | 'random' }): Promise<Problem> =>
  act((ack) => c.socket.emit('room:settings', settings, ack));

const phase = (host: Client): string => host.state?.phase ?? 'none';

/** An answer that follows the final round's rule. */
function obey(twist: FinalTwist | null, tag: string): string {
  if (!twist) return `answer from ${tag}`;
  if (twist.kind === 'three') return 'uno dos tres';
  if (twist.kind === 'banned') return 'hmm';
  return `hmm ${twist.word}`;
}

async function answerAll(seats: Seat[]): Promise<void> {
  for (const player of seats) {
    for (const todo of player.priv?.todo ?? []) await answer(player, todo.promptId, obey(todo.twist, player.name));
  }
}

/** Skips from wherever the game is to the given phase, using the big screen's Skip button. */
async function skipTo(host: Client, target: string): Promise<void> {
  for (let i = 0; i < 60 && phase(host) !== target; i++) {
    await skip(host);
    await sleep(60);
  }
  if (phase(host) !== target) throw new Error(`could not skip to ${target}, stuck at ${phase(host)}`);
}

async function fullGame(): Promise<void> {
  console.log('\nLobby');
  const host = await connect();
  const claim = await claimRoom(host, null);
  if (!claim) throw new Error('the server refused to open a room');
  await until('first state on the big screen', () => host.state !== null);
  check('big screen opens a room with a 4-letter code', /^[A-Z]{4}$/.test(claim.code));
  const joinUrl = host.state?.joinUrl ?? '';
  check(
    hosted ? 'QR address is the public address' : 'QR address is this computer on the network',
    remote ? joinUrl === url : hosted ? joinUrl === 'https://zingers.example.com' : /^http:\/\/[\d.]+:\d+$/.test(joinUrl) || joinUrl.includes('localhost'),
    joinUrl,
  );
  check('five prompt packs are offered, General first', host.state?.packs.length === 5 && host.state.packs[0]?.id === 'general');

  // One at a time: the first to join is the VIP, so the order has to be certain.
  const ann = await seat(claim.code, 'Ann');
  const bo = await seat(claim.code, 'Bo');
  const cy = await seat(claim.code, 'Cy');
  const dee = await seat(claim.code, 'Dee');
  const seats: Seat[] = [ann, bo, cy, dee];
  await until('four players in the lobby', () => host.state?.players.length === 4);
  const stranger = await connect();
  const dup = await joinRoom(stranger, claim.code, 'ann', null);
  check('a duplicate name is refused', !dup.ok && /already has that name/.test(dup.error));
  const blank = await joinRoom(stranger, claim.code, '   ', null);
  check('a blank name is refused', !blank.ok);
  const odd = await joinRoom(stranger, claim.code, '<b>Zo\u00eb \u{1F600}</b>', null);
  check('a name with symbols and emoji is accepted', odd.ok);
  await until('fifth player listed', () => host.state?.players.length === 5);

  const vip = seats.find((p) => host.state?.players.find((q) => q.id === p.id)?.isVip) ?? ann;
  const other = seats.find((p) => p !== vip) ?? bo;
  check('the first player in is the VIP', vip === ann);
  check('a player can rename in the lobby', (await rename(bo, 'Roberto')) === null);
  await until('rename shown', () => host.state?.players.some((p) => p.name === 'Roberto') === true);
  check('renaming to a taken name is refused', /already/.test((await rename(cy, 'ANN')) ?? ''));

  const avatarOf = (c: Seat): number | undefined => host.state?.players.find((p) => p.id === c.id)?.avatar;
  const avatars = host.state?.players.map((p) => p.avatar) ?? [];
  check('every player has their own avatar', new Set(avatars).size === avatars.length);
  const free = [...Array(12).keys()].find((i) => !avatars.includes(i)) ?? 0;
  const setAvatar = (c: Client, avatar: number): Promise<Problem> => act((ack) => c.socket.emit('player:avatar', avatar, ack));
  check('a player can pick a free avatar', (await setAvatar(bo, free)) === null);
  await until('avatar shown', () => avatarOf(bo) === free);
  check('a taken avatar is refused', /already/.test((await setAvatar(cy, free)) ?? ''));
  check('an avatar that does not exist is refused', (await setAvatar(cy, 99)) !== null);

  check('a phone cannot remove players', (await kick(other, odd.ok ? odd.playerId : '')) !== null);
  check('the big screen removes a player', odd.ok && (await kick(host, odd.playerId)) === null);
  await until('removed phone is told', () => stranger.kicked);
  check('the removed phone is told it was removed', stranger.kicked);
  check('the lobby is back to four players', host.state?.players.length === 4);

  check('only the VIP can change settings', /VIP/.test((await configure(other, { packId: 'food' })) ?? ''));
  check('an unknown pack is refused', /does not exist/.test((await configure(vip, { packId: 'nope' })) ?? ''));
  check('the VIP picks the Food pack and the Same Word final', (await configure(vip, { packId: 'food', finalMode: 'shared' })) === null);
  await until('settings shown', () => host.state?.settings.packId === 'food');
  check('only the VIP can start', /VIP/.test((await start(other)) ?? ''));
  check('the VIP starts the game', (await start(vip)) === null);

  console.log('\nRound 1');
  await until('answering', () => phase(host) === 'answering');
  await sleep(120);
  check('every player gets two prompts', seats.every((p) => p.priv?.todo.length === 2));
  check('the settings are locked once the game starts', /lobby/.test((await configure(vip, { packId: 'general' })) ?? ''));
  check('names are locked during the game', /between games/.test((await rename(bo, 'Bob')) ?? ''));

  const firstTodo = ann.priv?.todo[0];
  const secondTodo = ann.priv?.todo[1];
  if (!firstTodo || !secondTodo) throw new Error('no prompts dealt');
  // Accents, CJK and an emoji, written as escapes: the repo keeps literal emoji out of source.
  const wild = '<script>alert(1)</script> & "quotes" \u00f1 \u4f60\u597d \u{1F600} damn!!';
  check('an answer with code, symbols and emoji is accepted as typed', (await answer(ann, firstTodo.promptId, wild)) === null);
  check('answering the same prompt twice is refused', /already/.test((await answer(ann, firstTodo.promptId, 'again')) ?? ''));
  check('an empty answer is refused', (await answer(ann, secondTodo.promptId, '   ')) !== null);
  check('a 300-character answer is accepted', (await answer(ann, secondTodo.promptId, 'x'.repeat(300))) === null);
  check("answering someone else's prompt is refused", (await answer(ann, bo.priv?.todo[0]?.promptId ?? '', 'mine now')) !== null);
  await answerAll(seats.filter((p) => p !== ann));

  await until('first vote', () => phase(host) === 'voting');
  const late = await seat(claim.code, 'Late');
  seats.push(late);
  // Wait for the server's reply rather than a fixed pause: a live site just after a deploy can take longer.
  await until('latecomer state', () => late.priv !== null);
  check('a latecomer joins a game in progress and can vote at once', late.priv?.canVote === true && late.priv.inRound === false);

  const seenTexts: string[] = [];
  let matchups = 0;
  let pointsOk = true;
  let authorBlocked = true;
  let doubleBlocked = true;
  let authorsHidden = true;
  while (phase(host) === 'voting' || phase(host) === 'matchupResult') {
    if (phase(host) === 'voting') {
      const index = host.state?.matchup?.index;
      matchups += 1;
      await sleep(120);
      seenTexts.push(...(host.state?.matchup?.answers.map((a) => a.text) ?? []));
      if (host.state?.matchup?.answers.some((a) => a.authorId !== null)) authorsHidden = false;
      for (const [i, player] of seats.entries()) {
        if (player.priv?.isAuthor) {
          if ((await vote(player, 0)) === null) authorBlocked = false;
        } else if (player.priv?.canVote) {
          await vote(player, i % 2);
          if (phase(host) === 'voting' && (await vote(player, 0)) === null) doubleBlocked = false;
        }
      }
      await until('result', () => phase(host) !== 'voting' || host.state?.matchup?.index !== index);
    } else {
      const m = host.state?.matchup;
      if (m && !m.forfeit) {
        const points = m.answers.reduce((sum, a) => sum + (a.points ?? 0), 0);
        const bonus = m.sweepIndex !== null ? 250 : 0;
        if (points !== 1000 + bonus) pointsOk = false;
      }
      const index = host.state?.matchup?.index;
      await skip(host);
      await until('next step', () => phase(host) !== 'matchupResult' || host.state?.matchup?.index !== index);
    }
  }
  check('round 1 has one matchup per starting player', matchups === 4, `${matchups}`);
  check('authors cannot vote on their own matchup', authorBlocked);
  check('nobody can vote twice', doubleBlocked);
  check('authors stay hidden until the result', authorsHidden);
  check('each matchup pays out exactly 1,000 points (plus sweep bonus)', pointsOk);
  check('the wild answer reached the big screen exactly as typed', seenTexts.includes(wild));
  check('the long answer was cut to 80 characters and nothing else', seenTexts.includes('x'.repeat(80)));

  console.log('\nReconnecting');
  check('scores are shown after the round', phase(host) === 'roundScores');
  cy.socket.disconnect();
  await until('drop shown', () => host.state?.players.find((p) => p.id === cy.id)?.connected === false);
  const cyAgain = await connect();
  const back = await joinRoom(cyAgain, claim.code, 'whatever', cy.token);
  check('a dropped player rejoins as themselves with their private token', back.ok && back.playerId === cy.id);
  Object.assign(cy, { socket: cyAgain.socket });
  cyAgain.socket.on('state', (state) => {
    cy.state = state;
  });
  cyAgain.socket.on('private', (priv) => {
    cy.priv = priv;
  });
  const thief = await connect();
  const stolen = await joinRoom(thief, claim.code, 'Mallory', bo.id);
  check("another player's public id does not let you become them", stolen.ok && stolen.playerId !== bo.id);
  if (stolen.ok) seats.push(Object.assign(thief, { name: 'Mallory', id: stolen.playerId, token: stolen.token }));
  check('private tokens never appear in what the room is sent', !seats.some((p) => JSON.stringify(host.state).includes(p.token)));

  dee.socket.disconnect();
  await until('second drop shown', () => host.state?.players.find((p) => p.id === dee.id)?.connected === false);
  const byName = await connect();
  const nameReturn = await joinRoom(byName, claim.code, 'Dee', null);
  if (hosted) {
    check('on a public server a typed name does not win a dropped seat', !nameReturn.ok);
    const deeAgain = await connect();
    const deeBack = await joinRoom(deeAgain, claim.code, 'Dee', dee.token);
    check('the real owner still gets that seat back with their token', deeBack.ok && deeBack.playerId === dee.id);
    Object.assign(dee, { socket: deeAgain.socket });
    deeAgain.socket.on('private', (priv) => {
      dee.priv = priv;
    });
  } else {
    check('at home a typed name gets a dropped seat back', nameReturn.ok && nameReturn.playerId === dee.id);
    check('the seat gets a new token when taken by name', nameReturn.ok && nameReturn.token !== dee.token);
    Object.assign(dee, { socket: byName.socket, token: nameReturn.ok ? nameReturn.token : dee.token });
    byName.socket.on('private', (priv) => {
      dee.priv = priv;
    });
  }

  console.log('\nRound 2 and host controls');
  check('a phone that is not the VIP cannot skip', /VIP/.test((await skip(other)) ?? ''));
  await skipTo(host, 'answering');
  await sleep(200);
  check('round 2 begins', host.state?.round === 2);
  check('the latecomer gets prompts from round 2', late.priv?.todo.length === 2 && late.priv.inRound === true);
  await skip(host);
  await until('first round 2 matchup', () => host.state?.matchup != null);
  check(
    'round 2 has a matchup for every player now in the room',
    host.state?.matchup?.total === host.state?.players.length,
    `${host.state?.matchup?.total} matchups for ${host.state?.players.length} players`,
  );

  console.log('\nKeeping people out');
  const unwanted = seats.find((p) => p.name === 'Mallory');
  if (!unwanted) throw new Error('the uninvited player is missing');
  check('the big screen removes a player in the middle of a game', (await kick(host, unwanted.id)) === null);
  await until('removed phone is told', () => unwanted.kicked);
  const sneakBack = await connect();
  const again = await joinRoom(sneakBack, claim.code, 'Mallory', unwanted.token);
  check('a removed player cannot get back in with their old seat', !again.ok && /removed/.test(again.error));
  seats.splice(seats.indexOf(unwanted), 1);
  check('a phone that is not the VIP cannot lock the room', /VIP/.test((await lock(other, true)) ?? ''));
  check('the big screen locks the room', (await lock(host, true)) === null);
  const outsider = await joinRoom(sneakBack, claim.code, 'Outsider', null);
  check('nobody new can join a locked room', !outsider.ok && /locked/.test(outsider.error));
  bo.socket.disconnect();
  await until('drop shown', () => host.state?.players.find((p) => p.id === bo.id)?.connected === false);
  const boAgain = await connect();
  const boBack = await joinRoom(boAgain, claim.code, 'Bo', bo.token);
  check('a player already in the game can still come back to a locked room', boBack.ok && boBack.playerId === bo.id);
  Object.assign(bo, { socket: boAgain.socket });
  boAgain.socket.on('state', (next) => {
    bo.state = next;
  });
  boAgain.socket.on('private', (next) => {
    bo.priv = next;
  });
  sneakBack.socket.close();
  await skipTo(host, 'finalAnswering');

  console.log('\nFinal round');
  await sleep(200);
  const twist = host.state?.final?.twist;
  check('the final round is the one the VIP chose (Same Word)', twist?.kind === 'shared' && typeof twist.word === 'string');
  const words = seats.map((p) => p.priv?.todo[0]?.twist?.word).filter(Boolean);
  check('every player is given the same word', words.length >= 4 && new Set(words).size === 1);
  const rebel = 'seventeen angry astronauts everywhere';
  check('an answer that breaks the rule is still accepted', (await answer(ann, 'final', rebel)) === null);
  await answerAll(seats.filter((p) => p !== ann));
  await until('final voting', () => phase(host) === 'finalVoting');
  await sleep(200);
  const options = host.state?.final?.answers ?? [];
  const annKey = ann.priv?.ownFinalKey ?? '';
  const boKey = bo.priv?.ownFinalKey ?? '';
  check('you cannot vote for your own answer', /cannot vote/.test((await finalVote(ann, annKey)) ?? ''));
  check('a final vote is accepted', (await finalVote(bo, annKey)) === null);
  check('a final vote can be undone', (await unvote(bo)) === null);
  await sleep(100);
  check('the undone vote is handed back', bo.priv?.votesLeft === 3);
  for (const player of seats) {
    const target = player === bo ? annKey : player === ann ? boKey : (options.find((o) => o.key !== player.priv?.ownFinalKey && o.text)?.key ?? boKey);
    for (let i = 0; i < 3; i++) await finalVote(player, target);
  }
  await until('final results', () => phase(host) === 'finalResult');
  const results = host.state?.final?.answers ?? [];
  const annResult = results.find((r) => r.authorId === ann.id);
  const boResult = results.find((r) => r.authorId === bo.id);
  check('the rule-breaker earns 150 per vote', annResult?.followedRule === false && annResult.points === (annResult.votes ?? 0) * 150);
  check('a rule-follower earns 300 per vote', boResult?.followedRule === true && boResult.points === (boResult.votes ?? 0) * 300);
  check('every final vote was counted', results.reduce((sum, r) => sum + (r.votes ?? 0), 0) === seats.length * 3);

  console.log('\nGame over and restart');
  await skipTo(host, 'gameOver');
  check('the game reaches game over', phase(host) === 'gameOver');
  check('a phone that is not the VIP cannot restart', /VIP/.test((await restart(other)) ?? ''));
  check('the VIP sends everyone back to the lobby', (await restart(vip)) === null);
  await until('lobby', () => phase(host) === 'lobby');
  check('going back to the lobby unlocks the room', host.state?.locked === false);
  check('players stay in the room with scores reset', (host.state?.players.length ?? 0) >= 4 && host.state?.players.every((p) => p.score === 0) === true);
  check('the chosen pack is remembered for the rematch', host.state?.settings.packId === 'food');
  check('names can be changed again', (await rename(bo, 'Bo')) === null);

  console.log('\nHost protection');
  const intruder = await connect();
  const grabbed = await claimRoom(intruder, { code: claim.code, key: 'made-up-key-0123456789' });
  check('a room code with a made-up key does not make you its host', grabbed !== null && grabbed.code !== claim.code);
  check('the intruder cannot restart or skip the real game', (await skip(intruder)) !== null || phase(host) === 'lobby');
  const sneak = await connect();
  await claimRoom(sneak, null);
  const sneakJoin = await joinRoom(sneak, claim.code, 'Sneak', null);
  check('a big-screen connection cannot join another room as a player', !sneakJoin.ok);
  await restart(sneak);
  await skip(sneak);
  await sleep(100);
  check('and so cannot carry host powers into that room', host.state?.players.some((p) => p.name === 'Sneak') === false);
  sneak.socket.close();
  const refreshed = await connect();
  const reclaimed = await claimRoom(refreshed, claim);
  check('the real big screen gets its room back after a refresh', reclaimed?.code === claim.code);

  for (const client of [host, intruder, refreshed, stranger, ...seats]) client.socket.close();
}

/** A short game per final-round variant: skip to the final and check its rule is applied. */
async function finalVariants(): Promise<void> {
  console.log('\nFinal-round variants');
  // One room for all four, restarted in between: a live server only lets one address open a few rooms.
  const host = await connect();
  const claim = await claimRoom(host, null);
  if (!claim) throw new Error('the server refused to open a room');
  const seats: Seat[] = [];
  for (const name of ['Ann', 'Bo', 'Cy']) seats.push(await seat(claim.code, name));
  const [ann] = seats;
  if (!ann) throw new Error('no seat');
  for (const kind of TWIST_KINDS) {
    const configured = await configure(ann, { finalMode: kind });
    const started = await start(ann);
    if (configured || started) throw new Error(`could not start the "${kind}" game: ${configured ?? started}`);
    await until('answering', () => phase(host) === 'answering');
    await skipTo(host, 'finalAnswering');
    await sleep(200);
    const mine = ann.priv?.todo[0]?.twist ?? null;
    const good = obey(mine, 'a');
    const rightKind = host.state?.final?.twist.kind === kind;
    const followed = mine !== null && followsTwist(good, mine) && !followsTwist('seventeen angry astronauts everywhere', mine);
    const secretsDiffer = kind !== 'secret' || new Set(seats.map((p) => p.priv?.todo[0]?.twist?.word)).size === 3;
    const secretHidden = kind !== 'secret' || host.state?.final?.twist.word === null;
    check(`"${kind}" final round deals its rule and checks answers against it`, rightKind && followed && secretsDiffer && secretHidden);
    await restart(host);
    await until('lobby', () => phase(host) === 'lobby');
  }
  for (const client of [host, ...seats]) client.socket.close();
}

async function edgeCases(): Promise<void> {
  console.log('\nEdge cases');
  const hostA = await connect();
  const roomA = await claimRoom(hostA, null);
  const hostB = await connect();
  const roomB = await claimRoom(hostB, null);
  if (!roomA || !roomB) throw new Error('the server refused to open a room');

  // One phone joins a second room on the same connection.
  const wanderer = await seat(roomA.code, 'Wanderer');
  await until('wanderer listed in the first room', () => hostA.state?.players.length === 1);
  const moved = await joinRoom(wanderer, roomB.code, 'Wanderer', null);
  await until('wanderer listed in the second room', () => hostB.state?.players.length === 1);
  await sleep(150);
  const left = hostA.state?.players.find((p) => p.id === wanderer.id);
  check('a phone that joins a second room is marked as gone from the first', moved.ok && (left === undefined || left.connected === false));

  // The VIP's phone blips: the role must not hop to the next player. A fresh room,
  // so the wanderer's leftover seat above cannot be the one holding the role.
  const hostC = await connect();
  const roomC = await claimRoom(hostC, null);
  if (!roomC) throw new Error('the server refused to open a room');
  const ann = await seat(roomC.code, 'Ann');
  const bo = await seat(roomC.code, 'Bo');
  const cy = await seat(roomC.code, 'Cy');
  await until('three players', () => hostC.state?.players.length === 3);
  check('the first player into the room is its VIP', hostC.state?.players.find((p) => p.isVip)?.id === ann.id);
  ann.socket.disconnect();
  await until('drop shown', () => hostC.state?.players.find((p) => p.id === ann.id)?.connected === false);
  check('the VIP keeps the role through a brief drop', hostC.state?.players.find((p) => p.isVip)?.id === ann.id);
  check('nobody else can start the game in that moment', /VIP/.test((await start(bo)) ?? ''));
  const again = await connect();
  const back = await joinRoom(again, roomC.code, 'Ann', ann.token);
  await sleep(100);
  check('and is still the VIP after reconnecting', back.ok && hostC.state?.players.find((p) => p.isVip)?.id === ann.id);
  again.socket.close();
  hostC.socket.close();
  for (const client of [hostA, hostB, wanderer, ann, bo, cy]) client.socket.close();
}

async function serverChecks(): Promise<void> {
  console.log('\nServer');
  const get = (path: string): Promise<Response> => fetch(`${url}${path}`);
  check('health check answers', (await get('/api/health')).ok);
  check('the join page and big screen load', (await get('/')).ok && (await get('/host')).ok);
  const rooms = await get('/api/rooms');
  if (hosted) {
    check('the list of open rooms is switched off in public', rooms.status === 404);
    check('the heavy narrator voice is not offered in public', (await get('/api/tts?text=hello')).status === 503);
  } else {
    check('the list of open rooms is available at home (for the bot script)', rooms.ok);
  }

  if (hosted && !remote) {
    // Run from one made-up address so the block is easy to trigger without affecting other checks.
    const host = await connect('203.0.113.200');
    const claim = await claimRoom(host, null);
    if (!claim) throw new Error('the server refused to open a room');
    const member = await connect('203.0.113.201');
    const inRoom = await joinRoom(member, claim.code, 'Member', null);
    let guesser = await connect('203.0.113.201');
    const opened = [guesser];
    let lastError = '';
    for (let i = 0; i < 45; i++) {
      // A fresh connection every 20 guesses, as a real script would, so the separate
      // per-connection message limit is not what stops it.
      if (i > 0 && i % 20 === 0) {
        guesser = await connect('203.0.113.201');
        opened.push(guesser);
      }
      const code = `ZZ${'BCDFGHJKLMNPQRSTVWXZ'[i % 20]}${'BCDFGHJKLMNPQRSTVWXZ'[Math.floor(i / 20)]}`;
      const miss = await joinRoom(guesser, code, 'g', null);
      if (!miss.ok) lastError = miss.error;
    }
    check('after too many wrong codes the address is told to wait', /Too many/.test(lastError), lastError);
    guesser = await connect('203.0.113.201');
    opened.push(guesser);
    const lucky = await joinRoom(guesser, claim.code, 'Lucky', null);
    check('a blocked address cannot join even with a correct code', !lucky.ok && /Too many/.test(lucky.error));
    const returning = await connect('203.0.113.201');
    const rejoin = inRoom.ok ? await joinRoom(returning, claim.code, 'Member', inRoom.token) : inRoom;
    check('a player already in a game can still reconnect from that address', rejoin.ok);
    const flooder = await connect('203.0.113.202');
    const floods = await Promise.all(Array.from({ length: 50 }, () => joinRoom(flooder, 'ZZZZ', 'f', null)));
    check(
      'a flooding connection gets an error the phone can show',
      floods.some((r) => !r.ok && /Slow down/.test(r.error)) && floods.every((r) => typeof r === 'object'),
    );
    for (const client of [host, member, returning, flooder, ...opened]) client.socket.close();
  }
}

async function main(): Promise<void> {
  let server: ChildProcess | null = null;
  if (!remote) {
    const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(PORT), ZINGERS_FAST: '1', ZINGERS_NO_VOICE: '1' };
    if (hosted) Object.assign(env, { PUBLIC_URL: 'https://zingers.example.com', RENDER: '1', HOST_SECRET: 'e2e-secret' });
    // A server left over from an earlier run would answer instead of the fresh one,
    // in whatever mode it was started, and the results would mean nothing.
    const taken = await fetch(`${url}/api/health`).then(
      () => true,
      () => false,
    );
    if (taken) {
      console.error(`Port ${PORT} is already in use. Stop whatever is running there (lsof -ti:${PORT} | xargs kill) and try again.`);
      process.exit(1);
    }
    // Its own process group, so stopping it also stops the node process npx starts underneath.
    server = spawn('npx', ['tsx', 'server/index.ts'], { env, stdio: 'ignore', detached: true });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${url}/api/health`)).ok) break;
      } catch {
        // Not up yet.
      }
      await sleep(150);
    }
  }
  console.log(`Testing ${url} in ${hosted ? 'hosted (public)' : 'local (home)'} mode`);
  try {
    await serverChecks();
    await fullGame();
    await finalVariants();
    // Three more rooms; skipped on a live site, where they would hit the per-address room limit.
    if (!remote) await edgeCases();
  } catch (error) {
    failures.push(`stopped early: ${error instanceof Error ? error.message : String(error)}`);
    console.log(`  FAIL  ${failures[failures.length - 1]}`);
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid);
      } catch {
        // Already gone.
      }
    }
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(failures.length ? 1 : 0);
}

void main();
