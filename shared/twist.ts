// The final round changes shape from game to game. Each "twist" is a rule the
// answers are supposed to follow. Rules are never enforced on input: any answer
// is accepted, and breaking the rule only halves what each vote is worth.

export type TwistKind = 'shared' | 'secret' | 'three' | 'banned';
export type FinalMode = TwistKind | 'random';

export interface FinalTwist {
  kind: TwistKind;
  /** The word to include ('shared' and 'secret'). Null when it is hidden or not used. */
  word: string | null;
  /** The letter to avoid ('banned'). */
  letter: string | null;
}

export const TWIST_KINDS: readonly TwistKind[] = ['shared', 'secret', 'three', 'banned'];

export const TWIST_INFO: Record<TwistKind, { title: string; blurb: string }> = {
  shared: { title: 'Same Word', blurb: 'Everyone has to work the same word into their answer.' },
  secret: { title: 'The Curveball', blurb: 'Everyone gets a different secret word to sneak in.' },
  three: { title: 'Three Words', blurb: 'Your answer has to be exactly three words.' },
  banned: { title: 'Letter Ban', blurb: 'One letter is off limits for the whole round.' },
};

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Whether an answer follows the round's rule. Blank answers never do. */
export function followsTwist(text: string, twist: FinalTwist): boolean {
  const clean = text.trim().toLowerCase();
  if (!clean) return false;
  switch (twist.kind) {
    case 'shared':
    case 'secret':
      return twist.word !== null && clean.includes(twist.word.toLowerCase());
    case 'three':
      return countWords(clean) === 3;
    case 'banned':
      return twist.letter !== null && !clean.includes(twist.letter.toLowerCase());
  }
}

/** The instruction shown to a player for this twist. */
export function twistRule(twist: FinalTwist): string {
  switch (twist.kind) {
    case 'shared':
      return `Include the word "${twist.word ?? '?'}"`;
    case 'secret':
      return `Sneak in your secret word: "${twist.word ?? '?'}"`;
    case 'three':
      return 'Use exactly three words';
    case 'banned':
      return `Do not use the letter ${twist.letter ?? '?'}`;
  }
}
