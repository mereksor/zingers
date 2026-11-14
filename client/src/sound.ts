import { useEffect, useRef } from 'react';
import type { Phase, PublicState } from '../../shared/types';

// Every effect is synthesized with Web Audio, so there are no audio files to ship or license.

interface Note {
  freq: number;
  /** Seconds after the effect starts. */
  at: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
}

const C5 = 523.25;
const E5 = 659.25;
const G5 = 783.99;
const C6 = 1046.5;
const E6 = 1318.5;
const G6 = 1568;

let ctx: AudioContext | null = null;

/** Browsers keep audio silent until a click or key press, so call this from one. */
export function unlockAudio(): void {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
}

/** Shared with the music player, so everything runs on one audio clock. */
export function getAudioContext(): AudioContext | null {
  return ctx;
}

export function audioReady(): boolean {
  return ctx?.state === 'running';
}

function play(notes: Note[]): void {
  if (!ctx || ctx.state !== 'running') return;
  const start = ctx.currentTime;
  for (const note of notes) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    const t = start + note.at;
    osc.type = note.type ?? 'triangle';
    osc.frequency.setValueAtTime(note.freq, t);
    // Exponential ramps cannot reach zero, hence the tiny floor value.
    amp.gain.setValueAtTime(0.0001, t);
    amp.gain.exponentialRampToValueAtTime(note.gain ?? 0.18, t + 0.015);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + note.dur);
    osc.connect(amp).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + note.dur + 0.05);
  }
}

export const sfx = {
  join: (): void => play([{ freq: E5, at: 0, dur: 0.12 }, { freq: C6, at: 0.09, dur: 0.2 }]),
  // A tumbling run down the scale and a bounce back up: "everybody out, back to the lobby".
  lobby: (): void =>
    play([
      { freq: G6, at: 0, dur: 0.1 },
      { freq: E6, at: 0.08, dur: 0.1 },
      { freq: C6, at: 0.16, dur: 0.1 },
      { freq: G5, at: 0.24, dur: 0.1 },
      { freq: E5, at: 0.32, dur: 0.1 },
      { freq: C5, at: 0.4, dur: 0.18 },
      { freq: G5, at: 0.62, dur: 0.12 },
      { freq: C6, at: 0.74, dur: 0.4 },
    ]),
  done: (): void => play([{ freq: G5, at: 0, dur: 0.1, type: 'sine' }]),
  tick: (): void => play([{ freq: 880, at: 0, dur: 0.06, type: 'square', gain: 0.07 }]),
  phase: (): void =>
    play([
      { freq: C5, at: 0, dur: 0.18 },
      { freq: G5, at: 0.1, dur: 0.18 },
      { freq: C6, at: 0.2, dur: 0.32 },
    ]),
  reveal: (): void =>
    play([
      { freq: 196, at: 0, dur: 0.25, type: 'sawtooth', gain: 0.1 },
      { freq: G5, at: 0.22, dur: 0.16 },
      { freq: C6, at: 0.34, dur: 0.45 },
    ]),
  sweep: (): void =>
    play([
      { freq: C5, at: 0, dur: 0.14 },
      { freq: E5, at: 0.09, dur: 0.14 },
      { freq: G5, at: 0.18, dur: 0.14 },
      { freq: C6, at: 0.27, dur: 0.14 },
      { freq: E6, at: 0.36, dur: 0.14 },
      { freq: G6, at: 0.45, dur: 0.6 },
    ]),
  win: (): void =>
    play([
      { freq: C5, at: 0, dur: 0.2 },
      { freq: C5, at: 0.2, dur: 0.1 },
      { freq: C5, at: 0.3, dur: 0.1 },
      { freq: G5, at: 0.42, dur: 0.3 },
      { freq: E5, at: 0.72, dur: 0.2 },
      { freq: C6, at: 0.94, dur: 0.9 },
      { freq: E6, at: 0.94, dur: 0.9, gain: 0.1 },
      { freq: G6, at: 0.94, dur: 0.9, gain: 0.08 },
    ]),
};

const TIMED_PHASES: readonly Phase[] = ['answering', 'voting', 'finalAnswering', 'finalVoting'];

export function isTimedPhase(phase: Phase): boolean {
  return TIMED_PHASES.includes(phase);
}

/** Plays big-screen sounds by comparing each new state with the one before it. */
export function useHostSounds(state: PublicState | null, seconds: number | null, enabled: boolean): void {
  const previous = useRef<PublicState | null>(null);

  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (!state || !before || !enabled) return;

    if (state.players.length > before.players.length) sfx.join();

    const sceneChanged = state.phase !== before.phase || state.matchup?.index !== before.matchup?.index;
    if (!sceneChanged) {
      const doneCount = (s: PublicState): number => s.players.filter((p) => p.done).length;
      if (doneCount(state) > doneCount(before)) sfx.done();
      return;
    }

    switch (state.phase) {
      case 'lobby':
        sfx.lobby();
        break;
      case 'matchupResult':
        if (state.matchup?.sweepIndex != null) sfx.sweep();
        else sfx.reveal();
        break;
      case 'finalResult':
        sfx.reveal();
        break;
      case 'gameOver':
        sfx.win();
        break;
      default:
        sfx.phase();
    }
  }, [state, enabled]);

  const phase = state?.phase;
  useEffect(() => {
    if (enabled && phase && isTimedPhase(phase) && seconds !== null && seconds > 0 && seconds <= 5) sfx.tick();
  }, [seconds, phase, enabled]);
}
