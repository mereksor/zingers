import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROMPT_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../prompts/prompts.json');

/** Read fresh on every game so edits to the JSON apply without a server restart. */
export function loadPrompts(): string[] {
  const parsed: unknown = JSON.parse(readFileSync(PROMPT_FILE, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('prompts.json must be an array of strings');
  const prompts = parsed.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  if (prompts.length === 0) throw new Error('prompts.json has no usable prompts');
  return prompts;
}
