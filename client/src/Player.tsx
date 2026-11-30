import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import type { GameSettings, JoinResult, PrivateState, PromptTodo, PublicState } from '../../shared/types';
import { TWIST_INFO, TWIST_KINDS, followsTwist, twistRule, type FinalMode } from '../../shared/twist';
import { sendAction, socket, useGameConnection, useSecondsLeft } from './socket';
import { Avatar, AvatarPicker, avatarOf } from './avatars';
import { useMood } from './mood';
import { useWakeLock } from './wake';

const SESSION_KEY = 'zingers-player';
const MAX_ANSWER_LENGTH = 80;
const MAX_NAME_LENGTH = 12;
// Kept low on purpose: each failed try counts as a wrong room code on the server (WRONG_CODE_BURST).
const REJOIN_ATTEMPTS = 2;
const REJOIN_DELAY_MS = 1500;

interface Session {
  code: string;
  name: string;
  playerId: string;
  /** Private proof of identity for rejoining. Never shown or sent to other players. */
  token: string;
}

function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Session>;
    if (
      typeof parsed.code === 'string' &&
      typeof parsed.name === 'string' &&
      typeof parsed.playerId === 'string' &&
      typeof parsed.token === 'string'
    ) {
      return { code: parsed.code, name: parsed.name, playerId: parsed.playerId, token: parsed.token };
    }
  } catch {
    // Private browsing can block storage; the player just joins by hand.
  }
  return null;
}

function saveSession(session: Session | null): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // Same as above: storage is a convenience, not a requirement.
  }
}

/** Room code carried by the QR link (`/?code=ABCD`), if any. */
function codeFromUrl(): string {
  const raw = new URLSearchParams(window.location.search).get('code') ?? '';
  return raw.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
}

function JoinForm({
  onJoin,
  error,
}: {
  onJoin: (code: string, name: string, avatar: number | null) => void;
  error: string | null;
}): ReactElement {
  const [code, setCode] = useState(codeFromUrl);
  const [name, setName] = useState('');
  // Null means "surprise me": the server hands out a free doodle.
  const [avatar, setAvatar] = useState<number | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onJoin(code, name, avatar);
  };

  return (
    <form className="panel" onSubmit={submit}>
      <h1 className="logo logo-small">Zingers</h1>
      <label className="field">
        Room code
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 4))}
          placeholder="ABCD"
          maxLength={4}
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          className="input input-code"
        />
      </label>
      <label className="field">
        Your name
        <input
          value={name}
          onChange={(e) => setName(e.target.value.slice(0, MAX_NAME_LENGTH))}
          placeholder="Name"
          autoComplete="off"
          className="input"
        />
      </label>
      <div className="field">
        Your avatar
        <AvatarPicker value={avatar} taken={[]} onPick={setAvatar} />
      </div>
      {error ? <p className="error">{error}</p> : null}
      <button className="button" disabled={code.length !== 4 || !name.trim()}>
        Join
      </button>
      <details className="how-to">
        <summary>How to play</summary>
        <ol>
          <li>One person opens the big screen on a TV or laptop. Everyone else joins here with the code it shows.</li>
          <li>Each round your phone gives you two prompts. Type the funniest answer you can.</li>
          <li>Two answers go head to head on the big screen. Vote for your favourite. You cannot vote on your own.</li>
          <li>The final round has a twist, such as a word everyone must sneak in. Most points wins.</li>
        </ol>
        <p>3 to 10 players. A game takes about 10 minutes.</p>
      </details>
      <details className="how-to">
        <summary>About and privacy</summary>
        <p>
          Names and answers are written by the players and are not moderated. Everyone in the room sees them and the
          big screen reads them aloud, so keep personal details out of them. The Adult pack is for adults (18+).
        </p>
        <p>
          There are no accounts, ads or tracking. Your name and answers live only in the server's memory while the
          game runs and are never saved. Your phone keeps a random code so you can rejoin, and the server uses your
          network address only to limit abuse.
        </p>
        <p>Zingers is an independent hobby project, provided as is.</p>
      </details>
      <p className="host-link">
        Running the game? Open the <a href="/host">big screen</a> on a TV or laptop.
      </p>
    </form>
  );
}

function AnswerForm({ todo, remaining, seconds }: { todo: PromptTodo; remaining: number; seconds: number | null }): ReactElement {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const twist = todo.twist;
  const obeys = twist ? followsTwist(text, twist) : true;

  const send = (): void => {
    sendAction((ack) => socket.emit('player:answer', { promptId: todo.promptId, text }, ack), setError);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    send();
  };
  // Time is nearly up: send what is typed, so a half-written answer is not lost as a blank.
  const lastSecond = seconds === 1 && text.trim() !== '';
  useEffect(() => {
    if (lastSecond) send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSecond]);

  return (
    <form className="panel" onSubmit={submit}>
      {remaining > 1 ? <p className="eyebrow">{remaining} prompts left</p> : null}
      {twist ? <p className="eyebrow">Final round · {TWIST_INFO[twist.kind].title}</p> : null}
      <h2 className="phone-prompt">{todo.text}</h2>
      {twist ? (
        <p className={`secret-word ${obeys ? 'secret-word-used' : ''}`}>
          <strong>{twistRule(twist)}</strong>
          <span className="secret-word-note">
            {obeys ? 'Nice. Full points per vote.' : 'You can send anything, but breaking the rule halves your votes.'}
          </span>
        </p>
      ) : null}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value.slice(0, MAX_ANSWER_LENGTH))}
        placeholder="Your funniest answer"
        rows={3}
        enterKeyHint="send"
        // The phone keyboard's send key arrives as Enter; without this it only adds a line.
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (text.trim()) send();
          }
        }}
        className="input"
        autoFocus
      />
      <p className="counter">
        {text.length}/{MAX_ANSWER_LENGTH}
      </p>
      {error ? <p className="error">{error}</p> : null}
      <button className="button" disabled={!text.trim()}>
        Send
      </button>
    </form>
  );
}

function Waiting({ title, detail }: { title: string; detail?: string }): ReactElement {
  return (
    <div className="panel panel-center">
      <h2 className="phone-prompt">{title}</h2>
      {detail ? <p className="hint">{detail}</p> : null}
    </div>
  );
}

function VipButton({ label, event, disabled }: { label: string; event: 'player:start' | 'room:restart'; disabled?: boolean }): ReactElement {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {error ? <p className="error">{error}</p> : null}
      <button className="button" disabled={disabled} onClick={() => sendAction((ack) => socket.emit(event, ack), setError)}>
        {label}
      </button>
    </>
  );
}

/** Lets a player change their name. Only shown between games, which is also all the server allows. */
function NameEditor({ current, onRenamed }: { current: string; onRenamed: (name: string) => void }): ReactElement {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(current);
  const [error, setError] = useState<string | null>(null);

  if (!editing) {
    return (
      <button
        className="button-quiet"
        onClick={() => {
          setName(current);
          setEditing(true);
        }}
      >
        Change name
      </button>
    );
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const next = name.trim();
    sendAction(
      (ack) => socket.emit('player:rename', next, ack),
      (problem) => {
        setError(problem);
        if (problem) return;
        onRenamed(next);
        setEditing(false);
      },
    );
  };

  return (
    <form onSubmit={submit}>
      <div className="name-editor">
        <input
          value={name}
          onChange={(e) => setName(e.target.value.slice(0, MAX_NAME_LENGTH))}
          className="input"
          autoComplete="off"
          autoFocus
          // Select the old name so typing replaces it instead of adding to it.
          onFocus={(e) => e.target.select()}
          aria-label="New name"
        />
        <button className="button" disabled={!name.trim()}>
          Save
        </button>
      </div>
      {error ? <p className="error">{error}</p> : null}
    </form>
  );
}

/** The VIP's lobby controls: which prompt pack to play and how the final round works. */
function SettingsPicker({ state }: { state: PublicState }): ReactElement {
  const [error, setError] = useState<string | null>(null);
  const change = (settings: Partial<GameSettings>): void => {
    sendAction((ack) => socket.emit('room:settings', settings, ack), setError);
  };
  const pack = state.packs.find((item) => item.id === state.settings.packId);

  return (
    <div className="settings">
      <label className="field">
        Prompt pack
        <select className="input" value={state.settings.packId} onChange={(e) => change({ packId: e.target.value })}>
          {state.packs.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.count}){item.mature ? ' 18+' : ''}
            </option>
          ))}
        </select>
      </label>
      {pack?.description ? <p className="settings-note">{pack.description}</p> : null}
      <label className="field">
        Final round
        <select className="input" value={state.settings.finalMode} onChange={(e) => change({ finalMode: e.target.value as FinalMode })}>
          <option value="random">Surprise me</option>
          {TWIST_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {TWIST_INFO[kind].title}
            </option>
          ))}
        </select>
      </label>
      <p className="settings-note">
        {state.settings.finalMode === 'random' ? 'A different final round each game.' : TWIST_INFO[state.settings.finalMode].blurb}
      </p>
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}

/**
 * The results, on the phone too. Someone playing from another room (the game can be
 * hosted online) cannot see the big screen, and "eyes on the big screen" told them nothing.
 */
function PhoneResults({ state, myId }: { state: PublicState; myId: string }): ReactElement {
  const nameOf = (id: string | null): string => state.players.find((p) => p.id === id)?.name ?? '???';
  const answers =
    state.phase === 'matchupResult'
      ? (state.matchup?.answers ?? [])
      : state.phase === 'finalResult'
        ? [...(state.final?.answers ?? [])].sort((a, b) => (b.points ?? 0) - (a.points ?? 0))
        : [];
  const ranked = [...state.players].sort((a, b) => b.score - a.score);

  return (
    <div className="panel">
      {state.phase === 'roundScores' ? (
        <h2 className="phone-prompt">Scores after round {state.round}</h2>
      ) : (
        <h2 className="phone-prompt">{state.matchup?.prompt ?? state.final?.prompt}</h2>
      )}
      <ul className="phone-results">
        {state.phase === 'roundScores'
          ? ranked.map((p) => (
              <li key={p.id} className={p.id === myId ? 'phone-results-me' : ''}>
                <span className="phone-me">
                  <Avatar id={p.avatar} />
                  {p.name}
                </span>
                <strong>{p.score.toLocaleString()}</strong>
              </li>
            ))
          : answers.map((answer, i) => (
              <li key={i} className={answer.authorId === myId ? 'phone-results-me' : ''}>
                <span>
                  {answer.text || '(no answer)'}
                  <small className="phone-me">
                    <Avatar id={avatarOf(state.players, answer.authorId)} />
                    {nameOf(answer.authorId)}
                  </small>
                </span>
                <strong>+{(answer.points ?? 0).toLocaleString()}</strong>
              </li>
            ))}
      </ul>
    </div>
  );
}

/** Mid-game restart for the VIP. Two taps, so a thumb slip cannot end the game. */
function RestartControl(): ReactElement {
  const [arming, setArming] = useState(false);
  const disarm = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (disarm.current) clearTimeout(disarm.current);
  }, []);

  const tap = (): void => {
    if (disarm.current) clearTimeout(disarm.current);
    if (!arming) {
      setArming(true);
      disarm.current = setTimeout(() => setArming(false), 4000);
      return;
    }
    setArming(false);
    sendAction((ack) => socket.emit('room:restart', ack), () => undefined);
  };

  return (
    <button className={`button-quiet ${arming ? 'button-quiet-armed' : ''}`} onClick={tap}>
      {arming ? 'Tap again to restart' : 'Restart game'}
    </button>
  );
}

function PlayerScreen({
  state,
  priv,
  seconds,
  onRenamed,
}: {
  state: PublicState;
  priv: PrivateState;
  seconds: number | null;
  onRenamed: (name: string) => void;
}): ReactElement {
  const me = state.players.find((p) => p.id === priv.playerId);
  // Shown above the vote buttons when a tap fails, so a failed vote is never silent.
  const [voteProblem, setVoteProblem] = useState<string | null>(null);
  const voteScene = `${state.phase}-${state.round}-${state.matchup?.index ?? ''}`;
  useEffect(() => setVoteProblem(null), [voteScene]);

  switch (state.phase) {
    case 'lobby': {
      const missing = state.minPlayers - state.players.length;
      return (
        <div className="panel panel-center">
          <h2 className="phone-prompt">You're in, {me?.name}!</h2>
          {me?.isVip ? (
            <>
              <p className="hint">
                {missing > 0 ? `Need ${missing} more player${missing === 1 ? '' : 's'}` : 'Start when everyone has joined'}
              </p>
              <VipButton label="Start game" event="player:start" disabled={missing > 0} />
              <SettingsPicker state={state} />
            </>
          ) : (
            <>
              <p className="hint">Waiting for the VIP to start</p>
              <p className="hint">
                {state.packs.find((pack) => pack.id === state.settings.packId)?.name ?? 'General'} prompts
              </p>
            </>
          )}
          <NameEditor current={me?.name ?? ''} onRenamed={onRenamed} />
          <AvatarPicker
            value={me?.avatar ?? null}
            taken={state.players.filter((p) => p.id !== priv.playerId).map((p) => p.avatar)}
            onPick={(avatar) => sendAction((ack) => socket.emit('player:avatar', avatar, ack), () => undefined)}
          />
        </div>
      );
    }
    case 'answering':
    case 'finalAnswering': {
      const next = priv.todo[0];
      return next ? (
        // Keyed so the text box resets when the next prompt arrives.
        <AnswerForm key={next.promptId} todo={next} remaining={priv.todo.length} seconds={seconds} />
      ) : (
        <Waiting
          title={priv.inRound ? 'Answers in!' : "You're in!"}
          detail={
            priv.inRound
              ? 'Waiting on everyone else'
              : state.phase === 'finalAnswering'
                ? 'You joined for the final round. You can vote once the answers are in.'
                : 'You joined mid-round. You can vote now, and you get prompts next round.'
          }
        />
      );
    }
    case 'voting': {
      if (priv.isAuthor) return <Waiting title="This one is yours" detail="Sit back while the room votes" />;
      if (!priv.canVote || !state.matchup) return <Waiting title="Vote locked in" />;
      return (
        <div className="panel">
          <h2 className="phone-prompt">{state.matchup.prompt}</h2>
          {voteProblem ? <p className="error">{voteProblem}</p> : null}
          {state.matchup.answers.map((answer, i) => (
            <button
              key={i}
              className={`button vote-button vote-${i}`}
              onClick={() => sendAction((ack) => socket.emit('player:vote', i, ack), setVoteProblem)}
            >
              <span className="vote-letter">{i === 0 ? 'A' : 'B'}</span>
              {answer.text}
            </button>
          ))}
        </div>
      );
    }
    case 'finalVoting': {
      if (!state.final) return <Waiting title="Hang tight" />;
      if (priv.votesLeft === 0) {
        return (
          <div className="panel panel-center">
            <h2 className="phone-prompt">Votes locked in</h2>
            {/* Still offered here: the last vote is the one most often mis-tapped. */}
            {priv.finalVotes.length > 0 ? (
              <button className="button-quiet" onClick={() => sendAction((ack) => socket.emit('player:finalUnvote', ack), setVoteProblem)}>
                Undo last vote
              </button>
            ) : null}
          </div>
        );
      }
      return (
        <div className="panel vote-list">
          <h2 className="phone-prompt">{state.final.prompt}</h2>
          <p className="hint">
            {priv.votesLeft} vote{priv.votesLeft === 1 ? '' : 's'} left
          </p>
          {voteProblem ? <p className="error">{voteProblem}</p> : null}
          {state.final.answers
            .filter((answer) => answer.key !== priv.ownFinalKey && answer.text)
            .map((answer) => {
              const mine = priv.finalVotes.filter((key) => key === answer.key).length;
              return (
                <button
                  key={answer.key}
                  className="button vote-button"
                  onClick={() => sendAction((ack) => socket.emit('player:finalVote', answer.key, ack), setVoteProblem)}
                >
                  {answer.text}
                  {mine > 0 ? <span className="vote-count">x{mine}</span> : null}
                </button>
              );
            })}
          {priv.finalVotes.length > 0 ? (
            <button className="button-quiet" onClick={() => sendAction((ack) => socket.emit('player:finalUnvote', ack), setVoteProblem)}>
              Undo last vote
            </button>
          ) : null}
        </div>
      );
    }
    case 'gameOver':
      return (
        <div className="panel panel-center">
          <h2 className="phone-prompt">Game over</h2>
          <p className="hint">You scored {(me?.score ?? 0).toLocaleString()}</p>
          {me?.isVip ? <VipButton label="Play again" event="room:restart" /> : <p className="hint">Waiting for the VIP to start a new game</p>}
          <NameEditor current={me?.name ?? ''} onRenamed={onRenamed} />
          <AvatarPicker
            value={me?.avatar ?? null}
            taken={state.players.filter((p) => p.id !== priv.playerId).map((p) => p.avatar)}
            onPick={(avatar) => sendAction((ack) => socket.emit('player:avatar', avatar, ack), () => undefined)}
          />
        </div>
      );
    case 'matchupResult':
    case 'roundScores':
    case 'finalResult':
      return <PhoneResults state={state} myId={priv.playerId} />;
  }
}

export function Player(): ReactElement {
  const { state, priv, connected } = useGameConnection();
  const seconds = useSecondsLeft(state);
  const [session, setSession] = useState<Session | null>(loadSession);
  const [joined, setJoined] = useState(false);
  const [rejoining, setRejoining] = useState(false);
  useWakeLock();
  useMood(state?.phase);
  const [error, setError] = useState<string | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wantedAvatar = useRef<number | null>(null);

  const join = useCallback((code: string, name: string, token: string | null, silent: boolean, attempt = 0): void => {
    if (retry.current) clearTimeout(retry.current);
    if (silent) setRejoining(true);
    // A returning player keeps the doodle they already have; only a first join asks for one.
    socket.emit('player:join', { code, name, token, avatar: token ? null : wantedAvatar.current }, (result: JoinResult) => {
      if (result.ok) {
        const next: Session = { code: code.trim().toUpperCase(), name: name.trim(), playerId: result.playerId, token: result.token };
        saveSession(next);
        setSession(next);
        setJoined(true);
        setRejoining(false);
        setError(null);
        return;
      }
      // After a server restart the phones often reconnect before the big screen has
      // reopened the room. Giving up at once used to dump everyone on the join form.
      if (silent && attempt < REJOIN_ATTEMPTS) {
        retry.current = setTimeout(() => join(code, name, token, true, attempt + 1), REJOIN_DELAY_MS);
        return;
      }
      saveSession(null);
      setSession(null);
      setJoined(false);
      setRejoining(false);
      // A stale saved session failing is expected, so it should not show an error.
      setError(silent ? null : result.error);
    });
  }, []);

  useEffect(() => () => {
    if (retry.current) clearTimeout(retry.current);
  }, []);

  const onRenamed = useCallback((name: string): void => {
    setSession((current) => {
      if (!current) return current;
      const next = { ...current, name };
      // The saved name is what a reconnect sends, so it has to follow the rename.
      saveSession(next);
      return next;
    });
  }, []);

  useEffect(() => {
    // Every new socket has to re-identify itself, including after a wifi drop.
    const rejoin = (): void => {
      const saved = loadSession();
      const scanned = codeFromUrl();
      // Scanning a different room's QR means a new game, not a return to the old one.
      if (saved && scanned && scanned !== saved.code) {
        saveSession(null);
        setSession(null);
        setJoined(false);
      } else if (saved) join(saved.code, saved.name, saved.token, true);
      else setJoined(false);
    };
    // Removed from the lobby by the big screen: forget the seat so this phone does not rejoin by itself.
    const onKicked = (): void => {
      saveSession(null);
      setSession(null);
      setJoined(false);
      setRejoining(false);
      setError('You were removed from the room.');
    };
    socket.on('connect', rejoin);
    socket.on('kicked', onKicked);
    if (socket.connected) rejoin();
    return () => {
      socket.off('connect', rejoin);
      socket.off('kicked', onKicked);
    };
  }, [join]);

  // A buzz when it becomes this player's turn to act. Android only; iOS ignores it.
  const cue = priv?.todo[0]?.promptId ?? (priv?.canVote ? `vote-${state?.matchup?.index}` : priv?.votesLeft ? 'final-vote' : null);
  useEffect(() => {
    if (cue && 'vibrate' in navigator) navigator.vibrate(80);
  }, [cue]);

  const inGame = joined && session && state && priv && priv.playerId === session.playerId;
  const me = inGame ? state.players.find((p) => p.id === session.playerId) : undefined;

  return (
    <main className="phone">
      {inGame ? (
        <>
          <header className="phone-bar">
            <span className="phone-me">
              {me ? <Avatar id={me.avatar} /> : null}
              {me?.name ?? session.name}
            </span>
            {seconds !== null && state.phase !== 'gameOver' ? (
              <span className={`phone-timer ${seconds <= 10 ? 'phone-timer-low' : ''}`}>{seconds}s</span>
            ) : null}
            <span>{(me?.score ?? 0).toLocaleString()} pts</span>
          </header>
          <PlayerScreen state={state} priv={priv} seconds={seconds} onRenamed={onRenamed} />
          {me?.isVip && state.phase !== 'lobby' && state.phase !== 'gameOver' ? (
            <footer className="phone-footer">
              <button className="button-quiet" onClick={() => sendAction((ack) => socket.emit('room:skip', ack), () => undefined)}>
                Skip
              </button>
              <RestartControl />
            </footer>
          ) : null}
        </>
      ) : rejoining || joined ? (
        // Also covers the instant between joining and the first game state arriving,
        // which used to flash the join form.
        <Waiting title="Getting you back in..." detail="Hang on a second" />
      ) : (
        <JoinForm
          onJoin={(code, name, avatar) => {
            wantedAvatar.current = avatar;
            join(code, name, null, false);
          }}
          error={error}
        />
      )}
      {connected ? null : <div className="offline">Reconnecting...</div>}
    </main>
  );
}
