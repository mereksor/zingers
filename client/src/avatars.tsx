import type { ReactElement } from 'react';
import { AVATAR_NAMES } from '../../shared/avatars';
import type { PlayerView } from '../../shared/types';

// Twelve original doodles, drawn as line art on a coloured blob. They are plain
// SVG paths, so there are no image files to load and they stay sharp on a TV.

/** A googly eye: a white ball with a pupil pushed off-centre, which is what makes a face look daft. */
function eye(cx: number, cy: number, r: number, dx = 0, dy = 0): ReactElement {
  return (
    <>
      <circle className="avatar-eye" cx={cx} cy={cy} r={r} />
      <circle className="avatar-dot" cx={cx + dx} cy={cy + dy} r={r * 0.45} />
    </>
  );
}

/** The line drawing for each avatar, in a 48 by 48 box. Order matches AVATAR_NAMES. */
const DOODLES: readonly ReactElement[] = [
  <g key="star">
    <path d="M24 6l5.200 10.800 11.800 1.600-8.700 8.200 2.300 11.700L24 32.600l-10.600 5.700 2.300-11.700L7 18.400l11.800-1.600z" />
    {eye(20.5, 22, 3.2, 1, 0.6)}
    {eye(28, 21.500, 2.2, -0.7, 0.5)}
    <path d="M20.500 28q3.500 2.500 7 0" />
    <path className="avatar-tongue" d="M22.500 29v2.200a1.800 1.800 0 0 0 3.600 0V29z" />
  </g>,
  <g key="toast">
    <path d="M10.500 16.500a6.500 6.500 0 0 1 6.500-6.500h14a6.500 6.500 0 0 1 6.500 6.500c0 2-1.300 3.200-2.500 4V37a2.500 2.500 0 0 1-2.500 2.500h-17A2.500 2.500 0 0 1 13 37V20.500c-1.200-.8-2.500-2-2.500-4z" />
    {eye(19.500, 21.500, 3.200, -1, -0.8)}
    {eye(28.500, 21.500, 3.200, 1, -0.8)}
    <ellipse className="avatar-dot" cx="24" cy="31.500" rx="3" ry="3.800" />
  </g>,
  <g key="monster">
    <path d="M15.500 14.500L12 8.500l7 3M32.500 14.500L36 8.500l-7 3" />
    <path d="M11.500 39.500V24a12.500 12.500 0 0 1 25 0v15.500z" />
    {eye(24, 22, 6, 1.5, 1)}
    <path d="M16.500 32.500h15M20 32.500v3M24 32.500v3M28 32.500v3" />
  </g>,
  <g key="alien">
    <path d="M24 7.500c9.500 0 14.500 6 14.500 13.500 0 9-8.500 19.500-14.500 19.500S9.500 30 9.500 21C9.500 13.500 14.500 7.500 24 7.500z" />
    <ellipse className="avatar-dot" cx="18" cy="21.500" rx="3.400" ry="5.200" transform="rotate(-24 18 21.500)" />
    <ellipse className="avatar-dot" cx="30" cy="21.500" rx="3.400" ry="5.200" transform="rotate(24 30 21.500)" />
    <path d="M21.500 32q2.500 2 5 0" />
  </g>,
  <g key="poop">
    <path d="M25 6.500c2.500 3 2.500 5.500.5 8 4.500.5 7 3 6.500 7 4 1 6.500 4 6.500 8 0 5.500-4 9.500-9.500 9.500H19c-5.500 0-9.500-4-9.500-9.500 0-4 2.500-7 6.500-8-.5-4.500 2.500-7.500 6-8.500.5-2.500 1.500-4.500 3-6.500z" />
    {eye(19.500, 27, 3.200, 0.8, -0.8)}
    {eye(28.500, 27, 3.200, -0.8, -0.8)}
    <path d="M18.500 33.500q5.500 4 11 0" />
  </g>,
  <g key="pickle">
    <path d="M17 14.500a7 7 0 0 1 14 0v19a7 7 0 0 1-14 0z" />
    <path d="M17 26l-5.500 3.500M31 26l5.500-3.500" />
    {eye(21, 17.500, 2.400, 0.5, 0.5)}
    {eye(27, 17.500, 2.400, 0.5, 0.5)}
    <path className="avatar-dot" d="M24 24.500c-2.200-2.200-5.500-1.500-7.500 1 2.500 1.500 5.500 1.300 7.500-.5 2 1.800 5 2 7.500.5-2-2.500-5.300-3.200-7.500-1z" />
    <path d="M22.500 30.500q1.500 1 3 0" />
  </g>,
  <g key="egg">
    <path d="M24 7.500c7 0 12.500 10 12.500 19.500a12.500 12.500 0 0 1-25 0C11.500 17.500 17 7.500 24 7.500z" />
    <path d="M14.500 17.500l4 2.500 3-3.500 3.500 3.500 3.500-3.500 5 2.500" />
    {eye(19.500, 26.500, 3, 0.8, 0.8)}
    {eye(28.500, 27.500, 2.100, -0.6, 0.3)}
    <path d="M19.500 34q2.200-2.200 4.500 0t4.500 0" />
  </g>,
  <g key="ghost">
    <path d="M11.500 40V22a12.500 12.500 0 0 1 25 0v18l-4.200-3.300-4.100 3.300-4.200-3.300-4.200 3.300-4.100-3.300z" />
    {eye(19.500, 21, 3.300, 0.9, 0.9)}
    {eye(28.500, 21, 3.300, -0.9, 0.9)}
    <path d="M20 28.500h8" />
    <path className="avatar-tongue" d="M22 28.500v3.200a2 2 0 0 0 4 0v-3.200z" />
  </g>,
  <g key="cat">
    <path d="M10 10.500l8 6a14 14 0 0 1 12 0l8-6v16a14 12.500 0 0 1-28 0z" />
    {eye(19, 24.500, 3.600, 1.1, 0.4)}
    {eye(29.500, 25.500, 2.200, -0.7, 0.3)}
    <path d="M21.500 31.500q1.300 1.500 2.500 0 1.300 1.500 2.500 0" />
    <path className="avatar-tongue" d="M23 32.500v1.800a1 1 0 0 0 2 0v-1.800z" />
  </g>,
  <g key="mushroom">
    <path d="M7 24.500a17 15.500 0 0 1 34 0z" />
    <path d="M17 24.500V35a7 6 0 0 0 14 0V24.500" />
    <circle className="avatar-dot" cx="15" cy="18.500" r="2" />
    <circle className="avatar-dot" cx="25" cy="14" r="2.400" />
    <circle className="avatar-dot" cx="33.500" cy="19.500" r="1.800" />
    {eye(21, 29.500, 2.200, 0.4, -0.4)}
    {eye(27, 29.500, 2.200, -0.4, -0.4)}
    <path className="avatar-eye" d="M22.300 34h3.400v3h-3.400z" />
  </g>,
  <g key="cactus">
    <path d="M19 40.500V13a5 5 0 0 1 10 0v27.500" />
    <path d="M19 30h-3.500A3.500 3.500 0 0 1 12 26.500V21" />
    <path d="M29 27h3.500a3.500 3.500 0 0 0 3.500-3.500V19" />
    <path d="M14 40.500h20" />
    <path d="M14.500 16h19" />
    <path className="avatar-dot" d="M15.500 16h7.500v2.500a3.750 3.750 0 0 1-7.500 0zM25 16h7.500v2.500a3.750 3.750 0 0 1-7.500 0z" />
    <path d="M21.500 26.500q2.500 2 5-1" />
  </g>,
  <g key="pizza">
    <path d="M7.500 13.500q16.500-8 33 0L24 42.500z" />
    {eye(19.500, 19.500, 2.800, 0.6, -0.8)}
    {eye(28.500, 19.500, 2.800, -0.6, -0.8)}
    <ellipse className="avatar-dot" cx="24" cy="29" rx="2.400" ry="3.400" />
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
