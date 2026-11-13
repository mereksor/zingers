import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Game, type Timing } from './game';
import { FINAL_POINTS_PER_VOTE, pairPlayers, scoreMatchup } from './scoring';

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
  };
  const prompts = (): string[] => Array.from({ length: 20 }, (_, i) => `Prompt ${i} for {name}`);

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(names: string[]): { game: Game; ids: string[] } {
    const game = new Game('TEST', () => undefined, timing, prompts);
    const ids = names.map((name) => {
      const result = game.join(name, null);
      if (!result.ok) throw new Error(result.error);
      return result.playerId;
    });
    return { game, ids };
  }

  function answerEverything(game: Game, ids: string[]): void {
    for (const id of ids) {
      for (const todo of game.privateState(id).todo) {
        expect(game.answer(id, todo.promptId, `answer from ${id}`)).toBeNull();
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

  it('rejects duplicate names and late joiners', () => {
    const { game, ids } = setup(['Ann', 'Bo', 'Cy']);
    expect(game.join('ann', null)).toEqual({ ok: false, error: 'Someone already has that name.' });
    game.start(ids[0] as string);
    expect(game.join('Dee', null).ok).toBe(false);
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

    expect(game.playAgain(ids[0] as string)).toBeNull();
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
    // The only eligible voter left, so the matchup resolves instead of stalling.
    expect(game.phase).toBe('matchupResult');
    expect(game.join('whoever', voter)).toEqual({ ok: true, playerId: voter });
  });
});
