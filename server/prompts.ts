import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../prompts');

/** Read fresh on every use so edits to the JSON apply without a server restart. */
function loadList(file: string): string[] {
  const parsed: unknown = JSON.parse(readFileSync(path.join(CONTENT_DIR, file), 'utf8'));
  if (!Array.isArray(parsed)) throw new Error(`${file} must be an array of strings`);
  const items = parsed.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  if (items.length === 0) throw new Error(`${file} has no usable entries`);
  return items;
}

export function loadPrompts(): string[] {
  return loadList('prompts.json');
}

/** Secret words for the Curveball final round. */
export function loadWords(): string[] {
  return loadList('words.json');
}
