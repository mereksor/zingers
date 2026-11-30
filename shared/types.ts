import type { FinalMode, FinalTwist } from './twist.js';

export type Phase =
  | 'lobby'
  | 'answering'
  | 'voting'
  | 'matchupResult'
  | 'roundScores'
  | 'finalAnswering'
  | 'finalVoting'
  | 'finalResult'
  | 'gameOver';

export interface PlayerView {
  id: string;
  name: string;
  /** Which doodle this player wears: an index into AVATAR_NAMES. Unique within a room. */
  avatar: number;
  score: number;
  connected: boolean;
  isVip: boolean;
  /** Finished whatever the current phase asks of them (answering or voting). */
  done: boolean;
}

export interface MatchupAnswerView {
  /** Empty string means the player did not answer. */
  text: string;
  /** Null until the result is revealed, so nobody can peek at authorship. */
  authorId: string | null;
  votes: number | null;
  points: number | null;
  voterIds: string[] | null;
}

export interface MatchupView {
  index: number;
  total: number;
  prompt: string;
  answers: MatchupAnswerView[];
  sweepIndex: number | null;
  forfeit: boolean;
  /** Vote progress, so the big screen can show how many are still deciding. */
  votesIn: number;
  voters: number;
}

export interface FinalAnswerView {
  key: string;
  text: string;
  authorId: string | null;
  votes: number | null;
  points: number | null;
  /** 'secret' twist only: the word this author was given. Hidden until results. */
  secretWord: string | null;
  /** Whether the answer follows the round's rule. Hidden until results. */
  followedRule: boolean | null;
}

export interface FinalView {
  prompt: string;
  /** The round's rule as the whole room may see it (a secret word stays null here). */
  twist: FinalTwist;
  answers: FinalAnswerView[];
}

export interface PackInfo {
  id: string;
  name: string;
  description: string;
  mature: boolean;
  count: number;
}

export interface GameSettings {
  packId: string;
  finalMode: FinalMode;
}

export interface PublicState {
  code: string;
  phase: Phase;
  round: number;
  players: PlayerView[];
  /** Time left in the current phase, measured when the state was sent. */
  msLeft: number | null;
  matchup: MatchupView | null;
  final: FinalView | null;
  settings: GameSettings;
  /** When true, nobody new can join: only players already in the room can come back. */
  locked: boolean;
  packs: PackInfo[];
  joinUrl: string;
  minPlayers: number;
  maxPlayers: number;
}

export interface PromptTodo {
  promptId: string;
  text: string;
  /** Final round only: the rule for this player's answer. Optional, but breaking it halves the answer's points. */
  twist: FinalTwist | null;
}

export interface PrivateState {
  playerId: string;
  /** False for someone who joined after this round's prompts were dealt. */
  inRound: boolean;
  todo: PromptTodo[];
  canVote: boolean;
  isAuthor: boolean;
  voteChoice: number | null;
  votesLeft: number;
  ownFinalKey: string | null;
  finalVotes: string[];
}

export interface JoinRequest {
  code: string;
  name: string;
  /** Proves a returning player is who they say. Null for a first join. */
  token: string | null;
  /** The doodle they would like. Left out or already taken, the server picks a free one. */
  avatar?: number | null;
}

/** What a big screen needs to get its room back: the code, and a key only it was given. */
export interface HostClaim {
  code: string;
  key: string;
}

/**
 * `playerId` is public: everyone in the room sees it. `token` is private to this
 * player and is what lets them back in, so knowing someone's id is not enough to be them.
 */
export type JoinResult = { ok: true; playerId: string; token: string } | { ok: false; error: string };

export interface AnswerRequest {
  promptId: string;
  text: string;
}

/** Null means success; a string is an error message to show the player. */
export type Ack = (error: string | null) => void;

export interface ServerToClientEvents {
  state: (state: PublicState) => void;
  private: (state: PrivateState) => void;
  /** Sent to a phone whose player was removed from the room. */
  kicked: () => void;
}

export interface ClientToServerEvents {
  /** Replies with the room's claim, or null when the server will not open a room right now. */
  'host:create': (saved: HostClaim | null, ack: (claim: HostClaim | null) => void) => void;
  'player:join': (req: JoinRequest, ack: (res: JoinResult) => void) => void;
  'player:start': (ack: Ack) => void;
  'player:answer': (req: AnswerRequest, ack: Ack) => void;
  'player:vote': (choice: number, ack: Ack) => void;
  'player:finalVote': (key: string, ack: Ack) => void;
  'player:rename': (name: string, ack: Ack) => void;
  'player:avatar': (avatar: number, ack: Ack) => void;
  /** Does nothing but reply, so a client can tell a live connection from a dead one. */
  'net:check': (ack: () => void) => void;
  'player:finalUnvote': (ack: Ack) => void;
  /** Ends the current step early. Allowed for the big screen and for the VIP. */
  'room:skip': (ack: Ack) => void;
  /** Lobby only: choose the prompt pack and the final round. Big screen or VIP. */
  'room:settings': (settings: Partial<GameSettings>, ack: Ack) => void;
  /** Removes a player between games. Big screen only. */
  'room:kick': (playerId: string, ack: Ack) => void;
  /** Closes or reopens the room to new players. Big screen or VIP. */
  'room:lock': (locked: boolean, ack: Ack) => void;
  /** Back to the lobby from anywhere. Allowed for the big screen and for the VIP. */
  'room:restart': (ack: Ack) => void;
}
