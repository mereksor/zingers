// Neural narrator voice. Runs Kokoro (an open-source, Apache-licensed
// text-to-speech model) on this computer and hands the big screen a WAV file.
// The model (about 90 MB) is downloaded once on first use and cached on disk.

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const VOICES = ['bm_george', 'bm_fable', 'bm_lewis', 'bm_daniel', 'bf_emma', 'bf_isabella', 'bf_alice', 'bf_lily'] as const;
export type VoiceId = (typeof VOICES)[number];
/** British female by default. Change with ZINGERS_VOICE, for example ZINGERS_VOICE=bm_george npm start. */
export const DEFAULT_VOICE: VoiceId = VOICES.find((voice) => voice === process.env.ZINGERS_VOICE) ?? 'bf_emma';

const MAX_TEXT_LENGTH = 300;
const CACHE_LIMIT = 300;

interface Speaker {
  generate(text: string, options: { voice: string }): Promise<{ toWav(): ArrayBuffer }>;
}

let speaker: Speaker | null = null;
let loading: Promise<void> | null = null;
let failed = false;
const cache = new Map<string, Buffer>();
// The model handles one sentence at a time, so requests wait in line in the order they arrived.
let queue: Promise<unknown> = Promise.resolve();

export function ttsReady(): boolean {
  return speaker !== null;
}

/** Starts loading the model in the background. Safe to call more than once. */
export function warmUpTts(): void {
  if (speaker || loading || failed) return;
  loading = (async () => {
    try {
      // Imported lazily so the game still starts if the voice package is missing or broken.
      const { KokoroTTS } = await import('kokoro-js');
      speaker = (await KokoroTTS.from_pretrained(MODEL_ID, { dtype: 'q8', device: 'cpu' })) as unknown as Speaker;
      console.log(`  Narrator voice ready (${DEFAULT_VOICE}).`);
    } catch (error) {
      failed = true;
      console.error('  Narrator voice unavailable, the browser voice will be used instead:', error instanceof Error ? error.message : error);
    } finally {
      loading = null;
    }
  })();
}

/** Returns WAV audio for the text, or null while the model is not ready. */
export async function synthesize(rawText: string, voice: VoiceId = DEFAULT_VOICE): Promise<Buffer | null> {
  const text = rawText.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_LENGTH);
  if (!text || !speaker) return null;
  const key = `${voice}|${text}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const model = speaker;
  const job = queue.then(async () => {
    // Another request for the same sentence may have finished while this one waited.
    const done = cache.get(key);
    if (done) return done;
    const audio = await model.generate(text, { voice });
    const wav = Buffer.from(audio.toWav());
    cache.set(key, wav);
    // Oldest out first; lines like "Vote now." get re-added constantly and so stay.
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    return wav;
  });
  queue = job.catch(() => undefined);
  return job;
}
