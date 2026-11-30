// The doodle avatars players pick from. An avatar is just its position in this
// list; the drawings themselves live in client/src/avatars.tsx.
export const AVATAR_NAMES = [
  'Star',
  'Toast',
  'Monster',
  'Alien',
  'Poop',
  'Pickle',
  'Egg',
  'Ghost',
  'Cat',
  'Mushroom',
  'Cactus',
  'Pizza',
] as const;

export const AVATAR_COUNT = AVATAR_NAMES.length;

export function isAvatar(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < AVATAR_COUNT;
}
