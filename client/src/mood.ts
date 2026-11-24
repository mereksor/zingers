import { useEffect } from 'react';
import type { Phase } from '../../shared/types';

/** The background's colour mood. Each one is a pair of glow colours defined in styles.css. */
type Mood = 'lobby' | 'thinking' | 'duel' | 'reveal' | 'finale';

function moodFor(phase: Phase | undefined): Mood {
  switch (phase) {
    case 'answering':
    case 'finalAnswering':
      return 'thinking';
    case 'voting':
    case 'finalVoting':
      return 'duel';
    case 'matchupResult':
    case 'roundScores':
    case 'finalResult':
      return 'reveal';
    case 'gameOver':
      return 'finale';
    default:
      return 'lobby';
  }
}

/**
 * Tints the page background to match the moment in the game. The colours
 * themselves cross-fade in CSS, so this only names the mood on <html>.
 */
export function useMood(phase: Phase | undefined): void {
  const mood = moodFor(phase);
  useEffect(() => {
    document.documentElement.dataset.mood = mood;
  }, [mood]);
}
