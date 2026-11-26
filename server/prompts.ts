import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PackInfo } from '../shared/types.js';

const CONTENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../prompts');
const PACK_DIR = path.join(CONTENT_DIR, 'packs');
export const DEFAULT_PACK = 'general';

interface Pack extends PackInfo {
  prompts: string[];
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

/**
 * A pack is one JSON file in prompts/packs: { name, description, mature, prompts }.
 * Files are read fresh every time, so adding or editing a pack needs no restart.
 */
function readPack(id: string): Pack | null {
  try {
    const parsed = JSON.parse(readFileSync(path.join(PACK_DIR, `${id}.json`), 'utf8')) as Record<string, unknown>;
    const prompts = cleanList(parsed.prompts);
    if (prompts.length === 0) return null;
    return {
      id,
      name: typeof parsed.name === 'string' ? parsed.name : id,
      description: typeof parsed.description === 'string' ? parsed.description : '',
      mature: parsed.mature === true,
      count: prompts.length,
      prompts,
    };
  } catch (error) {
    // One broken file should not take the other packs down with it.
    console.error(`Could not read prompt pack "${id}":`, error);
    return null;
  }
}

// The pack list goes out with every state update, which can be several a second.
// Reading five files from disk each time is wasteful, and crawls when the disk is busy.
// A few seconds of memory keeps edits to the pack files showing up almost at once.
const LIST_TTL_MS = 3000;
let listed: { at: number; packs: PackInfo[] } | null = null;

export function listPacks(): PackInfo[] {
  if (listed && Date.now() - listed.at < LIST_TTL_MS) return listed.packs;
  const packs = readPackList();
  listed = { at: Date.now(), packs };
  return packs;
}

function readPackList(): PackInfo[] {
  const ids = readdirSync(PACK_DIR)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length));
  return ids
    .map(readPack)
    .filter((pack): pack is Pack => pack !== null)
    .map(({ prompts: _prompts, ...info }) => info)
    // Default first, mature packs last, the rest by name.
    .sort((a, b) => Number(b.id === DEFAULT_PACK) - Number(a.id === DEFAULT_PACK) || Number(a.mature) - Number(b.mature) || a.name.localeCompare(b.name));
}

export function loadPrompts(packId: string = DEFAULT_PACK): string[] {
  const pack = (/^[a-z0-9-]+$/.test(packId) ? readPack(packId) : null) ?? readPack(DEFAULT_PACK);
  if (!pack) throw new Error('No usable prompt pack found in prompts/packs');
  return pack.prompts;
}

/** Words for the final-round twists that ask for a word. */
export function loadWords(): string[] {
  const words = cleanList(JSON.parse(readFileSync(path.join(CONTENT_DIR, 'words.json'), 'utf8')));
  if (words.length === 0) throw new Error('words.json has no usable entries');
  return words;
}
