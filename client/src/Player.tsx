import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import type { JoinResult, PrivateState, PromptTodo, PublicState } from '../../shared/types';
import { socket, useGameConnection, useSecondsLeft } from './socket';

const SESSION_KEY = 'zingers-player';
const MAX_ANSWER_LENGTH = 80;
const MAX_NAME_LENGTH = 12;

interface Session {
  code: string;
  name: string;
  playerId: string;
}

function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Session>;
    if (typeof parsed.code === 'string' && typeof parsed.name === 'string' && typeof parsed.playerId === 'string') {
      return { code: parsed.code, name: parsed.name, playerId: parsed.playerId };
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

function JoinForm({ onJoin, error }: { onJoin: (code: string, name: string) => void; error: string | null }): ReactElement {
  const [code, setCode] = useState(codeFromUrl);
  const [name, setName] = useState('');

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onJoin(code, name);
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
      {error ? <p className="error">{error}</p> : null}
      <button className="button" disabled={code.length !== 4 || !name.trim()}>
        Join
      </button>
    </form>
  );
}

function AnswerForm({ todo, remaining }: { todo: PromptTodo; remaining: number }): ReactElement {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const word = todo.secretWord;
  const hasWord = !word || text.toLowerCase().includes(word.toLowerCase());

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    socket.emit('player:answer', { promptId: todo.promptId, text }, setError);
  };

  return (
    <form className="panel" onSubmit={submit}>
      {remaining > 1 ? <p className="eyebrow">{remaining} prompts left</p> : null}
      {word ? <p className="eyebrow">Curveball round</p> : null}
      <h2 className="phone-prompt">{todo.text}</h2>
      {word ? (
        <p className={`secret-word ${hasWord ? 'secret-word-used' : ''}`}>
          Sneak in your secret word: <strong>{word}</strong>
          <span className="secret-word-note">{hasWord ? 'Nice. Full points per vote.' : 'Skip it and your votes are worth half.'}</span>
        </p>
      ) : null}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value.slice(0, MAX_ANSWER_LENGTH))}
        placeholder="Your funniest answer"
        rows={3}
        enterKeyHint="send"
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

function VipButton({ label, event, disabled }: { label: string; event: 'player:start' | 'player:playAgain'; disabled?: boolean }): ReactElement {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {error ? <p className="error">{error}</p> : null}
      <button className="button" disabled={disabled} onClick={() => socket.emit(event, setError)}>
        {label}
      </button>
    </>
  );
}

function PlayerScreen({ state, priv }: { state: PublicState; priv: PrivateState }): ReactElement {
  const me = state.players.find((p) => p.id === priv.playerId);
  const ignoreAck = (): void => undefined;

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
            </>
          ) : (
            <p className="hint">Waiting for the VIP to start</p>
          )}
        </div>
      );
    }
    case 'answering':
    case 'finalAnswering': {
      const next = priv.todo[0];
      return next ? (
        // Keyed so the text box resets when the next prompt arrives.
        <AnswerForm key={next.promptId} todo={next} remaining={priv.todo.length} />
      ) : (
        <Waiting title="Answers in!" detail="Waiting on everyone else" />
      );
    }
    case 'voting': {
      if (priv.isAuthor) return <Waiting title="This one is yours" detail="Sit back while the room votes" />;
      if (!priv.canVote || !state.matchup) return <Waiting title="Vote locked in" />;
      return (
        <div className="panel">
          <h2 className="phone-prompt">{state.matchup.prompt}</h2>
          {state.matchup.answers.map((answer, i) => (
            <button key={i} className={`button vote-button vote-${i}`} onClick={() => socket.emit('player:vote', i, ignoreAck)}>
              {answer.text}
            </button>
          ))}
        </div>
      );
    }
    case 'finalVoting': {
      if (!state.final) return <Waiting title="Hang tight" />;
      if (priv.votesLeft === 0) return <Waiting title="Votes locked in" />;
      return (
        <div className="panel vote-list">
          <h2 className="phone-prompt">{state.final.prompt}</h2>
          <p className="hint">
            {priv.votesLeft} vote{priv.votesLeft === 1 ? '' : 's'} left
          </p>
          {state.final.answers
            .filter((answer) => answer.key !== priv.ownFinalKey && answer.text)
            .map((answer) => {
              const mine = priv.finalVotes.filter((key) => key === answer.key).length;
              return (
                <button key={answer.key} className="button vote-button" onClick={() => socket.emit('player:finalVote', answer.key, ignoreAck)}>
                  {answer.text}
                  {mine > 0 ? <span className="vote-count">x{mine}</span> : null}
                </button>
              );
            })}
        </div>
      );
    }
    case 'gameOver':
      return (
        <div className="panel panel-center">
          <h2 className="phone-prompt">Game over</h2>
          <p className="hint">You scored {(me?.score ?? 0).toLocaleString()}</p>
          {me?.isVip ? <VipButton label="Play again" event="player:playAgain" /> : null}
        </div>
      );
    case 'matchupResult':
    case 'roundScores':
    case 'finalResult':
      return <Waiting title="Eyes on the big screen" detail={`Your score: ${(me?.score ?? 0).toLocaleString()}`} />;
  }
}

export function Player(): ReactElement {
  const { state, priv, connected } = useGameConnection();
  const seconds = useSecondsLeft(state);
  const [session, setSession] = useState<Session | null>(loadSession);
  const [joined, setJoined] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const join = useCallback((code: string, name: string, playerId: string | null, silent: boolean): void => {
    socket.emit('player:join', { code, name, playerId }, (result: JoinResult) => {
      if (result.ok) {
        const next: Session = { code: code.trim().toUpperCase(), name: name.trim(), playerId: result.playerId };
        saveSession(next);
        setSession(next);
        setJoined(true);
        setError(null);
      } else {
        saveSession(null);
        setSession(null);
        setJoined(false);
        // A stale saved session failing is expected, so it should not show an error.
        setError(silent ? null : result.error);
      }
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
      } else if (saved) join(saved.code, saved.name, saved.playerId, true);
      else setJoined(false);
    };
    socket.on('connect', rejoin);
    if (socket.connected) rejoin();
    return () => {
      socket.off('connect', rejoin);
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
            <span>{me?.name ?? session.name}</span>
            {seconds !== null && state.phase !== 'gameOver' ? (
              <span className={`phone-timer ${seconds <= 10 ? 'phone-timer-low' : ''}`}>{seconds}s</span>
            ) : null}
            <span>{(me?.score ?? 0).toLocaleString()} pts</span>
          </header>
          <PlayerScreen state={state} priv={priv} />
        </>
      ) : (
        <JoinForm onJoin={(code, name) => join(code, name, null, false)} error={error} />
      )}
      {connected ? null : <div className="offline">Reconnecting...</div>}
    </main>
  );
}
