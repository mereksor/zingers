export const MATCHUP_POOL = 1000;
export const SWEEP_BONUS = 250;
export const FINAL_POINTS_PER_VOTE = 300;
/** Curveball answers that skip their secret word still count, at half value. */
export const FINAL_POINTS_PER_VOTE_NO_WORD = 150;
export const FINAL_VOTES_PER_PLAYER = 3;

export interface MatchupScore {
  points: [number, number];
  sweepIndex: number | null;
}

/** Splits the round's point pool by vote share. Later rounds are worth more. */
export function scoreMatchup(votes: [number, number], multiplier: number): MatchupScore {
  const total = votes[0] + votes[1];
  if (total === 0) return { points: [0, 0], sweepIndex: null };

  const pool = MATCHUP_POOL * multiplier;
  const points: [number, number] = [
    Math.round((pool * votes[0]) / total),
    Math.round((pool * votes[1]) / total),
  ];

  // With a single voter every result is unanimous, so a sweep needs at least 2 votes.
  let sweepIndex: number | null = null;
  if (total >= 2) {
    if (votes[1] === 0) sweepIndex = 0;
    else if (votes[0] === 0) sweepIndex = 1;
  }
  if (sweepIndex === 0) points[0] += SWEEP_BONUS * multiplier;
  if (sweepIndex === 1) points[1] += SWEEP_BONUS * multiplier;

  return { points, sweepIndex };
}

/** Points for the player who answered when their opponent left it blank. */
export function forfeitPoints(multiplier: number): number {
  return (MATCHUP_POOL * multiplier) / 2;
}

/**
 * Ring pairing: player i faces player i+1. Every player lands in exactly two
 * matchups against two different opponents, which needs at least 3 players.
 */
export function pairPlayers(ids: string[]): [string, string][] {
  return ids.map((id, i): [string, string] => [id, ids[(i + 1) % ids.length] as string]);
}

export function shuffle<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const a = out[i] as T;
    out[i] = out[j] as T;
    out[j] = a;
  }
  return out;
}
