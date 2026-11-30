import { randomUUID } from 'node:crypto';
import type {
  FinalView,
  GameSettings,
  JoinResult,
  MatchupView,
  PackInfo,
  Phase,
  PrivateState,
  PromptTodo,
  PublicState,
} from '../shared/types.js';
import { AVATAR_COUNT, isAvatar } from '../shared/avatars.js';
import { TWIST_KINDS, followsTwist, type FinalTwist, type TwistKind } from '../shared/twist.js';
import { DEFAULT_PACK, listPacks, loadPrompts, loadWords } from './prompts.js';
import {
  FINAL_POINTS_PER_VOTE,
  FINAL_POINTS_PER_VOTE_NO_WORD,
  FINAL_VOTES_PER_PLAYER,
  forfeitPoints,
  pairPlayers,
  scoreMatchup,
  shuffle,
} from './scoring.js';

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 10;
export const MAX_NAME_LENGTH = 12;
export const MAX_ANSWER_LENGTH = 80;
const HEAD_TO_HEAD_ROUNDS = 2;
const FINAL_PROMPT_ID = 'final';
// Common letters, so avoiding one actually takes some thought.
const BANNED_LETTERS = ['E', 'A', 'O', 'S', 'T'];

export interface Timing {
  answerMs: number;
  voteMs: number;
  resultMs: number;
  scoresMs: number;
  finalAnswerMs: number;
  finalVoteMs: number;
  finalResultMs: number;
  /** How long a dropped player is still waited for before the game moves on without them. */
  graceMs: number;
}

export const DEFAULT_TIMING: Timing = {
  answerMs: 90_000,
  // Long enough for the narrator to read both answers aloud before people pick.
  voteMs: 30_000,
  resultMs: 7_000,
  scoresMs: 10_000,
  finalAnswerMs: 75_000,
  // Up to 9 answers to read on a phone, so this gets longer than a head-to-head vote.
  finalVoteMs: 45_000,
  finalResultMs: 15_000,
  graceMs: 12_000,
};

interface Player {
  /** Public: shown to everyone in the room. */
  id: string;
  /** Private: only this player's phone holds it, and it is what lets them rejoin. */
  token: string;
  name: string;
  avatar: number;
  score: number;
  connected: boolean;
  /** When the player dropped. Phones blip constantly (screen lock, app switch), so a drop is not treated as leaving right away. */
  awaySince: number | null;
}

interface Matchup {
  id: string;
  prompt: string;
  authors: [string, string];
  /** Null = not submitted yet. Empty string = ran out of time. */
  answers: [string | null, string | null];
  votes: Map<string, 0 | 1>;
  points: [number, number] | null;
  sweepIndex: number | null;
  forfeit: boolean;
}

interface FinalRound {
  prompt: string;
  answers: Map<string, string | null>;
  kind: TwistKind;
  /** The word each player is asked to include: all different for 'secret', all the same for 'shared'. */
  words: Map<string, string>;
  /** 'banned' twist: the letter nobody may use. */
  letter: string | null;
  /** Author ids in display order, shuffled so position reveals nothing. */
  order: string[];
  votesByVoter: Map<string, string[]>;
  resolved: boolean;
}

export type PublicGameState = Omit<PublicState, 'joinUrl'>;

export class Game {
  phase: Phase = 'lobby';
  round = 0;
  private players: Player[] = [];
  private matchups: Matchup[] = [];
  private matchupIndex = 0;
  private final: FinalRound | null = null;
  private deadline: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private deck: string[] = [];
  private graceTimers = new Set<ReturnType<typeof setTimeout>>();
  /** Whether a disconnected player's seat can be reclaimed by typing their name. Off on a public server. */
  allowNameReturn = true;
  private locked = false;
  private banned = new Set<string>();

  constructor(
    readonly code: string,
    private readonly onChange: () => void,
    private readonly timing: Timing = DEFAULT_TIMING,
    private readonly promptSource: (packId: string) => string[] = loadPrompts,
    private readonly wordSource: () => string[] = loadWords,
    private readonly packSource: () => PackInfo[] = listPacks,
  ) {}

  // ---- Settings ------------------------------------------------------------

  private settings: GameSettings = { packId: DEFAULT_PACK, finalMode: 'random' };
  private lastTwist: TwistKind | null = null;

  /** Chooses the prompt pack and final round. `byId` is a player (must be the VIP) or null for the big screen. */
  configure(byId: string | null, change: Partial<GameSettings>): string | null {
    if (byId !== null && byId !== this.vipId) return 'Only the VIP can change the settings.';
    if (this.phase !== 'lobby') return 'Settings can only be changed in the lobby.';
    if (change.packId !== undefined) {
      if (!this.packSource().some((pack) => pack.id === change.packId)) return 'That prompt pack does not exist.';
      if (change.packId !== this.settings.packId) {
        this.settings.packId = change.packId;
        // Leftover cards from the previous pack must not leak into this one.
        this.deck = [];
      }
    }
    if (change.finalMode !== undefined) {
      if (change.finalMode !== 'random' && !TWIST_KINDS.includes(change.finalMode)) return 'That final round does not exist.';
      this.settings.finalMode = change.finalMode;
    }
    this.onChange();
    return null;
  }

  private pickTwist(): TwistKind {
    if (this.settings.finalMode !== 'random') return this.settings.finalMode;
    // Avoid the same final round twice in a row in one room.
    const options = TWIST_KINDS.filter((kind) => kind !== this.lastTwist);
    return options[Math.floor(Math.random() * options.length)] ?? 'shared';
  }

  private twistFor(playerId: string): FinalTwist | null {
    const final = this.final;
    if (!final) return null;
    return { kind: final.kind, word: final.words.get(playerId) ?? null, letter: final.letter };
  }

  // ---- Players -------------------------------------------------------------

  join(rawName: string, token: string | null, wantedAvatar: number | null = null): JoinResult {
    const name = rawName.trim().slice(0, MAX_NAME_LENGTH);

    if (token && this.banned.has(token)) return { ok: false, error: 'You were removed from this room.' };
    const byToken = token ? this.players.find((p) => p.token === token) : undefined;
    // Lets someone back in by name after clearing their browser or switching phones.
    // Only among people who trust each other: on a public server a name is not proof of anything.
    const byName =
      !byToken && this.allowNameReturn
        ? this.players.find((p) => !p.connected && p.name.toLowerCase() === name.toLowerCase())
        : undefined;
    const returning = byToken ?? byName;
    if (returning) {
      // A seat handed over by name gets a new token, so the device that held the old
      // one cannot keep acting as this player alongside the new one.
      if (byName) returning.token = randomUUID();
      returning.connected = true;
      returning.awaySince = null;
      this.onChange();
      return { ok: true, playerId: returning.id, token: returning.token };
    }

    if (this.locked) return { ok: false, error: 'This room is locked. Ask the host to unlock it.' };
    if (!name) return { ok: false, error: 'Enter a name.' };
    if (this.players.length >= MAX_PLAYERS) return { ok: false, error: 'That room is full.' };
    if (this.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: 'Someone already has that name.' };
    }

    const player: Player = {
      id: randomUUID(),
      token: randomUUID(),
      name,
      avatar: this.freeAvatar(wantedAvatar),
      score: 0,
      connected: true,
      awaySince: null,
    };
    this.players.push(player);
    // Someone arriving mid-game can vote right away and gets prompts from the next round.
    // In the final round that means a ballot but no answer of their own.
    if (this.final && (this.phase === 'finalAnswering' || this.phase === 'finalVoting')) {
      this.final.votesByVoter.set(player.id, []);
    }
    this.onChange();
    return { ok: true, playerId: player.id, token: player.token };
  }

  disconnect(playerId: string): void {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return;
    player.connected = false;
    player.awaySince = Date.now();
    this.onChange();
    // Give them a moment to come back before the game stops waiting for them.
    const timer = setTimeout(() => {
      this.graceTimers.delete(timer);
      this.settleAfterDrop(playerId);
    }, this.timing.graceMs);
    this.graceTimers.add(timer);
  }

  /** Runs once a dropped player's grace period is over and they are still gone. */
  private settleAfterDrop(playerId: string): void {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || player.connected) return;
    if (this.phase === 'lobby') {
      this.players = this.players.filter((p) => p.id !== playerId);
      this.onChange();
      return;
    }
    // A player who is really gone must not stall a phase that was only waiting on them.
    if (this.phase === 'answering' && this.allAnswered()) this.endAnswering();
    else if (this.phase === 'voting' && this.votingDone()) this.resolveMatchup();
    else if (this.phase === 'finalAnswering' && this.allFinalAnswered()) this.endFinalAnswering();
    else if (this.phase === 'finalVoting' && this.finalVotingDone()) this.resolveFinal();
    else this.onChange();
  }

  /** Removes a player from the lobby (a mistyped name, or someone who left). */
  kick(playerId: string): string | null {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return 'That player has already left.';
    // Their phone still holds this token; without the ban it would walk straight back in.
    this.banned.add(player.token);
    if (this.phase === 'lobby' || this.phase === 'gameOver') {
      this.players = this.players.filter((p) => p.id !== playerId);
      this.onChange();
      return null;
    }
    // Mid-game their answers and votes are already part of the round, so the seat stays
    // on the scoreboard but is treated as gone for good: nothing waits on it, and
    // later rounds are dealt without it.
    player.connected = false;
    player.awaySince = 0;
    this.settleAfterDrop(playerId);
    return null;
  }

  /** Closes the room to newcomers, or reopens it. `byId` is a player (must be the VIP) or null for the big screen. */
  setLocked(byId: string | null, locked: boolean): string | null {
    if (byId !== null && byId !== this.vipId) return 'Only the VIP can lock the room.';
    this.locked = locked;
    this.onChange();
    return null;
  }

  rename(playerId: string, rawName: string): string | null {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return 'You are not in this game.';
    if (this.phase !== 'lobby' && this.phase !== 'gameOver') return 'You can change your name between games.';
    const name = rawName.trim().slice(0, MAX_NAME_LENGTH);
    if (!name) return 'Enter a name.';
    if (this.players.some((p) => p.id !== playerId && p.name.toLowerCase() === name.toLowerCase())) {
      return 'Someone already has that name.';
    }
    player.name = name;
    this.onChange();
    return null;
  }

  /** Whether this private token belongs to a player here. Used to let known players past a join block. */
  hasToken(token: string): boolean {
    return this.players.some((p) => p.token === token);
  }

  /**
   * The wanted doodle if nobody has it, otherwise a random free one. There are more
   * doodles than seats, so every player in a room always gets their own.
   */
  private freeAvatar(wanted: number | null): number {
    const taken = new Set(this.players.map((p) => p.avatar));
    if (isAvatar(wanted) && !taken.has(wanted)) return wanted;
    const free = Array.from({ length: AVATAR_COUNT }, (_, i) => i).filter((i) => !taken.has(i));
    return free[Math.floor(Math.random() * free.length)] ?? 0;
  }

  /** Lets a player swap doodles between games, for one nobody else is wearing. */
  setAvatar(playerId: string, avatar: number): string | null {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return 'You are not in this game.';
    if (this.phase !== 'lobby' && this.phase !== 'gameOver') return 'You can change your avatar between games.';
    if (!isAvatar(avatar)) return 'That avatar does not exist.';
    if (this.players.some((p) => p.id !== playerId && p.avatar === avatar)) return 'Someone already picked that one.';
    player.avatar = avatar;
    this.onChange();
    return null;
  }

  hasPlayer(playerId: string): boolean {
    return this.players.some((p) => p.id === playerId);
  }

  get isEmpty(): boolean {
    return this.players.every((p) => !p.connected);
  }

  private get vipId(): string | null {
    // The VIP keeps the role through a brief drop (the same grace period used for
    // waiting on answers), so the Start button does not hop between phones on a blip.
    return (this.players.find((p) => this.isAwaited(p.id)) ?? this.players[0])?.id ?? null;
  }

  /** True while the game should still wait on this player: connected, or dropped only moments ago. */
  private isAwaited(playerId: string): boolean {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return false;
    if (player.connected) return true;
    return player.awaySince !== null && Date.now() - player.awaySince < this.timing.graceMs;
  }

  private addScore(playerId: string, points: number): void {
    const player = this.players.find((p) => p.id === playerId);
    if (player) player.score += points;
  }

  // ---- Flow ----------------------------------------------------------------

  start(byId: string): string | null {
    if (byId !== this.vipId) return 'Only the VIP can start the game.';
    if (this.phase !== 'lobby') return 'The game has already started.';
    const present = this.players.filter((p) => p.connected);
    if (present.length < MIN_PLAYERS) return `You need at least ${MIN_PLAYERS} players.`;
    // Anyone whose phone has dropped out of the lobby would only produce blank answers.
    this.players = present;

    for (const p of this.players) p.score = 0;
    // The deck carries over between games in a room, so a rematch gets fresh prompts.
    this.startRound(1);
    return null;
  }

  /**
   * Sends everyone back to the lobby from any point in the game. `byId` is a
   * player (who must be the VIP) or null when the big screen asked.
   */
  restart(byId: string | null): string | null {
    if (byId !== null && byId !== this.vipId) return 'Only the VIP can restart.';
    if (this.phase === 'lobby') return null;
    this.clearTimer();
    this.players = this.players.filter((p) => p.connected);
    for (const p of this.players) p.score = 0;
    this.phase = 'lobby';
    // Back in the lobby the point is to let people in again.
    this.locked = false;
    this.round = 0;
    this.matchups = [];
    this.final = null;
    this.onChange();
    return null;
  }

  /**
   * Ends the current step early: stops waiting for answers or votes, or moves
   * past a results screen. `byId` is a player (must be the VIP) or null for the big screen.
   */
  skip(byId: string | null): string | null {
    if (byId !== null && byId !== this.vipId) return 'Only the VIP can skip.';
    switch (this.phase) {
      case 'answering':
        this.endAnswering();
        return null;
      case 'voting':
        this.resolveMatchup();
        return null;
      case 'matchupResult':
        this.clearTimer();
        this.nextMatchup();
        return null;
      case 'roundScores':
        this.clearTimer();
        this.startRound(this.round + 1);
        return null;
      case 'finalAnswering':
        this.endFinalAnswering();
        return null;
      case 'finalVoting':
        this.resolveFinal();
        return null;
      case 'finalResult':
        this.clearTimer();
        this.phase = 'gameOver';
        this.onChange();
        return null;
      default:
        return 'There is nothing to skip right now.';
    }
  }

  dispose(): void {
    this.clearTimer();
    for (const timer of this.graceTimers) clearTimeout(timer);
    this.graceTimers.clear();
  }

  private startRound(round: number): void {
    this.round = round;
    // Deal only to players who are still here: someone long gone would forfeit every
    // matchup and hand out free points. Too few left to pair up, and everyone is dealt in.
    const present = this.players.filter((p) => this.isAwaited(p.id));
    const ids = (present.length >= MIN_PLAYERS ? present : this.players).map((p) => p.id);

    if (round <= HEAD_TO_HEAD_ROUNDS) {
      this.matchups = pairPlayers(shuffle(ids)).map((pair): Matchup => ({
        id: randomUUID(),
        prompt: this.drawPrompt(),
        // Coin flip so screen position does not follow the pairing order.
        authors: Math.random() < 0.5 ? pair : [pair[1], pair[0]],
        answers: [null, null],
        votes: new Map(),
        points: null,
        sweepIndex: null,
        forfeit: false,
      }));
      this.matchupIndex = 0;
      this.phase = 'answering';
      this.setTimer(this.timing.answerMs, () => this.endAnswering());
    } else {
      const kind = this.pickTwist();
      this.lastTwist = kind;
      const words = shuffle(this.wordSource());
      const wordFor = (i: number): string | null =>
        kind === 'secret' ? (words[i % words.length] ?? null) : kind === 'shared' ? (words[0] ?? null) : null;
      const wordEntries: [string, string][] = [];
      ids.forEach((id, i) => {
        const word = wordFor(i);
        if (word) wordEntries.push([id, word]);
      });
      this.final = {
        prompt: this.drawPrompt(),
        answers: new Map(ids.map((id) => [id, null])),
        kind,
        words: new Map(wordEntries),
        letter: kind === 'banned' ? (BANNED_LETTERS[Math.floor(Math.random() * BANNED_LETTERS.length)] ?? 'E') : null,
        order: shuffle(ids),
        votesByVoter: new Map(ids.map((id) => [id, []])),
        resolved: false,
      };
      this.phase = 'finalAnswering';
      this.setTimer(this.timing.finalAnswerMs, () => this.endFinalAnswering());
    }
    this.onChange();
  }

  private drawPrompt(): string {
    if (this.deck.length === 0) this.deck = shuffle(this.promptSource(this.settings.packId));
    const raw = this.deck.pop() ?? 'Say something funny';
    const names = this.players.map((p) => p.name);
    return raw.replaceAll('{name}', () => names[Math.floor(Math.random() * names.length)] ?? 'someone');
  }

  // ---- Answering -----------------------------------------------------------

  answer(playerId: string, promptId: string, text: string): string | null {
    const clean = text.trim().slice(0, MAX_ANSWER_LENGTH);
    if (!clean) return 'Type an answer first.';

    if (this.phase === 'answering') {
      const matchup = this.matchups.find((m) => m.id === promptId);
      const slot = matchup ? matchup.authors.indexOf(playerId) : -1;
      if (!matchup || slot < 0) return 'That prompt is not yours.';
      if (matchup.answers[slot] !== null) return 'You already answered that one.';
      matchup.answers[slot] = clean;
      if (this.allAnswered()) this.endAnswering();
      else this.onChange();
      return null;
    }

    if (this.phase === 'finalAnswering' && this.final && promptId === FINAL_PROMPT_ID) {
      if (!this.final.answers.has(playerId)) return 'You are not in this round.';
      if (this.final.answers.get(playerId) !== null) return 'You already answered.';
      this.final.answers.set(playerId, clean);
      if (this.allFinalAnswered()) this.endFinalAnswering();
      else this.onChange();
      return null;
    }

    return 'Answers are closed.';
  }

  private allAnswered(): boolean {
    return this.matchups.every((m) =>
      m.authors.every((author, i) => m.answers[i] !== null || !this.isAwaited(author)),
    );
  }

  private endAnswering(): void {
    this.clearTimer();
    for (const m of this.matchups) {
      m.answers = [m.answers[0] ?? '', m.answers[1] ?? ''];
    }
    this.matchupIndex = 0;
    this.beginMatchup();
  }

  // ---- Head-to-head voting -------------------------------------------------

  private get currentMatchup(): Matchup | null {
    return this.matchups[this.matchupIndex] ?? null;
  }

  private beginMatchup(): void {
    const matchup = this.currentMatchup;
    if (!matchup) return;
    if (!matchup.answers[0] || !matchup.answers[1]) {
      matchup.forfeit = true;
      this.resolveMatchup();
      return;
    }
    this.phase = 'voting';
    this.setTimer(this.timing.voteMs, () => this.resolveMatchup());
    if (this.votingDone()) this.resolveMatchup();
    else this.onChange();
  }

  vote(playerId: string, choice: number): string | null {
    const matchup = this.currentMatchup;
    if (this.phase !== 'voting' || !matchup) return 'Voting is closed.';
    if (!this.hasPlayer(playerId)) return 'You are not in this game.';
    if (matchup.authors.includes(playerId)) return 'You cannot vote on your own matchup.';
    if (matchup.votes.has(playerId)) return 'You already voted.';
    if (choice !== 0 && choice !== 1) return 'Pick one of the two answers.';
    matchup.votes.set(playerId, choice);
    if (this.votingDone()) this.resolveMatchup();
    else this.onChange();
    return null;
  }

  private votingDone(): boolean {
    const matchup = this.currentMatchup;
    if (!matchup) return true;
    return this.players
      .filter((p) => this.isAwaited(p.id) && !matchup.authors.includes(p.id))
      .every((p) => matchup.votes.has(p.id));
  }

  private resolveMatchup(): void {
    this.clearTimer();
    const matchup = this.currentMatchup;
    if (!matchup) return;

    if (matchup.forfeit) {
      const win = forfeitPoints(this.round);
      matchup.points = [matchup.answers[0] ? win : 0, matchup.answers[1] ? win : 0];
    } else {
      const tally: [number, number] = [0, 0];
      for (const choice of matchup.votes.values()) tally[choice] += 1;
      const score = scoreMatchup(tally, this.round);
      matchup.points = score.points;
      matchup.sweepIndex = score.sweepIndex;
    }
    this.addScore(matchup.authors[0], matchup.points[0]);
    this.addScore(matchup.authors[1], matchup.points[1]);

    this.phase = 'matchupResult';
    this.setTimer(this.timing.resultMs, () => this.nextMatchup());
    this.onChange();
  }

  private nextMatchup(): void {
    this.matchupIndex += 1;
    if (this.matchupIndex < this.matchups.length) {
      this.beginMatchup();
      return;
    }
    this.phase = 'roundScores';
    this.setTimer(this.timing.scoresMs, () => this.startRound(this.round + 1));
    this.onChange();
  }

  // ---- Final round ---------------------------------------------------------

  private allFinalAnswered(): boolean {
    const final = this.final;
    if (!final) return true;
    return [...final.answers].every(([id, text]) => text !== null || !this.isAwaited(id));
  }

  private endFinalAnswering(): void {
    this.clearTimer();
    const final = this.final;
    if (!final) return;
    for (const [id, text] of final.answers) final.answers.set(id, text ?? '');
    this.phase = 'finalVoting';
    this.setTimer(this.timing.finalVoteMs, () => this.resolveFinal());
    if (this.finalVotingDone()) this.resolveFinal();
    else this.onChange();
  }

  private finalKey(authorId: string): string {
    return `a${this.final?.order.indexOf(authorId) ?? -1}`;
  }

  /** Answers a voter may pick: not their own, and not blank. */
  private votableFor(voterId: string): string[] {
    const final = this.final;
    if (!final) return [];
    return final.order.filter((id) => id !== voterId && Boolean(final.answers.get(id)));
  }

  private finalVotesLeft(voterId: string): number {
    // No ballot means they are not part of this round, so nothing waits on them.
    if (!this.final?.votesByVoter.has(voterId)) return 0;
    if (this.votableFor(voterId).length === 0) return 0;
    const used = this.final?.votesByVoter.get(voterId)?.length ?? 0;
    return Math.max(0, FINAL_VOTES_PER_PLAYER - used);
  }

  /** Takes back the most recent final-round vote, for a mis-tap. */
  finalUnvote(playerId: string): string | null {
    const cast = this.final?.votesByVoter.get(playerId);
    if (this.phase !== 'finalVoting' || !cast) return 'Voting is closed.';
    if (cast.length === 0) return 'You have no votes to take back.';
    cast.pop();
    this.onChange();
    return null;
  }

  finalVote(playerId: string, key: string): string | null {
    const final = this.final;
    if (this.phase !== 'finalVoting' || !final) return 'Voting is closed.';
    const cast = final.votesByVoter.get(playerId);
    if (!cast) return 'You are not in this round.';
    const authorId = this.votableFor(playerId).find((id) => this.finalKey(id) === key);
    if (!authorId) return 'You cannot vote for that answer.';
    if (cast.length >= FINAL_VOTES_PER_PLAYER) return 'You are out of votes.';
    cast.push(authorId);
    if (this.finalVotingDone()) this.resolveFinal();
    else this.onChange();
    return null;
  }

  private finalVotingDone(): boolean {
    return this.players.filter((p) => this.isAwaited(p.id)).every((p) => this.finalVotesLeft(p.id) === 0);
  }

  private finalTally(): Map<string, number> {
    const tally = new Map<string, number>();
    for (const cast of this.final?.votesByVoter.values() ?? []) {
      for (const authorId of cast) tally.set(authorId, (tally.get(authorId) ?? 0) + 1);
    }
    return tally;
  }

  private followedRule(authorId: string): boolean {
    const twist = this.twistFor(authorId);
    return twist !== null && followsTwist(this.final?.answers.get(authorId) ?? '', twist);
  }

  /** Any answer is accepted; breaking the round's rule only makes each vote worth less. */
  private finalPoints(authorId: string, votes: number): number {
    return votes * (this.followedRule(authorId) ? FINAL_POINTS_PER_VOTE : FINAL_POINTS_PER_VOTE_NO_WORD);
  }

  private resolveFinal(): void {
    this.clearTimer();
    const final = this.final;
    if (!final) return;
    for (const [authorId, votes] of this.finalTally()) {
      this.addScore(authorId, this.finalPoints(authorId, votes));
    }
    final.resolved = true;
    this.phase = 'finalResult';
    this.setTimer(this.timing.finalResultMs, () => {
      this.phase = 'gameOver';
      this.onChange();
    });
    this.onChange();
  }

  // ---- Timers --------------------------------------------------------------

  private setTimer(ms: number, onExpire: () => void): void {
    this.clearTimer();
    this.deadline = Date.now() + ms;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.deadline = null;
      onExpire();
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
  }

  // ---- Views ---------------------------------------------------------------

  private isDone(playerId: string): boolean {
    switch (this.phase) {
      case 'answering':
        return this.matchups.every((m) => {
          const slot = m.authors.indexOf(playerId);
          return slot < 0 || m.answers[slot] !== null;
        });
      case 'voting': {
        const m = this.currentMatchup;
        return !m || m.authors.includes(playerId) || m.votes.has(playerId);
      }
      case 'finalAnswering':
        return this.final?.answers.get(playerId) !== null;
      case 'finalVoting':
        return this.finalVotesLeft(playerId) === 0;
      default:
        return false;
    }
  }

  private matchupView(): MatchupView | null {
    const m = this.currentMatchup;
    if (!m || (this.phase !== 'voting' && this.phase !== 'matchupResult')) return null;
    const reveal = this.phase === 'matchupResult';
    return {
      index: this.matchupIndex,
      total: this.matchups.length,
      prompt: m.prompt,
      sweepIndex: reveal ? m.sweepIndex : null,
      forfeit: m.forfeit,
      votesIn: m.votes.size,
      voters: this.players.filter((p) => p.connected && !m.authors.includes(p.id)).length,
      answers: m.answers.map((text, i) => {
        const voterIds = [...m.votes].filter(([, choice]) => choice === i).map(([id]) => id);
        return {
          text: text ?? '',
          authorId: reveal ? (m.authors[i] ?? null) : null,
          votes: reveal ? voterIds.length : null,
          points: reveal ? (m.points?.[i] ?? 0) : null,
          voterIds: reveal ? voterIds : null,
        };
      }),
    };
  }

  private finalView(): FinalView | null {
    const final = this.final;
    if (!final || !['finalAnswering', 'finalVoting', 'finalResult'].includes(this.phase)) return null;
    // A shared word is public; secret words stay off the big screen until results.
    const twist: FinalTwist = {
      kind: final.kind,
      word: final.kind === 'shared' ? ([...final.words.values()][0] ?? null) : null,
      letter: final.letter,
    };
    if (this.phase === 'finalAnswering') return { prompt: final.prompt, twist, answers: [] };
    const tally = this.finalTally();
    return {
      prompt: final.prompt,
      twist,
      answers: final.order.map((authorId) => {
        const votes = tally.get(authorId) ?? 0;
        return {
          key: this.finalKey(authorId),
          text: final.answers.get(authorId) ?? '',
          authorId: final.resolved ? authorId : null,
          secretWord: final.resolved && final.kind === 'secret' ? (final.words.get(authorId) ?? null) : null,
          followedRule: final.resolved ? this.followedRule(authorId) : null,
          votes: final.resolved ? votes : null,
          points: final.resolved ? this.finalPoints(authorId, votes) : null,
        };
      }),
    };
  }

  publicState(): PublicGameState {
    const vipId = this.vipId;
    return {
      code: this.code,
      phase: this.phase,
      round: this.round,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        score: p.score,
        connected: p.connected,
        isVip: p.id === vipId,
        done: this.isDone(p.id),
      })),
      msLeft: this.deadline === null ? null : Math.max(0, this.deadline - Date.now()),
      matchup: this.matchupView(),
      final: this.finalView(),
      settings: { ...this.settings },
      locked: this.locked,
      packs: this.packSource(),
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
    };
  }

  privateState(playerId: string): PrivateState {
    const todo: PromptTodo[] = [];
    if (this.phase === 'answering') {
      for (const m of this.matchups) {
        const slot = m.authors.indexOf(playerId);
        if (slot >= 0 && m.answers[slot] === null) todo.push({ promptId: m.id, text: m.prompt, twist: null });
      }
    } else if (this.phase === 'finalAnswering' && this.final?.answers.get(playerId) === null) {
      todo.push({
        promptId: FINAL_PROMPT_ID,
        text: this.final.prompt,
        twist: this.twistFor(playerId),
      });
    }

    const m = this.phase === 'voting' ? this.currentMatchup : null;
    const isAuthor = m ? m.authors.includes(playerId) : false;
    const voteChoice = m?.votes.get(playerId) ?? null;
    const inFinalVote = this.phase === 'finalVoting' && this.final !== null;

    return {
      playerId,
      inRound:
        this.phase === 'finalAnswering' || this.phase === 'finalVoting' || this.phase === 'finalResult'
          ? (this.final?.answers.has(playerId) ?? false)
          : this.matchups.some((mu) => mu.authors.includes(playerId)),
      todo,
      isAuthor,
      voteChoice,
      canVote: m !== null && !isAuthor && voteChoice === null,
      votesLeft: inFinalVote ? this.finalVotesLeft(playerId) : 0,
      ownFinalKey: this.final ? this.finalKey(playerId) : null,
      finalVotes: (this.final?.votesByVoter.get(playerId) ?? []).map((id) => this.finalKey(id)),
    };
  }
}
