import type { ReactElement } from 'react';
import { AVATAR_NAMES } from '../../shared/avatars';
import type { PlayerView } from '../../shared/types';

// Twelve original doodles, drawn as line art on a coloured blob. They are plain
// SVG paths, so there are no image files to load and they stay sharp on a TV.

/** The line drawing for each avatar, in a 48 by 48 box. Order matches AVATAR_NAMES. */
const DOODLES: readonly ReactElement[] = [
  <path key="star" d="M24 9.5l4.3 9.2 10 1.3-7.4 6.9 2 9.9L24 32l-8.9 4.8 2-9.9L9.700 20l10-1.300z" />,
  <path key="bolt" d="M27.500 7.500L13.500 27h9.500l-3 13.500L34.500 20H25z" />,
  <path key="heart" d="M24 38.500S9.500 29.500 9.500 19.500c0-5.500 4-8.500 8-8.500 3 0 5.300 1.800 6.500 4.200 1.200-2.400 3.500-4.200 6.500-4.200 4 0 8 3 8 8.500 0 10-14.500 19-14.500 19z" />,
  <path key="moon" d="M30.500 8.500a16 16 0 1 0 9 22.500 13 13 0 0 1-9-22.500z" />,
  <path key="cloud" d="M15 35a7.500 7.500 0 0 1-1.200-14.900 9.500 9.500 0 0 1 18.200-2.600A8 8 0 0 1 34 35z" />,
  <path key="flame" d="M24.500 7.500c.5 6.500 9 9.500 9 18.500a9.500 9.500 0 0 1-19 0c0-4 1.800-6.500 4-8.500.2 3 1.200 4.500 2.700 5.500 0-5.500-.2-11 3.300-15.500z" />,
  <path key="crown" d="M10.500 34L8 16.500l9.500 7.500L24 12l6.500 12 9.500-7.500L37.500 34z" />,
  <g key="ghost">
    <path d="M12 39V22.500a12 12 0 0 1 24 0V39l-4-3.200-4 3.200-4-3.200-4 3.200-4-3.200z" />
    <circle className="avatar-dot" cx="19.500" cy="22.500" r="2" />
    <circle className="avatar-dot" cx="28.500" cy="22.500" r="2" />
  </g>,
  <g key="cat">
    <path d="M10.500 12l7.500 5.500a14 14 0 0 1 12 0l7.500-5.500v14.500a13.500 12 0 0 1-27 0z" />
    <circle className="avatar-dot" cx="19" cy="26" r="2" />
    <circle className="avatar-dot" cx="29" cy="26" r="2" />
    <path d="M22 31.500q2 2 4 0" />
  </g>,
  <g key="mushroom">
    <path d="M8 25.500a16 15 0 0 1 32 0z" />
    <path d="M19 25.500V35a5 5 0 0 0 10 0v-9.500" />
    <circle className="avatar-dot" cx="18" cy="19" r="2" />
    <circle className="avatar-dot" cx="28" cy="17" r="2.300" />
  </g>,
  <g key="cactus">
    <path d="M20 40V13.500a4 4 0 0 1 8 0V40" />
    <path d="M20 29h-3.500a3.500 3.500 0 0 1-3.500-3.500V20" />
    <path d="M28 25h3.500a3.500 3.500 0 0 0 3.500-3.500V17.500" />
    <path d="M15 40h18" />
  </g>,
  <g key="pizza">
    <path d="M8.500 14.500q15.500-7.500 31 0L24 41.500z" />
    <circle className="avatar-dot" cx="20" cy="20" r="2" />
    <circle className="avatar-dot" cx="28.500" cy="21.500" r="2" />
    <circle className="avatar-dot" cx="24" cy="29" r="2" />
  </g>,
];

/** Six blob colours, cycled, so neighbours in the list never share one. */
const COLOURS = ['--hot', '--cool', '--accent', '--good', '--avatar-violet', '--avatar-orange'] as const;

export function Avatar({ id, label }: { id: number; label?: string }): ReactElement {
  const index = Number.isInteger(id) && id >= 0 && id < DOODLES.length ? id : 0;
  return (
    <svg
      className="avatar"
      viewBox="0 0 48 48"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ color: `var(${COLOURS[index % COLOURS.length]})` }}
    >
      {/* Slightly lopsided on purpose: a perfect circle reads as an icon, not a doodle. */}
      <path className="avatar-blob" d="M24 2.500c10 0 20.500 5.500 21.500 19.500S38 45.500 24 45.500 2.500 37 2.500 24 13 2.500 24 2.500z" />
      <g className="avatar-line">{DOODLES[index]}</g>
    </svg>
  );
}

export function avatarOf(players: PlayerView[], id: string | null): number {
  return players.find((p) => p.id === id)?.avatar ?? 0;
}

/** A grid of doodles to choose from. `taken` ones belong to other players and cannot be picked. */
export function AvatarPicker({
  value,
  taken,
  onPick,
}: {
  value: number | null;
  taken: readonly number[];
  onPick: (avatar: number) => void;
}): ReactElement {
  return (
    <div className="avatar-picker" role="group" aria-label="Pick your avatar">
      {AVATAR_NAMES.map((name, i) => (
        <button
          key={name}
          type="button"
          className={`avatar-choice ${value === i ? 'avatar-choice-on' : ''}`}
          aria-label={name}
          aria-pressed={value === i}
          disabled={taken.includes(i)}
          onClick={() => onPick(i)}
        >
          <Avatar id={i} />
        </button>
      ))}
    </div>
  );
}
