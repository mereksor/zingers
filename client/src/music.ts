import { useEffect } from 'react';
import type { Phase, PublicState } from '../../shared/types';
import { getAudioContext } from './sound';

// Original background loops, generated note by note with Web Audio. Nothing is
// sampled or copied from an existing tune, so there are no audio files to license.

type TrackName = 'lobby' | 'thinking';

interface Track {
  bpm: number;
  /** One entry per sixteenth note. '-' is a rest. All four lines have the same length. */
  lead: string[];
  bass: string[];
  /** x = hit, - = rest. */
  kick: string;
  hat: string;
}

const row = (text: string): string[] => text.trim().split(/\s+/);

// Laid-back and bouncy, in C major: C | Am | F | G.
const LOBBY: Track = {
  bpm: 104,
  lead: row(`
    E5 -  G5 -  -  E5 -  C5 -  -  D5 -  E5 -  -  -
    C5 -  E5 -  -  A4 -  C5 -  -  B4 -  A4 -  -  -
    A4 -  C5 -  -  F5 -  E5 -  -  D5 -  C5 -  -  -
    D5 -  -  B4 -  D5 -  G5 -  -  F5 -  D5 -  B4 -
  `),
  bass: row(`
    C2 -  -  C2 -  -  G2 -  C2 -  -  C2 -  -  C3 -
    A1 -  -  A1 -  -  E2 -  A1 -  -  A1 -  -  A2 -
    F1 -  -  F1 -  -  C2 -  F1 -  -  F1 -  -  F2 -
    G1 -  -  G1 -  -  D2 -  G1 -  -  G1 -  B1 -  D2 -
  `),
  kick: 'x---x---x---x---'.repeat(4),
  hat: '--x---x---x---x-'.repeat(4),
};

// Quicker and busier for the answer timer, in A minor: Am | F | C | E.
const THINKING: Track = {
  bpm: 126,
  lead: row(`
    A4 C5 E5 C5 A4 C5 E5 A5 E5 C5 A4 C5 E5 C5 A4 -
    F4 A4 C5 A4 F4 A4 C5 F5 C5 A4 F4 A4 C5 A4 F4 -
    C5 E5 G5 E5 C5 E5 G5 C6 G5 E5 C5 E5 G5 E5 C5 -
    E4 G#4 B4 G#4 E4 G#4 B4 E5 B4 G#4 E5 D5 C5 B4 G#4 -
  `),
  bass: row(`
    A1 -  -  -  A1 -  -  A2 -  -  A1 -  -  -  E2 -
    F1 -  -  -  F1 -  -  F2 -  -  F1 -  -  -  C2 -
    C2 -  -  -  C2 -  -  C3 -  -  C2 -  -  -  G1 -
    E1 -  -  -  E1 -  -  E2 -  -  E2 -  G#1 -  B1 -
  `),
  kick: 'x---x---x---x-x-'.repeat(4),
  hat: 'x-x-x-x-x-x-x-xx'.repeat(4),
};

const TRACKS: Record<TrackName, Track> = { lobby: LOBBY, thinking: THINKING };

const SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "A4" -> 440. Accepts sharps ("G#4"). */
function frequency(note: string): number {
  const match = /^([A-G])(#?)(\d)$/.exec(note);
  if (!match) return 0;
  const [, letter, sharp, octave] = match;
  const midi = (Number(octave) + 1) * 12 + (SEMITONES[letter ?? 'C'] ?? 0) + (sharp ? 1 : 0);
  return 440 * 2 ** ((midi - 69) / 12);
}

// Loud enough to fill a quiet room, quiet enough to sit under the narrator and sound effects.
const MUSIC_LEVEL = 0.32;
const FADE_SECONDS = 0.5;
const LOOKAHEAD_SECONDS = 0.2;
const TICK_MS = 50;

let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
let playing: TrackName | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
let step = 0;
let nextStepAt = 0;

function tone(ctx: AudioContext, out: AudioNode, freq: number, at: number, dur: number, type: OscillatorType, level: number): void {
  if (!freq) return;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(level, at + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(amp).connect(out);
  osc.start(at);
  osc.stop(at + dur + 0.05);
}

function kick(ctx: AudioContext, out: AudioNode, at: number): void {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  // The fast drop in pitch is what makes a sine wave read as a drum.
  osc.frequency.setValueAtTime(130, at);
  osc.frequency.exponentialRampToValueAtTime(45, at + 0.12);
  amp.gain.setValueAtTime(0.5, at);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
  osc.connect(amp).connect(out);
  osc.start(at);
  osc.stop(at + 0.2);
}

function hat(ctx: AudioContext, out: AudioNode, at: number): void {
  if (!noise) {
    noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.1), ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const source = ctx.createBufferSource();
  const filter = ctx.createBiquadFilter();
  const amp = ctx.createGain();
  source.buffer = noise;
  filter.type = 'highpass';
  filter.frequency.value = 7000;
  amp.gain.setValueAtTime(0.12, at);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.04);
  source.connect(filter).connect(amp).connect(out);
  source.start(at);
  source.stop(at + 0.06);
}

function schedule(ctx: AudioContext, out: AudioNode, track: Track): void {
  const stepSeconds = 60 / track.bpm / 4;
  // Notes are booked slightly ahead on the audio clock, so timing stays tight even when the page stutters.
  while (nextStepAt < ctx.currentTime + LOOKAHEAD_SECONDS) {
    const i = step % track.lead.length;
    const lead = track.lead[i];
    const bass = track.bass[i];
    if (lead && lead !== '-') tone(ctx, out, frequency(lead), nextStepAt, stepSeconds * 1.6, 'triangle', 0.16);
    if (bass && bass !== '-') tone(ctx, out, frequency(bass), nextStepAt, stepSeconds * 2.4, 'sine', 0.3);
    if (track.kick[i] === 'x') kick(ctx, out, nextStepAt);
    if (track.hat[i] === 'x') hat(ctx, out, nextStepAt);
    step += 1;
    nextStepAt += stepSeconds;
  }
}

const DUCKED_LEVEL = 0.09;

/** Turns the music down while the narrator is talking, and back up afterwards. */
export function duckMusic(ducked: boolean): void {
  const ctx = getAudioContext();
  if (!ctx || !master) return;
  master.gain.cancelScheduledValues(ctx.currentTime);
  master.gain.setTargetAtTime(ducked ? DUCKED_LEVEL : MUSIC_LEVEL, ctx.currentTime, 0.12);
}

export function stopMusic(): void {
  const ctx = getAudioContext();
  if (ticker) clearInterval(ticker);
  ticker = null;
  playing = null;
  if (ctx && master) {
    const old = master;
    old.gain.cancelScheduledValues(ctx.currentTime);
    old.gain.setTargetAtTime(0, ctx.currentTime, FADE_SECONDS / 4);
    setTimeout(() => old.disconnect(), FADE_SECONDS * 1000 * 2);
  }
  master = null;
}

export function playMusic(name: TrackName): void {
  const ctx = getAudioContext();
  if (!ctx || ctx.state !== 'running' || playing === name) return;
  stopMusic();
  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, ctx.currentTime);
  out.gain.exponentialRampToValueAtTime(MUSIC_LEVEL, ctx.currentTime + FADE_SECONDS);
  out.connect(ctx.destination);
  master = out;
  playing = name;
  step = 0;
  nextStepAt = ctx.currentTime + 0.1;
  const track = TRACKS[name];
  ticker = setInterval(() => schedule(ctx, out, track), TICK_MS);
}

/** Music fills the waiting: the lobby and the answer timers. It stays out of the way while answers are read and results land. */
export function trackFor(phase: Phase): TrackName | null {
  if (phase === 'lobby' || phase === 'gameOver') return 'lobby';
  if (phase === 'answering' || phase === 'finalAnswering') return 'thinking';
  return null;
}

export function useMusic(state: PublicState | null, enabled: boolean): void {
  const track = state && enabled ? trackFor(state.phase) : null;
  useEffect(() => {
    if (track) playMusic(track);
    else stopMusic();
  }, [track]);
  useEffect(() => stopMusic, []);
}
