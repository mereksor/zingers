import QRCode from 'qrcode';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import type { FinalView, HostClaim, PlayerView, PublicState } from '../../shared/types';
import { TWIST_INFO } from '../../shared/twist';
import { Avatar, avatarOf } from './avatars';
import { useMusic } from './music';
import { socket, useGameConnection, useSecondsLeft } from './socket';
import { narrationSupported, useNarration } from './narrator';
import { audioReady, isTimedPhase, unlockAudio, useHostSounds } from './sound';
import { useMood } from './mood';
import { useWakeLock } from './wake';

const HOST_CLAIM_KEY = 'zingers-host';
const SOUND_PREF_KEY = 'zingers-sound';
const VOICE_PREF_KEY = 'zingers-voice';
const MUSIC_PREF_KEY = 'zingers-music';
const NO_ANSWER = '(no answer)';
const CONFETTI_COLORS = ['var(--accent)', 'var(--hot)', 'var(--cool)', 'var(--good)', 'var(--ink)'];

function nameOf(players: PlayerView[], id: string | null): string {
  return players.find((p) => p.id === id)?.name ?? '???';
}

/** Inline animation delay, so list items can enter one after another. */
function stagger(index: number, stepMs = 90): CSSProperties {
  return { animationDelay: `${index * stepMs}ms` };
}

/** Counts up from zero so points land with some weight instead of just appearing. */
function Points({ value }: { value: number }): ReactElement {
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const step = (now: number): void => {
      const t = Math.min(1, (now - start) / 900);
      setShown(Math.round(value * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return <span className="answer-points">+{shown.toLocaleString()}</span>;
}

/** Long answers step down in size so a card never outgrows the screen. */
function lengthClass(text: string): string {
  if (text.length > 55) return 'answer-text-long';
  if (text.length > 28) return 'answer-text-medium';
  return '';
}

function Timer({ seconds }: { seconds: number | null }): ReactElement | null {
  if (seconds === null) return null;
  return <div className={`timer ${seconds <= 10 ? 'timer-low' : ''}`}>{seconds}</div>;
}

function PlayerChips({ players, showDone, removable = false }: { players: PlayerView[]; showDone: boolean; removable?: boolean }): ReactElement {
  // Two clicks to remove, so brushing the trackpad over a name cannot drop someone.
  const [arming, setArming] = useState<string | null>(null);

  const remove = (id: string): void => {
    if (arming !== id) {
      setArming(id);
      return;
    }
    setArming(null);
    socket.emit('room:kick', id, () => undefined);
  };

  return (
    <ul className="chips">
      {players.map((p) => (
        <li key={p.id} className={`chip ${showDone && p.done ? 'chip-done' : ''} ${p.connected ? '' : 'chip-away'}`}>
          <Avatar id={p.avatar} />
          {p.name}
          {p.isVip && !showDone ? <span className="chip-tag">VIP</span> : null}
          {removable ? (
            <button
              className={`chip-remove ${arming === p.id ? 'chip-remove-armed' : ''}`}
              onClick={() => remove(p.id)}
              onBlur={() => setArming(null)}
              aria-label={arming === p.id ? `Confirm removing ${p.name}` : `Remove ${p.name}`}
            >
              {arming === p.id ? 'Remove?' : '×'}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Scoreboard({ players }: { players: PlayerView[] }): ReactElement {
  const ranked = [...players].sort((a, b) => b.score - a.score);
  // Big rooms split into two columns so all ten rows fit on a 720p screen.
  const wide = ranked.length > 5;
  const layout = wide ? ({ '--rows': Math.ceil(ranked.length / 2) } as CSSProperties) : undefined;
  return (
    <ol className={`scoreboard ${wide ? 'scoreboard-wide' : ''}`} style={layout}>
      {ranked.map((p, i) => (
        // Last place enters first so the leader is the final reveal.
        <li key={p.id} className={`rise ${p.score === ranked[0]?.score ? 'score-lead' : ''}`} style={stagger(ranked.length - 1 - i, 160)}>
          {/* Tied players share the rank of the first player with that score. */}
          <span className="rank">{ranked.findIndex((other) => other.score === p.score) + 1}</span>
          <Avatar id={p.avatar} />
          <span className="score-name">{p.name}</span>
          <span className="score-points">{p.score.toLocaleString()}</span>
        </li>
      ))}
    </ol>
  );
}

function Confetti(): ReactElement {
  const pieces = useMemo(
    () =>
      Array.from({ length: 48 }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 3,
        duration: 3 + Math.random() * 3,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length] as string,
        tilt: Math.random() * 360,
      })),
    [],
  );
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((piece, i) => (
        <span
          key={i}
          style={{
            left: `${piece.left}%`,
            background: piece.color,
            animationDelay: `${piece.delay}s`,
            animationDuration: `${piece.duration}s`,
            rotate: `${piece.tilt}deg`,
          }}
        />
      ))}
    </div>
  );
}

function JoinQr({ url }: { url: string }): ReactElement | null {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { margin: 1, width: 480, color: { dark: '#1b1440', light: '#fff8e7' } })
      .then((dataUrl) => {
        if (!cancelled) setSrc(dataUrl);
      })
      // The typed address and code are still on screen, so a failed QR is not fatal.
      .catch(() => setSrc(null));
    return () => {
      cancelled = true;
    };
  }, [url]);

  return src ? <img className="qr" src={src} alt="QR code to join this room" /> : null;
}

function Lobby({ state }: { state: PublicState }): ReactElement {
  const missing = state.minPlayers - state.players.length;
  const vip = state.players.find((p) => p.isVip);
  return (
    <div className="stage stage-lobby">
      <h1 className="logo">Zingers</h1>
      <p className="lead">
        Scan to join, or go to <strong>{state.joinUrl.replace(/^https?:\/\//, '')}</strong>
      </p>
      <div className="join-row">
        <JoinQr url={`${state.joinUrl}/?code=${state.code}`} />
        <div className="room-code" aria-label="Room code">
          {state.code}
        </div>
      </div>
      <PlayerChips players={state.players} showDone={false} removable />
      <p className="lobby-settings">
        Prompts: <strong>{state.packs.find((pack) => pack.id === state.settings.packId)?.name ?? 'General'}</strong>
        <span aria-hidden="true"> · </span>
        Final round: <strong>{state.settings.finalMode === 'random' ? 'Surprise' : TWIST_INFO[state.settings.finalMode].title}</strong>
      </p>
      <p className="hint">
        {missing > 0
          ? `Waiting for ${missing} more player${missing === 1 ? '' : 's'} (${state.minPlayers} to ${state.maxPlayers})`
          : `${vip?.name ?? 'The VIP'} can start the game from their phone`}
      </p>
      {state.locked ? <p className="hint">The room is locked. Nobody new can join until you unlock it.</p> : null}
    </div>
  );
}

function Matchup({ state }: { state: PublicState }): ReactElement | null {
  const matchup = state.matchup;
  if (!matchup) return null;
  const revealed = state.phase === 'matchupResult';
  const [first, second] = matchup.answers;
  const tie = revealed && !matchup.forfeit && first?.points === second?.points;
  const pool = (1000 * state.round).toLocaleString();
  // A forfeit skips the vote entirely, so the screen has to say why or it looks like voting broke.
  const blank = matchup.answers.filter((answer) => !answer.text);
  const forfeitHint =
    blank.length === 2
      ? 'Nobody answered this one in time'
      : `${nameOf(state.players, blank[0]?.authorId ?? null)} ran out of time, so this one is won by default. No vote needed.`;
  const resultHint = matchup.forfeit ? forfeitHint : tie ? 'Dead heat. Points split.' : '';
  return (
    <div className="stage">
      <p className="eyebrow rise">
        Round {state.round} · Matchup {matchup.index + 1} of {matchup.total}
      </p>
      <h2 className="prompt prompt-compact rise">{matchup.prompt}</h2>
      <div className="versus">
        {matchup.answers.map((answer, i) => {
          const won = revealed && (answer.points ?? 0) > (matchup.answers[1 - i]?.points ?? 0);
          return (
            <div key={i} className={`answer-card answer-${i} slide-${i} ${won ? 'answer-win' : ''} ${tie ? 'answer-tie' : ''} ${revealed && !won && !tie ? 'answer-lose' : ''}`}>
              {/* The letter matches the phone's buttons, and tells two identical answers apart. */}
              <span className="answer-letter">{i === 0 ? 'A' : 'B'}</span>
              <p className={`answer-text ${lengthClass(answer.text)}`}>{answer.text || NO_ANSWER}</p>
              {revealed ? (
                <div className="answer-meta pop">
                  <span className="answer-author">
                    <Avatar id={avatarOf(state.players, answer.authorId)} />
                    {nameOf(state.players, answer.authorId)}
                  </span>
                  <Points value={answer.points ?? 0} />
                  {matchup.forfeit ? null : (
                    <span className="answer-votes">
                      {answer.votes} vote{answer.votes === 1 ? '' : 's'}
                      {/* Who voted, as their doodles: quicker to spot from the couch than a list of names. */}
                      {answer.voterIds?.map((id) => (
                        <Avatar key={id} id={avatarOf(state.players, id)} label={nameOf(state.players, id)} />
                      ))}
                    </span>
                  )}
                  {matchup.sweepIndex === i ? <span className="badge badge-sweep">Clean sweep!</span> : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="hint">
        {revealed
          ? resultHint
          : `Vote on your phone for a share of ${pool} points. ${matchup.votesIn} of ${matchup.voters} votes in.`}
      </p>
    </div>
  );
}

/** Spells out the final round's rule in type big enough to read from the couch. */
function TwistBanner({ twist }: { twist: FinalView['twist'] }): ReactElement {
  switch (twist.kind) {
    case 'shared':
      return (
        <p className="twist rise">
          Every answer has to include <strong className="twist-key">{twist.word}</strong>
        </p>
      );
    case 'secret':
      return <p className="twist rise">Your phone has a secret word. Sneak it into your answer.</p>;
    case 'three':
      return (
        <p className="twist rise">
          Answer in exactly <strong className="twist-key">three words</strong>
        </p>
      );
    case 'banned':
      return (
        <p className="twist rise">
          No answers containing the letter <strong className="twist-key twist-banned">{twist.letter}</strong>
        </p>
      );
  }
}

function FinalRound({ state }: { state: PublicState }): ReactElement | null {
  const final = state.final;
  if (!final) return null;
  const revealed = state.phase === 'finalResult';
  const answers = revealed ? [...final.answers].sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0)) : final.answers;
  return (
    <div className="stage">
      <p className="eyebrow rise">Final round · {TWIST_INFO[final.twist.kind].title}</p>
      <h2 className={`prompt rise ${revealed ? 'prompt-compact' : ''}`}>{final.prompt}</h2>
      {state.phase === 'finalAnswering' ? (
        <>
          <TwistBanner twist={final.twist} />
          <p className="hint">Break the rule and each vote you get is worth half.</p>
          <PlayerChips players={state.players} showDone removable />
        </>
      ) : (
        <>
          {/* Keyed so the cards re-enter in ranked order when results land. */}
          <div
            className={`final-grid ${answers.length > 6 ? 'final-grid-dense' : ''} ${revealed ? 'final-grid-results' : ''}`}
            style={{ '--cols': answers.length <= 4 ? Math.max(answers.length, 1) : answers.length <= 6 ? 3 : answers.length <= 8 ? 4 : 5 } as CSSProperties}
            key={revealed ? 'results' : 'voting'}
          >
            {answers.map((answer, i) => (
              <div key={answer.key} className={`answer-card final-card rise ${revealed && i === 0 && answer.votes ? 'answer-win' : ''}`} style={stagger(i)}>
                <p className="answer-text">{answer.text || NO_ANSWER}</p>
                {revealed ? (
                  <div className="answer-meta">
                    <span className="answer-author">
                      <Avatar id={avatarOf(state.players, answer.authorId)} />
                      {nameOf(state.players, answer.authorId)}
                    </span>
                    <Points value={answer.points ?? 0} />
                    <span className="answer-votes">
                      {answer.votes} vote{answer.votes === 1 ? '' : 's'}
                    </span>
                    {answer.text ? (
                      <span className={`word-tag ${answer.followedRule ? '' : 'word-tag-missed'}`}>
                        {answer.secretWord
                          ? answer.followedRule
                            ? `Word: ${answer.secretWord}`
                            : `Dodged "${answer.secretWord}" (half)`
                          : answer.followedRule
                            ? 'Followed the rule'
                            : 'Broke the rule (half)'}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          {revealed ? null : <p className="hint">You have 3 votes. Each is worth 300, or 150 for an answer that broke the rule.</p>}
        </>
      )}
    </div>
  );
}

function Screen({ state }: { state: PublicState }): ReactElement | null {
  switch (state.phase) {
    case 'lobby':
      return <Lobby state={state} />;
    case 'answering':
      return (
        <div className="stage">
          <p className="eyebrow rise">Round {state.round}</p>
          <h2 className="prompt rise">Answer the prompts on your phone</h2>
          <p className="hint">
            {state.players.filter((p) => p.done).length} of {state.players.length} players are done
          </p>
          <PlayerChips players={state.players} showDone removable />
        </div>
      );
    case 'voting':
    case 'matchupResult':
      return <Matchup state={state} />;
    case 'roundScores':
      return (
        <div className="stage">
          <p className="eyebrow rise">After round {state.round}</p>
          <h2 className="prompt rise">Scores</h2>
          <Scoreboard players={state.players} />
        </div>
      );
    case 'finalAnswering':
    case 'finalVoting':
    case 'finalResult':
      return <FinalRound state={state} />;
    case 'gameOver': {
      const top = Math.max(...state.players.map((p) => p.score));
      const winners = state.players.filter((p) => p.score === top);
      const headline =
        winners.length === 0
          ? 'Nobody wins'
          : winners.length === 1
            ? `${winners[0]?.name} wins!`
            : `${winners.map((p) => p.name).join(' and ')} tie!`;
      return (
        <div className="stage">
          <Confetti />
          <p className="eyebrow rise">Game over</p>
          <h2 className="prompt winner">{headline}</h2>
          <Scoreboard players={state.players} />
          <p className="hint">The VIP can start a new game from their phone</p>
        </div>
      );
    }
  }
}

/**
 * Identifies the current "scene". Changing it remounts the screen so entrance
 * animations replay; voting and its result share a scene so the cards stay put
 * while the reveal lands on them.
 */
function sceneKey(state: PublicState): string {
  if (state.phase === 'voting' || state.phase === 'matchupResult') {
    return `matchup-${state.round}-${state.matchup?.index ?? 0}`;
  }
  if (state.phase === 'finalVoting' || state.phase === 'finalResult') return 'final-answers';
  return `${state.phase}-${state.round}`;
}

/** The room this tab hosts and the private key that proves it, kept for refreshes and reconnects. */
function loadClaim(): HostClaim | null {
  try {
    // localStorage, not sessionStorage: closing the tab by mistake must not orphan a game in progress.
    const parsed = JSON.parse(localStorage.getItem(HOST_CLAIM_KEY) ?? 'null') as Partial<HostClaim> | null;
    return parsed && typeof parsed.code === 'string' && typeof parsed.key === 'string' ? { code: parsed.code, key: parsed.key } : null;
  } catch {
    return null;
  }
}

function loadPref(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'off';
  } catch {
    return true;
  }
}

function savePref(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? 'on' : 'off');
  } catch {
    // The toggle still works for this session without storage.
  }
}

/** Two clicks to restart, so a stray click on the TV laptop cannot wipe a game in progress. */
function RestartButton(): ReactElement {
  const [arming, setArming] = useState(false);
  const disarm = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (disarm.current) clearTimeout(disarm.current);
  }, []);

  const click = (): void => {
    if (disarm.current) clearTimeout(disarm.current);
    if (!arming) {
      setArming(true);
      disarm.current = setTimeout(() => setArming(false), 4000);
      return;
    }
    setArming(false);
    socket.emit('room:restart', () => undefined);
  };

  return (
    <button className={`sound-toggle ${arming ? 'restart-armed' : ''}`} onClick={click}>
      {arming ? 'Click again' : 'Restart'}
    </button>
  );
}

export function Host(): ReactElement {
  const { state, connected } = useGameConnection();
  const seconds = useSecondsLeft(state);
  const [soundOn, setSoundOn] = useState(() => loadPref(SOUND_PREF_KEY));
  const [voiceOn, setVoiceOn] = useState(() => loadPref(VOICE_PREF_KEY));
  const [refused, setRefused] = useState(false);
  const [musicOn, setMusicOn] = useState(() => loadPref(MUSIC_PREF_KEY));
  const [unlocked, setUnlocked] = useState(audioReady);

  useHostSounds(state, seconds, soundOn && unlocked);
  // Speech is blocked until the page has had a click, same as sound.
  useNarration(state, voiceOn && unlocked);
  useMusic(state, musicOn && soundOn && unlocked);
  useWakeLock();
  useMood(state?.phase);

  useEffect(() => {
    // Free hosting puts a quiet server to sleep, and the game's own traffic may not count
    // as activity. A small request every few minutes keeps a room in use from being dropped.
    const ping = setInterval(() => void fetch('/api/health').catch(() => undefined), 4 * 60_000);
    return () => clearInterval(ping);
  }, []);

  useEffect(() => {
    // Runs on every (re)connect so a server restart or wifi blip re-attaches the screen.
    const claimRoom = (): void => {
      socket.emit('host:create', loadClaim(), (claim) => {
        // Null means the server would not open a room (full, or too many from this address).
        setRefused(claim === null);
        if (claim) localStorage.setItem(HOST_CLAIM_KEY, JSON.stringify(claim));
      });
    };
    socket.on('connect', claimRoom);
    if (socket.connected) claimRoom();
    return () => {
      socket.off('connect', claimRoom);
    };
  }, []);

  useEffect(() => {
    // Browsers block audio until the page gets a click or key press.
    const unlock = (): void => {
      unlockAudio();
      setUnlocked(true);
    };
    // 'click' rather than 'pointerdown': it reaches the window after the button's own
    // handler, so a click on "Click for sound" unlocks audio instead of also muting it.
    window.addEventListener('click', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('click', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const toggleSound = (): void => {
    // While audio is still locked the button reads "Click for sound", so that
    // first click should only unlock (the window listener does it), not mute.
    if (soundOn && !unlocked) return;
    const next = !soundOn;
    setSoundOn(next);
    savePref(SOUND_PREF_KEY, next);
  };

  const toggleMusic = (): void => {
    setMusicOn(!musicOn);
    savePref(MUSIC_PREF_KEY, !musicOn);
  };

  const toggleVoice = (): void => {
    setVoiceOn(!voiceOn);
    savePref(VOICE_PREF_KEY, !voiceOn);
  };

  const inGame = state !== null && state.phase !== 'lobby';
  const soundLabel = !soundOn ? 'Sound off' : unlocked ? 'Sound on' : 'Tap for sound';

  return (
    <main className="host">
      <header className="host-bar">
        <span className="host-brand">
          {inGame ? (
            <>
              <span className="host-code">
                Room {state.code} at {state.joinUrl.replace(/^https?:\/\//, '')}
              </span>
            </>
          ) : null}
        </span>
        {/* The timer lives in the bar's middle column so it can never cover a title. */}
        <span className="host-timer">{state && isTimedPhase(state.phase) ? <Timer seconds={seconds} /> : null}</span>
        <span className="host-tools">
          {inGame && state.phase !== 'gameOver' ? (
            <button className="sound-toggle" onClick={() => socket.emit('room:skip', () => undefined)}>
              Skip
            </button>
          ) : null}
          {state ? (
            <button className="sound-toggle" onClick={() => socket.emit('room:lock', !state.locked, () => undefined)} aria-pressed={state.locked}>
              {state.locked ? 'Unlock' : 'Lock'}
            </button>
          ) : null}
          {inGame ? <RestartButton /> : null}
          {narrationSupported() ? (
            <button className="sound-toggle" onClick={toggleVoice} aria-pressed={voiceOn}>
              {voiceOn ? 'Voice on' : 'Voice off'}
            </button>
          ) : null}
          <button className="sound-toggle" onClick={toggleMusic} aria-pressed={musicOn}>
            {musicOn && soundOn ? 'Music on' : 'Music off'}
          </button>
          <button
            // Only nudge in the lobby; mid-game a pulsing button would fight the timer for attention.
            className={`sound-toggle ${soundOn && !unlocked && !inGame ? 'sound-toggle-nudge' : ''}`}
            onClick={toggleSound}
            aria-pressed={soundOn}
          >
            {soundLabel}
          </button>
        </span>
      </header>
      {state ? <Screen key={sceneKey(state)} state={state} /> : <p className="hint">{refused ? 'The server is busy right now. Try again in a few minutes.' : 'Setting up the room...'}</p>}
      {connected ? null : <div className="offline">Reconnecting...</div>}
    </main>
  );
}
