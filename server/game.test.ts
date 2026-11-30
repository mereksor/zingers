import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Game, MAX_PLAYERS, type Timing } from './game';
import type { FinalTwist } from '../shared/twist';
import { AVATAR_COUNT } from '../shared/avatars';
import { TWIST_KINDS, followsTwist } from '../shared/twist';
import { listPacks, loadPrompts, loadWords } from './prompts';
import { FINAL_POINTS_PER_VOTE, FINAL_POINTS_PER_VOTE_NO_WORD, pairPlayers, scoreMatchup } from './scoring';

/** Each test player's private rejoin token, by public id. */
const tokenOf = new Map<string, string>();

/** An answer that follows whatever rule the final round has (or any answer when there is no rule). */
function obey(twist: FinalTwist | null, tag: string): string {
  if (!twist) return `answer from ${tag}`;
  if (twist.kind === 'three') return 'uno dos tres';
  // "hmm" avoids every letter the ban can pick.
  if (twist.kind === 'banned') return 'hmm';
  return `hmm ${twist.word}`;
}

describe('scoreMatchup', () => {
  it('splits the pool by vote share', () => {
    expect(scoreMatchup([3, 1], 1)).toEqual({ points: [750, 250], sweepIndex: null });
  });

  it('adds a sweep bonus when one answer takes every vote', () => {
    expect(scoreMatchup([0, 4], 2)).toEqual({ points: [0, 2500], sweepIndex: 1 });
  });

  it('does not call a single vote a sweep', () => {
    expect(scoreMatchup([1, 0], 1)).toEqual({ points: [1000, 0], sweepIndex: null });
  });

  it('gives nothing when nobody votes', () => {
    expect(scoreMatchup([0, 0], 2)).toEqual({ points: [0, 0], sweepIndex: null });
  });
});

describe('pairPlayers', () => {
  it.each([3, 4, 5, 8])('puts each of %i players in exactly two matchups', (n) => {
    const ids = Array.from({ length: n }, (_, i) => `p${i}`);
    const pairs = pairPlayers(ids);
    expect(pairs).toHaveLength(n);
    for (const id of ids) {
      expect(pairs.filter((pair) => pair.includes(id))).toHaveLength(2);
    }
    for (const [a, b] of pairs) expect(a).not.toBe(b);
  });
});

describe('Game flow', () => {
  const timing: Timing = {
    answerMs: 1000,
    voteMs: 1000,
    resultMs: 100,
    scoresMs: 100,
    finalAnswerMs: 1000,
    finalVoteMs: 1000,
    finalResultMs: 100,
    graceMs: 300,
  };
  const prompts = (): string[] => Array.from({ length: 20 }, (_, i) => `Prompt ${i} for {name}`);

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(names: string[]): { game: Game; ids: string[] } {
    const game = new Game('TEST', () => undefined, timing, prompts, () => ['kazoo', 'llama', 'gravy']);
    const ids = names.map((name) => {
      const result = game.join(name, null);
      if (!result.ok) throw new Error(result.error);
      tokenOf.set(result.playerId, result.token);
      return result.playerId;
    });
    return { game, ids };
  }

  function answerEverything(game: Game, ids: string[]): void {
    for (const id of ids) {
      for (const todo of game.privateState(id).todo) {
        expect(game.answer(id, todo.promptId, obey(todo.twist, id))).toBeNull();
      }
    }
  }

  function voteThroughRound(game: Game, ids: string[]): void {
    while (game.phase === 'voting' || game.phase === 'matchupResult') {
      if (game.phase === 'voting') {
        for (const id of ids) {
          if (game.privateState(id).canVote) expect(game.vote(id, 0)).toBeNull();
        }
      } else {
        vi.advanceTimersByTime(timing.resultMs);
      }
    }
  }

  it('rejects starting with too few players or by a non-VIP', () => {
    const { game, ids } = setup(['Ann', 'Bo']);
    expect(game.start(ids[0] as string)).toMatch(/at least 3/);
    game.join('Cy', null);
    expect(game.start(ids[1] as string)).toMatch(/VIP/);
  });

  it('rejects duplicate names, before and during a game', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    expect(game.join('ann', null)).toEqual({ ok: false, error: 'Someone already has that name.' });
    game.start(ids[0] as string);
    expect(game.join('BO', null)).toEqual({ ok: false, error: 'Someone already has that name.' });
  });

  it('plays a full game from lobby to game over', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy', 'Dee']);
    expect(game.start(ids[0] as string)).toBeNull();

    for (const round of [1, 2]) {
      expect(game.phase).toBe('answering');
      expect(game.round).toBe(round);
      for (const id of ids) expect(game.privateState(id).todo).toHaveLength(2);
      answerEverything(game, ids);
      expect(game.phase).toBe('voting');
      // Authors stay hidden while votes are open.
      expect(game.publicState().matchup?.answers.every((a) => a.authorId === null)).toBe(true);
      voteThroughRound(game, ids);
      expect(game.phase).toBe('roundScores');
      vi.advanceTimersByTime(timing.scoresMs);
    }

    // 4 matchups per round, 2 voters each, everyone votes for slot 0: a sweep every time.
    const afterRounds = game.publicState().players.reduce((sum, p) => sum + p.score, 0);
    expect(afterRounds).toBe(4 * 1250 + 4 * 2500);

    expect(game.phase).toBe('finalAnswering');
    answerEverything(game, ids);
    expect(game.phase).toBe('finalVoting');

    for (const id of ids) {
      const priv = game.privateState(id);
      expect(priv.votesLeft).toBe(3);
      const target = game.publicState().final?.answers.find((a) => a.key !== priv.ownFinalKey);
      if (!target) throw new Error('no votable answer');
      expect(game.finalVote(id, priv.ownFinalKey as string)).toMatch(/cannot vote/);
      for (let i = 0; i < 3; i++) expect(game.finalVote(id, target.key)).toBeNull();
    }

    expect(game.phase).toBe('finalResult');
    const total = game.publicState().players.reduce((sum, p) => sum + p.score, 0);
    expect(total).toBe(afterRounds + ids.length * 3 * FINAL_POINTS_PER_VOTE);

    vi.advanceTimersByTime(timing.finalResultMs);
    expect(game.phase).toBe('gameOver');

    expect(game.restart(ids[0] as string)).toBeNull();
    expect(game.phase).toBe('lobby');
    expect(game.publicState().players.every((p) => p.score === 0)).toBe(true);
  });

  it('awards a forfeit when one player runs out of time', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    const silent = ids[2] as string;
    for (const id of ids.filter((x) => x !== silent)) {
      for (const todo of game.privateState(id).todo) game.answer(id, todo.promptId, 'hi');
    }
    vi.advanceTimersByTime(timing.answerMs);
    voteThroughRound(game, ids);
    expect(game.phase).toBe('roundScores');
    const scores = new Map(game.publicState().players.map((p) => [p.id, p.score]));
    expect(scores.get(silent)).toBe(0);
    // Two forfeit wins (500 each) plus one real matchup worth 1000 between the other two.
    expect([...scores.values()].reduce((a, b) => a + b, 0)).toBe(2000);
  });

  it('keeps going when a voter disconnects, and lets them back in', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    answerEverything(game, ids);
    expect(game.phase).toBe('voting');
    const voter = ids.find((id) => game.privateState(id).canVote) as string;
    game.disconnect(voter);
    // A dropped phone is waited for briefly, in case it is only a blip.
    expect(game.phase).toBe('voting');
    vi.advanceTimersByTime(timing.graceMs);
    // Still gone, and they were the only eligible voter, so the matchup resolves instead of stalling.
    expect(game.phase).toBe('matchupResult');
    expect(game.join('whoever', tokenOf.get(voter) ?? null)).toMatchObject({ ok: true, playerId: voter });
  });

  it('caps the room at the player limit', () => {
    const { game } = setup(Array.from({ length: MAX_PLAYERS }, (_, i) => `P${i}`));
    expect(game.join('Extra', null)).toEqual({ ok: false, error: 'That room is full.' });
  });

  it('plays a full game with a full room and never loses or invents points', () => {
    const names = Array.from({ length: MAX_PLAYERS }, (_, i) => `P${i}`);
    const { game, ids } = setup(names);
    game.start(ids[0] as string);

    for (const round of [1, 2]) {
      answerEverything(game, ids);
      let matchups = 0;
      while (game.phase === 'voting' || game.phase === 'matchupResult') {
        if (game.phase === 'voting') {
          matchups += 1;
          const view = game.publicState().matchup;
          expect(view?.total).toBe(MAX_PLAYERS);
          // Split the room: even-numbered voters pick slot 0, odd pick slot 1.
          ids.forEach((id, i) => {
            const priv = game.privateState(id);
            if (priv.canVote) expect(game.vote(id, i % 2)).toBeNull();
            // Authors must be locked out of their own matchup.
            else expect(game.vote(id, 0)).not.toBeNull();
          });
        } else {
          const result = game.publicState().matchup;
          const points = result?.answers.map((a) => a.points ?? 0) ?? [];
          const votes = result?.answers.map((a) => a.votes ?? 0) ?? [];
          expect(votes[0]! + votes[1]!).toBe(MAX_PLAYERS - 2);
          expect(points[0]! + points[1]!).toBe(1000 * round);
          vi.advanceTimersByTime(timing.resultMs);
        }
      }
      expect(matchups).toBe(MAX_PLAYERS);
      vi.advanceTimersByTime(timing.scoresMs);
    }

    const beforeFinal = game.publicState().players.reduce((sum, p) => sum + p.score, 0);
    expect(beforeFinal).toBe(MAX_PLAYERS * 1000 + MAX_PLAYERS * 2000);

    expect(game.phase).toBe('finalAnswering');
    answerEverything(game, ids);
    expect(game.publicState().final?.answers).toHaveLength(MAX_PLAYERS);
    for (const id of ids) {
      const priv = game.privateState(id);
      const others = game.publicState().final?.answers.filter((a) => a.key !== priv.ownFinalKey) ?? [];
      for (let i = 0; i < 3; i++) expect(game.finalVote(id, others[i]!.key)).toBeNull();
      expect(game.finalVote(id, others[0]!.key)).not.toBeNull();
    }
    expect(game.phase).toBe('finalResult');
    const after = game.publicState().players.reduce((sum, p) => sum + p.score, 0);
    expect(after).toBe(beforeFinal + MAX_PLAYERS * 3 * FINAL_POINTS_PER_VOTE);
  });

  it('accepts any text as an answer, with only a length limit', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    const id = ids[0] as string;
    const [first, second] = game.privateState(id).todo;
    const wild = '<script>alert(1)</script> $%^&* \u{1F600} 你好 damn "quotes"';
    expect(game.answer(id, first!.promptId, wild)).toBeNull();
    expect(game.answer(id, second!.promptId, 'x'.repeat(500))).toBeNull();
    expect(game.answer(id, first!.promptId, 'again')).toMatch(/already/);
    answerEverything(game, ids);
    const texts: string[] = [];
    while (game.phase === 'voting' || game.phase === 'matchupResult') {
      if (game.phase === 'voting') {
        texts.push(...(game.publicState().matchup?.answers.map((a) => a.text) ?? []));
        for (const voter of ids) if (game.privateState(voter).canVote) game.vote(voter, 0);
      } else vi.advanceTimersByTime(timing.resultMs);
    }
    // Stored exactly as typed; the long one is cut to the length limit and nothing else.
    expect(texts).toContain(wild);
    expect(texts).toContain('x'.repeat(80));
  });

  it('lets a Curveball answer skip the secret word, at half points per vote', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    expect(game.configure(null, { finalMode: 'secret' })).toBeNull();
    game.start(ids[0] as string);
    for (const _round of [1, 2]) {
      answerEverything(game, ids);
      voteThroughRound(game, ids);
      vi.advanceTimersByTime(timing.scoresMs);
    }
    expect(game.phase).toBe('finalAnswering');
    const id = ids[0] as string;
    const todo = game.privateState(id).todo[0];
    expect(todo?.twist?.kind).toBe('secret');
    expect(todo?.twist?.word).toBeTruthy();
    // Each player gets a different word, and the big screen is told none of them.
    expect(new Set(ids.map((pid) => game.privateState(pid).todo[0]?.twist?.word)).size).toBe(ids.length);
    expect(game.publicState().final?.twist.word).toBeNull();
    expect(game.answer(id, 'final', 'no secret here')).toBeNull();
    // Secret words stay hidden from the room until results.
    answerEverything(game, ids);
    expect(game.phase).toBe('finalVoting');
    expect(game.publicState().final?.answers.every((a) => a.secretWord === null && a.followedRule === null)).toBe(true);

    const before = new Map(game.publicState().players.map((p) => [p.id, p.score]));
    const dodgerKey = game.privateState(id).ownFinalKey as string;
    const [second, third] = [ids[1] as string, ids[2] as string];
    // Bo puts all 3 votes on the dodger; everyone else votes for Bo, who used the word.
    for (let i = 0; i < 3; i++) expect(game.finalVote(second, dodgerKey)).toBeNull();
    const secondKey = game.privateState(second).ownFinalKey as string;
    for (const voter of [id, third]) for (let i = 0; i < 3; i++) expect(game.finalVote(voter, secondKey)).toBeNull();

    expect(game.phase).toBe('finalResult');
    const after = new Map(game.publicState().players.map((p) => [p.id, p.score]));
    expect(after.get(id)! - before.get(id)!).toBe(3 * FINAL_POINTS_PER_VOTE_NO_WORD);
    expect(after.get(second)! - before.get(second)!).toBe(6 * FINAL_POINTS_PER_VOTE);
    const dodger = game.publicState().final?.answers.find((a) => a.authorId === id);
    expect(dodger?.followedRule).toBe(false);
  });
});

describe('Dropped phones, restart and rename', () => {
  const timing: Timing = {
    answerMs: 1000,
    voteMs: 1000,
    resultMs: 100,
    scoresMs: 100,
    finalAnswerMs: 1000,
    finalVoteMs: 1000,
    finalResultMs: 100,
    graceMs: 300,
  };
  const prompts = (): string[] => Array.from({ length: 30 }, (_, i) => `Prompt ${i}`);
  const words = (): string[] => ['kazoo', 'llama', 'gravy', 'tuba', 'bagel', 'disco'];

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(names: string[]): { game: Game; ids: string[] } {
    const game = new Game('TEST', () => undefined, timing, prompts, words);
    const ids = names.map((name) => {
      const result = game.join(name, null);
      if (!result.ok) throw new Error(result.error);
      tokenOf.set(result.playerId, result.token);
      return result.playerId;
    });
    return { game, ids };
  }

  function answerAll(game: Game, ids: string[]): void {
    for (const id of ids) for (const todo of game.privateState(id).todo) game.answer(id, todo.promptId, 'x');
  }

  it('does not end a vote early when a voter blips and comes straight back', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy', 'Dee']);
    game.start(ids[0] as string);
    answerAll(game, ids);
    expect(game.phase).toBe('voting');
    const [first, second] = ids.filter((id) => game.privateState(id).canVote) as [string, string];

    game.vote(first, 0);
    game.disconnect(second);
    // This is the bug this guards against: the vote used to close the instant a phone dropped.
    expect(game.phase).toBe('voting');
    vi.advanceTimersByTime(timing.graceMs - 50);
    expect(game.join('Dee', tokenOf.get(second) ?? null)).toMatchObject({ ok: true, playerId: second });
    vi.advanceTimersByTime(100);
    expect(game.phase).toBe('voting');
    expect(game.privateState(second).canVote).toBe(true);
    expect(game.vote(second, 1)).toBeNull();
    expect(game.phase).toBe('matchupResult');
    expect(game.publicState().matchup?.answers.map((a) => a.votes)).toEqual([1, 1]);
  });

  it('does not end answering early when a player blips', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    const slow = ids[2] as string;
    answerAll(game, ids.slice(0, 2));
    game.disconnect(slow);
    expect(game.phase).toBe('answering');
    game.join('Cy', tokenOf.get(slow) ?? null);
    vi.advanceTimersByTime(timing.graceMs + 50);
    expect(game.phase).toBe('answering');
    answerAll(game, [slow]);
    expect(game.phase).toBe('voting');
  });

  it('keeps a lobby seat through a blip but frees it if the player stays gone', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.disconnect(ids[1] as string);
    expect(game.publicState().players).toHaveLength(3);
    vi.advanceTimersByTime(timing.graceMs);
    expect(game.publicState().players.map((p) => p.name)).toEqual(['Ann', 'Cy']);
  });

  it('restarts from the middle of a game and keeps the players', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    answerAll(game, ids);
    expect(game.restart(ids[1] as string)).toMatch(/VIP/);
    // null = the big screen asked.
    expect(game.restart(null)).toBeNull();
    expect(game.phase).toBe('lobby');
    expect(game.publicState().players.map((p) => p.name)).toEqual(['Ann', 'Bo', 'Cy']);
    expect(game.publicState().msLeft).toBeNull();
    // No leftover timer from the abandoned game may fire into the new lobby.
    vi.advanceTimersByTime(60_000);
    expect(game.phase).toBe('lobby');
    expect(game.start(ids[0] as string)).toBeNull();
    expect(game.round).toBe(1);
  });

  it('gives every player their own avatar, honouring a free choice', () => {
    const game = new Game('TEST', () => undefined, timing, prompts, words);
    const pick = (name: string, avatar: number | null): number => {
      const result = game.join(name, null, avatar);
      if (!result.ok) throw new Error(result.error);
      return game.publicState().players.find((p) => p.id === result.playerId)?.avatar ?? -1;
    };
    expect(pick('Ann', 7)).toBe(7);
    // Taken, out of range, not a whole number: each falls back to a free one instead of failing the join.
    expect(pick('Bo', 7)).not.toBe(7);
    expect(pick('Cy', 99)).toBeLessThan(AVATAR_COUNT);
    expect(pick('Dee', 2.5)).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < MAX_PLAYERS - 4; i++) pick(`P${i}`, null);
    const avatars = game.publicState().players.map((p) => p.avatar);
    expect(new Set(avatars).size).toBe(MAX_PLAYERS);
    expect(avatars.every((a) => Number.isInteger(a) && a >= 0 && a < AVATAR_COUNT)).toBe(true);
  });

  it('lets a player change avatar between games, but not to a taken one', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    const [ann, bo] = ids as [string, string, string];
    const avatarOf = (id: string): number => game.publicState().players.find((p) => p.id === id)?.avatar ?? -1;
    const free = [...Array(AVATAR_COUNT).keys()].find((i) => !ids.some((id) => avatarOf(id) === i)) as number;
    expect(game.setAvatar(ann, avatarOf(bo))).toMatch(/already picked/);
    expect(game.setAvatar(ann, -1)).toMatch(/does not exist/);
    expect(game.setAvatar(ann, free)).toBeNull();
    expect(avatarOf(ann)).toBe(free);
    game.start(ann);
    expect(game.setAvatar(bo, avatarOf(bo))).toMatch(/between games/);
  });

  it('lets players rename between games only', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    const [ann, bo] = ids as [string, string, string];
    expect(game.rename(bo, 'ann')).toMatch(/already/);
    expect(game.rename(bo, '   ')).toMatch(/Enter a name/);
    expect(game.rename(bo, 'Bo')).toBeNull();
    expect(game.rename(bo, 'Roberto the Magnificent')).toBeNull();
    expect(game.publicState().players[1]?.name).toBe('Roberto the ');
    game.start(ann);
    expect(game.rename(bo, 'Bob')).toMatch(/between games/);
  });

  it('lets a latecomer vote at once and gives them prompts from the next round', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    const joined = game.join('Late', null);
    if (!joined.ok) throw new Error(joined.error);
    const late = joined.playerId;
    // Round 1 prompts were already dealt, so there is nothing for them to answer yet.
    expect(game.privateState(late).todo).toHaveLength(0);
    expect(game.privateState(late).inRound).toBe(false);
    expect(game.publicState().players.find((p) => p.id === late)?.done).toBe(true);

    answerAll(game, ids);
    expect(game.phase).toBe('voting');
    expect(game.privateState(late).canVote).toBe(true);
    expect(game.vote(late, 0)).toBeNull();

    const everyone = [...ids, late];
    while (game.phase !== 'answering') {
      if (game.phase === 'voting') for (const id of everyone) if (game.privateState(id).canVote) game.vote(id, 0);
      vi.advanceTimersByTime(100);
    }
    expect(game.round).toBe(2);
    expect(game.privateState(late).todo).toHaveLength(2);
    expect(game.privateState(late).inRound).toBe(true);
  });

  it('gives a latecomer a ballot but no answer in the final round', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    game.skip(null);
    while (game.phase !== 'finalAnswering') game.skip(null);
    const joined = game.join('Late', null);
    if (!joined.ok) throw new Error(joined.error);
    const late = joined.playerId;
    answerAll(game, ids);
    expect(game.phase).toBe('finalVoting');
    expect(game.publicState().final?.answers).toHaveLength(3);
    expect(game.privateState(late).votesLeft).toBe(3);

    const target = game.publicState().final?.answers[0]?.key as string;
    expect(game.finalVote(late, target)).toBeNull();
    expect(game.finalUnvote(late)).toBeNull();
    expect(game.privateState(late).votesLeft).toBe(3);
    expect(game.finalUnvote(late)).toMatch(/no votes/);
  });

  it('skips through every step of a game', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    expect(game.skip(null)).toMatch(/nothing to skip/);
    game.start(ids[0] as string);
    expect(game.skip(ids[1] as string)).toMatch(/VIP/);
    const seen: string[] = [];
    let steps = 0;
    while (game.phase !== 'gameOver') {
      seen.push(game.phase);
      expect(game.skip(steps % 2 === 0 ? null : (ids[0] as string))).toBeNull();
      steps += 1;
      if (steps > 100) throw new Error('skip never reached the end');
    }
    // Nobody answered anything here, so the two voting steps have nothing to vote on and pass by themselves.
    for (const phase of ['answering', 'matchupResult', 'roundScores', 'finalAnswering', 'finalResult']) {
      expect(seen).toContain(phase);
    }
    // A skipped timer must not fire later and push the finished game somewhere else.
    vi.advanceTimersByTime(60_000);
    expect(game.phase).toBe('gameOver');
  });

  it('does not let one player take over another by knowing their public id', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    const victim = ids[0] as string;
    // Every player can see the others' ids in the room state. That must not be enough.
    expect(game.publicState().players.map((p) => p.id)).toContain(victim);
    const attempt = game.join('Mallory', victim);
    expect(attempt.ok && attempt.playerId).not.toBe(victim);
    // The private token never appears in what the room is sent.
    const token = tokenOf.get(victim) as string;
    expect(JSON.stringify(game.publicState())).not.toContain(token);
    for (const id of ids) expect(JSON.stringify(game.privateState(id))).not.toContain(token);
    // The real owner still gets back in with it.
    expect(game.join('whatever', token)).toMatchObject({ ok: true, playerId: victim });
  });

  it('hands a seat over by name with a new token, and not at all when that is switched off', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    game.start(ids[0] as string);
    const ann = ids[0] as string;
    const oldToken = tokenOf.get(ann) as string;
    game.disconnect(ann);

    // Among friends: typing the name takes the seat, and the old device's token stops working.
    const taken = game.join('ann', null);
    expect(taken).toMatchObject({ ok: true, playerId: ann });
    expect(taken.ok && taken.token).not.toBe(oldToken);
    expect(game.hasToken(oldToken)).toBe(false);
    const stale = game.join('Ann', oldToken);
    expect(stale.ok && stale.playerId).not.toBe(ann);

    // On a public server the name alone gets nothing.
    const { game: open, ids: openIds } = setup(['Ann', 'Bo', 'Cy']);
    open.allowNameReturn = false;
    open.start(openIds[0] as string);
    open.disconnect(openIds[0] as string);
    expect(open.join('Ann', null)).toEqual({ ok: false, error: 'Someone already has that name.' });
    expect(open.join('Ann', tokenOf.get(openIds[0] as string) ?? null)).toMatchObject({ ok: true, playerId: openIds[0] });
  });

  it('deals the next round only to players who are still here', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy', 'Dee']);
    game.start(ids[0] as string);
    const gone = ids[3] as string;
    game.disconnect(gone);
    vi.advanceTimersByTime(timing.graceMs + 10);
    while (game.round === 1) game.skip(null);
    expect(game.phase).toBe('answering');
    expect(game.privateState(gone).todo).toHaveLength(0);
    for (const id of ids.slice(0, 3)) expect(game.privateState(id).todo).toHaveLength(2);
  });

  it('removes a player for good, in the lobby or mid-game', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy', 'Dee']);
    const dee = ids[3] as string;
    expect(game.kick(dee)).toBeNull();
    expect(game.publicState().players.map((p) => p.name)).toEqual(['Ann', 'Bo', 'Cy']);
    expect(game.kick('nobody')).toMatch(/already left/);
    // The removed phone still holds its token; it must not get back in with it.
    expect(game.join('Dee', tokenOf.get(dee) ?? null)).toEqual({ ok: false, error: 'You were removed from this room.' });

    game.start(ids[0] as string);
    const cy = ids[2] as string;
    answerAll(game, [ids[0] as string, ids[1] as string]);
    expect(game.phase).toBe('answering');
    // Mid-game: the round stops waiting on them at once, and they cannot return.
    expect(game.kick(cy)).toBeNull();
    expect(game.phase).not.toBe('answering');
    expect(game.join('Cy', tokenOf.get(cy) ?? null).ok).toBe(false);
  });

  it('locks the room to newcomers but not to players coming back', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    expect(game.setLocked(ids[1] as string, true)).toMatch(/VIP/);
    expect(game.setLocked(null, true)).toBeNull();
    expect(game.publicState().locked).toBe(true);
    expect(game.join('Stranger', null)).toEqual({ ok: false, error: 'This room is locked. Ask the host to unlock it.' });
    game.start(ids[0] as string);
    game.disconnect(ids[1] as string);
    expect(game.join('Bo', tokenOf.get(ids[1] as string) ?? null)).toMatchObject({ ok: true, playerId: ids[1] });
    // Going back to the lobby reopens it.
    game.restart(null);
    expect(game.publicState().locked).toBe(false);
    expect(game.join('Stranger', null).ok).toBe(true);
  });

  // 40 whole games; given room so a busy machine does not turn slowness into a failure.
  it('always finishes, with consistent points, under random drops and rejoins', { timeout: 30_000 }, () => {
    for (let seed = 1; seed <= 40; seed++) {
      // Seeded so a failure can be replayed.
      let state = seed * 2654435761;
      const random = (): number => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      vi.spyOn(Math, 'random').mockImplementation(random);

      const size = 3 + Math.floor(random() * 8);
      const { game, ids } = setup(Array.from({ length: size }, (_, i) => `P${i}`));
      game.start(ids[0] as string);
      const away = new Set<string>();
      let steps = 0;

      while (game.phase !== 'gameOver') {
        steps += 1;
        if (steps > 20_000) throw new Error(`seed ${seed}: game never finished (phase ${game.phase})`);
        // Every live phase must have a running timer, or a silent room would hang forever.
        expect(game.publicState().msLeft, `seed ${seed} phase ${game.phase}`).not.toBeNull();

        const id = ids[Math.floor(random() * ids.length)] as string;
        const roll = random();
        if (roll < 0.08) {
          if (away.has(id)) {
            game.join('x', tokenOf.get(id) ?? null);
            away.delete(id);
          } else {
            game.disconnect(id);
            away.add(id);
          }
        } else if (roll < 0.1) {
          game.skip(null);
        } else if (roll < 0.11 && ids.length < MAX_PLAYERS) {
          const late = game.join(`Late${ids.length}`, null);
          if (late.ok) {
            tokenOf.set(late.playerId, late.token);
            ids.push(late.playerId);
          }
        } else if (roll < 0.25) {
          vi.advanceTimersByTime(Math.floor(random() * 250));
        } else if (!away.has(id)) {
          const priv = game.privateState(id);
          const todo = priv.todo[0];
          if (todo) game.answer(id, todo.promptId, random() < 0.5 ? 'a' : obey(todo.twist, 'b'));
          else if (priv.canVote) game.vote(id, random() < 0.5 ? 0 : 1);
          else if (priv.votesLeft > 0) {
            const options = game.publicState().final?.answers.filter((a) => a.key !== priv.ownFinalKey && a.text) ?? [];
            const pick = options[Math.floor(random() * options.length)];
            if (pick) game.finalVote(id, pick.key);
          }
        }

        const matchup = game.publicState().matchup;
        if (game.phase === 'matchupResult' && matchup) {
          const votes = matchup.answers.reduce((sum, a) => sum + (a.votes ?? 0), 0);
          // Nobody votes twice and authors never vote: at most everyone except the two authors.
          expect(votes, `seed ${seed}`).toBeLessThanOrEqual(ids.length - 2);
        }
      }

      for (const p of game.publicState().players) {
        expect(Number.isInteger(p.score) && p.score >= 0, `seed ${seed} score ${p.score}`).toBe(true);
      }
      game.dispose();
      vi.restoreAllMocks();
    }
  });
});

describe('Final round variants and settings', () => {
  const timing: Timing = {
    answerMs: 1000,
    voteMs: 1000,
    resultMs: 100,
    scoresMs: 100,
    finalAnswerMs: 1000,
    finalVoteMs: 1000,
    finalResultMs: 100,
    graceMs: 300,
  };
  const packs = [
    { id: 'general', name: 'General', description: '', mature: false, count: 30 },
    { id: 'food', name: 'Food', description: '', mature: false, count: 30 },
  ];
  const promptsFor = (packId: string): string[] => Array.from({ length: 30 }, (_, i) => `${packId} prompt ${i}`);

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(): { game: Game; ids: string[] } {
    const game = new Game('TEST', () => undefined, timing, promptsFor, () => ['kazoo', 'llama', 'gravy', 'tuba'], () => packs);
    const ids = ['Ann', 'Bo', 'Cy'].map((name) => {
      const result = game.join(name, null);
      if (!result.ok) throw new Error(result.error);
      tokenOf.set(result.playerId, result.token);
      return result.playerId;
    });
    return { game, ids };
  }

  function toFinal(game: Game, ids: string[]): void {
    game.start(ids[0] as string);
    while (game.phase !== 'finalAnswering') game.skip(null);
  }

  it.each(TWIST_KINDS)('runs the "%s" final round and halves points for breaking its rule', (kind) => {
    const { game, ids } = setup();
    expect(game.configure(null, { finalMode: kind })).toBeNull();
    toFinal(game, ids);
    const [ann, bo, cy] = ids as [string, string, string];

    const twist = game.privateState(ann).todo[0]?.twist;
    expect(twist?.kind).toBe(kind);
    if (!twist) throw new Error('no twist');

    // Ann breaks the rule (and "seventeen angry astronauts everywhere" breaks all four); Bo and Cy follow it.
    const rebel = 'seventeen angry astronauts everywhere';
    expect(followsTwist(rebel, twist)).toBe(false);
    expect(game.answer(ann, 'final', rebel)).toBeNull();
    for (const id of [bo, cy]) {
      const mine = game.privateState(id).todo[0]?.twist ?? null;
      const text = obey(mine, id);
      expect(mine && followsTwist(text, mine)).toBe(true);
      expect(game.answer(id, 'final', text)).toBeNull();
    }
    expect(game.phase).toBe('finalVoting');

    const before = new Map(game.publicState().players.map((p) => [p.id, p.score]));
    const keyOf = (id: string): string => game.privateState(id).ownFinalKey as string;
    for (let i = 0; i < 3; i++) game.finalVote(bo, keyOf(ann));
    for (let i = 0; i < 3; i++) game.finalVote(ann, keyOf(bo));
    for (let i = 0; i < 3; i++) game.finalVote(cy, keyOf(bo));
    expect(game.phase).toBe('finalResult');

    const gained = (id: string): number => (game.publicState().players.find((p) => p.id === id)?.score ?? 0) - (before.get(id) ?? 0);
    expect(gained(ann)).toBe(3 * FINAL_POINTS_PER_VOTE_NO_WORD);
    expect(gained(bo)).toBe(6 * FINAL_POINTS_PER_VOTE);
    const view = game.publicState().final;
    expect(view?.answers.find((a) => a.authorId === ann)?.followedRule).toBe(false);
    expect(view?.answers.find((a) => a.authorId === bo)?.followedRule).toBe(true);
  });

  it('gives everyone the same word in Same Word, and shows it to the room', () => {
    const { game, ids } = setup();
    game.configure(null, { finalMode: 'shared' });
    toFinal(game, ids);
    const words = ids.map((id) => game.privateState(id).todo[0]?.twist?.word);
    expect(new Set(words).size).toBe(1);
    expect(game.publicState().final?.twist.word).toBe(words[0]);
  });

  it('does not repeat the same random final round twice in a row', () => {
    const { game, ids } = setup();
    let last: string | undefined;
    for (let round = 0; round < 12; round++) {
      toFinal(game, ids);
      const kind = game.publicState().final?.twist.kind;
      expect(kind).not.toBe(last);
      last = kind;
      game.restart(null);
    }
  });

  it('switches prompt packs in the lobby only, and deals from the chosen pack', () => {
    const { game, ids } = setup();
    expect(game.publicState().settings).toEqual({ packId: 'general', finalMode: 'random' });
    expect(game.configure(ids[1] as string, { packId: 'food' })).toMatch(/VIP/);
    expect(game.configure(ids[0] as string, { packId: 'nope' })).toMatch(/does not exist/);
    expect(game.configure(ids[0] as string, { packId: 'food' })).toBeNull();
    expect(game.publicState().packs.map((p) => p.id)).toEqual(['general', 'food']);
    game.start(ids[0] as string);
    expect(game.configure(null, { packId: 'general' })).toMatch(/lobby/);
    for (const id of ids) for (const todo of game.privateState(id).todo) expect(todo.text).toMatch(/^food prompt/);
  });
});

describe.each(listPacks().map((pack) => [pack.id, pack] as const))('prompt pack "%s"', (id, pack) => {
  const prompts = loadPrompts(id);

  it('has enough prompts for two full-room games without repeats', () => {
    // One full-room game uses a prompt per player in rounds 1 and 2, plus the final.
    expect(prompts.length).toBeGreaterThanOrEqual((MAX_PLAYERS * 2 + 1) * 2);
    expect(pack.count).toBe(prompts.length);
  });

  it('has no duplicate or malformed prompts', () => {
    const seen = new Set(prompts.map((p) => p.trim().toLowerCase()));
    expect(seen.size).toBe(prompts.length);
    for (const prompt of prompts) {
      expect(prompt).toBe(prompt.trim());
      expect(prompt.length).toBeLessThanOrEqual(80);
      // {name} is the only placeholder the game fills in.
      expect(prompt.replaceAll('{name}', '')).not.toMatch(/[{}]/);
      expect(prompt).not.toMatch(/[.!?]$/);
    }
  });
});

describe('content files', () => {
  const words = loadWords();

  it('offers General first, with mature packs flagged and listed last', () => {
    const packs = listPacks();
    expect(packs[0]?.id).toBe('general');
    expect(packs.length).toBeGreaterThanOrEqual(5);
    const firstMature = packs.findIndex((p) => p.mature);
    expect(firstMature).toBeGreaterThan(0);
    expect(packs.slice(firstMature).every((p) => p.mature)).toBe(true);
  });

  it('has a unique secret word for every player in a full room', () => {
    expect(new Set(words.map((w) => w.toLowerCase())).size).toBe(words.length);
    expect(words.length).toBeGreaterThanOrEqual(MAX_PLAYERS);
    for (const word of words) expect(word).toMatch(/^[a-z]{3,12}$/);
  });
});
