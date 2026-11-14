import { useEffect, useRef } from 'react';
import type { PlayerView, PublicState } from '../../shared/types';

/**
 * The narrator talks through a VoiceEngine, so the voice can be swapped
 * (for example for a neural model running in the browser) without touching
 * the script below. The default engine uses the voices built into the browser:
 * no download, and it works with no internet.
 */
export interface VoiceEngine {
  speak(text: string): void;
  stop(): void;
}

const PREFERRED_VOICES = ['Samantha', 'Ava', 'Allison', 'Daniel', 'Karen', 'Google US English', 'Microsoft Aria', 'Microsoft Jenny'];

function voiceScore(voice: SpeechSynthesisVoice): number {
  if (!voice.lang.toLowerCase().startsWith('en')) return -1;
  let score = 0;
  // The downloadable "enhanced" system voices sound far less robotic than the compact ones.
  if (/premium|enhanced|natural|neural/i.test(voice.name)) score += 6;
  const preferred = PREFERRED_VOICES.findIndex((name) => voice.name.includes(name));
  if (preferred >= 0) score += 4 - preferred * 0.1;
  if (voice.lang.toLowerCase() === 'en-us') score += 1;
  if (voice.localService) score += 1;
  return score;
}

class BrowserVoice implements VoiceEngine {
  private voice: SpeechSynthesisVoice | null = null;

  constructor() {
    this.pickVoice();
    // Chrome loads its voice list late, so the first lookup is often empty.
    window.speechSynthesis.addEventListener('voiceschanged', () => this.pickVoice());
  }

  private pickVoice(): void {
    const ranked = window.speechSynthesis
      .getVoices()
      .map((voice) => ({ voice, score: voiceScore(voice) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score);
    this.voice = ranked[0]?.voice ?? null;
  }

  speak(text: string): void {
    // A new line replaces the old one: the game has moved on, so finishing a stale sentence only adds lag.
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    if (this.voice) utterance.voice = this.voice;
    utterance.rate = 1.08;
    utterance.pitch = 1.1;
    window.speechSynthesis.speak(utterance);
  }

  stop(): void {
    window.speechSynthesis.cancel();
  }
}

let engine: VoiceEngine | null = null;

export function narrationSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function getEngine(): VoiceEngine | null {
  if (!narrationSupported()) return null;
  engine ??= new BrowserVoice();
  return engine;
}

const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)] as T;
const nameOf = (players: PlayerView[], id: string | null): string => players.find((p) => p.id === id)?.name ?? 'someone';
const spoken = (text: string): string => text || 'nothing at all';

/** What the narrator says when the game arrives at this state, or null to stay quiet. */
export function lineFor(before: PublicState, state: PublicState): string | null {
  const sceneChanged = state.phase !== before.phase || state.matchup?.index !== before.matchup?.index;

  if (state.phase === 'lobby') {
    const enough = state.players.length >= state.minPlayers;
    const wasEnough = before.phase === 'lobby' && before.players.length >= before.minPlayers;
    const vip = state.players.find((p) => p.isVip)?.name ?? 'someone';
    if (before.phase !== 'lobby') return 'Back to the lobby. Change your names if you dare.';
    if (enough && !wasEnough) return `That's enough players. ${vip}, start whenever you're ready.`;
    return null;
  }
  if (!sceneChanged) return null;

  switch (state.phase) {
    case 'answering':
      return state.round === 1
        ? pick([
            'Round one. Two prompts each. Check your phones and be funnier than your friends.',
            'Round one! Answer your two prompts. No pressure. Some pressure.',
          ])
        : pick(['Round two. Everything is worth double, so wake up.', 'Round two. Double points. Redeem yourselves.']);

    case 'voting': {
      const [a, b] = state.matchup?.answers ?? [];
      return `${state.matchup?.prompt}. A: ${spoken(a?.text ?? '')}. Or B: ${spoken(b?.text ?? '')}. Vote now.`;
    }

    case 'matchupResult': {
      const matchup = state.matchup;
      const [a, b] = matchup?.answers ?? [];
      if (!matchup || !a || !b) return null;
      const nameA = nameOf(state.players, a.authorId);
      const nameB = nameOf(state.players, b.authorId);
      if (matchup.forfeit) {
        if (!a.text && !b.text) return 'Nobody answered that one. Moving on.';
        return a.text ? `${nameB} left it blank, so ${nameA} takes it by default.` : `${nameA} left it blank, so ${nameB} takes it by default.`;
      }
      if (a.points === b.points) return pick(['A dead heat. You split the points.', 'Tied. Nobody is happy.']);
      const aWon = (a.points ?? 0) > (b.points ?? 0);
      const winner = aWon ? nameA : nameB;
      const loser = aWon ? nameB : nameA;
      if (matchup.sweepIndex !== null) {
        return pick([`Clean sweep! ${winner} takes every single vote.`, `Every vote goes to ${winner}. Sorry, ${loser}.`]);
      }
      return pick([`${winner} takes it.`, `Point to ${winner}.`, `${winner} wins that one. Close, ${loser}. Not that close.`]);
    }

    case 'roundScores': {
      const ranked = [...state.players].sort((x, y) => y.score - x.score);
      const [first, second] = ranked;
      if (!first) return null;
      if (second && second.score === first.score) return `After round ${state.round}, it is tied at the top.`;
      return pick([
        `After round ${state.round}, ${first.name} is out in front.`,
        `${first.name} leads after round ${state.round}. Everyone else, try harder.`,
      ]);
    }

    case 'finalAnswering':
      return `Final round: the Curveball. Everyone answers the same prompt, and your phone has a secret word to sneak in. ${state.final?.prompt}.`;

    case 'finalVoting':
      return 'The answers are in. You each get three votes. Spread them around, or go all in.';

    case 'finalResult': {
      const answers = state.final?.answers ?? [];
      const top = [...answers].sort((x, y) => (y.votes ?? 0) - (x.votes ?? 0))[0];
      const dodgers = answers.filter((answer) => answer.usedWord === false && answer.text).length;
      const dodgeLine = dodgers === 0 ? '' : dodgers === 1 ? ' One of you dodged your secret word.' : ` ${dodgers} of you dodged your secret word.`;
      if (!top || !top.votes) return `Nobody got a single vote. Remarkable.${dodgeLine}`;
      return `${nameOf(state.players, top.authorId)} wins the Curveball.${dodgeLine}`;
    }

    case 'gameOver': {
      const best = Math.max(...state.players.map((p) => p.score));
      const winners = state.players.filter((p) => p.score === best);
      if (winners.length !== 1) return `It's a tie between ${winners.map((p) => p.name).join(' and ')}. Share the glory.`;
      return `${winners[0]?.name} wins the game with ${best.toLocaleString()} points! ${pick([
        'Everyone else, better luck next time.',
        'The rest of you, think about what you have done.',
      ])}`;
    }

    default:
      return null;
  }
}

/** Speaks the narrator's lines on the big screen as the game moves along. */
export function useNarration(state: PublicState | null, enabled: boolean): void {
  const previous = useRef<PublicState | null>(null);

  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (!state || !before || !enabled) return;
    const line = lineFor(before, state);
    if (line) getEngine()?.speak(line);
  }, [state, enabled]);

  useEffect(() => {
    if (!enabled) engine?.stop();
  }, [enabled]);
}
